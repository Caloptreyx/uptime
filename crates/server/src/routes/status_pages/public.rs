//! Public status page payloads, preview, summary feeds and the password gate.

use super::*;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::OnceCell;

#[derive(Debug, Serialize, sqlx::FromRow)]
struct PublicMonitorRow {
    monitor_id: Uuid,
    section_id: Option<Uuid>,
    name: String,
    display_name: Option<String>,
    monitor_type: String,
    group_name: String,
    status: String,
    paused: bool,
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

/// A component's public state: a paused monitor reads `paused` whatever its last check said, so
/// pausing a broken monitor stops it from showing (and counting) as an outage.
fn public_component_status(status: String, paused: bool) -> String {
    if paused {
        "paused".to_string()
    } else {
        status
    }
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

/// Maintenance windows a page shows: its own, and organization-wide ones that cover every
/// monitor (no monitors listed) or at least one of the page's. Listed monitor ids are cut down
/// to the page's own, so the payload never names monitors the page does not show.
fn scope_maintenances(
    windows: Vec<MaintenanceDto>,
    page_id: Uuid,
    page_monitors: &HashSet<Uuid>,
) -> Vec<MaintenanceDto> {
    windows
        .into_iter()
        .filter_map(|mut w| {
            let visible = match w.status_page_id {
                Some(id) => id == page_id,
                None => {
                    w.monitor_ids.is_empty()
                        || w.monitor_ids.iter().any(|id| page_monitors.contains(id))
                }
            };
            if !visible {
                return None;
            }
            w.monitor_ids.retain(|id| page_monitors.contains(id));
            Some(w)
        })
        .collect()
}

pub(super) async fn hydrate_public_status(
    state: &AppState,
    page: StatusPageDto,
) -> ApiResult<PublicStatusPagePayload> {
    let section_rows = load_sections(&state.pool, page.id).await?;

    let rows: Vec<PublicMonitorRow> = sqlx::query_as(
        r#"
        SELECT spm.monitor_id, spm.section_id, m.name, spm.display_name, m.monitor_type, spm.group_name,
               m.status, m.paused, m.last_checked_at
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
            status: public_component_status(r.status, r.paused),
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

    for (comp, sec_id) in components.iter().zip(row_section_ids) {
        match find_section(
            &sections,
            |s| (s.id, s.name.as_str()),
            sec_id,
            &comp.group_name,
        ) {
            Some(idx) => sections[idx].components.push(comp.clone()),
            None => {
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
    }

    // Drop empty sections on the public view and compute per-section rollups
    sections.retain(|s| !s.components.is_empty());
    for sec in &mut sections {
        sec.overall_status = summarize_component_status(&sec.components);
        let vals: Vec<f64> = sec.components.iter().filter_map(|c| c.uptime_90d).collect();
        if !vals.is_empty() {
            sec.uptime_pct = Some(vals.iter().sum::<f64>() / vals.len() as f64);
        }
    }

    // Incidents of the page's monitors, plus announcements a person posted without a monitor.
    // Auto-created incidents without one (alert rules without a default monitor, or monitors
    // deleted since) concern no particular page and stay private.
    let active_incidents: Vec<PublicIncidentDto> = sqlx::query_as(&format!(
        "{PUBLIC_INCIDENT_SELECT}
        WHERE i.org_id = $1 AND i.resolved_at IS NULL
          AND (i.monitor_id = ANY($2) OR (i.monitor_id IS NULL AND NOT i.auto_created))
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
          AND (i.monitor_id = ANY($2) OR (i.monitor_id IS NULL AND NOT i.auto_created))
        ORDER BY i.started_at DESC
        LIMIT 15"
    ))
    .bind(&page.org_id)
    .bind(&monitor_ids)
    .bind(page.id)
    .fetch_all(&state.pool)
    .await?;

    let windows: Vec<MaintenanceDto> = sqlx::query_as(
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
    let page_monitors: HashSet<Uuid> = monitor_ids.iter().copied().collect();
    let maintenances = scope_maintenances(windows, page.id, &page_monitors);

    let overall_status = summarize_component_status(&components);

    Ok(PublicStatusPagePayload {
        slug: page.slug,
        title: page.title,
        description: page.description,
        // Visitors and feeds link to the custom domain only once it serves the page.
        custom_domain: page
            .custom_domain
            .filter(|_| page.custom_domain_verified_at.is_some()),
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

/// How long a hydrated public payload is reused. Every anonymous page view, badge, feed and
/// summary request would otherwise re-aggregate up to 90 days of raw check results.
const PUBLIC_CACHE_TTL: Duration = Duration::from_secs(20);

struct CachedPayload {
    created: Instant,
    cell: Arc<OnceCell<Arc<PublicStatusPagePayload>>>,
}

static PUBLIC_CACHE: LazyLock<Mutex<HashMap<Uuid, CachedPayload>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The public payload of a published page, hydrated at most once per page and TTL: concurrent
/// requests wait on the same hydration. Callers apply the password gate on the fresh page row
/// first; the cache only holds what that gate already allows.
pub(super) async fn public_status(
    state: &AppState,
    page: StatusPageRow,
) -> ApiResult<Arc<PublicStatusPagePayload>> {
    let cell = {
        let mut cache = PUBLIC_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let fresh = cache
            .get(&page.id)
            .filter(|e| now.duration_since(e.created) < PUBLIC_CACHE_TTL)
            .map(|e| e.cell.clone());
        match fresh {
            Some(cell) => cell,
            None => {
                cache.retain(|_, e| now.duration_since(e.created) < PUBLIC_CACHE_TTL);
                let cell = Arc::new(OnceCell::new());
                cache.insert(
                    page.id,
                    CachedPayload {
                        created: now,
                        cell: cell.clone(),
                    },
                );
                cell
            }
        }
    };
    let payload = cell
        .get_or_try_init(move || async move {
            hydrate_public_status(state, page.into())
                .await
                .map(Arc::new)
        })
        .await?;
    Ok(payload.clone())
}

/// Drops every cached public payload, so admin changes show on the next request.
pub(super) fn invalidate_public_status_cache() {
    PUBLIC_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
}

pub(super) async fn load_published_page_by_slug(
    state: &AppState,
    slug: &str,
) -> ApiResult<StatusPageRow> {
    let page: StatusPageRow = sqlx::query_as(&format!(
        "SELECT {STATUS_PAGE_ROW_COLUMNS} FROM status_pages WHERE slug = $1 AND published = TRUE"
    ))
    .bind(slug)
    .fetch_one(&state.pool)
    .await?;
    Ok(page)
}

pub(super) async fn load_published_page_by_host(
    state: &AppState,
    host: &str,
) -> ApiResult<StatusPageRow> {
    let page: StatusPageRow = sqlx::query_as(&format!(
        "SELECT {STATUS_PAGE_ROW_COLUMNS} FROM status_pages \
         WHERE LOWER(custom_domain) = $1 AND custom_domain_verified_at IS NOT NULL AND published = TRUE"
    ))
    .bind(host)
    .fetch_one(&state.pool)
    .await?;
    Ok(page)
}

pub(super) fn check_page_unlocked(
    state: &AppState,
    headers: &HeaderMap,
    page: &StatusPageRow,
) -> bool {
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

/// Host a public request is for. `X-Forwarded-Host` counts only when the TCP peer is one of
/// `TRUSTED_PROXIES` (the same rule as client addresses), so a client cannot pick the page a
/// shared cache stores under the real host.
pub(super) fn extract_request_host(
    state: &AppState,
    headers: &HeaderMap,
    extensions: &Extensions,
    query_host: Option<&str>,
) -> Option<String> {
    let trust_forwarded = state.config.trusted_proxies.is_trusted(peer_ip(extensions));
    host_from_headers(headers, query_host, trust_forwarded)
}

/// The `host` query parameter (the SPA sends its own location), else `X-Forwarded-Host` when
/// `trust_forwarded`, else `Host`; lowercase and without the port.
fn host_from_headers(
    headers: &HeaderMap,
    query_host: Option<&str>,
    trust_forwarded: bool,
) -> Option<String> {
    let forwarded = trust_forwarded
        .then(|| {
            headers
                .get("x-forwarded-host")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split(',').next())
                .filter(|s| !s.trim().is_empty())
        })
        .flatten();
    let raw = query_host
        .filter(|s| !s.trim().is_empty())
        .or(forwarded)
        .or_else(|| headers.get(HOST).and_then(|v| v.to_str().ok()))?;

    let cleaned = raw
        .trim()
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Custom-domain lookup used by the SPA on every load: 200 with the payload, 401 when the
/// page is password protected, and 204 (empty) when the Host is not a published page's
/// custom domain, so the dashboard never logs a failed request for the normal case.
pub async fn get_public_status_by_host(
    State(state): State<AppState>,
    headers: HeaderMap,
    extensions: Extensions,
    Query(query): Query<HostLookupQuery>,
) -> ApiResult<Response> {
    let Some(host) = extract_request_host(&state, &headers, &extensions, query.host.as_deref())
    else {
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
    let payload = public_status(&state, page).await?;
    Ok(Json(&*payload).into_response())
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
    let payload = public_status(&state, page).await?;
    Ok(Json(&*payload).into_response())
}

/// `GET /api/v1/status-pages/preview/{slug}`: the public payload of a page in an organization the
/// caller belongs to, published or not, plus `preview: true` and `published`. It skips the
/// password gate (members manage the page anyway) and the cache (editors expect their changes).
/// Non-members get the same 404 as a missing slug, so unpublished slugs do not leak.
pub async fn preview_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(slug): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let page: StatusPageRow = sqlx::query_as(&format!(
        "SELECT {STATUS_PAGE_ROW_COLUMNS} FROM status_pages WHERE slug = $1"
    ))
    .bind(&slug)
    .fetch_one(&state.pool)
    .await?;
    if auth
        .require_org_role(&page.org_id, OrgRole::Member)
        .is_err()
    {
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

/// The summary feed response: CORS for any origin and a 30 s shared cache.
fn summary_response(payload: &PublicStatusPagePayload) -> Response {
    let mut resp = Json(payload).into_response();
    resp.headers_mut()
        .insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    resp.headers_mut().insert(
        CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=30"),
    );
    resp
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
    let payload = public_status(&state, page).await?;
    Ok(summary_response(&payload))
}

/// Custom-domain machine-readable summary feed (`GET /summary.json`) with CORS & 30s cache.
pub async fn get_public_status_summary_by_host(
    State(state): State<AppState>,
    headers: HeaderMap,
    extensions: Extensions,
    Query(query): Query<HostLookupQuery>,
) -> ApiResult<Response> {
    let host = extract_request_host(&state, &headers, &extensions, query.host.as_deref())
        .ok_or_else(|| ApiError::NotFound("no custom domain host header".into()))?;
    let page = load_published_page_by_host(&state, &host).await?;
    if page.password_hash.is_some() {
        return Err(ApiError::NotFound("status page not found".into()));
    }
    let payload = public_status(&state, page).await?;
    Ok(summary_response(&payload))
}

/// Counter key shared by every client of a page, for the page-wide attempt cap. Client keys
/// are IP addresses or prefixes, so they never collide with it.
const PAGE_ATTEMPTS_KEY: &str = "*";

/// Counts one unlock attempt atomically, before the password is checked, so concurrent guesses
/// each take a slot. `updated_at` marks the start of the counting window and only moves when
/// the counter starts over (window older than the lockout period, or a lockout that has
/// passed), so steady traffic cannot keep an old count alive. The attempt after `max` sets the
/// lockout. Returns the counter row.
async fn count_unlock_attempt(
    state: &AppState,
    page_id: Uuid,
    key: &str,
    max: i32,
) -> ApiResult<(i32, Option<DateTime<Utc>>)> {
    let row: (i32, Option<DateTime<Utc>>) = sqlx::query_as(
        r#"
        INSERT INTO status_page_auth_attempts AS a (status_page_id, client_key, failed_count, locked_until, updated_at)
        VALUES ($1, $2, 1, NULL, NOW())
        ON CONFLICT (status_page_id, client_key) DO UPDATE SET
            failed_count = CASE
                WHEN a.locked_until > NOW() THEN a.failed_count
                WHEN a.locked_until IS NOT NULL OR a.updated_at <= NOW() - make_interval(mins => $3) THEN 1
                ELSE a.failed_count + 1
            END,
            locked_until = CASE
                WHEN a.locked_until > NOW() THEN a.locked_until
                WHEN a.locked_until IS NULL AND a.updated_at > NOW() - make_interval(mins => $3)
                     AND a.failed_count + 1 > $4
                    THEN NOW() + make_interval(mins => $3)
                ELSE NULL
            END,
            updated_at = CASE
                WHEN a.locked_until > NOW() THEN a.updated_at
                WHEN a.locked_until IS NOT NULL OR a.updated_at <= NOW() - make_interval(mins => $3) THEN NOW()
                ELSE a.updated_at
            END
        RETURNING failed_count, locked_until
        "#,
    )
    .bind(page_id)
    .bind(key)
    .bind(AUTH_LOCKOUT_MINUTES)
    .bind(max)
    .fetch_one(&state.pool)
    .await?;
    Ok(row)
}

/// Deletes unlock attempt counters that neither count toward nor hold a lockout any more.
/// Called periodically by the maintenance watcher.
pub async fn prune_auth_attempts(pool: &sqlx::PgPool) -> Result<u64, sqlx::Error> {
    let result = sqlx::query(
        r#"
        DELETE FROM status_page_auth_attempts
        WHERE updated_at <= NOW() - make_interval(mins => $1)
          AND (locked_until IS NULL OR locked_until <= NOW())
        "#,
    )
    .bind(AUTH_LOCKOUT_MINUTES)
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

#[derive(Debug, PartialEq, Eq)]
enum AttemptDecision {
    /// Locked out: the password is not checked.
    Locked { retry_after_secs: i64 },
    /// Check the password; `remaining` failures are left after this attempt if it fails.
    Allowed { remaining: i32 },
}

/// What to do with an attempt, from the counter row [`count_unlock_attempt`] returned.
fn attempt_decision(
    failed_count: i32,
    locked_until: Option<DateTime<Utc>>,
    max: i32,
    now: DateTime<Utc>,
) -> AttemptDecision {
    match locked_until {
        Some(until) if until > now => AttemptDecision::Locked {
            retry_after_secs: (until - now).num_seconds().max(1),
        },
        _ => AttemptDecision::Allowed {
            remaining: (max - failed_count).max(0),
        },
    }
}

fn locked_out_response(retry_after_secs: i64) -> Response {
    let minutes = (retry_after_secs + 59) / 60;
    (
        StatusCode::TOO_MANY_REQUESTS,
        Json(serde_json::json!({
            "error": format!(
                "Too many failed attempts. Try again in {minutes} minute{}.",
                if minutes == 1 { "" } else { "s" }
            ),
            "retry_after_secs": retry_after_secs,
        })),
    )
        .into_response()
}

/// Status and message for a wrong password with `remaining` attempts left before the lockout.
fn wrong_password_reply(remaining: i32) -> (StatusCode, String) {
    if remaining == 0 {
        (
            StatusCode::TOO_MANY_REQUESTS,
            format!("Too many failed attempts. Try again in {AUTH_LOCKOUT_MINUTES} minutes."),
        )
    } else if remaining <= 2 {
        (
            StatusCode::UNAUTHORIZED,
            format!(
                "Incorrect password. {remaining} attempt{} left before a {AUTH_LOCKOUT_MINUTES} minute lockout.",
                if remaining == 1 { "" } else { "s" }
            ),
        )
    } else {
        (StatusCode::UNAUTHORIZED, "Incorrect password".to_string())
    }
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

    // Take the Argon2 permit first: a busy server answers 429 without using up an attempt.
    let permit = argon2_permit(false).await?;
    let now = Utc::now();
    let (count, locked_until) =
        count_unlock_attempt(&state, page.id, &client_key, MAX_AUTH_ATTEMPTS).await?;
    let remaining = match attempt_decision(count, locked_until, MAX_AUTH_ATTEMPTS, now) {
        AttemptDecision::Locked { retry_after_secs } => {
            return Ok(locked_out_response(retry_after_secs));
        }
        AttemptDecision::Allowed { remaining } => remaining,
    };
    let (page_count, page_locked_until) =
        count_unlock_attempt(&state, page.id, PAGE_ATTEMPTS_KEY, MAX_PAGE_AUTH_ATTEMPTS).await?;
    if let AttemptDecision::Locked { retry_after_secs } =
        attempt_decision(page_count, page_locked_until, MAX_PAGE_AUTH_ATTEMPTS, now)
    {
        return Ok(locked_out_response(retry_after_secs));
    }

    let password = req.password.trim().to_string();
    let hash = pw_hash.to_string();
    if !run_argon2(permit, move || argon2_verify(&password, &hash)).await? {
        let (status, message) = wrong_password_reply(remaining);
        return Ok((
            status,
            Json(serde_json::json!({
                "error": message,
                "attempts_remaining": remaining,
            })),
        )
            .into_response());
    }

    // Success: clear this client's counter and take the attempt back off the page-wide one.
    sqlx::query(
        "DELETE FROM status_page_auth_attempts WHERE status_page_id = $1 AND client_key = $2",
    )
    .bind(page.id)
    .bind(&client_key)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        r#"
        UPDATE status_page_auth_attempts SET failed_count = GREATEST(failed_count - 1, 0)
        WHERE status_page_id = $1 AND client_key = $2 AND locked_until IS NULL
        "#,
    )
    .bind(page.id)
    .bind(PAGE_ATTEMPTS_KEY)
    .execute(&state.pool)
    .await?;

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

    #[test]
    fn paused_components_never_read_as_an_outage() {
        assert_eq!(public_component_status("down".into(), true), "paused");
        assert_eq!(public_component_status("down".into(), false), "down");
        let component = |status: &str| PublicComponentDto {
            monitor_id: Uuid::nil(),
            name: "Arena".into(),
            monitor_type: "source_a2s".into(),
            group_name: "Game servers".into(),
            status: status.into(),
            uptime_90d: None,
            daily_bars: Vec::new(),
        };
        let paused = component(&public_component_status("down".into(), true));
        let up = component("up");
        assert_eq!(summarize_component_status(&[paused, up]), "operational");
    }

    #[test]
    fn lockout_decision() {
        let now = Utc::now();
        // Attempts within the budget are checked, counting down what is left after a failure.
        assert_eq!(
            attempt_decision(1, None, 5, now),
            AttemptDecision::Allowed { remaining: 4 }
        );
        assert_eq!(
            attempt_decision(5, None, 5, now),
            AttemptDecision::Allowed { remaining: 0 }
        );
        // A lockout in force rejects without checking, with the time left (at least 1 s).
        assert_eq!(
            attempt_decision(6, Some(now + ChronoDuration::seconds(90)), 5, now),
            AttemptDecision::Locked {
                retry_after_secs: 90
            }
        );
        assert_eq!(
            attempt_decision(6, Some(now + ChronoDuration::milliseconds(200)), 5, now),
            AttemptDecision::Locked {
                retry_after_secs: 1
            }
        );
        // An expired lockout no longer blocks.
        assert_eq!(
            attempt_decision(1, Some(now - ChronoDuration::seconds(1)), 5, now),
            AttemptDecision::Allowed { remaining: 4 }
        );

        assert_eq!(wrong_password_reply(0).0, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(wrong_password_reply(1).0, StatusCode::UNAUTHORIZED);
        assert!(wrong_password_reply(1).1.contains("1 attempt left"));
        assert_eq!(wrong_password_reply(4).1, "Incorrect password");
    }

    #[test]
    fn forwarded_host_needs_a_trusted_peer() {
        let mut headers = HeaderMap::new();
        headers.insert(HOST, HeaderValue::from_static("Status.Acme.test:8443"));
        headers.insert(
            "x-forwarded-host",
            HeaderValue::from_static("victim.example.com, proxy"),
        );

        assert_eq!(
            host_from_headers(&headers, None, false).as_deref(),
            Some("status.acme.test")
        );
        assert_eq!(
            host_from_headers(&headers, None, true).as_deref(),
            Some("victim.example.com")
        );
        // The SPA's explicit host parameter wins either way.
        assert_eq!(
            host_from_headers(&headers, Some("other.example.org"), false).as_deref(),
            Some("other.example.org")
        );

        let (proxies, _) = crate::client_ip::TrustedProxies::parse("10.0.0.0/8");
        assert!(proxies.is_trusted("10.1.2.3".parse().unwrap()));
        assert!(!proxies.is_trusted("203.0.113.9".parse().unwrap()));
    }

    fn window(page: Option<Uuid>, monitors: Vec<Uuid>) -> MaintenanceDto {
        let now = Utc::now();
        MaintenanceDto {
            id: Uuid::new_v4(),
            status_page_id: page,
            title: "Upgrade".into(),
            description: None,
            starts_at: now,
            ends_at: now + ChronoDuration::hours(1),
            monitor_ids: monitors,
            created_at: now,
        }
    }

    #[test]
    fn maintenance_scoped_to_page() {
        let page = Uuid::new_v4();
        let other_page = Uuid::new_v4();
        let (mine, foreign) = (Uuid::new_v4(), Uuid::new_v4());
        let page_monitors: HashSet<Uuid> = [mine].into_iter().collect();

        let scoped = scope_maintenances(
            vec![
                window(None, vec![foreign]), // org-wide, other monitors only: hidden
                window(None, vec![mine, foreign]), // org-wide, touches this page: shown, trimmed
                window(None, vec![]),        // org-wide, every monitor: shown
                window(Some(page), vec![foreign]), // this page's own: shown, trimmed
                window(Some(other_page), vec![mine]), // another page's: hidden
            ],
            page,
            &page_monitors,
        );
        let ids: Vec<Vec<Uuid>> = scoped.iter().map(|w| w.monitor_ids.clone()).collect();
        assert_eq!(ids, vec![vec![mine], vec![], vec![]]);
        assert_eq!(scoped[2].status_page_id, Some(page));
        assert!(scoped.iter().all(|w| !w.monitor_ids.contains(&foreign)));
    }
}
