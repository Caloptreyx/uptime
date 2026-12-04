//! Public status page payloads, preview, summary feeds and the password gate.

use super::*;

#[derive(Debug, Serialize, sqlx::FromRow)]
struct PublicMonitorRow {
    monitor_id: Uuid,
    section_id: Option<Uuid>,
    name: String,
    display_name: Option<String>,
    monitor_type: String,
    group_name: String,
    status: String,
    last_checked_at: Option<DateTime<Utc>>,
}

#[derive(Debug, sqlx::FromRow)]
struct MonitorDayRow {
    monitor_id: Uuid,
    day: DateTime<Utc>,
    total_checks: i64,
    up_checks: i64,
    down_checks: i64,
    uptime_pct: f64,
    avg_latency_ms: f64,
}

fn day_start_utc(day: NaiveDate) -> DateTime<Utc> {
    day.and_hms_opt(0, 0, 0)
        .expect("midnight is a valid time")
        .and_utc()
}

/// Expands sparse daily buckets into exactly `days` consecutive UTC days starting at
/// `first_day`, so every component's bars line up by date and days without checks
/// come through as `total_checks = 0` ("no data") instead of being skipped.
fn fill_calendar_days(
    observed: Vec<DailyUptimeBar>,
    first_day: NaiveDate,
    days: i64,
) -> Vec<DailyUptimeBar> {
    let mut by_day: HashMap<NaiveDate, DailyUptimeBar> = observed
        .into_iter()
        .map(|b| (b.day.date_naive(), b))
        .collect();
    (0..days)
        .map(|offset| {
            let day = first_day + ChronoDuration::days(offset);
            by_day.remove(&day).unwrap_or_else(|| DailyUptimeBar {
                day: day_start_utc(day),
                total_checks: 0,
                up_checks: 0,
                down_checks: 0,
                uptime_pct: 0.0,
                avg_latency_ms: 0.0,
            })
        })
        .collect()
}

/// Public incident projection (`$3` = status page id). Raw probe errors on auto-created
/// incidents can contain internal URLs or IPs, so `cause` is the latest update a person
/// posted, else the cause of a manually created incident. Auto-generated titles use the
/// component's public display name instead of the internal monitor name.
const PUBLIC_INCIDENT_SELECT: &str = r#"
        SELECT i.id,
               CASE WHEN i.auto_created AND spm.display_name IS NOT NULL
                         AND i.title = m.name || ' is down'
                    THEN spm.display_name || ' is down'
                    ELSE i.title
               END AS title,
               i.status, i.severity,
               COALESCE(
                   (SELECT u.message FROM incident_updates u
                    WHERE u.incident_id = i.id AND u.created_by IS NOT NULL
                    ORDER BY u.created_at DESC
                    LIMIT 1),
                   CASE WHEN i.auto_created THEN NULL ELSE i.cause END
               ) AS cause,
               i.started_at, i.resolved_at
        FROM incidents i
        LEFT JOIN monitors m ON m.id = i.monitor_id
        LEFT JOIN status_page_monitors spm
               ON spm.status_page_id = $3 AND spm.monitor_id = i.monitor_id"#;

#[derive(Debug, Serialize, Clone)]
pub struct PublicComponentDto {
    pub monitor_id: Uuid,
    pub name: String,
    pub monitor_type: String,
    pub group_name: String,
    pub status: String,
    pub uptime_90d: Option<f64>,
    pub daily_bars: Vec<DailyUptimeBar>,
}

