use crate::AppState;
use crate::api::monitors::{DailyUptimeBar, generate_token};
use crate::auth::{AuthContext, OrgRole};
use crate::engine::sync_maintenance_windows;
use crate::error::{ApiError, ApiResult};
use crate::notify::{SubscriberNotice, notify_status_page_subscribers};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::http::header::{CONTENT_TYPE, HOST};
use axum::response::{Html, IntoResponse, Response};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StatusPageDto {
    pub id: Uuid,
    pub org_id: String,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub custom_domain: Option<String>,
    pub theme: String,
    pub accent_color: Option<String>,
    pub logo_url: Option<String>,
    pub custom_css: Option<String>,
    pub footer_text: Option<String>,
    pub hide_powered_by: bool,
    pub published: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateStatusPageRequest {
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub custom_domain: Option<String>,
    #[serde(default = "default_theme")]
    pub theme: String,
    pub accent_color: Option<String>,
    pub logo_url: Option<String>,
    pub custom_css: Option<String>,
    pub footer_text: Option<String>,
    #[serde(default)]
    pub hide_powered_by: bool,
    #[serde(default = "default_true")]
    pub published: bool,
    #[serde(default)]
    pub monitors: Vec<StatusPageMonitorInput>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateStatusPageRequest {
    pub title: Option<String>,
    pub description: Option<String>,
    pub custom_domain: Option<String>,
    pub theme: Option<String>,
    pub accent_color: Option<String>,
    pub logo_url: Option<String>,
    pub custom_css: Option<String>,
    pub footer_text: Option<String>,
    pub hide_powered_by: Option<bool>,
    pub published: Option<bool>,
}

fn default_theme() -> String {
    "dark".into()
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct StatusPageMonitorInput {
    pub monitor_id: Uuid,
    #[serde(default = "default_group")]
    pub group_name: String,
    pub display_name: Option<String>,
    #[serde(default)]
    pub sort_order: i32,
}

fn default_group() -> String {
    "Services".into()
}

#[derive(Debug, Deserialize)]
pub struct UpdateStatusPageMonitorsRequest {
    pub monitors: Vec<StatusPageMonitorInput>,
}

#[derive(Debug, Deserialize)]
pub struct CreateMaintenanceRequest {
    pub title: String,
    pub description: Option<String>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    #[serde(default)]
    pub monitor_ids: Vec<Uuid>,
    pub status_page_id: Option<Uuid>,
    #[serde(default)]
    pub notify_subscribers: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct MaintenanceDto {
    pub id: Uuid,
    pub status_page_id: Option<Uuid>,
    pub title: String,
    pub description: Option<String>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub monitor_ids: Vec<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SubscriberDto {
    pub id: Uuid,
    pub email: String,
    pub verified: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct SubscribeRequest {
    pub email: String,
}

#[derive(Debug, Deserialize)]
pub struct HostLookupQuery {
    pub host: Option<String>,
}

fn normalize_domain(raw: Option<&str>) -> ApiResult<Option<String>> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let cleaned = val
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_lowercase();
    if cleaned.is_empty()
        || cleaned.contains('/')
        || cleaned.contains(' ')
        || !cleaned.contains('.')
        || !cleaned
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err(ApiError::BadRequest(
            "custom_domain must be a valid hostname like status.example.com".into(),
        ));
    }
    Ok(Some(cleaned))
}

fn validate_accent_color(raw: Option<&str>) -> ApiResult<Option<String>> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let valid_hex = val.starts_with('#')
        && (val.len() == 4 || val.len() == 7)
        && val[1..].chars().all(|c| c.is_ascii_hexdigit());
    if !valid_hex {
        return Err(ApiError::BadRequest(
            "accent_color must be a hex color like #c6f19d".into(),
        ));
    }
    Ok(Some(val.to_lowercase()))
}

pub async fn list_status_pages(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<StatusPageDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let pages: Vec<StatusPageDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               accent_color, logo_url, custom_css, footer_text, hide_powered_by,
               published, created_at, updated_at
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

    let slug = req.slug.trim().to_lowercase();
    if slug.is_empty() || !slug.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(ApiError::BadRequest(
            "slug must contain only lowercase letters, numbers, and hyphens".into(),
        ));
    }
    let custom_domain = normalize_domain(req.custom_domain.as_deref())?;
    let accent_color = validate_accent_color(req.accent_color.as_deref())?;
    let theme = if req.theme.eq_ignore_ascii_case("light") {
        "light"
    } else {
        "dark"
    };

    let page: StatusPageDto = sqlx::query_as(
        r#"
        INSERT INTO status_pages (
            org_id, slug, title, description, custom_domain, theme,
            accent_color, logo_url, custom_css, footer_text, hide_powered_by, published
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING id, org_id, slug, title, description, custom_domain, theme,
                  accent_color, logo_url, custom_css, footer_text, hide_powered_by,
                  published, created_at, updated_at
        "#,
    )
    .bind(&org_id)
    .bind(&slug)
    .bind(req.title.trim())
    .bind(&req.description)
    .bind(&custom_domain)
    .bind(theme)
    .bind(&accent_color)
    .bind(req.logo_url.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.custom_css.as_deref().filter(|s| !s.trim().is_empty()))
    .bind(req.footer_text.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.hide_powered_by)
    .bind(req.published)
    .fetch_one(&state.pool)
    .await?;

    for item in req.monitors {
        let _ = sqlx::query(
            r#"
            INSERT INTO status_page_monitors (status_page_id, monitor_id, group_name, display_name, sort_order)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (status_page_id, monitor_id) DO UPDATE SET
                group_name = EXCLUDED.group_name,
                display_name = EXCLUDED.display_name,
                sort_order = EXCLUDED.sort_order
            "#,
        )
        .bind(page.id)
        .bind(item.monitor_id)
        .bind(&item.group_name)
        .bind(&item.display_name)
        .bind(item.sort_order)
        .execute(&state.pool)
        .await;
    }

    Ok(Json(page))
}

pub async fn update_status_page(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateStatusPageRequest>,
) -> ApiResult<Json<StatusPageDto>> {
    let existing: StatusPageDto = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               accent_color, logo_url, custom_css, footer_text, hide_powered_by,
               published, created_at, updated_at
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
    let custom_domain = match req.custom_domain {
        Some(ref raw) => normalize_domain(Some(raw))?,
        None => existing.custom_domain,
    };
    let theme = match req.theme.as_deref() {
        Some(t) if t.eq_ignore_ascii_case("light") => "light".to_string(),
        Some(_) => "dark".to_string(),
        None => existing.theme,
    };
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

    let updated: StatusPageDto = sqlx::query_as(
        r#"
        UPDATE status_pages
        SET title = $2,
            description = $3,
            custom_domain = $4,
            theme = $5,
            accent_color = $6,
            logo_url = $7,
            custom_css = $8,
            footer_text = $9,
            hide_powered_by = $10,
            published = $11,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, org_id, slug, title, description, custom_domain, theme,
                  accent_color, logo_url, custom_css, footer_text, hide_powered_by,
                  published, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(&title)
    .bind(&description)
    .bind(&custom_domain)
    .bind(&theme)
    .bind(&accent_color)
    .bind(&logo_url)
    .bind(&custom_css)
    .bind(&footer_text)
    .bind(hide_powered_by)
    .bind(published)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(updated))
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

    sqlx::query("DELETE FROM status_page_monitors WHERE status_page_id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    for item in req.monitors {
        sqlx::query(
            r#"
            INSERT INTO status_page_monitors (status_page_id, monitor_id, group_name, display_name, sort_order)
            VALUES ($1, $2, $3, $4, $5)
            "#,
        )
        .bind(id)
        .bind(item.monitor_id)
        .bind(&item.group_name)
        .bind(&item.display_name)
        .bind(item.sort_order)
        .execute(&state.pool)
        .await?;
    }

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
        SELECT id, email, verified, created_at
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

pub async fn list_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<MaintenanceDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let rows: Vec<MaintenanceDto> = sqlx::query_as(
        r#"
        SELECT id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at
        FROM maintenance_windows
        WHERE org_id = $1
        ORDER BY starts_at DESC
        LIMIT 100
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn create_org_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateMaintenanceRequest>,
) -> ApiResult<Json<MaintenanceDto>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;
    insert_maintenance(&state, &org_id, req.status_page_id, req).await
}

pub async fn create_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(page_id): Path<Uuid>,
    Json(req): Json<CreateMaintenanceRequest>,
) -> ApiResult<Json<MaintenanceDto>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(page_id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;
    insert_maintenance(&state, &org_id, Some(page_id), req).await
}

async fn insert_maintenance(
    state: &AppState,
    org_id: &str,
    status_page_id: Option<Uuid>,
    req: CreateMaintenanceRequest,
) -> ApiResult<Json<MaintenanceDto>> {
    if req.title.trim().is_empty() {
        return Err(ApiError::BadRequest("maintenance title is required".into()));
    }
    if req.ends_at <= req.starts_at {
        return Err(ApiError::BadRequest(
            "ends_at must be later than starts_at".into(),
        ));
    }

    let row: MaintenanceDto = sqlx::query_as(
        r#"
        INSERT INTO maintenance_windows (org_id, status_page_id, title, description, starts_at, ends_at, monitor_ids)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at
        "#,
    )
    .bind(org_id)
    .bind(status_page_id)
    .bind(req.title.trim())
    .bind(&req.description)
    .bind(req.starts_at)
    .bind(req.ends_at)
    .bind(&req.monitor_ids)
    .fetch_one(&state.pool)
    .await?;

    // Immediately sync if window is already active
    let _ = sync_maintenance_windows(&state.pool, &state.config, &state.events_tx).await;

    if req.notify_subscribers && req.starts_at > Utc::now() {
        notify_status_page_subscribers(
            &state.pool,
            &state.config.public_url,
            state.config.smtp.as_ref(),
            SubscriberNotice {
                org_id: org_id.to_string(),
                status_page_id,
                monitor_id: None,
                subject: format!("Scheduled maintenance: {}", row.title),
                body: format!(
                    "Maintenance \"{}\" has been scheduled.\n\nWindow: {} to {}\n\n{}",
                    row.title,
                    row.starts_at.to_rfc3339(),
                    row.ends_at.to_rfc3339(),
                    row.description.as_deref().unwrap_or("No additional notes.")
                ),
            },
        )
        .await;
    }

    Ok(Json(row))
}

pub async fn delete_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM maintenance_windows WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    sqlx::query("DELETE FROM maintenance_windows WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    // Immediately restore any monitors that were in maintenance solely for this window
    let _ = sync_maintenance_windows(&state.pool, &state.config, &state.events_tx).await;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct PublicMonitorRow {
    monitor_id: Uuid,
    name: String,
    display_name: Option<String>,
    monitor_type: String,
    group_name: String,
    status: String,
    last_checked_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct PublicComponentDto {
    pub monitor_id: Uuid,
    pub name: String,
    pub monitor_type: String,
    pub group_name: String,
    pub status: String,
    pub uptime_90d: Option<f64>,
    pub daily_bars: Vec<DailyUptimeBar>,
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
    pub accent_color: Option<String>,
    pub logo_url: Option<String>,
    pub custom_css: Option<String>,
    pub footer_text: Option<String>,
    pub hide_powered_by: bool,
    pub overall_status: String,
    pub updated_at: DateTime<Utc>,
    pub components: Vec<PublicComponentDto>,
    pub active_incidents: Vec<PublicIncidentDto>,
    pub recent_incidents: Vec<PublicIncidentDto>,
    pub maintenances: Vec<MaintenanceDto>,
}

async fn hydrate_public_status(
    state: &AppState,
    page: StatusPageDto,
) -> ApiResult<PublicStatusPagePayload> {
    let rows: Vec<PublicMonitorRow> = sqlx::query_as(
        r#"
        SELECT spm.monitor_id, m.name, spm.display_name, m.monitor_type, spm.group_name,
               m.status, m.last_checked_at
        FROM status_page_monitors spm
        JOIN monitors m ON m.id = spm.monitor_id
        WHERE spm.status_page_id = $1
        ORDER BY spm.group_name ASC, spm.sort_order ASC, m.name ASC
        "#,
    )
    .bind(page.id)
    .fetch_all(&state.pool)
    .await?;

    let monitor_ids: Vec<Uuid> = rows.iter().map(|r| r.monitor_id).collect();
    let mut components = Vec::with_capacity(rows.len());

    for r in rows {
        let daily_bars: Vec<DailyUptimeBar> = sqlx::query_as(
            r#"
            SELECT
                time_bucket('1 day', checked_at) AS day,
                COUNT(*)::bigint AS total_checks,
                COUNT(*) FILTER (WHERE status IN (1, 2))::bigint AS up_checks,
                COUNT(*) FILTER (WHERE status = 0)::bigint AS down_checks,
                (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0 AS uptime_pct,
                COALESCE(AVG(latency_ms)::double precision, 0) AS avg_latency_ms
            FROM check_results
            WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '90 days'
            GROUP BY day
            ORDER BY day ASC
            "#,
        )
        .bind(r.monitor_id)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();

        let uptime_90d = if daily_bars.is_empty() {
            None
        } else {
            let total: i64 = daily_bars.iter().map(|b| b.total_checks).sum();
            let up: i64 = daily_bars.iter().map(|b| b.up_checks).sum();
            if total > 0 {
                Some((up as f64 / total as f64) * 100.0)
            } else {
                None
            }
        };

        components.push(PublicComponentDto {
            monitor_id: r.monitor_id,
            name: r.display_name.unwrap_or(r.name),
            monitor_type: r.monitor_type,
            group_name: r.group_name,
            status: r.status,
            uptime_90d,
            daily_bars,
        });
    }

    let active_incidents: Vec<PublicIncidentDto> = sqlx::query_as(
        r#"
        SELECT id, title, status, severity, cause, started_at, resolved_at
        FROM incidents
        WHERE org_id = $1 AND resolved_at IS NULL
          AND (monitor_id IS NULL OR monitor_id = ANY($2))
        ORDER BY started_at DESC
        "#,
    )
    .bind(&page.org_id)
    .bind(&monitor_ids)
    .fetch_all(&state.pool)
    .await?;

    let recent_incidents: Vec<PublicIncidentDto> = sqlx::query_as(
        r#"
        SELECT id, title, status, severity, cause, started_at, resolved_at
        FROM incidents
        WHERE org_id = $1 AND resolved_at IS NOT NULL
          AND started_at >= NOW() - INTERVAL '30 days'
          AND (monitor_id IS NULL OR monitor_id = ANY($2))
        ORDER BY started_at DESC
        LIMIT 15
        "#,
    )
    .bind(&page.org_id)
    .bind(&monitor_ids)
    .fetch_all(&state.pool)
    .await?;

    let maintenances: Vec<MaintenanceDto> = sqlx::query_as(
        r#"
        SELECT id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at
        FROM maintenance_windows
        WHERE (status_page_id = $1 OR (status_page_id IS NULL AND org_id = $2))
          AND ends_at >= NOW() - INTERVAL '7 days'
        ORDER BY starts_at ASC
        "#,
    )
    .bind(page.id)
    .bind(&page.org_id)
    .fetch_all(&state.pool)
    .await?;

    let overall_status = if components.iter().any(|c| c.status == "down") {
        "major_outage"
    } else if components.iter().any(|c| c.status == "degraded") {
        "degraded_performance"
    } else if components.iter().any(|c| c.status == "maintenance") {
        "under_maintenance"
    } else {
        "operational"
    }
    .to_string();

    Ok(PublicStatusPagePayload {
        slug: page.slug,
        title: page.title,
        description: page.description,
        custom_domain: page.custom_domain,
        theme: page.theme,
        accent_color: page.accent_color,
        logo_url: page.logo_url,
        custom_css: page.custom_css,
        footer_text: page.footer_text,
        hide_powered_by: page.hide_powered_by,
        overall_status,
        updated_at: Utc::now(),
        components,
        active_incidents,
        recent_incidents,
        maintenances,
    })
}

async fn load_public_status(state: &AppState, slug: &str) -> ApiResult<PublicStatusPagePayload> {
    let page: StatusPageDto = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               accent_color, logo_url, custom_css, footer_text, hide_powered_by,
               published, created_at, updated_at
        FROM status_pages
        WHERE slug = $1 AND published = TRUE
        "#,
    )
    .bind(slug)
    .fetch_one(&state.pool)
    .await?;

    hydrate_public_status(state, page).await
}

fn extract_request_host(headers: &HeaderMap, query_host: Option<&str>) -> Option<String> {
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

pub async fn get_public_status_by_host(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HostLookupQuery>,
) -> ApiResult<Json<PublicStatusPagePayload>> {
    let host = extract_request_host(&headers, query.host.as_deref())
        .ok_or_else(|| ApiError::NotFound("no custom domain host header".into()))?;

    let page: StatusPageDto = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               accent_color, logo_url, custom_css, footer_text, hide_powered_by,
               published, created_at, updated_at
        FROM status_pages
        WHERE LOWER(custom_domain) = $1 AND published = TRUE
        "#,
    )
    .bind(&host)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(hydrate_public_status(&state, page).await?))
}

pub async fn get_public_status(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> ApiResult<Json<PublicStatusPagePayload>> {
    Ok(Json(load_public_status(&state, &slug).await?))
}

pub async fn subscribe_status_page(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Json(req): Json<SubscribeRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let email = req.email.trim().to_lowercase();
    if !email.contains('@') || email.len() < 5 {
        return Err(ApiError::BadRequest("valid email address is required".into()));
    }
    let page_id: Uuid =
        sqlx::query_scalar("SELECT id FROM status_pages WHERE slug = $1 AND published = TRUE")
            .bind(&slug)
            .fetch_one(&state.pool)
            .await?;

    let token = generate_token("pgsub");
    sqlx::query(
        r#"
        INSERT INTO status_page_subscribers (status_page_id, email, unsubscribe_token)
        VALUES ($1, $2, $3)
        ON CONFLICT (status_page_id, email) DO NOTHING
        "#,
    )
    .bind(page_id)
    .bind(&email)
    .bind(&token)
    .execute(&state.pool)
    .await?;

    Ok(Json(serde_json::json!({ "subscribed": true })))
}

pub async fn unsubscribe_status_page(
    State(state): State<AppState>,
    Path((slug, token)): Path<(String, String)>,
) -> Html<String> {
    let deleted = sqlx::query(
        r#"
        DELETE FROM status_page_subscribers s
        USING status_pages sp
        WHERE s.status_page_id = sp.id
          AND sp.slug = $1
          AND s.unsubscribe_token = $2
        "#,
    )
    .bind(&slug)
    .bind(&token)
    .execute(&state.pool)
    .await
    .map(|r| r.rows_affected() > 0)
    .unwrap_or(false);

    let (heading, body) = if deleted {
        (
            "Unsubscribed from status updates",
            "Your email address has been removed and will no longer receive incident or maintenance notifications for this status page.",
        )
    } else {
        (
            "Subscription not found",
            "This unsubscribe link has already been used or is no longer valid.",
        )
    };

    Html(format!(
        r##"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{heading}</title>
  <style>
    body {{ margin:0; font-family:system-ui,-apple-system,sans-serif; background:#0f1f10; color:#ffffff; display:grid; place-items:center; min-height:100vh; padding:24px; }}
    main {{ max-width:440px; background:#162a17; border:1px solid rgba(255,255,255,0.16); border-radius:8px; padding:28px; }}
    h1 {{ margin:0 0 12px; font-size:22px; font-weight:500; }}
    p {{ margin:0 0 20px; color:#9aa39a; font-size:15px; line-height:1.5; }}
    a {{ display:inline-block; background:#c6f19d; color:#0f1f10; text-decoration:none; padding:10px 16px; border-radius:6px; font-weight:500; font-size:14px; }}
  </style>
</head>
<body>
  <main>
    <h1>{heading}</h1>
    <p>{body}</p>
    <a href="/status/{slug}">Return to status page</a>
  </main>
</body>
</html>"##,
        slug = xml_escape(&slug)
    ))
}

pub async fn get_status_badge_svg(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let (label, color) = match load_public_status(&state, &slug).await {
        Ok(p) => match p.overall_status.as_str() {
            "operational" => ("all systems operational", "#c6f19d"),
            "degraded_performance" => ("degraded performance", "#f3c969"),
            "under_maintenance" => ("maintenance", "#7ec8e3"),
            _ => ("major outage", "#f2726f"),
        },
        Err(_) => ("unknown", "#9aa39a"),
    };

    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="210" height="24" role="img" aria-label="status: {label}">
  <rect width="210" height="24" rx="4" fill="#0f1f10" stroke="rgba(255,255,255,0.18)"/>
  <circle cx="14" cy="12" r="4" fill="{color}"/>
  <text x="26" y="16" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="11.5" font-weight="500">{label}</text>
</svg>"##
    );
    ([(CONTENT_TYPE, "image/svg+xml; charset=utf-8")], svg).into_response()
}

pub async fn get_status_rss(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let Ok(payload) = load_public_status(&state, &slug).await else {
        return (axum::http::StatusCode::NOT_FOUND, "not found").into_response();
    };

    let mut items = String::new();
    for inc in payload
        .active_incidents
        .iter()
        .chain(payload.recent_incidents.iter())
    {
        items.push_str(&format!(
            "<item><title>{}</title><description>{}</description><pubDate>{}</pubDate><guid>{}</guid></item>",
            xml_escape(&inc.title),
            xml_escape(inc.cause.as_deref().unwrap_or(&inc.status)),
            inc.started_at.to_rfc2822(),
            inc.id
        ));
    }

    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>{} Status</title><link>{}/status/{}</link><description>{}</description>{}</channel></rss>"#,
        xml_escape(&payload.title),
        xml_escape(&state.config.public_url),
        xml_escape(&payload.slug),
        xml_escape(payload.description.as_deref().unwrap_or("Service status feed")),
        items
    );
    ([(CONTENT_TYPE, "application/rss+xml; charset=utf-8")], xml).into_response()
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
