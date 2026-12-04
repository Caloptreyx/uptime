//! Status page management: CRUD, monitor structure and subscriber admin.

use super::*;

pub async fn list_status_pages(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<StatusPageDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let pages: Vec<StatusPageDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               layout_theme, bar_style, bar_days,
               sections_collapsible_default, sections_collapsed_default,
               accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
               published, (password_hash IS NOT NULL) AS password_protected,
               uptime_precision, created_at, updated_at
        FROM status_pages
        WHERE org_id = $1
        ORDER BY created_at DESC
        "#,
    )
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
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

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
    let accent_color = validate_accent_color(req.accent_color.as_deref())?;
    let theme = normalize_theme(&req.theme);
    let layout_theme = normalize_layout_theme(&req.layout_theme);
    let bar_style = normalize_bar_style(&req.bar_style);
    let bar_days = normalize_bar_days(req.bar_days);
    let password_hash = match req.password.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(pw) => Some(hash_status_page_password(pw)?),
        None => None,
    };
    let uptime_precision = req.uptime_precision.clamp(0, 6);

    let page: StatusPageDto = sqlx::query_as(
        r#"
        INSERT INTO status_pages (
            org_id, slug, title, description, custom_domain, theme,
            layout_theme, bar_style, bar_days,
            sections_collapsible_default, sections_collapsed_default,
            accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
            published, password_hash, uptime_precision
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
        RETURNING id, org_id, slug, title, description, custom_domain, theme,
                  layout_theme, bar_style, bar_days,
                  sections_collapsible_default, sections_collapsed_default,
                  accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
                  published, (password_hash IS NOT NULL) AS password_protected,
                  uptime_precision, created_at, updated_at
        "#,
    )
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
    .fetch_one(&state.pool)
    .await?;

    if !req.sections.is_empty() {
        apply_structure_tx(&state.pool, page.id, &org_id, &req.sections).await?;
    } else if !req.monitors.is_empty() {
        // Group flat monitors into sections automatically
        let mut grouped: Vec<(String, Vec<StatusPageSectionMonitorInput>)> = Vec::new();
        for item in req.monitors {
            let gname = if item.group_name.trim().is_empty() {
                "Services".to_string()
            } else {
                item.group_name.trim().to_string()
            };
            if let Some((_, list)) = grouped.iter_mut().find(|(n, _)| n == &gname) {
                list.push(StatusPageSectionMonitorInput {
                    monitor_id: item.monitor_id,
                    display_name: item.display_name,
                    sort_order: item.sort_order,
                });
            } else {
                grouped.push((
                    gname,
                    vec![StatusPageSectionMonitorInput {
                        monitor_id: item.monitor_id,
                        display_name: item.display_name,
                        sort_order: item.sort_order,
                    }],
                ));
            }
        }
        let sections: Vec<StatusPageSectionInput> = grouped
            .into_iter()
            .enumerate()
            .map(|(idx, (name, monitors))| StatusPageSectionInput {
                name,
                sort_order: idx as i32,
                collapsible: req.sections_collapsible_default,
                collapsed_by_default: req.sections_collapsed_default,
                monitors,
            })
            .collect();
        apply_structure_tx(&state.pool, page.id, &org_id, &sections).await?;
    }

    Ok(Json(page))
}

