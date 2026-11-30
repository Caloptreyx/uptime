use crate::AppState;
use crate::api::monitors::{DailyUptimeBar, generate_token};
use crate::auth::{AuthContext, OrgRole};
use crate::client_ip::ClientIp;
use crate::engine::sync_maintenance_windows;
use crate::error::{ApiError, ApiResult};
use crate::notify::{SubscriberNotice, notify_status_page_subscribers};
use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::SaltString;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::header::{
    ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_TYPE, COOKIE, HOST, SET_COOKIE,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use chrono::{DateTime, Duration as ChronoDuration, NaiveDate, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::net::IpAddr;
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
            layout_theme: r.layout_theme,
            bar_style: r.bar_style,
            bar_days: r.bar_days,
            sections_collapsible_default: r.sections_collapsible_default,
            sections_collapsed_default: r.sections_collapsed_default,
            accent_color: r.accent_color,
            logo_url: r.logo_url,
            favicon_url: r.favicon_url,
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
    #[serde(default = "default_layout_theme")]
    pub layout_theme: String,
    #[serde(default = "default_bar_style")]
    pub bar_style: String,
    #[serde(default = "default_bar_days")]
    pub bar_days: i16,
    #[serde(default = "default_true")]
    pub sections_collapsible_default: bool,
    #[serde(default)]
    pub sections_collapsed_default: bool,
    pub accent_color: Option<String>,
    pub logo_url: Option<String>,
    pub favicon_url: Option<String>,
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
    #[serde(default)]
    pub sections: Vec<StatusPageSectionInput>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateStatusPageRequest {
    pub title: Option<String>,
    pub description: Option<String>,
    pub custom_domain: Option<String>,
    pub theme: Option<String>,
    pub layout_theme: Option<String>,
    pub bar_style: Option<String>,
    pub bar_days: Option<i16>,
    pub sections_collapsible_default: Option<bool>,
    pub sections_collapsed_default: Option<bool>,
    pub accent_color: Option<String>,
    pub logo_url: Option<String>,
    pub favicon_url: Option<String>,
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
    "forest".into()
}
fn default_layout_theme() -> String {
    "classic".into()
}
fn default_bar_style() -> String {
    "bars".into()
}
fn default_bar_days() -> i16 {
    90
}
fn default_true() -> bool {
    true
}
fn default_uptime_precision() -> i16 {
    2
}

fn normalize_theme(raw: &str) -> &'static str {
    match raw.trim().to_lowercase().as_str() {
        "forest" => "forest",
        "dark" | "obsidian" => "dark",
        "slate" => "slate",
        "terminal" | "amber" => "terminal",
        "light" => "light",
        "minimal-light" | "minimal_light" | "white" => "minimal-light",
        "system" => "system",
        _ => "forest",
    }
}

fn normalize_layout_theme(raw: &str) -> &'static str {
    match raw.trim().to_lowercase().as_str() {
        "signal" => "signal",
        "flat" => "flat",
        "spark" => "spark",
        _ => "classic",
    }
}

fn normalize_bar_style(raw: &str) -> &'static str {
    match raw.trim().to_lowercase().as_str() {
        "signal" => "signal",
        "blocks" => "blocks",
        _ => "bars",
    }
}

