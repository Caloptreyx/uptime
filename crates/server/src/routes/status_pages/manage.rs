//! Status page management: CRUD, monitor structure and subscriber admin.

use super::public::invalidate_public_status_cache;
use super::*;
use crate::repositories::ownership::{Owned, require_owned};
use crate::services::domain_verification::{self, lookup_txt, mismatch_message, new_token};
use crate::services::rate_limit::RateLimiter;
use std::collections::HashSet;
use std::time::Duration;

/// Each check sends DNS queries from the server, so one page gets a few per minute.
static VERIFY_DOMAIN_LIMITER: LazyLock<RateLimiter<Uuid>> =
    LazyLock::new(|| RateLimiter::new(5, Duration::from_secs(60)));

pub async fn list_status_pages(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<StatusPageDto>>> {
    let org_id = auth.active_org(OrgRole::Member)?;

    let pages: Vec<StatusPageDto> = sqlx::query_as(&format!(
        "SELECT {STATUS_PAGE_DTO_COLUMNS} FROM status_pages WHERE org_id = $1 ORDER BY created_at DESC"
    ))
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(pages))
}

pub async fn create_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateStatusPageRequest>,
) -> ApiResult<Json<StatusPageDto>> {
    let org_id = auth.active_org(OrgRole::Admin)?;

    let slug = validate_slug(&req.slug)?;
    let title = req.title.trim();
    if title.is_empty() {
        return Err(ApiError::BadRequest("Title is required".into()));
    }
    let slug_taken: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM status_pages WHERE slug = $1)")
            .bind(&slug)
            .fetch_one(&state.pool)
            .await?;
    if slug_taken {
        return Err(ApiError::Conflict(format!(
            "The slug \"{slug}\" is already taken. Choose another URL."
        )));
    }
    let custom_domain = normalize_domain(req.custom_domain.as_deref())?;
    ensure_custom_domain_available(&state, custom_domain.as_deref(), None).await?;
    let domain_token = custom_domain.as_ref().map(|_| new_token());
    let accent_color = validate_accent_color(req.accent_color.as_deref())?;
    let theme = normalize_theme(&req.theme);
    let layout_theme = normalize_layout_theme(&req.layout_theme);
    let bar_style = normalize_bar_style(&req.bar_style);
    let bar_days = normalize_bar_days(req.bar_days);
    let password_hash = match req
        .password
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(pw) => Some(hash_status_page_password(pw).await?),
        None => None,
    };
    let uptime_precision = req.uptime_precision.clamp(0, 6);

    // The page and its structure are saved together: a failed structure must not leave a page
    // behind that takes the slug.
    let mut tx = state.pool.begin().await?;
    let page: StatusPageDto = sqlx::query_as(&format!(
        r#"
        INSERT INTO status_pages (
            org_id, slug, title, description, custom_domain, theme,
            layout_theme, bar_style, bar_days,
            sections_collapsible_default, sections_collapsed_default,
            accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
            published, password_hash, uptime_precision, custom_domain_token
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
        RETURNING {STATUS_PAGE_DTO_COLUMNS}
        "#
    ))
    .bind(&org_id)
    .bind(&slug)
    .bind(title)
    .bind(&req.description)
    .bind(&custom_domain)
    .bind(theme)
    .bind(layout_theme)
    .bind(bar_style)
    .bind(bar_days)
    .bind(req.sections_collapsible_default)
    .bind(req.sections_collapsed_default)
    .bind(&accent_color)
    .bind(req.logo_url.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.favicon_url.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.custom_css.as_deref().filter(|s| !s.trim().is_empty()))
    .bind(req.footer_text.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.hide_powered_by)
    .bind(req.published)
    .bind(&password_hash)
    .bind(uptime_precision)
    .bind(&domain_token)
    .fetch_one(&mut *tx)
    .await?;

    let sections = if req.sections.is_empty() {
        sections_from_flat(
            req.monitors,
            req.sections_collapsible_default,
            req.sections_collapsed_default,
        )
    } else {
        req.sections
    };
    if !sections.is_empty() {
        apply_structure(&mut tx, page.id, &org_id, &sections).await?;
    }
    tx.commit().await?;

    Ok(Json(page))
}