#[derive(Debug, Serialize)]
pub struct PublicSectionDto {
    pub id: Option<Uuid>,
    pub name: String,
    pub sort_order: i32,
    pub collapsible: bool,
    pub collapsed_by_default: bool,
    pub overall_status: String,
    pub uptime_pct: Option<f64>,
    pub components: Vec<PublicComponentDto>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PublicIncidentDto {
    pub id: Uuid,
    pub title: String,
    pub status: String,
    pub severity: String,
    pub cause: Option<String>,
    pub started_at: DateTime<Utc>,
    pub resolved_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct PublicStatusPagePayload {
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub custom_domain: Option<String>,
    pub theme: String,
    pub layout_theme: String,
    pub bar_style: String,
    pub bar_days: i16,
    pub sections_collapsible_default: bool,
    pub sections_collapsed_default: bool,
    pub accent_color: Option<String>,
    pub logo_url: Option<String>,
    pub favicon_url: Option<String>,
    pub custom_css: Option<String>,
    pub footer_text: Option<String>,
    pub hide_powered_by: bool,
    pub password_protected: bool,
    pub uptime_precision: i16,
    pub overall_status: String,
    pub updated_at: DateTime<Utc>,
    pub sections: Vec<PublicSectionDto>,
    pub components: Vec<PublicComponentDto>,
    pub active_incidents: Vec<PublicIncidentDto>,
    pub recent_incidents: Vec<PublicIncidentDto>,
    pub maintenances: Vec<MaintenanceDto>,
}

fn summarize_component_status(components: &[PublicComponentDto]) -> String {
    if components.iter().any(|c| c.status == "down") {
        "major_outage"
    } else if components.iter().any(|c| c.status == "degraded") {
        "degraded_performance"
    } else if components.iter().any(|c| c.status == "maintenance") {
        "under_maintenance"
    } else {
        "operational"
    }
    .to_string()
}

pub(super) async fn hydrate_public_status(
    state: &AppState,
    page: StatusPageDto,
) -> ApiResult<PublicStatusPagePayload> {
    let section_rows: Vec<SectionRow> = sqlx::query_as(
        r#"
        SELECT id, name, sort_order, collapsible, collapsed_by_default
        FROM status_page_sections
        WHERE status_page_id = $1
        ORDER BY sort_order ASC, created_at ASC
        "#,
    )
    .bind(page.id)
    .fetch_all(&state.pool)
    .await?;

    let rows: Vec<PublicMonitorRow> = sqlx::query_as(
        r#"
        SELECT spm.monitor_id, spm.section_id, m.name, spm.display_name, m.monitor_type, spm.group_name,
               m.status, m.last_checked_at
        FROM status_page_monitors spm
        JOIN monitors m ON m.id = spm.monitor_id
        LEFT JOIN status_page_sections s ON s.id = spm.section_id
        WHERE spm.status_page_id = $1
        ORDER BY COALESCE(s.sort_order, 9999) ASC, spm.group_name ASC, spm.sort_order ASC, m.name ASC
        "#,
    )
    .bind(page.id)
    .fetch_all(&state.pool)
    .await?;

    let monitor_ids: Vec<Uuid> = rows.iter().map(|r| r.monitor_id).collect();
    let window_days = normalize_bar_days(page.bar_days) as i64;
    let first_day = Utc::now().date_naive() - ChronoDuration::days(window_days - 1);

    // One query for every component: UTC day buckets over exactly `window_days` calendar days.
    let day_rows: Vec<MonitorDayRow> = sqlx::query_as(
        r#"
        SELECT
            monitor_id,
            time_bucket('1 day', checked_at) AS day,
            COUNT(*)::bigint AS total_checks,
            COUNT(*) FILTER (WHERE status IN (1, 2))::bigint AS up_checks,
            COUNT(*) FILTER (WHERE status = 0)::bigint AS down_checks,
            (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0 AS uptime_pct,
            COALESCE(AVG(latency_ms)::double precision, 0) AS avg_latency_ms
        FROM check_results
        WHERE monitor_id = ANY($1) AND checked_at >= $2
        GROUP BY monitor_id, day
        ORDER BY monitor_id, day ASC
        "#,
    )
    .bind(&monitor_ids)
    .bind(day_start_utc(first_day))
    .fetch_all(&state.pool)
    .await?;

    let mut observed_by_monitor: HashMap<Uuid, Vec<DailyUptimeBar>> = HashMap::new();
    for d in day_rows {
        observed_by_monitor
            .entry(d.monitor_id)
            .or_default()
            .push(DailyUptimeBar {
                day: d.day,
                total_checks: d.total_checks,
                up_checks: d.up_checks,
                down_checks: d.down_checks,
                uptime_pct: d.uptime_pct,
                avg_latency_ms: d.avg_latency_ms,
            });
    }

    let mut components = Vec::with_capacity(rows.len());
    let mut row_section_ids: Vec<Option<Uuid>> = Vec::with_capacity(rows.len());

    for r in rows {
        let observed = observed_by_monitor
            .remove(&r.monitor_id)
            .unwrap_or_default();
        let total: i64 = observed.iter().map(|b| b.total_checks).sum();
        let up: i64 = observed.iter().map(|b| b.up_checks).sum();
        let uptime_90d = (total > 0).then(|| (up as f64 / total as f64) * 100.0);

        row_section_ids.push(r.section_id);
        components.push(PublicComponentDto {
            monitor_id: r.monitor_id,
            name: r.display_name.unwrap_or(r.name),
            monitor_type: r.monitor_type,
            group_name: r.group_name,
            status: r.status,
            uptime_90d,
            daily_bars: fill_calendar_days(observed, first_day, window_days),
        });
    }

    // Build ordered sections with aggregate rollup metrics
    let mut sections: Vec<PublicSectionDto> = section_rows
        .into_iter()
        .map(|s| PublicSectionDto {
            id: Some(s.id),
            name: s.name,
            sort_order: s.sort_order,
            collapsible: s.collapsible,
            collapsed_by_default: s.collapsed_by_default,
            overall_status: "operational".into(),
            uptime_pct: None,
            components: Vec::new(),
        })
        .collect();

    for (comp, sec_id) in components.iter().zip(row_section_ids.into_iter()) {
        if let Some(sec) = sections
            .iter_mut()
            .find(|s| (sec_id.is_some() && s.id == sec_id) || s.name == comp.group_name)
        {
            sec.components.push(comp.clone());
        } else {
            let next_order = sections.len() as i32;
            sections.push(PublicSectionDto {
                id: None,
                name: comp.group_name.clone(),
                sort_order: next_order,
                collapsible: page.sections_collapsible_default,
                collapsed_by_default: page.sections_collapsed_default,
                overall_status: "operational".into(),
                uptime_pct: None,
                components: vec![comp.clone()],
            });
        }
    }

    // Drop empty sections on the public view and compute per-section rollups
    sections.retain(|s| !s.components.is_empty());
    for sec in &mut sections {
        sec.overall_status = summarize_component_status(&sec.components);
        let vals: Vec<f64> = sec
            .components
            .iter()
            .filter_map(|c| c.uptime_90d)
            .collect();
        if !vals.is_empty() {
            sec.uptime_pct = Some(vals.iter().sum::<f64>() / vals.len() as f64);
        }
    }

    let active_incidents: Vec<PublicIncidentDto> = sqlx::query_as(&format!(
        "{PUBLIC_INCIDENT_SELECT}
        WHERE i.org_id = $1 AND i.resolved_at IS NULL
          AND (i.monitor_id IS NULL OR i.monitor_id = ANY($2))
        ORDER BY i.started_at DESC"
    ))
    .bind(&page.org_id)
    .bind(&monitor_ids)
    .bind(page.id)
    .fetch_all(&state.pool)
    .await?;

    let recent_incidents: Vec<PublicIncidentDto> = sqlx::query_as(&format!(
        "{PUBLIC_INCIDENT_SELECT}
        WHERE i.org_id = $1 AND i.resolved_at IS NOT NULL
          AND i.started_at >= NOW() - INTERVAL '30 days'
          AND (i.monitor_id IS NULL OR i.monitor_id = ANY($2))
        ORDER BY i.started_at DESC
        LIMIT 15"
    ))
    .bind(&page.org_id)
    .bind(&monitor_ids)
    .bind(page.id)
    .fetch_all(&state.pool)
    .await?;

    let maintenances: Vec<MaintenanceDto> = sqlx::query_as(
        r#"
        SELECT id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at
        FROM maintenance_windows
        WHERE org_id = $2 AND (status_page_id = $1 OR status_page_id IS NULL)
          AND ends_at >= NOW() - INTERVAL '7 days'
        ORDER BY starts_at ASC
        "#,
    )
    .bind(page.id)
    .bind(&page.org_id)
    .fetch_all(&state.pool)
    .await?;

    let overall_status = summarize_component_status(&components);

    Ok(PublicStatusPagePayload {
        slug: page.slug,
        title: page.title,
        description: page.description,
        custom_domain: page.custom_domain,
        theme: page.theme,
        layout_theme: page.layout_theme,
        bar_style: page.bar_style,
        bar_days: page.bar_days,
        sections_collapsible_default: page.sections_collapsible_default,
        sections_collapsed_default: page.sections_collapsed_default,
        accent_color: page.accent_color,
        logo_url: page.logo_url,
        favicon_url: page.favicon_url,
        custom_css: page.custom_css,
        footer_text: page.footer_text,
        hide_powered_by: page.hide_powered_by,
        password_protected: page.password_protected,
        uptime_precision: page.uptime_precision,
        overall_status,
        updated_at: Utc::now(),
        sections,
        components,
        active_incidents,
        recent_incidents,
        maintenances,
    })
}

pub(super) async fn load_published_page_by_slug(state: &AppState, slug: &str) -> ApiResult<StatusPageRow> {
    let page: StatusPageRow = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               layout_theme, bar_style, bar_days,
               sections_collapsible_default, sections_collapsed_default,
               accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
               published, password_hash, uptime_precision, created_at, updated_at
        FROM status_pages
        WHERE slug = $1 AND published = TRUE
        "#,
    )
    .bind(slug)
    .fetch_one(&state.pool)
    .await?;
    Ok(page)
}

pub(super) async fn load_published_page_by_host(state: &AppState, host: &str) -> ApiResult<StatusPageRow> {
    let page: StatusPageRow = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               layout_theme, bar_style, bar_days,
               sections_collapsible_default, sections_collapsed_default,
               accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
               published, password_hash, uptime_precision, created_at, updated_at
        FROM status_pages
        WHERE LOWER(custom_domain) = $1 AND published = TRUE
        "#,
    )
    .bind(host)
    .fetch_one(&state.pool)
    .await?;
    Ok(page)
}

pub(super) fn check_page_unlocked(state: &AppState, headers: &HeaderMap, page: &StatusPageRow) -> bool {
    match page.password_hash.as_deref() {
        None => true,
        Some(hash) => verify_access_cookie(
            headers,
            &state.config.status_page_access_secret,
            page.id,
            &page.slug,
            hash,
        ),
    }
}

pub(super) fn extract_request_host(headers: &HeaderMap, query_host: Option<&str>) -> Option<String> {
    let raw = query_host
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            headers
                .get("x-forwarded-host")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split(',').next())
        })
        .or_else(|| headers.get(HOST).and_then(|v| v.to_str().ok()))?;

    let cleaned = raw
        .trim()
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if cleaned.is_empty() { None } else { Some(cleaned) }
}