pub async fn update_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateStatusPageRequest>,
) -> ApiResult<Json<StatusPageDto>> {
    let existing: StatusPageRow = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               layout_theme, bar_style, bar_days,
               sections_collapsible_default, sections_collapsed_default,
               accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
               published, password_hash, uptime_precision, created_at, updated_at
        FROM status_pages
        WHERE id = $1
        "#,
    )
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
            if trimmed.is_empty() { None } else { Some(trimmed) }
        }
        None => existing.description,
    };
    let custom_domain = match req.custom_domain.as_deref() {
        Some(raw) => {
            let domain = normalize_domain(Some(raw))?;
            ensure_custom_domain_available(&state, domain.as_deref(), Some(id)).await?;
            domain
        }
        None => existing.custom_domain,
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
    let accent_color = match req.accent_color {
        Some(ref raw) => validate_accent_color(Some(raw))?,
        None => existing.accent_color,
    };
    let logo_url = match req.logo_url {
        Some(u) => {
            let trimmed = u.trim().to_string();
            if trimmed.is_empty() { None } else { Some(trimmed) }
        }
        None => existing.logo_url,
    };
    let favicon_url = match req.favicon_url {
        Some(u) => {
            let trimmed = u.trim().to_string();
            if trimmed.is_empty() { None } else { Some(trimmed) }
        }
        None => existing.favicon_url,
    };
    let custom_css = match req.custom_css {
        Some(c) => {
            if c.trim().is_empty() { None } else { Some(c) }
        }
        None => existing.custom_css,
    };
    let footer_text = match req.footer_text {
        Some(f) => {
            let trimmed = f.trim().to_string();
            if trimmed.is_empty() { None } else { Some(trimmed) }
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
    } else if let Some(pw) = req.password.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(hash_status_page_password(pw)?)
    } else {
        existing.password_hash
    };

    let updated: StatusPageDto = sqlx::query_as(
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
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, org_id, slug, title, description, custom_domain, theme,
                  layout_theme, bar_style, bar_days,
                  sections_collapsible_default, sections_collapsed_default,
                  accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
                  published, (password_hash IS NOT NULL) AS password_protected,
                  uptime_precision, created_at, updated_at
        "#,
    )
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
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(updated))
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

async fn apply_structure_tx(
    pool: &sqlx::PgPool,
    page_id: Uuid,
    org_id: &str,
    sections: &[StatusPageSectionInput],
) -> ApiResult<()> {
    let mut tx = pool.begin().await?;

    // Collect valid org monitor IDs to prevent cross-org references
    let valid_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM monitors WHERE org_id = $1")
            .bind(org_id)
            .fetch_all(&mut *tx)
            .await?;

    sqlx::query("DELETE FROM status_page_monitors WHERE status_page_id = $1")
        .bind(page_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM status_page_sections WHERE status_page_id = $1")
        .bind(page_id)
        .execute(&mut *tx)
        .await?;

    let mut seen_monitors = std::collections::HashSet::new();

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
        .fetch_one(&mut *tx)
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
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;
    Ok(())
}

pub async fn get_status_page_structure(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<StatusPageStructureResponse>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let section_rows: Vec<SectionRow> = sqlx::query_as(
        r#"
        SELECT id, name, sort_order, collapsible, collapsed_by_default
        FROM status_page_sections
        WHERE status_page_id = $1
        ORDER BY sort_order ASC, created_at ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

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
        if let Some(sec) = sections
            .iter_mut()
            .find(|s| (m.section_id.is_some() && s.id == m.section_id) || s.name == m.group_name)
        {
            sec.monitors.push(dto);
        } else {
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
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    apply_structure_tx(&state.pool, id, &org_id, &req.sections).await?;
    get_status_page_structure(State(state), auth, Path(id)).await
}

pub async fn update_status_page_monitors(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateStatusPageMonitorsRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    let mut grouped: Vec<(String, Vec<StatusPageSectionMonitorInput>)> = Vec::new();
    for item in req.monitors {
        let gname = if item.group_name.trim().is_empty() {
            "Services".to_string()
        } else {
            item.group_name.trim().to_string()
        };
        if let Some((_, list)) = grouped.iter_mut().find(|(n, _)| n == &gname) {
            list.push(StatusPageSectionMonitorInput {
                monitor_id: item.monitor_id,
                display_name: item.display_name,
                sort_order: item.sort_order,
            });
        } else {
            grouped.push((
                gname,
                vec![StatusPageSectionMonitorInput {
                    monitor_id: item.monitor_id,
                    display_name: item.display_name,
                    sort_order: item.sort_order,
                }],
            ));
        }
    }
    let sections: Vec<StatusPageSectionInput> = grouped
        .into_iter()
        .enumerate()
        .map(|(idx, (name, monitors))| StatusPageSectionInput {
            name,
            sort_order: idx as i32,
            collapsible: true,
            collapsed_by_default: false,
            monitors,
        })
        .collect();
    apply_structure_tx(&state.pool, id, &org_id, &sections).await?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn delete_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    sqlx::query("DELETE FROM status_pages WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn list_subscribers(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(page_id): Path<Uuid>,
) -> ApiResult<Json<Vec<SubscriberDto>>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(page_id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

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
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(page_id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    sqlx::query("DELETE FROM status_page_subscribers WHERE id = $1 AND status_page_id = $2")
        .bind(sub_id)
        .bind(page_id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}
