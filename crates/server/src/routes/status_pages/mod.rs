//! Status pages: management API, public pages and feeds, subscriptions and maintenance.

pub mod feeds;
pub mod html;
pub mod maintenance;
pub mod manage;
pub mod public;
pub mod subscribers;

use crate::auth::{AuthContext, OrgRole};
use crate::client_ip::{ClientIp, peer_ip};
use crate::crypto::{constant_time_eq, generate_token};
use crate::error::{ApiError, ApiResult};
use crate::routes::monitors::DailyUptimeBar;
use crate::services::domain_verification::{record_label, record_name, record_value, value_prefix};
use crate::services::maintenance::sync_maintenance_windows;
use crate::services::notify::{SubscriberNotice, notify_status_page_subscribers};
use crate::state::AppState;
use argon2::password_hash::SaltString;
use argon2::password_hash::rand_core::OsRng;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::header::{
    ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_TYPE, COOKIE, HOST, SET_COOKIE,
};
use axum::http::{Extensions, HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use chrono::{DateTime, Duration as ChronoDuration, NaiveDate, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::LazyLock;
use tokio::sync::{Semaphore, SemaphorePermit};
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

/// Failed unlock attempts one client may make per lockout window.
const MAX_AUTH_ATTEMPTS: i32 = 5;
/// Failed unlock attempts a page accepts from all clients together per lockout window, so
/// rotating addresses (an IPv6 prefix holds many /64s) does not multiply the guesses.
const MAX_PAGE_AUTH_ATTEMPTS: i32 = 100;
const AUTH_LOCKOUT_MINUTES: i32 = 15;
const ACCESS_COOKIE_TTL_SECS: i64 = 86_400; // 24 hours

/// Columns shared by [`StatusPageRow`] and [`StatusPageDto`] (as a macro so both lists below
/// stay compile-time strings).
macro_rules! status_page_columns {
    () => {
        "id, org_id, slug, title, description, custom_domain, custom_domain_verified_at, theme, \
         layout_theme, bar_style, bar_days, \
         sections_collapsible_default, sections_collapsed_default, \
         accent_color, logo_url, favicon_url, custom_css, footer_text, hide_powered_by, \
         published, uptime_precision, created_at, updated_at"
    };
}

/// Column list for selecting a [`StatusPageRow`].
const STATUS_PAGE_ROW_COLUMNS: &str = concat!(
    status_page_columns!(),
    ", password_hash, custom_domain_token"
);
/// Column list for selecting or returning a [`StatusPageDto`]. The DNS record the owner must
/// publish is built here as in [`record_name`] and [`record_value`] (NULL without a domain).
const STATUS_PAGE_DTO_COLUMNS: &str = concat!(
    status_page_columns!(),
    ", (password_hash IS NOT NULL) AS password_protected, '",
    record_label!(),
    ".' || LOWER(custom_domain) AS custom_domain_record_name, '",
    value_prefix!(),
    "' || custom_domain_token AS custom_domain_record_value"
);

#[derive(Debug, Clone, sqlx::FromRow)]
struct StatusPageRow {
    pub id: Uuid,
    pub org_id: String,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub custom_domain: Option<String>,
    pub custom_domain_verified_at: Option<DateTime<Utc>>,
    /// Value the domain's TXT record must hold; regenerated whenever the domain changes.
    pub custom_domain_token: Option<String>,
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
    /// When the domain's DNS TXT record was confirmed; until then the domain serves nothing.
    pub custom_domain_verified_at: Option<DateTime<Utc>>,
    /// Name and value of the TXT record that proves ownership of `custom_domain`.
    pub custom_domain_record_name: Option<String>,
    pub custom_domain_record_value: Option<String>,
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
            custom_domain_record_name: r.custom_domain.as_deref().map(record_name),
            custom_domain_record_value: r.custom_domain_token.as_deref().map(record_value),
            id: r.id,
            org_id: r.org_id,
            slug: r.slug,
            title: r.title,
            description: r.description,
            custom_domain: r.custom_domain,
            custom_domain_verified_at: r.custom_domain_verified_at,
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
    /// Tell the page's subscribers about the window: a "scheduled" notice now (future windows),
    /// then "started" and "completed". Omitted: only the start and end notices, as before 1.0.7.
    #[serde(default)]
    pub notify_subscribers: Option<bool>,
}

/// `PATCH /api/v1/maintenance/{id}`: every field optional; the result is validated like a new
/// window. An empty `description` clears it.
#[derive(Debug, Deserialize)]
pub struct UpdateMaintenanceRequest {
    pub title: Option<String>,
    pub description: Option<String>,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    pub monitor_ids: Option<Vec<Uuid>>,
    pub notify_subscribers: Option<bool>,
}

/// A maintenance window as status page visitors see it.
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

/// A maintenance window as the dashboard sees it: the public fields plus the notify setting.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct MaintenanceWindowDto {
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub window: MaintenanceDto,
    pub notify_subscribers: bool,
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

/// Argon2id costs about 19 MiB and tens of milliseconds of CPU per call, so hashing runs on
/// the blocking pool and only a few at a time: a flood of unlock requests cannot stall the
/// async workers or exhaust memory.
static ARGON2_PERMITS: LazyLock<Semaphore> = LazyLock::new(|| {
    let permits = std::thread::available_parallelism().map_or(2, |n| n.get());
    Semaphore::new(permits.clamp(1, 4))
});

/// An Argon2 permit. `queue` waits for one (authenticated admin writes); otherwise a saturated
/// pool answers 429 at once, before an unlock attempt is counted.
async fn argon2_permit(queue: bool) -> ApiResult<SemaphorePermit<'static>> {
    let permits: &'static Semaphore = &ARGON2_PERMITS;
    if queue {
        permits
            .acquire()
            .await
            .map_err(|e| ApiError::Internal(format!("password semaphore closed: {e}")))
    } else {
        permits.try_acquire().map_err(|_| {
            ApiError::TooManyRequests(
                "Too many password checks right now. Try again in a moment.".into(),
            )
        })
    }
}

/// Runs `f` on the blocking pool. The permit moves into the task, so a dropped request cannot
/// free it while the hash still runs.
async fn run_argon2<T: Send + 'static>(
    permit: SemaphorePermit<'static>,
    f: impl FnOnce() -> T + Send + 'static,
) -> ApiResult<T> {
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        f()
    })
    .await
    .map_err(|e| ApiError::Internal(format!("password task failed: {e}")))
}

