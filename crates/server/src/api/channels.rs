use crate::AppState;
use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::notify::{AlertEvent, send_single};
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

    Ok(Json(rows))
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

    Ok(Json(row))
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
        monitor_name: "PulseGrid Test".into(),
        org_id: ch.org_id,
        status: "test".into(),
        title: format!("Test Alert — {}", ch.name),
        message: "This is a test notification from PulseGrid. Your integration is working!".into(),
        region: Some("system".into()),
        incident_id: None,
    };

    send_single(&state.http, &ch.channel_type, &ch.config, &event)
        .await
        .map_err(|e| ApiError::BadRequest(format!("delivery failed: {e}")))?;

    Ok(Json(serde_json::json!({ "ok": true })))
}
