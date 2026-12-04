//! `GET /health`: liveness plus database reachability, for Docker and load balancers.

use crate::state::AppState;
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use std::time::{Duration, Instant};

pub async fn health(State(state): State<AppState>) -> (StatusCode, Json<serde_json::Value>) {
    let start = Instant::now();
    let db_check = tokio::time::timeout(
        Duration::from_secs(3),
        sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&state.pool),
    )
    .await;
    let db_ms = (start.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;

    match db_check {
        Ok(Ok(_)) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "ok": true,
                "service": "uptime-server",
                "database": "connected",
                "db_ms": db_ms,
                "connected_workers": state.hub.connected_count().await,
            })),
        ),
        Ok(Err(err)) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "ok": false,
                "service": "uptime-server",
                "database": "error",
                "db_ms": db_ms,
                "error": err.to_string(),
            })),
        ),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "ok": false,
                "service": "uptime-server",
                "database": "timeout",
                "db_ms": db_ms,
            })),
        ),
    }
}