fn normalize_bar_days(raw: i16) -> i16 {
    match raw {
        d if d <= 30 => 30,
        d if d <= 60 => 60,
        _ => 90,
    }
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

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct StatusPageSectionMonitorInput {
    pub monitor_id: Uuid,
    pub display_name: Option<String>,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct StatusPageSectionInput {
    pub name: String,
    #[serde(default)]
    pub sort_order: i32,
    #[serde(default = "default_true")]
    pub collapsible: bool,
    #[serde(default)]
    pub collapsed_by_default: bool,
    #[serde(default)]
    pub monitors: Vec<StatusPageSectionMonitorInput>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateStatusPageStructureRequest {
    pub sections: Vec<StatusPageSectionInput>,
}

#[derive(Debug, Serialize)]
pub struct StatusPageStructureMonitorDto {
    pub monitor_id: Uuid,
    pub monitor_name: String,
    pub monitor_type: String,
    pub status: String,
    pub display_name: Option<String>,
    pub sort_order: i32,
}

#[derive(Debug, Serialize)]
pub struct StatusPageStructureSectionDto {
    pub id: Option<Uuid>,
    pub name: String,
    pub sort_order: i32,
    pub collapsible: bool,
    pub collapsed_by_default: bool,
    pub monitors: Vec<StatusPageStructureMonitorDto>,
}

#[derive(Debug, Serialize)]
pub struct StatusPageStructureResponse {
    pub status_page_id: Uuid,
    pub sections: Vec<StatusPageStructureSectionDto>,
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
    if !is_valid_hostname(&cleaned) {
        return Err(ApiError::BadRequest(
            "Custom domain must be a hostname like status.example.com, without a path or port".into(),
        ));
    }
    Ok(Some(cleaned))
}

/// DNS hostname with at least two labels; each label 1-63 chars of [a-z0-9-], no edge hyphens.
fn is_valid_hostname(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    labels.len() >= 2
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
}

/// Host part of the dashboard's PUBLIC_URL (lowercase, without port).
fn public_url_host(public_url: &str) -> Option<String> {
    reqwest::Url::parse(public_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_lowercase))
}

/// Rejects a custom domain that is the dashboard's own host (it would replace the dashboard
/// with the status page) or that another status page already uses.
async fn ensure_custom_domain_available(
    state: &AppState,
    domain: Option<&str>,
    page_id: Option<Uuid>,
) -> ApiResult<()> {
    let Some(domain) = domain else {
        return Ok(());
    };
    if public_url_host(&state.config.public_url).as_deref() == Some(domain) {
        return Err(ApiError::BadRequest(format!(
            "{domain} serves the Uptime dashboard. Use a separate hostname for the status page."
        )));
    }
    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM status_pages WHERE LOWER(custom_domain) = $1 AND ($2::uuid IS NULL OR id <> $2))",
    )
    .bind(domain)
    .bind(page_id)
    .fetch_one(&state.pool)
    .await?;
    if taken {
        return Err(ApiError::Conflict(format!(
            "{domain} is already connected to another status page"
        )));
    }
    Ok(())
}

fn validate_slug(raw: &str) -> ApiResult<String> {
    let slug = raw.trim().to_lowercase();
    let valid = !slug.is_empty()
        && slug.len() <= 64
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !valid {
        return Err(ApiError::BadRequest(
            "Slug must be 1 to 64 lowercase letters, numbers or hyphens, and cannot start or end with a hyphen".into(),
        ));
    }
    Ok(slug)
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
            "Accent color must be a hex color like #c6f19d".into(),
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
struct SectionRow {
    id: Uuid,
    name: String,
    sort_order: i32,
    collapsible: bool,
    collapsed_by_default: bool,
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
    if let Some(page_id) = req.status_page_id {
        // The page must belong to the caller's org, or the window would show on another tenant's page.
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM status_pages WHERE id = $1 AND org_id = $2)",
        )
        .bind(page_id)
        .bind(&org_id)
        .fetch_one(&state.pool)
        .await?;
        if !owned {
            return Err(ApiError::NotFound("status page not found".into()));
        }
    }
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
        return Err(ApiError::BadRequest("Maintenance title is required".into()));
    }
    if req.ends_at <= req.starts_at {
        return Err(ApiError::BadRequest(
            "The end time must be after the start time".into(),
        ));
    }
    if req.ends_at <= Utc::now() {
        return Err(ApiError::BadRequest(
            "This window has already ended. Pick an end time in the future.".into(),
        ));
    }
    if !req.monitor_ids.is_empty() {
        let mut wanted = req.monitor_ids.clone();
        wanted.sort();
        wanted.dedup();
        let owned: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM monitors WHERE org_id = $1 AND id = ANY($2)",
        )
        .bind(org_id)
        .bind(&wanted)
        .fetch_one(&state.pool)
        .await?;
        if owned != wanted.len() as i64 {
            return Err(ApiError::BadRequest(
                "One or more selected monitors no longer exist. Reload and try again.".into(),
            ));
        }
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

