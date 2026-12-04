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

/// Largest accepted push body (applied to the route with `DefaultBodyLimit`).
pub const MAX_BODY_BYTES: usize = 16 * 1024;

#[derive(Debug, Deserialize, Default)]
pub struct HeartbeatIngestQuery {
    pub status: Option<String>,
    pub msg: Option<String>,
    pub duration_ms: Option<f32>,
}

/// `duration_ms` as the check latency: absent is 0. NaN, infinite and negative values are
/// rejected, since they would poison the monitor's latency averages.
fn parse_duration_ms(duration_ms: Option<f32>) -> ApiResult<f32> {
    match duration_ms {
        None => Ok(0.0),
        Some(ms) if ms.is_finite() && ms >= 0.0 => Ok(ms),
        Some(_) => Err(ApiError::BadRequest(
            "duration_ms must be a finite, non-negative number of milliseconds".into(),
        )),
    }
}

/// Check metadata for a push: the query's `msg` and the request body under `payload`, so nothing
/// a client sends can pose as probe data (`days_remaining`, `tls`, ...).
fn heartbeat_metadata(body: Option<serde_json::Value>, msg: Option<&str>) -> serde_json::Value {
    match body {
        Some(payload) => serde_json::json!({ "msg": msg, "payload": payload }),
        None => serde_json::json!({ "msg": msg }),
    }
}

/// Public Heartbeat / Cron Push ingest endpoint (`GET` or `POST /api/v1/heartbeat/{token}`).
pub async fn ingest_heartbeat(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(q): Query<HeartbeatIngestQuery>,
    body: Option<Json<serde_json::Value>>,
) -> ApiResult<Json<serde_json::Value>> {
    let latency_ms = parse_duration_ms(q.duration_ms)?;

    let monitor_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM monitors WHERE heartbeat_token = $1 AND monitor_type = 'heartbeat' AND paused = FALSE",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?;

    let Some(monitor_id) = monitor_id else {
        return Err(ApiError::NotFound(
            "unknown or paused heartbeat token".into(),
        ));
    };

    let status = match q.status.as_deref().map(str::to_lowercase).as_deref() {
        Some("down") | Some("fail") | Some("error") => CheckStatus::Down,
        Some("degraded") | Some("warn") => CheckStatus::Degraded,
        _ => CheckStatus::Up,
    };

    let now = Utc::now();
    let metadata = heartbeat_metadata(body.map(|Json(v)| v), q.msg.as_deref());

    // A ping less than a second after the last recorded one that reports the same status is
    // acknowledged but not recorded, so a looping client cannot flood the check history.
    let recorded = sqlx::query(
        r#"
        UPDATE monitors
        SET last_heartbeat_at = $2, last_heartbeat_payload = $3
        WHERE id = $1
          AND (
              last_heartbeat_at IS NULL
              OR last_heartbeat_at <= $2 - INTERVAL '1 second'
              OR (
                  SELECT s.status FROM monitor_region_state s
                  WHERE s.monitor_id = $1 AND s.region = 'heartbeat' AND s.worker_id IS NULL
              ) IS DISTINCT FROM $4
          )
        "#,
    )
    .bind(monitor_id)
    .bind(now)
    .bind(&metadata)
    .bind(status.as_str())
    .execute(&state.pool)
    .await?
    .rows_affected()
        > 0;
    if !recorded {
        return Ok(Json(serde_json::json!({
            "ok": true,
            "monitor_id": monitor_id,
            "status": status.as_str(),
            "ignored": true,
            "reason": "previous ping less than 1 second ago",
        })));
    }

    let check = CheckResultPayload {
        id: Uuid::new_v4(),
        monitor_id,
        checked_at: now,
        status,
        latency_ms,
        timings: Default::default(),
        status_code: Some(200),
        error: if status == CheckStatus::Down {
            Some(q.msg.unwrap_or_else(|| "Heartbeat reported failure".into()))
        } else {
            None
        },
        metadata,
    };

    ingest_check_results(&state, None, "heartbeat", vec![check]).await?;

    Ok(Json(serde_json::json!({
        "ok": true,
        "monitor_id": monitor_id,
        "recorded_at": now,
        "status": status.as_str(),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn push_body_cannot_pose_as_certificate_data() {
        let body = serde_json::json!({ "days_remaining": 0, "issuer": "x", "tls": { "days_remaining": 0 } });
        let meta = heartbeat_metadata(Some(body), Some("nightly backup"));
        assert!(meta.get("days_remaining").is_none());
        assert!(meta.get("tls").is_none());
        assert_eq!(meta["payload"]["days_remaining"], serde_json::json!(0));
        assert_eq!(meta["msg"], serde_json::json!("nightly backup"));
        // Without a body the shape stays `{ "msg": ... }`.
        assert_eq!(
            heartbeat_metadata(None, None),
            serde_json::json!({ "msg": null })
        );
    }

    #[test]
    fn duration_must_be_finite_and_non_negative() {
        assert_eq!(parse_duration_ms(None).unwrap(), 0.0);
        assert_eq!(parse_duration_ms(Some(1250.5)).unwrap(), 1250.5);
        assert!(parse_duration_ms(Some(f32::NAN)).is_err());
        assert!(parse_duration_ms(Some(f32::INFINITY)).is_err());
        assert!(parse_duration_ms(Some(-1.0)).is_err());
    }
}