async fn hash_status_page_password(password: &str) -> ApiResult<String> {
    let trimmed = password.trim();
    if trimmed.len() < 4 {
        return Err(ApiError::BadRequest(
            "status page password must be at least 4 characters".into(),
        ));
    }
    let owned = trimmed.to_string();
    let permit = argon2_permit(true).await?;
    run_argon2(permit, move || argon2_hash(&owned)).await?
}

fn argon2_hash(password: &str) -> ApiResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| ApiError::Internal(format!("password hashing failed: {e}")))
}

fn argon2_verify(password: &str, hash: &str) -> bool {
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

/// Hex HMAC over the page, the expiry and the whole stored password hash (its salt and
/// digest change with every new password, so setting one revokes every issued cookie).
fn access_signature(
    secret: &str,
    page_id: Uuid,
    slug: &str,
    pw_hash: &str,
    exp_unix: i64,
) -> String {
    let msg = format!("{page_id}:{slug}:{exp_unix}:{pw_hash}");
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC can take key of any size");
    mac.update(msg.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn sign_access_token(
    secret: &str,
    page_id: Uuid,
    slug: &str,
    pw_hash: &str,
    exp_unix: i64,
) -> String {
    let sig = access_signature(secret, page_id, slug, pw_hash, exp_unix);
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
        let Some((name, val)) = pair.trim().split_once('=') else {
            continue;
        };
        if name != cookie_name {
            continue;
        }
        // A malformed or expired duplicate (e.g. one set for another path) must not hide a
        // valid cookie later in the header.
        let Some((exp_str, sig_hex)) = val.split_once('.') else {
            continue;
        };
        let Ok(exp_unix) = exp_str.parse::<i64>() else {
            continue;
        };
        if exp_unix < Utc::now().timestamp() {
            continue;
        }
        let expected_sig = access_signature(secret, page_id, slug, pw_hash, exp_unix);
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

/// Strips a pasted scheme and trailing slash and lowercases; `None` when blank.
fn clean_domain(raw: Option<&str>) -> Option<String> {
    let val = raw.map(str::trim).filter(|s| !s.is_empty())?;
    Some(
        val.trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/')
            .to_lowercase(),
    )
}

fn normalize_domain(raw: Option<&str>) -> ApiResult<Option<String>> {
    let Some(cleaned) = clean_domain(raw) else {
        return Ok(None);
    };
    if !is_valid_hostname(&cleaned) {
        return Err(ApiError::BadRequest(
            "Custom domain must be a hostname like status.example.com, without a path, port or IP address".into(),
        ));
    }
    Ok(Some(cleaned))
}

/// DNS hostname with at least two labels; each label 1-63 chars of [a-z0-9-], no edge hyphens.
/// IP addresses and names with an all-numeric top-level label (which resolvers and browsers
/// may read as an IPv4 address) are rejected: they would put a status page on the server's
/// own address or another name it answers on.
fn is_valid_hostname(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 || host.parse::<IpAddr>().is_ok() {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    labels.len() >= 2
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
        && labels
            .last()
            .is_some_and(|tld| !tld.chars().all(|c| c.is_ascii_digit()))
}

/// Host part of the dashboard's PUBLIC_URL (lowercase, without port).
fn public_url_host(public_url: &str) -> Option<String> {
    reqwest::Url::parse(public_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_lowercase))
}

/// Rejects a custom domain that is the dashboard's own host (it would replace the dashboard
/// with the status page) or that another status page has verified. Unverified claims do not
/// count: whoever proves ownership first gets the domain, so a page cannot squat on it.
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
        "SELECT EXISTS(SELECT 1 FROM status_pages WHERE LOWER(custom_domain) = LOWER($1) \
         AND custom_domain_verified_at IS NOT NULL AND ($2::uuid IS NULL OR id <> $2))",
    )
    .bind(domain)
    .bind(page_id)
    .fetch_one(&state.pool)
    .await?;
    if taken {
        return Err(ApiError::Conflict(format!(
            "{domain} is already verified for another status page"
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
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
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

async fn load_sections(pool: &sqlx::PgPool, page_id: Uuid) -> sqlx::Result<Vec<SectionRow>> {
    sqlx::query_as(
        r#"
        SELECT id, name, sort_order, collapsible, collapsed_by_default
        FROM status_page_sections
        WHERE status_page_id = $1
        ORDER BY sort_order ASC, created_at ASC
        "#,
    )
    .bind(page_id)
    .fetch_all(pool)
    .await
}

/// Index of the section a page monitor row belongs to. Rows that carry a section id match only
/// that section, so two sections with the same name keep their own monitors; rows written
/// before sections existed (no id) fall back to the name.
fn find_section<T>(
    sections: &[T],
    key: impl Fn(&T) -> (Option<Uuid>, &str),
    section_id: Option<Uuid>,
    group_name: &str,
) -> Option<usize> {
    match section_id {
        Some(id) => sections.iter().position(|s| key(s).0 == Some(id)),
        None => sections.iter().position(|s| key(s).1 == group_name),
    }
}

/// Escapes text for XML/HTML element content and quoted attribute values.
fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// The custom domain when its ownership is verified: only then does it serve the page, so
/// public links use it only then.
fn verified_domain(domain: Option<&str>, verified_at: Option<DateTime<Utc>>) -> Option<&str> {
    domain.filter(|_| verified_at.is_some())
}

/// Canonical public URL of a status page: its custom domain when given (pass only a verified
/// one, see [`verified_domain`]), else `/status/{slug}`.
fn public_page_url(public_url: &str, slug: &str, custom_domain: Option<&str>) -> String {
    match custom_domain {
        Some(domain) => format!("https://{domain}/"),
        None => format!("{}/status/{slug}", public_url.trim_end_matches('/')),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie_headers(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(COOKIE, HeaderValue::from_str(value).unwrap());
        headers
    }

    #[test]
    fn argon2_password_hash_and_cookie_roundtrip() {
        let hash = argon2_hash("s3cret-pass").unwrap();
        assert!(argon2_verify("s3cret-pass", &hash));
        assert!(!argon2_verify("wrong-pass", &hash));

        let page_id = Uuid::new_v4();
        let exp = Utc::now().timestamp() + 3600;
        let token = sign_access_token("signing-key", page_id, "demo", &hash, exp);
        let headers = cookie_headers(&format!("pg_sp_access_demo={token}"));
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
        assert!(!verify_access_cookie(
            &headers,
            "signing-key",
            Uuid::new_v4(),
            "demo",
            &hash
        ));
    }

    #[test]
    fn new_password_revokes_existing_cookies() {
        let old_hash = argon2_hash("old-password").unwrap();
        let new_hash = argon2_hash("new-password").unwrap();
        // Every Argon2 PHC string shares its parameter prefix; only salt and digest differ.
        assert_eq!(old_hash[..20], new_hash[..20]);

        let page_id = Uuid::new_v4();
        let exp = Utc::now().timestamp() + 3600;
        let token = sign_access_token("signing-key", page_id, "demo", &old_hash, exp);
        let headers = cookie_headers(&format!("pg_sp_access_demo={token}"));
        assert!(verify_access_cookie(
            &headers,
            "signing-key",
            page_id,
            "demo",
            &old_hash
        ));
        assert!(!verify_access_cookie(
            &headers,
            "signing-key",
            page_id,
            "demo",
            &new_hash
        ));
    }

    #[test]
    fn malformed_or_expired_duplicate_cookie_does_not_hide_valid_one() {
        let hash = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$ZGlnZXN0";
        let page_id = Uuid::new_v4();
        let now = Utc::now().timestamp();
        let expired = sign_access_token("k", page_id, "demo", hash, now - 10);
        let valid = sign_access_token("k", page_id, "demo", hash, now + 3600);
        let headers = cookie_headers(&format!(
            "pg_sp_access_demo=garbage; pg_sp_access_demo={expired}; pg_sp_access_demo={valid}"
        ));
        assert!(verify_access_cookie(&headers, "k", page_id, "demo", hash));
        let only_expired = cookie_headers(&format!("pg_sp_access_demo={expired}"));
        assert!(!verify_access_cookie(
            &only_expired,
            "k",
            page_id,
            "demo",
            hash
        ));
    }

    #[test]
    fn hostname_and_slug_validation() {
        assert!(is_valid_hostname("status.example.com"));
        assert!(is_valid_hostname("a-b.example.co"));
        assert!(is_valid_hostname("1.2.3.example.com"));
        assert!(!is_valid_hostname("status..example.com"));
        assert!(!is_valid_hostname(".example.com"));
        assert!(!is_valid_hostname("-bad.example.com"));
        assert!(!is_valid_hostname("localhost"));
        assert!(!is_valid_hostname("status.example.com:8080"));
        assert_eq!(
            normalize_domain(Some("https://Status.Example.com/"))
                .unwrap()
                .as_deref(),
            Some("status.example.com")
        );
        assert!(normalize_domain(Some("status.example.com/path")).is_err());

        assert_eq!(validate_slug(" Acme-Status ").unwrap(), "acme-status");
        assert!(validate_slug("-acme").is_err());
        assert!(validate_slug("acme-").is_err());
        assert!(validate_slug("acme_status").is_err());
        assert!(validate_slug("").is_err());
        assert!(validate_slug(&"a".repeat(65)).is_err());
        assert_eq!(
            public_url_host("https://Uptime.Example.com:8443/app").as_deref(),
            Some("uptime.example.com")
        );
    }

    #[test]
    fn ip_literal_custom_domains_are_rejected() {
        assert!(!is_valid_hostname("10.0.0.5"));
        assert!(!is_valid_hostname("127.0.0.1"));
        assert!(!is_valid_hostname("::1"));
        // Shorthand and numeric forms some resolvers still read as IPv4.
        assert!(!is_valid_hostname("127.1"));
        assert!(!is_valid_hostname("status.0177"));
        assert!(normalize_domain(Some("http://192.168.1.10/")).is_err());
        assert!(normalize_domain(Some("[::1]")).is_err());
    }

    #[test]
    fn sections_match_by_id_before_name() {
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let sections = vec![
            (Some(first), "API".to_string()),
            (Some(second), "API".to_string()),
        ];
        fn key(s: &(Option<Uuid>, String)) -> (Option<Uuid>, &str) {
            (s.0, s.1.as_str())
        }
        assert_eq!(find_section(&sections, key, Some(second), "API"), Some(1));
        assert_eq!(find_section(&sections, key, Some(first), "API"), Some(0));
        // Legacy rows without a section id still land in the first section of that name.
        assert_eq!(find_section(&sections, key, None, "API"), Some(0));
        assert_eq!(
            find_section(&sections, key, Some(Uuid::new_v4()), "API"),
            None
        );
        assert_eq!(find_section(&sections, key, None, "Web"), None);
    }
}
