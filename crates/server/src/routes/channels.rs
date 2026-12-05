use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::repositories::ownership::{Owned, require_owned};
use crate::services::notify::{AlertEvent, CHANNEL_TYPES, send_single};
use crate::services::outbound::{check_target_url, org_may_reach_private};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use pulsegrid_shared::net::{is_internal_hostname, is_public_ip};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use uuid::Uuid;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ChannelDto {
    pub id: Uuid,
    pub org_id: String,
    pub name: String,
    pub channel_type: String,
    pub config: serde_json::Value,
    pub enabled: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateChannelRequest {
    pub name: String,
    pub channel_type: String,
    pub config: serde_json::Value,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

pub async fn list_channels(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<ChannelDto>>> {
    let org_id = auth.active_org(OrgRole::Member)?;
    let full_view = auth.require_org_role(&org_id, OrgRole::Admin).is_ok();

    let rows: Vec<ChannelDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, name, channel_type, config, enabled, created_at
        FROM notification_channels
        WHERE org_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(
        rows.into_iter()
            .map(|ch| redact_secrets(ch, full_view))
            .collect(),
    ))
}

pub async fn create_channel(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateChannelRequest>,
) -> ApiResult<Json<ChannelDto>> {
    let org_id = auth.active_org(OrgRole::Admin)?;

    if !CHANNEL_TYPES.contains(&req.channel_type.as_str()) {
        return Err(ApiError::BadRequest(format!(
            "unsupported channel_type '{}'; supported: {}",
            req.channel_type,
            CHANNEL_TYPES.join(", ")
        )));
    }
    if req.name.trim().is_empty() {
        return Err(ApiError::BadRequest("channel name is required".into()));
    }
    let restrict = !org_may_reach_private(&state, &org_id).await;
    validate_channel_config(&req.channel_type, &req.config, restrict)
        .map_err(ApiError::BadRequest)?;

    let row: ChannelDto = sqlx::query_as(
        r#"
        INSERT INTO notification_channels (org_id, name, channel_type, config, enabled)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, org_id, name, channel_type, config, enabled, created_at
        "#,
    )
    .bind(&org_id)
    .bind(req.name.trim())
    .bind(&req.channel_type)
    .bind(&req.config)
    .bind(req.enabled)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(redact_secrets(row, true)))
}

#[derive(Debug, Deserialize)]
pub struct UpdateChannelRequest {
    pub name: Option<String>,
    pub enabled: Option<bool>,
}

/// Renames a channel or turns its delivery on and off without losing its configuration.
pub async fn update_channel(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateChannelRequest>,
) -> ApiResult<Json<ChannelDto>> {
    let org_id = require_owned(&state.pool, &auth, Owned::Channel, id, OrgRole::Admin).await?;

    let name = req.name.as_deref().map(str::trim);
    if name.is_some_and(str::is_empty) {
        return Err(ApiError::BadRequest("channel name is required".into()));
    }
    // A channel saved before the destination policy applied, or before the organization lost
    // access to private networks, is checked again when it is switched on.
    if req.enabled == Some(true) {
        let (channel_type, config): (String, serde_json::Value) =
            sqlx::query_as("SELECT channel_type, config FROM notification_channels WHERE id = $1")
                .bind(id)
                .fetch_one(&state.pool)
                .await?;
        let restrict = !org_may_reach_private(&state, &org_id).await;
        validate_channel_config(&channel_type, &config, restrict).map_err(ApiError::BadRequest)?;
    }

    let row: ChannelDto = sqlx::query_as(
        r#"
        UPDATE notification_channels
        SET name = COALESCE($2, name), enabled = COALESCE($3, enabled)
        WHERE id = $1
        RETURNING id, org_id, name, channel_type, config, enabled, created_at
        "#,
    )
    .bind(id)
    .bind(name)
    .bind(req.enabled)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(redact_secrets(row, true)))
}

const MASK: &str = "********";
/// Config keys holding credentials. They are write-only: delivery reads them from the database,
/// API responses never echo them back.
const SECRET_KEYS: [&str; 4] = ["secret", "password", "token", "bot_token"];
/// URLs whose path, query or userinfo carry a credential (Slack, Discord and Google Chat
/// webhook URLs, user:pass@ in webhook URLs). Members below Admin see only scheme and host.
const URL_KEYS: [&str; 4] = ["webhook_url", "url", "server_url", "apprise_url"];
/// Values that grant access as a whole (Apprise target URLs, ntfy topics); hidden from members.
const MEMBER_HIDDEN_KEYS: [&str; 2] = ["urls", "topic"];