/// Custom-domain lookup used by the SPA on every load: 200 with the payload, 401 when the
/// page is password protected, and 204 (empty) when the Host is not a published page's
/// custom domain, so the dashboard never logs a failed request for the normal case.
pub async fn get_public_status_by_host(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HostLookupQuery>,
) -> ApiResult<Response> {
    let Some(host) = extract_request_host(&headers, query.host.as_deref()) else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    let page = match load_published_page_by_host(&state, &host).await {
        Ok(page) => page,
        Err(ApiError::NotFound(_)) => return Ok(StatusCode::NO_CONTENT.into_response()),
        Err(e) => return Err(e),
    };
    if !check_page_unlocked(&state, &headers, &page) {
        return Ok(locked_response(&page));
    }
    let payload = hydrate_public_status(&state, page.into()).await?;
    Ok(Json(payload).into_response())
}

pub async fn get_public_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> ApiResult<Response> {
    let page = load_published_page_by_slug(&state, &slug).await?;
    if !check_page_unlocked(&state, &headers, &page) {
        return Ok(locked_response(&page));
    }
    let payload = hydrate_public_status(&state, page.into()).await?;
    Ok(Json(payload).into_response())
}

/// `GET /api/v1/status-pages/preview/{slug}`: the public payload of a page in an organization the
/// caller belongs to, published or not, plus `preview: true` and `published`. It skips the
/// password gate (members manage the page anyway). Non-members get the same 404 as a missing
/// slug, so unpublished slugs do not leak.
pub async fn preview_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(slug): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let page: StatusPageRow = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               layout_theme, bar_style, bar_days,
               sections_collapsible_default, sections_collapsed_default,
               accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by,
               published, password_hash, uptime_precision, created_at, updated_at
        FROM status_pages
        WHERE slug = $1
        "#,
    )
    .bind(&slug)
    .fetch_one(&state.pool)
    .await?;
    if auth.require_org_role(&page.org_id, OrgRole::Member).is_err() {
        return Err(ApiError::NotFound("status page not found".into()));
    }
    let published = page.published;
    let payload = hydrate_public_status(&state, page.into()).await?;
    let mut value = serde_json::to_value(payload)
        .map_err(|e| ApiError::Internal(format!("serialize preview: {e}")))?;
    value["preview"] = serde_json::Value::Bool(true);
    value["published"] = serde_json::Value::Bool(published);
    Ok(Json(value))
}