async fn hydrate_public_status(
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

async fn load_published_page_by_slug(state: &AppState, slug: &str) -> ApiResult<StatusPageRow> {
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

async fn load_published_page_by_host(state: &AppState, host: &str) -> ApiResult<StatusPageRow> {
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
                    "Webhook URL must start with http:// or https://".into(),
                ));
            }
            if !is_public_webhook_target(url) {
                return Err(ApiError::BadRequest(
                    "Webhook URL must point to a public host, not localhost or a private network address".into(),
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
                return Err(ApiError::BadRequest("Enter a valid email address".into()));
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
        Ok(p) if p.components.is_empty() => ("no components yet", "#9aa39a"),
        Ok(p) => match p.overall_status.as_str() {
            "operational" => ("all systems operational", "#c6f19d"),
            "degraded_performance" => ("degraded performance", "#f3c969"),
            "under_maintenance" => ("maintenance", "#7ec8e3"),
            // Same split as the public page's headline: half or more of the components down is
            // a major outage, fewer is partial.
            _ if p.components.iter().filter(|c| c.status == "down").count() * 2
                >= p.components.len() =>
            {
                ("major outage", "#f2726f")
            }
            _ => ("partial outage", "#f2726f"),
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
    let link = public_page_url(
        &state.config.public_url,
        &payload.slug,
        payload.custom_domain.as_deref(),
    );

    let mut items = String::new();
    for inc in payload
        .active_incidents
        .iter()
        .chain(payload.recent_incidents.iter())
    {
        let title = if inc.resolved_at.is_some() {
            format!("Resolved: {}", inc.title)
        } else {
            inc.title.clone()
        };
        let status_line = format!("Status: {}", inc.status.replace('_', " "));
        items.push_str(&format!(
            "<item><title>{}</title><link>{}</link><description>{}</description><pubDate>{}</pubDate><guid isPermaLink=\"false\">{}</guid></item>",
            xml_escape(&title),
            xml_escape(&link),
            xml_escape(inc.cause.as_deref().unwrap_or(&status_line)),
            inc.started_at.to_rfc2822(),
            inc.id
        ));
    }
    for mw in &payload.maintenances {
        let window = format!(
            "Scheduled from {} to {} UTC.",
            mw.starts_at.format("%Y-%m-%d %H:%M"),
            mw.ends_at.format("%Y-%m-%d %H:%M")
        );
        let description = match mw.description.as_deref() {
            Some(notes) => format!("{window} {notes}"),
            None => window,
        };
        items.push_str(&format!(
            "<item><title>{}</title><link>{}</link><description>{}</description><pubDate>{}</pubDate><guid isPermaLink=\"false\">{}</guid></item>",
            xml_escape(&format!("Maintenance: {}", mw.title)),
            xml_escape(&link),
            xml_escape(&description),
            mw.created_at.to_rfc2822(),
            mw.id
        ));
    }

    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>{}</title><link>{}</link><description>{}</description><lastBuildDate>{}</lastBuildDate>{}</channel></rss>"#,
        xml_escape(&payload.title),
        xml_escape(&link),
        xml_escape(payload.description.as_deref().unwrap_or("Service status feed")),
        Utc::now().to_rfc2822(),
        items
    );
    (
        [
            (CONTENT_TYPE, "application/rss+xml; charset=utf-8"),
            (CACHE_CONTROL, "public, max-age=60"),
        ],
        xml,
    )
        .into_response()
}

/// Escapes text for XML/HTML element content and quoted attribute values.
fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Canonical public URL of a status page: its custom domain when set, else `/status/{slug}`.
fn public_page_url(public_url: &str, slug: &str, custom_domain: Option<&str>) -> String {
    match custom_domain {
        Some(domain) => format!("https://{domain}/"),
        None => format!("{}/status/{slug}", public_url.trim_end_matches('/')),
    }
}

/// Rejects webhook targets on loopback, private, link-local or otherwise internal addresses.
/// Subscriptions are anonymous, so without this any visitor could make the server POST to
/// internal services. Hostnames are not resolved here, so DNS can still point inward.
fn is_public_webhook_target(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return false;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            let [a, b, ..] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_documentation()
                || a == 0
                || (a == 100 && (b & 0xc0) == 64))
        }
        Ok(IpAddr::V6(ip)) => {
            let first = ip.segments()[0];
            let mapped_internal = ip
                .to_ipv4_mapped()
                .is_some_and(|v4| v4.is_private() || v4.is_loopback() || v4.is_link_local());
            !(ip.is_loopback()
                || ip.is_unspecified()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || mapped_internal)
        }
        Err(_) => true,
    }
}

// ---------------------------------------------------------------------------
// Server-rendered metadata for public status pages (crawlers and link unfurlers
// do not run JavaScript, so title/description/og tags must be in index.html)
// ---------------------------------------------------------------------------

/// Background color of each status page theme, used for `<meta name="theme-color">`.
fn theme_color(theme: &str) -> &'static str {
    match theme {
        "dark" => "#0b0e10",
        "slate" => "#0d1520",
        "terminal" => "#0e0d0a",
        "light" => "#f6f8f5",
        "minimal-light" => "#ffffff",
        _ => "#0f1f10",
    }
}

struct PageMeta<'a> {
    title: &'a str,
    description: &'a str,
    url: &'a str,
    theme_color: &'a str,
    favicon_url: Option<&'a str>,
    image_url: Option<&'a str>,
    feed_url: Option<&'a str>,
}

