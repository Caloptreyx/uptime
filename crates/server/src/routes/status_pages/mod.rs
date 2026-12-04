//! Status pages: management API, public pages and feeds, subscriptions and maintenance.

pub mod feeds;
pub mod html;
pub mod maintenance;
pub mod manage;
pub mod public;
pub mod subscribers;

use crate::state::AppState;
use crate::crypto::{constant_time_eq, generate_token};
use crate::routes::monitors::DailyUptimeBar;
use crate::auth::{AuthContext, OrgRole};
use crate::client_ip::ClientIp;
use crate::services::maintenance::sync_maintenance_windows;
use crate::error::{ApiError, ApiResult};
use crate::services::notify::{SubscriberNotice, notify_status_page_subscribers};
use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::SaltString;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::header::{
    ACCESS_CONTROL_ALLOW_ORIGIN,
    CACHE_CONTROL,
    CONTENT_TYPE,
    COOKIE,
    HOST,
    SET_COOKIE,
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

#[derive(Debug, sqlx::FromRow)]
struct SectionRow {
    id: Uuid,
    name: String,
    sort_order: i32,
    collapsible: bool,
    collapsed_by_default: bool,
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
}
