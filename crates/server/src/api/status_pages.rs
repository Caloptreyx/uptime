use crate::AppState;
use crate::api::monitors::{DailyUptimeBar, generate_token};
use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::header::CONTENT_TYPE;
use axum::response::{IntoResponse, Response};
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
    #[serde(default = "default_true")]
    pub published: bool,
    #[serde(default)]
    pub monitors: Vec<StatusPageMonitorInput>,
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

#[derive(Debug, Deserialize)]
pub struct SubscribeRequest {
    pub email: String,
}

pub async fn list_status_pages(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<StatusPageDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let pages: Vec<StatusPageDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme, published, created_at, updated_at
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

    let page: StatusPageDto = sqlx::query_as(
        r#"
        INSERT INTO status_pages (org_id, slug, title, description, custom_domain, theme, published)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, org_id, slug, title, description, custom_domain, theme, published, created_at, updated_at
        "#,
    )
    .bind(&org_id)
    .bind(&slug)
    .bind(req.title.trim())
    .bind(&req.description)
    .bind(req.custom_domain.as_deref().filter(|s| !s.trim().is_empty()))
    .bind(&req.theme)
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

    let row: MaintenanceDto = sqlx::query_as(
        r#"
        INSERT INTO maintenance_windows (org_id, status_page_id, title, description, starts_at, ends_at, monitor_ids)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at
        "#,
    )
    .bind(&org_id)
    .bind(page_id)
    .bind(req.title.trim())
    .bind(&req.description)
    .bind(req.starts_at)
    .bind(req.ends_at)
    .bind(&req.monitor_ids)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(row))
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
    pub theme: String,
    pub overall_status: String,
    pub updated_at: DateTime<Utc>,
    pub components: Vec<PublicComponentDto>,
    pub active_incidents: Vec<PublicIncidentDto>,
    pub recent_incidents: Vec<PublicIncidentDto>,
    pub maintenances: Vec<MaintenanceDto>,
}

async fn load_public_status(state: &AppState, slug: &str) -> ApiResult<PublicStatusPagePayload> {
    let page: StatusPageDto = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme, published, created_at, updated_at
        FROM status_pages
        WHERE slug = $1 AND published = TRUE
        "#,
    )
    .bind(slug)
    .fetch_one(&state.pool)
    .await?;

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
        WHERE status_page_id = $1 AND ends_at >= NOW() - INTERVAL '7 days'
        ORDER BY starts_at ASC
        "#,
    )
    .bind(page.id)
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
        theme: page.theme,
        overall_status,
        updated_at: Utc::now(),
        components,
        active_incidents,
        recent_incidents,
        maintenances,
    })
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

pub async fn get_status_badge_svg(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let (label, color) = match load_public_status(&state, &slug).await {
        Ok(p) => match p.overall_status.as_str() {
            "operational" => ("all systems operational", "#10b981"),
            "degraded_performance" => ("degraded performance", "#f59e0b"),
            "under_maintenance" => ("maintenance", "#6366f1"),
            _ => ("major outage", "#ef4444"),
        },
        Err(_) => ("unknown", "#64748b"),
    };

    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="210" height="24" role="img" aria-label="status: {label}">
  <rect width="210" height="24" rx="5" fill="#0f172a"/>
  <circle cx="14" cy="12" r="4.5" fill="{color}"/>
  <text x="26" y="16" fill="#f8fafc" font-family="system-ui,-apple-system,sans-serif" font-size="11.5" font-weight="600">{label}</text>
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
