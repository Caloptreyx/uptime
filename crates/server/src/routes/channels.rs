use crate::state::AppState;
use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::services::notify::{AlertEvent, send_single};
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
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
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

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

    Ok(Json(rows.into_iter().map(redact_secrets).collect()))
}

pub async fn create_channel(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateChannelRequest>,
) -> ApiResult<Json<ChannelDto>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    let allowed = [
        "discord",
        "slack",
        "telegram",
        "webhook",
        "ntfy",
        "smtp",
        "apprise",
        "google_chat",
    ];
    if !allowed.contains(&req.channel_type.as_str()) {
        return Err(ApiError::BadRequest(format!(
            "unsupported channel_type '{}'; supported: {}",
            req.channel_type,
            allowed.join(", ")
        )));
    }
    if req.name.trim().is_empty() {
        return Err(ApiError::BadRequest("channel name is required".into()));
    }
    validate_channel_config(&req.channel_type, &req.config).map_err(ApiError::BadRequest)?;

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

    Ok(Json(redact_secrets(row)))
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
    let org_id: String =
        sqlx::query_scalar("SELECT org_id FROM notification_channels WHERE id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    let name = req.name.as_deref().map(str::trim);
    if name.is_some_and(str::is_empty) {
        return Err(ApiError::BadRequest("channel name is required".into()));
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

    Ok(Json(redact_secrets(row)))
}

/// Config keys holding credentials. They are write-only: delivery reads them from the database,
/// API responses (visible to every org member) never echo them back.
const SECRET_KEYS: [&str; 4] = ["secret", "password", "token", "bot_token"];

fn redact_secrets(mut ch: ChannelDto) -> ChannelDto {
    if let Some(obj) = ch.config.as_object_mut() {
        for key in SECRET_KEYS {
            if let Some(v) = obj.get_mut(key)
                && v.as_str().is_some_and(|s| !s.is_empty())
            {
                *v = serde_json::Value::String("********".into());
            }
        }
    }
    ch
}

/// Checks the fields each provider needs so a broken channel fails at save time with a clear
/// message instead of at the first real outage.
fn validate_channel_config(channel_type: &str, config: &serde_json::Value) -> Result<(), String> {
    let text = |key: &str| {
        config
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let require_url = |key: &str, label: &str| match text(key) {
        Some(u) if u.starts_with("http://") || u.starts_with("https://") => Ok(()),
        Some(_) => Err(format!("{label} must start with http:// or https://")),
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
            text("host").ok_or("SMTP host is required")?;
            text("from").ok_or("sender address is required")?;
            text("to").ok_or("recipient address is required")?;
            if let Some(port) = config.get("port")
                && !port.as_u64().is_some_and(|p| (1..=65_535).contains(&p))
            {
                return Err("SMTP port must be between 1 and 65535".into());
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

pub async fn delete_channel(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String =
        sqlx::query_scalar("SELECT org_id FROM notification_channels WHERE id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;

    auth.require_org_role(&org_id, OrgRole::Admin)?;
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
    let ch: ChannelDto = sqlx::query_as(
        "SELECT id, org_id, name, channel_type, config, enabled, created_at FROM notification_channels WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    auth.require_org_role(&ch.org_id, OrgRole::Admin)?;

    let event = AlertEvent {
        monitor_id: None,
        monitor_name: "Uptime Test".into(),
        org_id: ch.org_id,
        status: "test".into(),
        title: format!("Test alert from {}", ch.name),
        message: "This is a test notification from Uptime. Your integration is working.".into(),
        region: Some("system".into()),
        incident_id: None,
    };

    send_single(&state.http, &ch.channel_type, &ch.config, &event)
        .await
        .map_err(|e| ApiError::BadRequest(format!("delivery failed: {e}")))?;

    Ok(Json(serde_json::json!({ "ok": true })))
}
