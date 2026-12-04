//! `/api/v1/heartbeat/{token}`: public push endpoint for heartbeat / cron monitors.

use crate::error::{ApiError, ApiResult};
use crate::services::checks::ingest_check_results;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::Utc;
use pulsegrid_shared::{CheckResultPayload, CheckStatus};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Debug, Deserialize, Default)]
pub struct HeartbeatIngestQuery {
    pub status: Option<String>,
    pub msg: Option<String>,
    pub duration_ms: Option<f32>,
}

/// Public Heartbeat / Cron Push ingest endpoint (`GET` or `POST /api/v1/heartbeat/{token}`).
pub async fn ingest_heartbeat(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(q): Query<HeartbeatIngestQuery>,
    body: Option<Json<serde_json::Value>>,
) -> ApiResult<Json<serde_json::Value>> {
    let monitor_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM monitors WHERE heartbeat_token = $1 AND monitor_type = 'heartbeat' AND paused = FALSE",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?;

    let Some(monitor_id) = monitor_id else {
        return Err(ApiError::NotFound("unknown or paused heartbeat token".into()));
    };

    let status = match q.status.as_deref().map(str::to_lowercase).as_deref() {
        Some("down") | Some("fail") | Some("error") => CheckStatus::Down,
        Some("degraded") | Some("warn") => CheckStatus::Degraded,
        _ => CheckStatus::Up,
    };

    let now = Utc::now();
    let payload_meta = body
        .map(|Json(v)| v)
        .unwrap_or_else(|| serde_json::json!({ "msg": q.msg }));

    let _ = sqlx::query(
        "UPDATE monitors SET last_heartbeat_at = $2, last_heartbeat_payload = $3 WHERE id = $1",
    )
    .bind(monitor_id)
    .bind(now)
    .bind(&payload_meta)
    .execute(&state.pool)
    .await;

    let check = CheckResultPayload {
        id: Uuid::new_v4(),
        monitor_id,
        checked_at: now,
        status,
        latency_ms: q.duration_ms.unwrap_or(0.0),
        timings: Default::default(),
        status_code: Some(200),
        error: if status == CheckStatus::Down {
            Some(q.msg.unwrap_or_else(|| "Heartbeat reported failure".into()))
        } else {
            None
        },
        metadata: payload_meta,
    };

    ingest_check_results(
        &state,
        None,
        "heartbeat",
        vec![check],
    )
    .await;

    Ok(Json(serde_json::json!({
        "ok": true,
        "monitor_id": monitor_id,
        "recorded_at": now,
        "status": status.as_str(),
    })))
}
