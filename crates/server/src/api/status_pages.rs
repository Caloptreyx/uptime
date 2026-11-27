use crate::AppState;
use crate::api::monitors::{DailyUptimeBar, generate_token};
use crate::auth::{AuthContext, OrgRole};
use crate::engine::sync_maintenance_windows;
use crate::error::{ApiError, ApiResult};
use crate::notify::{SubscriberNotice, notify_status_page_subscribers};
use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::SaltString;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::header::{
    ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_TYPE, COOKIE, HOST, SET_COOKIE,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

const MAX_AUTH_ATTEMPTS: i32 = 5;
const AUTH_LOCKOUT_MINUTES: i64 = 15;
const ACCESS_COOKIE_TTL_SECS: i64 = 86_400; // 24 hours

#[derive(Debug, Clone, sqlx::FromRow)]
struct StatusPageRow {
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
    pub password_hash: Option<String>,
    pub uptime_precision: i16,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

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
    pub password_protected: bool,
    pub uptime_precision: i16,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<StatusPageRow> for StatusPageDto {
    fn from(r: StatusPageRow) -> Self {
        Self {
            id: r.id,
            org_id: r.org_id,
            slug: r.slug,
            title: r.title,
            description: r.description,
            custom_domain: r.custom_domain,
            theme: r.theme,
            accent_color: r.accent_color,
            logo_url: r.logo_url,
            custom_css: r.custom_css,
            footer_text: r.footer_text,
            hide_powered_by: r.hide_powered_by,
            published: r.published,
            password_protected: r.password_hash.is_some(),
            uptime_precision: r.uptime_precision,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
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
    pub password: Option<String>,
    #[serde(default = "default_uptime_precision")]
    pub uptime_precision: i16,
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
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    pub uptime_precision: Option<i16>,
}

fn default_theme() -> String {
    "dark".into()
}
fn default_true() -> bool {
    true
}
fn default_uptime_precision() -> i16 {
    2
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
    pub subscriber_type: String,
    pub email: Option<String>,
    pub webhook_url: Option<String>,
    pub verified: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct SubscribeRequest {
    pub subscriber_type: Option<String>,
    pub email: Option<String>,
    pub webhook_url: Option<String>,
    pub webhook_secret: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UnlockStatusPageRequest {
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct HostLookupQuery {
    pub host: Option<String>,
}

fn hash_status_page_password(password: &str) -> ApiResult<String> {
    let trimmed = password.trim();
    if trimmed.len() < 4 {
        return Err(ApiError::BadRequest(
            "status page password must be at least 4 characters".into(),
        ));
    }
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(trimmed.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| ApiError::Internal(format!("password hashing failed: {e}")))
}

fn verify_status_page_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

fn access_cookie_name(slug: &str) -> String {
    format!("pg_sp_access_{slug}")
}

fn pw_hash_fingerprint(hash: &str) -> &str {
    &hash[..hash.len().min(20)]
}

fn sign_access_token(
    secret: &str,
    page_id: Uuid,
    slug: &str,
    pw_hash: &str,
    exp_unix: i64,
) -> String {
    let msg = format!("{page_id}:{slug}:{exp_unix}:{}", pw_hash_fingerprint(pw_hash));
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC can take key of any size");
    mac.update(msg.as_bytes());
    let sig = hex::encode(mac.finalize().into_bytes());
    format!("{exp_unix}.{sig}")
}

fn verify_access_cookie(
    headers: &HeaderMap,
    secret: &str,
    page_id: Uuid,
    slug: &str,
    pw_hash: &str,
) -> bool {
    let cookie_name = access_cookie_name(slug);
    let Some(raw_cookies) = headers.get(COOKIE).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    for pair in raw_cookies.split(';') {
        let mut parts = pair.trim().splitn(2, '=');
        let Some(name) = parts.next() else { continue };
        let Some(val) = parts.next() else { continue };
        if name != cookie_name {
            continue;
        }
        let mut token_parts = val.splitn(2, '.');
        let Some(exp_str) = token_parts.next() else {
            return false;
        };
        let Some(sig_hex) = token_parts.next() else {
            return false;
        };
        let Ok(exp_unix) = exp_str.parse::<i64>() else {
            return false;
        };
        if exp_unix < Utc::now().timestamp() {
            return false;
        }
        let expected = sign_access_token(secret, page_id, slug, pw_hash, exp_unix);
        let expected_sig = expected.split('.').nth(1).unwrap_or("");
        if constant_time_eq(sig_hex.as_bytes(), expected_sig.as_bytes()) {
            return true;
        }
    }
    false
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_client_key(headers: &HeaderMap) -> String {
    let raw = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .or_else(|| headers.get("x-real-ip").and_then(|v| v.to_str().ok()))
        .unwrap_or("direct")
        .trim();
    raw.chars().take(64).collect()
}

fn locked_response(page: &StatusPageRow) -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({
            "password_required": true,
            "slug": page.slug,
            "title": page.title,
            "description": page.description,
            "theme": page.theme,
            "accent_color": page.accent_color,
            "logo_url": page.logo_url,
            "footer_text": page.footer_text,
            "hide_powered_by": page.hide_powered_by,
        })),
    )
        .into_response()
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
    let password_hash = match req.password.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(pw) => Some(hash_status_page_password(pw)?),
        None => None,
    };
    let uptime_precision = req.uptime_precision.clamp(0, 4);

    let page: StatusPageDto = sqlx::query_as(
        r#"
        INSERT INTO status_pages (
            org_id, slug, title, description, custom_domain, theme,
            accent_color, logo_url, custom_css, footer_text, hide_powered_by,
            published, password_hash, uptime_precision
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        RETURNING id, org_id, slug, title, description, custom_domain, theme,
                  accent_color, logo_url, custom_css, footer_text, hide_powered_by,
                  published, (password_hash IS NOT NULL) AS password_protected,
                  uptime_precision, created_at, updated_at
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
    .bind(&password_hash)
    .bind(uptime_precision)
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
    let existing: StatusPageRow = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               accent_color, logo_url, custom_css, footer_text, hide_powered_by,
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
    let uptime_precision = req
        .uptime_precision
        .map(|v| v.clamp(0, 4))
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
            accent_color = $6,
            logo_url = $7,
            custom_css = $8,
            footer_text = $9,
            hide_powered_by = $10,
            published = $11,
            password_hash = $12,
            uptime_precision = $13,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, org_id, slug, title, description, custom_domain, theme,
                  accent_color, logo_url, custom_css, footer_text, hide_powered_by,
                  published, (password_hash IS NOT NULL) AS password_protected,
                  uptime_precision, created_at, updated_at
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
    .bind(&password_hash)
    .bind(uptime_precision)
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
    let _ = sync_maintenance_windows(&state.pool, &state.http, &state.config, &state.events_tx).await;

    if req.notify_subscribers && req.starts_at > Utc::now() {
        notify_status_page_subscribers(
            &state.pool,
            &state.http,
            &state.config.public_url,
            state.config.smtp.as_ref(),
            SubscriberNotice {
                org_id: org_id.to_string(),
                status_page_id,
                monitor_id: None,
                event_type: "maintenance.scheduled".into(),
                incident_id: None,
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
    let _ = sync_maintenance_windows(&state.pool, &state.http, &state.config, &state.events_tx).await;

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
    pub password_protected: bool,
    pub uptime_precision: i16,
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
        password_protected: page.password_protected,
        uptime_precision: page.uptime_precision,
        overall_status,
        updated_at: Utc::now(),
        components,
        active_incidents,
        recent_incidents,
        maintenances,
    })
}

async fn load_published_page_by_slug(state: &AppState, slug: &str) -> ApiResult<StatusPageRow> {
    let page: StatusPageRow = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               accent_color, logo_url, custom_css, footer_text, hide_powered_by,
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

async fn load_published_page_by_host(state: &AppState, host: &str) -> ApiResult<StatusPageRow> {
    let page: StatusPageRow = sqlx::query_as(
        r#"
        SELECT id, org_id, slug, title, description, custom_domain, theme,
               accent_color, logo_url, custom_css, footer_text, hide_powered_by,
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

fn check_page_unlocked(state: &AppState, headers: &HeaderMap, page: &StatusPageRow) -> bool {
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
) -> ApiResult<Response> {
    let host = extract_request_host(&headers, query.host.as_deref())
        .ok_or_else(|| ApiError::NotFound("no custom domain host header".into()))?;

    let page = load_published_page_by_host(&state, &host).await?;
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
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(req): Json<UnlockStatusPageRequest>,
) -> ApiResult<Response> {
    let page = load_published_page_by_slug(&state, &slug).await?;
    let Some(pw_hash) = page.password_hash.as_deref() else {
        return Ok(Json(serde_json::json!({ "unlocked": true })).into_response());
    };

    let client_key = extract_client_key(&headers);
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
            return Ok((
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "error": "Too many failed password attempts. Please try again later.",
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
        return Ok((
            status,
            Json(serde_json::json!({
                "error": if locked_until.is_some() {
                    "Too many failed attempts. Locked for 15 minutes."
                } else {
                    "Incorrect password"
                },
                "attempts_remaining": (MAX_AUTH_ATTEMPTS - new_count).max(0),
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

pub async fn subscribe_status_page(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(req): Json<SubscribeRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let page = load_published_page_by_slug(&state, &slug).await?;
    if !check_page_unlocked(&state, &headers, &page) {
        return Err(ApiError::Unauthorized("status page is password-protected".into()));
    }

    let sub_type = req
        .subscriber_type
        .as_deref()
        .map(str::to_lowercase)
        .unwrap_or_else(|| {
            if req.webhook_url.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
                "webhook".into()
            } else {
                "email".into()
            }
        });

    let token = generate_token("pgsub");

    match sub_type.as_str() {
        "webhook" => {
            let url = req
                .webhook_url
                .as_deref()
                .map(str::trim)
                .unwrap_or("");
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return Err(ApiError::BadRequest(
                    "webhook_url must start with http:// or https://".into(),
                ));
            }
            let secret = req
                .webhook_secret
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());

            sqlx::query(
                r#"
                INSERT INTO status_page_subscribers
                    (status_page_id, subscriber_type, webhook_url, webhook_secret, unsubscribe_token)
                VALUES ($1, 'webhook', $2, $3, $4)
                ON CONFLICT DO NOTHING
                "#,
            )
            .bind(page.id)
            .bind(url)
            .bind(secret)
            .bind(&token)
            .execute(&state.pool)
            .await?;

            Ok(Json(serde_json::json!({
                "subscribed": true,
                "subscriber_type": "webhook",
            })))
        }
        "email" => {
            let email = req
                .email
                .as_deref()
                .map(|s| s.trim().to_lowercase())
                .unwrap_or_default();
            if !email.contains('@') || email.len() < 5 {
                return Err(ApiError::BadRequest("valid email address is required".into()));
            }
            sqlx::query(
                r#"
                INSERT INTO status_page_subscribers
                    (status_page_id, subscriber_type, email, unsubscribe_token)
                VALUES ($1, 'email', $2, $3)
                ON CONFLICT DO NOTHING
                "#,
            )
            .bind(page.id)
            .bind(&email)
            .bind(&token)
            .execute(&state.pool)
            .await?;

            Ok(Json(serde_json::json!({
                "subscribed": true,
                "subscriber_type": "email",
            })))
        }
        _ => Err(ApiError::BadRequest(
            "subscriber_type must be 'email' or 'webhook'".into(),
        )),
    }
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
            "Your subscription has been removed and will no longer receive incident or maintenance notifications for this status page.",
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
    let page = match load_published_page_by_slug(&state, &slug).await {
        Ok(p) if p.password_hash.is_none() => p,
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };

    let (label, color) = match hydrate_public_status(&state, page.into()).await {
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
    (
        [
            (CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
            (CACHE_CONTROL, "public, max-age=30"),
        ],
        svg,
    )
        .into_response()
}

pub async fn get_status_rss(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let page = match load_published_page_by_slug(&state, &slug).await {
        Ok(p) if p.password_hash.is_none() => p,
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };
    let Ok(payload) = hydrate_public_status(&state, page.into()).await else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argon2_password_hash_and_cookie_roundtrip() {
        let hash = hash_status_page_password("s3cret-pass").unwrap();
        assert!(verify_status_page_password("s3cret-pass", &hash));
        assert!(!verify_status_page_password("wrong-pass", &hash));

        let page_id = Uuid::new_v4();
        let exp = Utc::now().timestamp() + 3600;
        let token = sign_access_token("signing-key", page_id, "demo", &hash, exp);
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("pg_sp_access_demo={token}")).unwrap(),
        );
        assert!(verify_access_cookie(
            &headers,
            "signing-key",
            page_id,
            "demo",
            &hash
        ));
        assert!(!verify_access_cookie(
            &headers,
            "other-key",
            page_id,
            "demo",
            &hash
        ));
    }
}