/// Removes every tag whose markup contains `marker` (from its `<` to its `>`).
fn remove_tags_containing(html: &mut String, marker: &str) {
    while let Some(pos) = html.find(marker) {
        let Some(start) = html[..pos].rfind('<') else {
            break;
        };
        let Some(len) = html[pos..].find('>') else {
            break;
        };
        html.replace_range(start..pos + len + 1, "");
    }
}

/// Replaces the SPA's generic title, description, theme color and social tags (and the
/// favicon when the page has one) with the status page's own, all HTML-escaped.
fn inject_page_meta(index: &str, meta: &PageMeta) -> String {
    let mut html = index.to_string();
    for marker in [
        "name=\"description\"",
        "name=\"theme-color\"",
        "property=\"og:",
        "name=\"twitter:",
    ] {
        remove_tags_containing(&mut html, marker);
    }
    if meta.favicon_url.is_some() {
        remove_tags_containing(&mut html, "rel=\"icon\"");
    }
    if let (Some(open), Some(close)) = (html.find("<title>"), html.find("</title>")) {
        if open < close {
            html.replace_range(open..close + "</title>".len(), "");
        }
    }

    let title = xml_escape(meta.title);
    let description = xml_escape(meta.description);
    let url = xml_escape(meta.url);
    let mut tags = format!(
        "<title>{title}</title>\n\
    <meta name=\"description\" content=\"{description}\" />\n\
    <meta name=\"theme-color\" content=\"{}\" />\n\
    <link rel=\"canonical\" href=\"{url}\" />\n\
    <meta property=\"og:type\" content=\"website\" />\n\
    <meta property=\"og:title\" content=\"{title}\" />\n\
    <meta property=\"og:description\" content=\"{description}\" />\n\
    <meta property=\"og:url\" content=\"{url}\" />\n\
    <meta name=\"twitter:card\" content=\"summary\" />\n",
        xml_escape(meta.theme_color)
    );
    if let Some(image) = meta.image_url {
        tags.push_str(&format!(
            "    <meta property=\"og:image\" content=\"{}\" />\n",
            xml_escape(image)
        ));
    }
    if let Some(favicon) = meta.favicon_url {
        tags.push_str(&format!(
            "    <link rel=\"icon\" href=\"{}\" />\n",
            xml_escape(favicon)
        ));
    }
    if let Some(feed) = meta.feed_url {
        tags.push_str(&format!(
            "    <link rel=\"alternate\" type=\"application/rss+xml\" title=\"{title}\" href=\"{}\" />\n",
            xml_escape(feed)
        ));
    }
    match html.find("</head>") {
        Some(head_end) => {
            html.insert_str(head_end, &tags);
            html
        }
        None => index.to_string(),
    }
}

fn status_page_html(index: &str, state: &AppState, page: &StatusPageRow) -> String {
    let url = public_page_url(
        &state.config.public_url,
        &page.slug,
        page.custom_domain.as_deref(),
    );
    let description = page
        .description
        .clone()
        .unwrap_or_else(|| format!("Live status, uptime history and incidents for {}.", page.title));
    let feed_url = page
        .password_hash
        .is_none()
        .then(|| format!("/status/{}/rss.xml", page.slug));
    let image_url = page
        .logo_url
        .as_deref()
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"));
    inject_page_meta(
        index,
        &PageMeta {
            title: &page.title,
            description: &description,
            url: &url,
            theme_color: theme_color(&page.theme),
            favicon_url: page.favicon_url.as_deref(),
            image_url,
            feed_url: feed_url.as_deref(),
        },
    )
}

async fn read_spa_index(state: &AppState) -> Option<String> {
    let dir = state.config.web_dist_dir.as_deref()?;
    tokio::fs::read_to_string(format!("{dir}/index.html"))
        .await
        .ok()
}

fn spa_html(status: StatusCode, body: String) -> Response {
    (
        status,
        [
            (CONTENT_TYPE, "text/html; charset=utf-8"),
            (CACHE_CONTROL, "no-cache"),
        ],
        body,
    )
        .into_response()
}

/// `GET /status/{slug}`: the SPA shell with the page's metadata; 404 status for unknown pages.
pub async fn public_status_page_html(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let Some(index) = read_spa_index(&state).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match load_published_page_by_slug(&state, &slug).await {
        Ok(page) => spa_html(StatusCode::OK, status_page_html(&index, &state, &page)),
        Err(ApiError::NotFound(_)) => spa_html(StatusCode::NOT_FOUND, index),
        Err(_) => spa_html(StatusCode::OK, index),
    }
}