pub async fn update_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateStatusPageRequest>,
) -> ApiResult<Json<StatusPageDto>> {
    let existing: StatusPageRow = sqlx::query_as(&format!(
        "SELECT {STATUS_PAGE_ROW_COLUMNS} FROM status_pages WHERE id = $1"
    ))
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    auth.require_org_role(&existing.org_id, OrgRole::Admin)?;

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or(existing.title);
    let description = match req.description {
        Some(d) => {
            let trimmed = d.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => existing.description,
    };
    // The editor sends the domain on every save; an unchanged one is kept as stored, with its
    // verification, even when it predates the current validation rules (IP addresses are no
    // longer accepted). A new domain gets a new token and must be verified again.
    let domain_unchanged = clean_domain(req.custom_domain.as_deref()).is_some_and(|cleaned| {
        existing
            .custom_domain
            .as_deref()
            .is_some_and(|stored| stored.eq_ignore_ascii_case(&cleaned))
    });
    let (custom_domain, domain_token, domain_verified_at) = match req.custom_domain.as_deref() {
        Some(raw) if !domain_unchanged => {
            let domain = normalize_domain(Some(raw))?;
            ensure_custom_domain_available(&state, domain.as_deref(), Some(id)).await?;
            let token = domain.as_ref().map(|_| new_token());
            (domain, token, None)
        }
        _ => (
            existing.custom_domain,
            existing.custom_domain_token,
            existing.custom_domain_verified_at,
        ),
    };
    let theme = match req.theme.as_deref() {
        Some(t) => normalize_theme(t).to_string(),
        None => existing.theme,
    };
    let layout_theme = match req.layout_theme.as_deref() {
        Some(l) => normalize_layout_theme(l).to_string(),
        None => existing.layout_theme,
    };
    let bar_style = match req.bar_style.as_deref() {
        Some(b) => normalize_bar_style(b).to_string(),
        None => existing.bar_style,
    };
    let bar_days = req
        .bar_days
        .map(normalize_bar_days)
        .unwrap_or(existing.bar_days);
    let sections_collapsible_default = req
        .sections_collapsible_default
        .unwrap_or(existing.sections_collapsible_default);
    let sections_collapsed_default = req
        .sections_collapsed_default
        .unwrap_or(existing.sections_collapsed_default);
    let accent_color = match &req.accent_color {
        Some(raw) => validate_accent_color(Some(raw))?,
        None => existing.accent_color,
    };
    let logo_url = match req.logo_url {
        Some(u) => {
            let trimmed = u.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => existing.logo_url,
    };
    let favicon_url = match req.favicon_url {
        Some(u) => {
            let trimmed = u.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => existing.favicon_url,
    };
    let custom_css = match req.custom_css {
        Some(c) => {
            if c.trim().is_empty() {
                None
            } else {
                Some(c)
            }
        }
        None => existing.custom_css,
    };
    let footer_text = match req.footer_text {
        Some(f) => {
            let trimmed = f.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => existing.footer_text,
    };
    let hide_powered_by = req.hide_powered_by.unwrap_or(existing.hide_powered_by);
    let published = req.published.unwrap_or(existing.published);
    let uptime_precision = req
        .uptime_precision
        .map(|v| v.clamp(0, 6))
        .unwrap_or(existing.uptime_precision);

    let password_hash = if req.clear_password {
        None
    } else if let Some(pw) = req
        .password
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(hash_status_page_password(pw).await?)
    } else {
        existing.password_hash
    };

    let updated: StatusPageDto = sqlx::query_as(&format!(
        r#"
        UPDATE status_pages
        SET title = $2,
            description = $3,
            custom_domain = $4,
            theme = $5,
            layout_theme = $6,
            bar_style = $7,
            bar_days = $8,
            sections_collapsible_default = $9,
            sections_collapsed_default = $10,
            accent_color = $11,
            logo_url = $12,
            favicon_url = $13,
            custom_css = $14,
            footer_text = $15,
            hide_powered_by = $16,
            published = $17,
            password_hash = $18,
            uptime_precision = $19,
            custom_domain_token = $20,
            custom_domain_verified_at = $21,
            updated_at = NOW()
        WHERE id = $1
        RETURNING {STATUS_PAGE_DTO_COLUMNS}
        "#
    ))
    .bind(id)
    .bind(&title)
    .bind(&description)
    .bind(&custom_domain)
    .bind(&theme)
    .bind(&layout_theme)
    .bind(&bar_style)
    .bind(bar_days)
    .bind(sections_collapsible_default)
    .bind(sections_collapsed_default)
    .bind(&accent_color)
    .bind(&logo_url)
    .bind(&favicon_url)
    .bind(&custom_css)
    .bind(&footer_text)
    .bind(hide_powered_by)
    .bind(published)
    .bind(&password_hash)
    .bind(uptime_precision)
    .bind(&domain_token)
    .bind(domain_verified_at)
    .fetch_one(&state.pool)
    .await?;

    invalidate_public_status_cache();
    Ok(Json(updated))
}

/// `POST /api/v1/status-pages/{id}/verify-domain`: looks up the page's TXT record now and, when
/// it holds the page's token, marks the custom domain verified so it starts serving the page.
pub async fn verify_custom_domain(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<StatusPageDto>> {
    require_owned(&state.pool, &auth, Owned::StatusPage, id, OrgRole::Admin).await?;

    let (domain, token, verified_at): (Option<String>, Option<String>, Option<DateTime<Utc>>) =
        sqlx::query_as(
            "SELECT custom_domain, custom_domain_token, custom_domain_verified_at \
             FROM status_pages WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    let Some(domain) = domain else {
        return Err(ApiError::BadRequest(
            "This status page has no custom domain to verify".into(),
        ));
    };
    if verified_at.is_none() {
        // Pages always get a token together with their domain (migration 0008 issued one to
        // domains set before it).
        let token = token
            .ok_or_else(|| ApiError::Internal("custom domain has no verification token".into()))?;
        ensure_custom_domain_available(&state, Some(domain.as_str()), Some(id)).await?;
        if !VERIFY_DOMAIN_LIMITER.check(id) {
            return Err(ApiError::TooManyRequests(
                "Too many verification attempts for this page. Wait a minute and try again.".into(),
            ));
        }

        let name = domain_verification::record_name(&domain);
        let expected = domain_verification::record_value(&token);
        let lookup = lookup_txt(&name).await;
        if let Some(message) = mismatch_message(&name, &expected, &lookup) {
            return Err(ApiError::BadRequest(message));
        }

        // Only if the domain is still the one checked: an edit during the lookup issued a new
        // token. The unique index on verified domains settles a race with another page.
        let marked = sqlx::query(
            "UPDATE status_pages SET custom_domain_verified_at = NOW(), updated_at = NOW() \
             WHERE id = $1 AND custom_domain = $2 AND custom_domain_token = $3 \
             AND custom_domain_verified_at IS NULL",
        )
        .bind(id)
        .bind(&domain)
        .bind(&token)
        .execute(&state.pool)
        .await
        .map_err(|e| match ApiError::from(e) {
            ApiError::Conflict(_) => ApiError::Conflict(format!(
                "{domain} is already verified for another status page"
            )),
            other => other,
        })?;
        if marked.rows_affected() == 0 {
            return Err(ApiError::Conflict(
                "The custom domain changed while it was being verified. Try again.".into(),
            ));
        }
        invalidate_public_status_cache();
    }

    let page: StatusPageDto = sqlx::query_as(&format!(
        "SELECT {STATUS_PAGE_DTO_COLUMNS} FROM status_pages WHERE id = $1"
    ))
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(page))
}

#[derive(Debug, sqlx::FromRow)]
struct StructureMonitorRow {
    monitor_id: Uuid,
    section_id: Option<Uuid>,
    group_name: String,
    monitor_name: String,
    monitor_type: String,
    status: String,
    display_name: Option<String>,
    sort_order: i32,
}

/// Groups a flat monitor list (the older API shape) into sections by `group_name`, in the
/// order each name first appears; a blank name goes to the default section.
fn sections_from_flat(
    monitors: Vec<StatusPageMonitorInput>,
    collapsible: bool,
    collapsed_by_default: bool,
) -> Vec<StatusPageSectionInput> {
    let mut sections: Vec<StatusPageSectionInput> = Vec::new();
    for item in monitors {
        let name = match item.group_name.trim() {
            "" => default_group(),
            n => n.to_string(),
        };
        let monitor = StatusPageSectionMonitorInput {
            monitor_id: item.monitor_id,
            display_name: item.display_name,
            sort_order: item.sort_order,
        };
        match sections.iter_mut().find(|s| s.name == name) {
            Some(section) => section.monitors.push(monitor),
            None => sections.push(StatusPageSectionInput {
                name,
                sort_order: sections.len() as i32,
                collapsible,
                collapsed_by_default,
                monitors: vec![monitor],
            }),
        }
    }
    sections
}

/// Replaces a page's sections and monitors inside the caller's transaction. Monitors outside
/// `org_id` and repeats of a monitor are skipped.
async fn apply_structure(
    conn: &mut sqlx::PgConnection,
    page_id: Uuid,
    org_id: &str,
    sections: &[StatusPageSectionInput],
) -> ApiResult<()> {
    // Collect valid org monitor IDs to prevent cross-org references
    let valid_ids: HashSet<Uuid> =
        sqlx::query_scalar::<_, Uuid>("SELECT id FROM monitors WHERE org_id = $1")
            .bind(org_id)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();

    sqlx::query("DELETE FROM status_page_monitors WHERE status_page_id = $1")
        .bind(page_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM status_page_sections WHERE status_page_id = $1")
        .bind(page_id)
        .execute(&mut *conn)
        .await?;

    let mut seen_monitors = HashSet::new();

    for (sec_idx, sec) in sections.iter().enumerate() {
        let sec_name = sec.name.trim();
        let sec_name = if sec_name.is_empty() {
            "Services"
        } else {
            sec_name
        };

        let section_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO status_page_sections (status_page_id, name, sort_order, collapsible, collapsed_by_default)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id
            "#,
        )
        .bind(page_id)
        .bind(sec_name)
        .bind(sec_idx as i32)
        .bind(sec.collapsible)
        .bind(sec.collapsed_by_default)
        .fetch_one(&mut *conn)
        .await?;

        for (mon_idx, mon) in sec.monitors.iter().enumerate() {
            if !valid_ids.contains(&mon.monitor_id) || !seen_monitors.insert(mon.monitor_id) {
                continue;
            }
            let display_name = mon
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);

            sqlx::query(
                r#"
                INSERT INTO status_page_monitors (
                    status_page_id, monitor_id, section_id, group_name, display_name, sort_order
                )
                VALUES ($1, $2, $3, $4, $5, $6)
                "#,
            )
            .bind(page_id)
            .bind(mon.monitor_id)
            .bind(section_id)
            .bind(sec_name)
            .bind(&display_name)
            .bind(mon_idx as i32)
            .execute(&mut *conn)
            .await?;
        }
    }

    Ok(())
}

/// Saves a page's structure in its own transaction and drops cached public payloads.
async fn replace_structure(
    state: &AppState,
    page_id: Uuid,
    org_id: &str,
    sections: &[StatusPageSectionInput],
) -> ApiResult<()> {
    let mut tx = state.pool.begin().await?;
    apply_structure(&mut tx, page_id, org_id, sections).await?;
    tx.commit().await?;
    invalidate_public_status_cache();
    Ok(())
}

pub async fn get_status_page_structure(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<StatusPageStructureResponse>> {
    require_owned(&state.pool, &auth, Owned::StatusPage, id, OrgRole::Member).await?;

    let section_rows = load_sections(&state.pool, id).await?;

    let monitor_rows: Vec<StructureMonitorRow> = sqlx::query_as(
        r#"
        SELECT spm.monitor_id, spm.section_id, spm.group_name,
               m.name AS monitor_name, m.monitor_type, m.status,
               spm.display_name, spm.sort_order
        FROM status_page_monitors spm
        JOIN monitors m ON m.id = spm.monitor_id
        WHERE spm.status_page_id = $1
        ORDER BY spm.sort_order ASC, m.name ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    let mut sections: Vec<StatusPageStructureSectionDto> = section_rows
        .into_iter()
        .map(|s| StatusPageStructureSectionDto {
            id: Some(s.id),
            name: s.name,
            sort_order: s.sort_order,
            collapsible: s.collapsible,
            collapsed_by_default: s.collapsed_by_default,
            monitors: Vec::new(),
        })
        .collect();

    for m in monitor_rows {
        let dto = StatusPageStructureMonitorDto {
            monitor_id: m.monitor_id,
            monitor_name: m.monitor_name,
            monitor_type: m.monitor_type,
            status: m.status,
            display_name: m.display_name,
            sort_order: m.sort_order,
        };
        match find_section(
            &sections,
            |s| (s.id, s.name.as_str()),
            m.section_id,
            &m.group_name,
        ) {
            Some(idx) => sections[idx].monitors.push(dto),
            None => {
                let next_order = sections.len() as i32;
                sections.push(StatusPageStructureSectionDto {
                    id: None,
                    name: m.group_name,
                    sort_order: next_order,
                    collapsible: true,
                    collapsed_by_default: false,
                    monitors: vec![dto],
                });
            }
        }
    }

    Ok(Json(StatusPageStructureResponse {
        status_page_id: id,
        sections,
    }))
}

pub async fn update_status_page_structure(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateStatusPageStructureRequest>,
) -> ApiResult<Json<StatusPageStructureResponse>> {
    let org_id = require_owned(&state.pool, &auth, Owned::StatusPage, id, OrgRole::Admin).await?;

    replace_structure(&state, id, &org_id, &req.sections).await?;
    get_status_page_structure(State(state), auth, Path(id)).await
}

pub async fn update_status_page_monitors(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateStatusPageMonitorsRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id = require_owned(&state.pool, &auth, Owned::StatusPage, id, OrgRole::Admin).await?;

    let sections = sections_from_flat(req.monitors, true, false);
    replace_structure(&state, id, &org_id, &sections).await?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn delete_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    require_owned(&state.pool, &auth, Owned::StatusPage, id, OrgRole::Admin).await?;

    sqlx::query("DELETE FROM status_pages WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    invalidate_public_status_cache();

    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn list_subscribers(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(page_id): Path<Uuid>,
) -> ApiResult<Json<Vec<SubscriberDto>>> {
    require_owned(
        &state.pool,
        &auth,
        Owned::StatusPage,
        page_id,
        OrgRole::Admin,
    )
    .await?;

    let subs: Vec<SubscriberDto> = sqlx::query_as(
        r#"
        SELECT id, subscriber_type, email, webhook_url, verified, created_at
        FROM status_page_subscribers
        WHERE status_page_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(page_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(subs))
}

pub async fn delete_subscriber(
    State(state): State<AppState>,
    auth: AuthContext,
    Path((page_id, sub_id)): Path<(Uuid, Uuid)>,
) -> ApiResult<Json<serde_json::Value>> {
    require_owned(
        &state.pool,
        &auth,
        Owned::StatusPage,
        page_id,
        OrgRole::Admin,
    )
    .await?;

    sqlx::query("DELETE FROM status_page_subscribers WHERE id = $1 AND status_page_id = $2")
        .bind(sub_id)
        .bind(page_id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(group: &str) -> StatusPageMonitorInput {
        StatusPageMonitorInput {
            monitor_id: Uuid::new_v4(),
            group_name: group.into(),
            display_name: None,
            sort_order: 0,
        }
    }

    #[test]
    fn flat_monitors_group_into_sections_in_first_seen_order() {
        let sections = sections_from_flat(
            vec![flat("API"), flat(" "), flat("Web"), flat(" API ")],
            false,
            true,
        );
        let shape: Vec<(&str, i32, usize)> = sections
            .iter()
            .map(|s| (s.name.as_str(), s.sort_order, s.monitors.len()))
            .collect();
        assert_eq!(
            shape,
            vec![("API", 0, 2), ("Services", 1, 1), ("Web", 2, 1)]
        );
        assert!(
            sections
                .iter()
                .all(|s| !s.collapsible && s.collapsed_by_default)
        );
    }
}