/// Hides credentials from channel responses. `full_view` (Admin and above, who can edit the
/// channel anyway) still sees URLs and topics; everyone else sees only where alerts go.
fn redact_secrets(mut ch: ChannelDto, full_view: bool) -> ChannelDto {
    redact_config(&mut ch.config, full_view);
    ch
}

fn redact_config(config: &mut serde_json::Value, full_view: bool) {
    let Some(obj) = config.as_object_mut() else {
        return;
    };
    for key in SECRET_KEYS {
        mask_value(obj, key, |_| MASK.to_string());
    }
    if full_view {
        return;
    }
    for key in URL_KEYS {
        mask_value(obj, key, mask_url);
    }
    for key in MEMBER_HIDDEN_KEYS {
        mask_value(obj, key, |_| MASK.to_string());
    }
}

/// Replaces a non-empty string value at `key` with `masked(value)`.
fn mask_value(
    obj: &mut serde_json::Map<String, serde_json::Value>,
    key: &str,
    masked: impl Fn(&str) -> String,
) {
    if let Some(v) = obj.get_mut(key)
        && let Some(s) = v.as_str()
        && !s.is_empty()
    {
        let hidden = masked(s);
        *v = serde_json::Value::String(hidden);
    }
}

/// `https://hooks.slack.com/services/T0/B0/xyz` -> `https://hooks.slack.com/••••••`.
fn mask_url(raw: &str) -> String {
    match reqwest::Url::parse(raw) {
        Ok(url) if url.host_str().is_some() => {
            let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
            format!(
                "{}://{}{port}/••••••",
                url.scheme(),
                url.host_str().unwrap_or_default()
            )
        }
        _ => MASK.into(),
    }
}

const PRIVATE_DESTINATION_HINT: &str = "this organization may not send notifications to private network addresses (server setting PRIVATE_TARGETS)";

/// A destination URL: well formed http(s) and, with `restrict`, not an internal address.
fn check_destination_url(label: &str, url: &str, restrict: bool) -> Result<(), String> {
    check_target_url(url, false).map_err(|e| format!("{label}: {e}"))?;
    check_target_url(url, restrict).map_err(|e| format!("{label}: {e}; {PRIVATE_DESTINATION_HINT}"))
}

/// An SMTP host that, with `restrict`, is no internal address or host name. Names that resolve
/// to internal addresses are refused when mail is sent.
fn check_smtp_host(host: &str, restrict: bool) -> Result<(), String> {
    if !restrict {
        return Ok(());
    }
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let internal = match bare.parse::<IpAddr>() {
        Ok(ip) => !is_public_ip(ip),
        Err(_) => is_internal_hostname(bare),
    };
    if internal {
        Err(format!(
            "SMTP host {host} is a private or internal address; {PRIVATE_DESTINATION_HINT}"
        ))
    } else {
        Ok(())
    }
}