/// `GET /`: the SPA shell, with status page metadata when the Host is a page's custom domain.
pub async fn spa_root_html(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Some(index) = read_spa_index(&state).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let page = match extract_request_host(&headers, None) {
        Some(host) => load_published_page_by_host(&state, &host).await.ok(),
        None => None,
    };
    let body = match page {
        Some(page) => status_page_html(&index, &state, &page),
        None => index,
    };
    spa_html(StatusCode::OK, body)
}

/// HTML routes that need status page metadata; mounted only when the server serves the SPA.
pub fn spa_html_routes(state: AppState) -> Router {
    Router::new()
        .route("/", get(spa_root_html))
        .route("/status/{slug}", get(public_status_page_html))
        .with_state(state)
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
    fn hostname_and_slug_validation() {
        assert!(is_valid_hostname("status.example.com"));
        assert!(is_valid_hostname("a-b.example.co"));
        assert!(!is_valid_hostname("status..example.com"));
        assert!(!is_valid_hostname(".example.com"));
        assert!(!is_valid_hostname("-bad.example.com"));
        assert!(!is_valid_hostname("localhost"));
        assert!(!is_valid_hostname("status.example.com:8080"));
        assert_eq!(normalize_domain(Some("https://Status.Example.com/")).unwrap().as_deref(), Some("status.example.com"));
        assert!(normalize_domain(Some("status.example.com/path")).is_err());

        assert_eq!(validate_slug(" Acme-Status ").unwrap(), "acme-status");
        assert!(validate_slug("-acme").is_err());
        assert!(validate_slug("acme-").is_err());
        assert!(validate_slug("acme_status").is_err());
        assert!(validate_slug("").is_err());
        assert!(validate_slug(&"a".repeat(65)).is_err());
        assert_eq!(public_url_host("https://Uptime.Example.com:8443/app").as_deref(), Some("uptime.example.com"));
    }

    #[test]
    fn webhook_targets_must_be_public() {
        assert!(is_public_webhook_target("https://hooks.example.com/uptime"));
        assert!(is_public_webhook_target("http://203.0.114.10/hook"));
        assert!(!is_public_webhook_target("http://localhost:8080/hook"));
        assert!(!is_public_webhook_target("http://127.0.0.1/hook"));
        assert!(!is_public_webhook_target("http://10.1.2.3/hook"));
        assert!(!is_public_webhook_target("http://192.168.1.5/hook"));
        assert!(!is_public_webhook_target("http://169.254.169.254/latest/meta-data"));
        assert!(!is_public_webhook_target("http://100.64.0.1/hook"));
        assert!(!is_public_webhook_target("http://[::1]/hook"));
        assert!(!is_public_webhook_target("http://[fd00::1]/hook"));
        assert!(!is_public_webhook_target("http://[::ffff:10.0.0.1]/hook"));
        assert!(!is_public_webhook_target("http://db.internal/hook"));
        assert!(!is_public_webhook_target("not a url"));
    }

    #[test]
    fn page_meta_replaces_generic_tags_and_escapes() {
        let index = r##"<html><head>
    <title>Uptime: generic</title>
    <meta
      name="description"
      content="Generic app description"
    />
    <meta name="theme-color" content="#0f1f10" />
    <meta property="og:title" content="Uptime" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  </head><body><div id="root"></div></body></html>"##;
        let html = inject_page_meta(
            index,
            &PageMeta {
                title: "Acme <status> \"live\"",
                description: "Tom & Jerry's services",
                url: "https://status.acme.test/",
                theme_color: "#ffffff",
                favicon_url: Some("https://cdn.acme.test/f.png?a=1&b=2"),
                image_url: None,
                feed_url: Some("/status/acme/rss.xml"),
            },
        );
        assert!(!html.contains("Generic app description"));
        assert!(!html.contains("Uptime: generic"));
        assert!(!html.contains("/favicon.svg"));
        assert!(!html.contains("content=\"Uptime\""));
        assert_eq!(html.matches("<title>").count(), 1);
        assert!(html.contains("<title>Acme &lt;status&gt; &quot;live&quot;</title>"));
        assert!(html.contains("content=\"Tom &amp; Jerry&#39;s services\""));
        assert!(html.contains("<meta name=\"theme-color\" content=\"#ffffff\" />"));
        assert!(html.contains("href=\"https://cdn.acme.test/f.png?a=1&amp;b=2\""));
        assert!(html.contains("<link rel=\"canonical\" href=\"https://status.acme.test/\" />"));
        assert!(html.contains("application/rss+xml"));
        assert!(html.contains("<div id=\"root\"></div>"));
        assert!(html.find("og:title").unwrap() < html.find("</head>").unwrap());
    }
}