/// Public machine-readable summary feed (`GET /status/{slug}/summary.json`) with CORS & 30s cache.
/// Returns 404 when the status page is password-protected.
pub async fn get_public_status_summary(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> ApiResult<Response> {
    let page = load_published_page_by_slug(&state, &slug).await?;
    if page.password_hash.is_some() {
        return Err(ApiError::NotFound("status page not found".into()));
    }
    let payload = hydrate_public_status(&state, page.into()).await?;
    let mut resp = Json(payload).into_response();
    resp.headers_mut()
        .insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    resp.headers_mut().insert(
        CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=30"),
    );
    Ok(resp)
}

/// Custom-domain machine-readable summary feed (`GET /summary.json`) with CORS & 30s cache.
pub async fn get_public_status_summary_by_host(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HostLookupQuery>,
) -> ApiResult<Response> {
    let host = extract_request_host(&headers, query.host.as_deref())
        .ok_or_else(|| ApiError::NotFound("no custom domain host header".into()))?;
    let page = load_published_page_by_host(&state, &host).await?;
    if page.password_hash.is_some() {
        return Err(ApiError::NotFound("status page not found".into()));
    }
    let payload = hydrate_public_status(&state, page.into()).await?;
    let mut resp = Json(payload).into_response();
    resp.headers_mut()
        .insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    resp.headers_mut().insert(
        CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=30"),
    );
    Ok(resp)
}

/// Verifies password against Argon2id hash with Postgres brute-force lockout and sets 24h signed cookie.
pub async fn unlock_status_page(
    State(state): State<AppState>,
    ClientIp(client_ip): ClientIp,
    Path(slug): Path<String>,
    Json(req): Json<UnlockStatusPageRequest>,
) -> ApiResult<Response> {
    let page = load_published_page_by_slug(&state, &slug).await?;
    let Some(pw_hash) = page.password_hash.as_deref() else {
        return Ok(Json(serde_json::json!({ "unlocked": true })).into_response());
    };

    // Resolved through TRUSTED_PROXIES, so a forged X-Forwarded-For cannot reset the counter.
    // IPv6 clients are keyed by their /64, which one host can otherwise rotate through freely.
    let client_key = match client_ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
    };
    let now = Utc::now();

    let attempt_row: Option<(i32, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT failed_count, locked_until FROM status_page_auth_attempts WHERE status_page_id = $1 AND client_key = $2",
    )
    .bind(page.id)
    .bind(&client_key)
    .fetch_optional(&state.pool)
    .await?;

    if let Some((_, Some(locked_until))) = attempt_row {
        if locked_until > now {
            let retry_after = (locked_until - now).num_seconds().max(1);
            let minutes = (retry_after + 59) / 60;
            return Ok((
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "error": format!(
                        "Too many failed attempts. Try again in {minutes} minute{}.",
                        if minutes == 1 { "" } else { "s" }
                    ),
                    "retry_after_secs": retry_after,
                })),
            )
                .into_response());
        }
    }

    if !verify_status_page_password(req.password.trim(), pw_hash) {
        let prev_count = attempt_row
            .map(|(c, locked)| {
                if locked.map(|t| t <= now).unwrap_or(false) {
                    0
                } else {
                    c
                }
            })
            .unwrap_or(0);
        let new_count = prev_count + 1;
        let locked_until = if new_count >= MAX_AUTH_ATTEMPTS {
            Some(now + ChronoDuration::minutes(AUTH_LOCKOUT_MINUTES))
        } else {
            None
        };

        let _ = sqlx::query(
            r#"
            INSERT INTO status_page_auth_attempts (status_page_id, client_key, failed_count, locked_until, updated_at)
            VALUES ($1, $2, $3, $4, NOW())
            ON CONFLICT (status_page_id, client_key) DO UPDATE SET
                failed_count = EXCLUDED.failed_count,
                locked_until = EXCLUDED.locked_until,
                updated_at = NOW()
            "#,
        )
        .bind(page.id)
        .bind(&client_key)
        .bind(new_count)
        .bind(locked_until)
        .execute(&state.pool)
        .await;

        let status = if locked_until.is_some() {
            StatusCode::TOO_MANY_REQUESTS
        } else {
            StatusCode::UNAUTHORIZED
        };
        let remaining = (MAX_AUTH_ATTEMPTS - new_count).max(0);
        let message = if locked_until.is_some() {
            format!("Too many failed attempts. Try again in {AUTH_LOCKOUT_MINUTES} minutes.")
        } else if remaining <= 2 {
            format!(
                "Incorrect password. {remaining} attempt{} left before a {AUTH_LOCKOUT_MINUTES} minute lockout.",
                if remaining == 1 { "" } else { "s" }
            )
        } else {
            "Incorrect password".to_string()
        };
        return Ok((
            status,
            Json(serde_json::json!({
                "error": message,
                "attempts_remaining": remaining,
            })),
        )
            .into_response());
    }

    // Success: clear brute-force record and set 24h signed HttpOnly cookie
    let _ = sqlx::query(
        "DELETE FROM status_page_auth_attempts WHERE status_page_id = $1 AND client_key = $2",
    )
    .bind(page.id)
    .bind(&client_key)
    .execute(&state.pool)
    .await;

    let exp = now.timestamp() + ACCESS_COOKIE_TTL_SECS;
    let token = sign_access_token(
        &state.config.status_page_access_secret,
        page.id,
        &page.slug,
        pw_hash,
        exp,
    );
    let secure_attr = if state.config.public_url.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    let cookie = format!(
        "{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}{}",
        access_cookie_name(&page.slug),
        token,
        ACCESS_COOKIE_TTL_SECS,
        secure_attr
    );

    let mut resp = Json(serde_json::json!({ "unlocked": true })).into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(SET_COOKIE, hv);
    }
    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(day: NaiveDate, total: i64, up: i64) -> DailyUptimeBar {
        DailyUptimeBar {
            day: day_start_utc(day),
            total_checks: total,
            up_checks: up,
            down_checks: total - up,
            uptime_pct: up as f64 / total as f64 * 100.0,
            avg_latency_ms: 10.0,
        }
    }

    #[test]
    fn calendar_fill_aligns_days_and_marks_gaps() {
        let first = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        let observed = vec![
            bar(first + ChronoDuration::days(1), 10, 9),
            bar(first + ChronoDuration::days(3), 4, 4),
        ];
        let filled = fill_calendar_days(observed, first, 5);
        assert_eq!(filled.len(), 5);
        let days: Vec<NaiveDate> = filled.iter().map(|b| b.day.date_naive()).collect();
        assert_eq!(days[0], first);
        assert_eq!(days[4], first + ChronoDuration::days(4));
        let totals: Vec<i64> = filled.iter().map(|b| b.total_checks).collect();
        assert_eq!(totals, vec![0, 10, 0, 4, 0]);
    }
}