/// Checks the fields each provider needs so a broken channel fails at save time with a clear
/// message instead of at the first real outage, and refuses destinations the organization may
/// not reach (`restrict`).
fn validate_channel_config(
    channel_type: &str,
    config: &serde_json::Value,
    restrict: bool,
) -> Result<(), String> {
    let text = |key: &str| {
        config
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let require_url = |key: &str, label: &str| match text(key) {
        Some(u) => check_destination_url(label, u, restrict),
        None => Err(format!("{label} is required")),
    };
    match channel_type {
        "discord" | "slack" | "google_chat" => require_url("webhook_url", "webhook URL"),
        "webhook" => require_url("url", "webhook URL"),
        "apprise" => {
            if text("server_url").is_none() && text("apprise_url").is_some() {
                require_url("apprise_url", "Apprise API URL")
            } else {
                require_url("server_url", "Apprise API URL")
            }
        }
        "telegram" => {
            text("bot_token").ok_or("Telegram bot token is required")?;
            text("chat_id").ok_or("Telegram chat ID is required")?;
            Ok(())
        }
        "ntfy" => {
            text("topic").ok_or("ntfy topic is required")?;
            if text("server_url").is_some() {
                require_url("server_url", "ntfy server URL")?;
            }
            Ok(())
        }
        "smtp" => {
            let host = text("host").ok_or("SMTP host is required")?;
            text("from").ok_or("sender address is required")?;
            text("to").ok_or("recipient address is required")?;
            if let Some(port) = config.get("port")
                && !port.as_u64().is_some_and(|p| (1..=65_535).contains(&p))
            {
                return Err("SMTP port must be between 1 and 65535".into());
            }
            check_smtp_host(host, restrict)
        }
        _ => Ok(()),
    }
}

pub async fn delete_channel(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    require_owned(&state.pool, &auth, Owned::Channel, id, OrgRole::Admin).await?;
    sqlx::query("DELETE FROM notification_channels WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn test_channel(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id = require_owned(&state.pool, &auth, Owned::Channel, id, OrgRole::Admin).await?;
    let ch: ChannelDto = sqlx::query_as(
        "SELECT id, org_id, name, channel_type, config, enabled, created_at FROM notification_channels WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let event = AlertEvent {
        monitor_id: None,
        monitor_name: "Uptime Test".into(),
        org_id: org_id.clone(),
        status: "test".into(),
        title: format!("Test alert from {}", ch.name),
        message: "This is a test notification from Uptime. Your integration is working.".into(),
        region: Some("system".into()),
        incident_id: None,
    };

    let restrict = !org_may_reach_private(&state, &org_id).await;
    let http = state.outbound.client(restrict);
    if let Err(e) = send_single(
        http,
        restrict,
        &ch.channel_type,
        &ch.config,
        &event,
        Uuid::new_v4(),
    )
    .await
    {
        // Only a coarse result goes back: details (status lines, resolver and SMTP replies)
        // would let the test endpoint map internal networks.
        tracing::warn!(channel_id = %id, error = %e, "test notification failed");
        return Err(ApiError::BadRequest(format!(
            "delivery failed: {}",
            e.public_summary()
        )));
    }

    Ok(Json(serde_json::json!({ "ok": true })))
}

/// A monitor as the channel usage view lists it.
#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
pub struct ChannelMonitorRef {
    pub id: Uuid,
    pub name: String,
    pub monitor_type: String,
    pub status: String,
    pub paused: bool,
}

/// Which monitors alert through a channel (`GET /api/v1/channels/{id}/monitors`).
#[derive(Debug, Serialize)]
pub struct ChannelUsageResponse {
    pub channel_id: Uuid,
    pub enabled: bool,
    /// Monitors that list this channel. While the channel is disabled they are muted here.
    pub attached: Vec<ChannelMonitorRef>,
    /// Monitors with no channel of their own: they alert every enabled channel, so this one
    /// while it is enabled, and none of them while it is disabled.
    pub fallback: Vec<ChannelMonitorRef>,
}

/// Mirrors the alert routing in `services::notify`: attached monitors always count (a disabled
/// channel mutes them), monitors without channels fall back only to enabled channels.
fn channel_usage(
    channel_id: Uuid,
    enabled: bool,
    attached: Vec<ChannelMonitorRef>,
    unrouted: Vec<ChannelMonitorRef>,
) -> ChannelUsageResponse {
    ChannelUsageResponse {
        channel_id,
        enabled,
        attached,
        fallback: if enabled { unrouted } else { Vec::new() },
    }
}

pub async fn list_channel_monitors(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<ChannelUsageResponse>> {
    let org_id = require_owned(&state.pool, &auth, Owned::Channel, id, OrgRole::Member).await?;
    let enabled: bool =
        sqlx::query_scalar("SELECT enabled FROM notification_channels WHERE id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;

    let attached: Vec<ChannelMonitorRef> = sqlx::query_as(
        r#"
        SELECT m.id, m.name, m.monitor_type, m.status, m.paused
        FROM monitors m
        JOIN monitor_channels mc ON mc.monitor_id = m.id
        WHERE mc.channel_id = $1 AND m.org_id = $2
        ORDER BY m.name ASC
        "#,
    )
    .bind(id)
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    let unrouted: Vec<ChannelMonitorRef> = sqlx::query_as(
        r#"
        SELECT m.id, m.name, m.monitor_type, m.status, m.paused
        FROM monitors m
        WHERE m.org_id = $1
          AND NOT EXISTS (SELECT 1 FROM monitor_channels mc WHERE mc.monitor_id = m.id)
        ORDER BY m.name ASC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(channel_usage(id, enabled, attached, unrouted)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn monitor(name: &str) -> ChannelMonitorRef {
        ChannelMonitorRef {
            id: Uuid::new_v4(),
            name: name.into(),
            monitor_type: "http".into(),
            status: "up".into(),
            paused: false,
        }
    }

    #[test]
    fn channel_usage_follows_alert_routing() {
        let id = Uuid::new_v4();
        let enabled = channel_usage(id, true, vec![monitor("Website")], vec![monitor("Docs")]);
        assert_eq!(enabled.attached.len(), 1);
        assert_eq!(enabled.fallback.len(), 1);

        // A disabled channel still lists (and mutes) its attached monitors, but monitors
        // without channels only fall back to enabled channels.
        let disabled = channel_usage(id, false, vec![monitor("Website")], vec![monitor("Docs")]);
        assert_eq!(disabled.attached.len(), 1);
        assert!(disabled.fallback.is_empty());
        assert!(!disabled.enabled);
    }

    #[test]
    fn members_see_where_alerts_go_but_not_url_credentials() {
        let stored = json!({
            "webhook_url": "https://hooks.slack.com/services/T000/B000/XXXXSECRET",
            "url": "https://user:pa55@hooks.example.com:8443/in?key=abc",
            "server_url": "http://apprise:8000",
            "urls": "tgram://123:bottoken/456",
            "topic": "private-alerts-7f3a",
            "secret": "hmac-secret",
            "chat_id": "42",
        });

        let mut member = stored.clone();
        redact_config(&mut member, false);
        assert_eq!(member["webhook_url"], "https://hooks.slack.com/••••••");
        assert_eq!(member["url"], "https://hooks.example.com:8443/••••••");
        assert_eq!(member["server_url"], "http://apprise:8000/••••••");
        assert_eq!(member["urls"], MASK);
        assert_eq!(member["topic"], MASK);
        assert_eq!(member["secret"], MASK);
        assert_eq!(member["chat_id"], "42", "non-secret fields stay readable");
        let dump = member.to_string();
        for leaked in [
            "XXXXSECRET",
            "pa55",
            "key=abc",
            "bottoken",
            "private-alerts",
        ] {
            assert!(!dump.contains(leaked), "{leaked} leaked to a member");
        }

        let mut admin = stored.clone();
        redact_config(&mut admin, true);
        assert_eq!(
            admin["webhook_url"], stored["webhook_url"],
            "admins keep the copy button"
        );
        assert_eq!(admin["topic"], stored["topic"]);
        assert_eq!(
            admin["secret"], MASK,
            "secrets stay write-only for admins too"
        );
    }

    #[test]
    fn restricted_orgs_cannot_save_internal_destinations() {
        let webhook = |url: &str| json!({ "url": url });
        assert!(
            validate_channel_config("webhook", &webhook("https://hooks.example.com/x"), true)
                .is_ok()
        );
        for url in [
            "http://10.0.0.5:2375/containers/x/stop",
            "http://169.254.169.254/latest/meta-data",
            "http://apprise:8000/notify",
            "http://[::1]:4101/",
        ] {
            let err = validate_channel_config("webhook", &webhook(url), true).unwrap_err();
            assert!(err.contains("PRIVATE_TARGETS"), "{url}: {err}");
            assert!(
                validate_channel_config("webhook", &webhook(url), false).is_ok(),
                "{url}"
            );
        }
        assert!(validate_channel_config("webhook", &webhook("ftp://example.com"), false).is_err());

        let smtp =
            |host: &str| json!({ "host": host, "from": "a@example.com", "to": "b@example.com" });
        assert!(validate_channel_config("smtp", &smtp("smtp.example.com"), true).is_ok());
        assert!(validate_channel_config("smtp", &smtp("127.0.0.1"), true).is_err());
        assert!(validate_channel_config("smtp", &smtp("mailhog"), true).is_err());
        assert!(validate_channel_config("smtp", &smtp("mailhog"), false).is_ok());

        let ntfy = json!({ "topic": "t", "server_url": "http://192.168.1.10" });
        assert!(validate_channel_config("ntfy", &ntfy, true).is_err());
    }
}
