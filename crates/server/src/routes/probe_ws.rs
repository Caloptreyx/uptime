//! `/ws/probe`: the WebSocket control plane probe workers connect to.

use crate::crypto::sha256_hex;
use crate::services::checks::ingest_check_results;
use crate::services::probe_hub::{ConnectedWorker, load_assignments_for_worker};
use crate::state::AppState;
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{State, WebSocketUpgrade};
use axum::http::header::AUTHORIZATION;
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use futures_util::{SinkExt, StreamExt};
use pulsegrid_shared::{DashboardEvent, ProbeToServer, ServerToProbe};
use tokio::sync::mpsc;
use tracing::{info, warn};
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct WorkerAuthRow {
    id: Uuid,
    org_id: Option<String>,
    name: String,
    region: String,
}

pub async fn ws_probe_handler(
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> impl IntoResponse {
    let token = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(str::trim);

    let Some(raw_token) = token else {
        return (StatusCode::UNAUTHORIZED, "missing bearer worker token").into_response();
    };

    let token_hash = sha256_hex(raw_token);
    let worker: Option<WorkerAuthRow> = sqlx::query_as(
        "SELECT id, org_id, name, region FROM workers WHERE token_hash = $1",
    )
    .bind(&token_hash)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    let Some(worker) = worker else {
        return (StatusCode::UNAUTHORIZED, "invalid worker token").into_response();
    };

    ws.on_upgrade(move |socket| handle_probe_socket(socket, state, worker))
}

async fn handle_probe_socket(socket: WebSocket, state: AppState, worker: WorkerAuthRow) {
    let (mut ws_sink, mut ws_stream) = socket.split();
    let (tx, mut rx) = mpsc::channel::<ServerToProbe>(256);

    let _ = sqlx::query("UPDATE workers SET online = TRUE, last_seen_at = NOW() WHERE id = $1")
        .bind(worker.id)
        .execute(&state.pool)
        .await;

    state
        .hub
        .register(ConnectedWorker {
            worker_id: worker.id,
            org_id: worker.org_id.clone(),
            name: worker.name.clone(),
            region: worker.region.clone(),
            tx: tx.clone(),
        })
        .await;

    let _ = state.events_tx.send(DashboardEvent::WorkerPresenceChanged {
        org_id: worker.org_id.clone(),
        worker_id: worker.id,
        name: worker.name.clone(),
        region: worker.region.clone(),
        online: true,
    });

    info!(worker_id = %worker.id, name = %worker.name, region = %worker.region, "probe worker connected");

    // Send Welcome + immediate assignment sync
    let _ = tx
        .send(ServerToProbe::Welcome {
            worker_id: worker.id,
            worker_name: worker.name.clone(),
            region: worker.region.clone(),
            heartbeat_interval_secs: 15,
        })
        .await;

    if let Ok(assignments) =
        load_assignments_for_worker(&state.pool, worker.org_id.as_deref(), &worker.region).await
    {
        let _ = tx
            .send(ServerToProbe::SyncAssignments { assignments })
            .await;
    }

    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if let Ok(text) = serde_json::to_string(&msg)
                && ws_sink.send(Message::Text(text.into())).await.is_err()
            {
                break;
            }
        }
    });

    while let Some(Ok(frame)) = ws_stream.next().await {
        match frame {
            Message::Text(text) => match serde_json::from_str::<ProbeToServer>(&text) {
                Ok(ProbeToServer::Hello {
                    version,
                    hostname,
                    capabilities,
                    ..
                }) => {
                    let _ = sqlx::query(
                        r#"
                        UPDATE workers
                        SET version = $2, hostname = $3, capabilities = $4, last_seen_at = NOW(), online = TRUE
                        WHERE id = $1
                        "#,
                    )
                    .bind(worker.id)
                    .bind(version)
                    .bind(hostname)
                    .bind(serde_json::json!(capabilities))
                    .execute(&state.pool)
                    .await;
                }
                Ok(ProbeToServer::Heartbeat {
                    active_monitors,
                    spooled_results,
                }) => {
                    let _ = sqlx::query(
                        r#"
                        UPDATE workers
                        SET active_monitors = $2, spooled_results = $3, last_seen_at = NOW(), online = TRUE
                        WHERE id = $1
                        "#,
                    )
                    .bind(worker.id)
                    .bind(active_monitors as i32)
                    .bind(spooled_results as i32)
                    .execute(&state.pool)
                    .await;
                }
                Ok(ProbeToServer::Results { batch_id, results }) => {
                    // A worker deleted while connected keeps its socket open: stop taking its
                    // results and close it (its token no longer authenticates a reconnect).
                    let still_registered: bool =
                        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM workers WHERE id = $1)")
                            .bind(worker.id)
                            .fetch_one(&state.pool)
                            .await
                            .unwrap_or(true);
                    if !still_registered {
                        warn!(worker_id = %worker.id, "worker was deleted; closing probe connection");
                        break;
                    }
                    // Org-scoped workers may only report results for their own org's monitors.
                    let results: Vec<_> = match worker.org_id.as_deref() {
                        Some(org_id) => {
                            let ids: Vec<Uuid> = results.iter().map(|r| r.monitor_id).collect();
                            let allowed: Vec<Uuid> = sqlx::query_scalar(
                                "SELECT id FROM monitors WHERE id = ANY($1) AND org_id = $2",
                            )
                            .bind(&ids)
                            .bind(org_id)
                            .fetch_all(&state.pool)
                            .await
                            .unwrap_or_default();
                            results
                                .into_iter()
                                .filter(|r| allowed.contains(&r.monitor_id))
                                .collect()
                        }
                        None => results,
                    };
                    let accepted = ingest_check_results(
                        &state,
                        Some(worker.id),
                        &worker.region,
                        results,
                    )
                    .await;
                    let _ = tx.send(ServerToProbe::Ack { batch_id, accepted }).await;
                }
                Ok(ProbeToServer::Pong { .. }) => {
                    let _ = sqlx::query("UPDATE workers SET last_seen_at = NOW() WHERE id = $1")
                        .bind(worker.id)
                        .execute(&state.pool)
                        .await;
                }
                Err(e) => warn!(worker_id = %worker.id, error = %e, "invalid probe frame"),
            },
            Message::Close(_) => break,
            _ => {}
        }
    }

    writer.abort();
    state.hub.unregister(worker.id).await;
    let _ = sqlx::query("UPDATE workers SET online = FALSE, last_seen_at = NOW() WHERE id = $1")
        .bind(worker.id)
        .execute(&state.pool)
        .await;

    let _ = state.events_tx.send(DashboardEvent::WorkerPresenceChanged {
        org_id: worker.org_id,
        worker_id: worker.id,
        name: worker.name,
        region: worker.region,
        online: false,
    });
    info!(worker_id = %worker.id, "probe worker disconnected");
}
