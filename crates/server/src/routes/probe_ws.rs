//! `/ws/probe`: the WebSocket control plane probe workers connect to.

use crate::auth::bearer_token;
use crate::client_ip::ClientIp;
use crate::config::{PrivateTargets, is_weak_secret};
use crate::crypto::sha256_hex;
use crate::services::checks::ingest_check_results;
use crate::services::probe_hub::{
    ConnectedWorker, EGRESS_GUARD_CAPABILITY, assigned_monitor_ids, load_assignments_for_worker,
};
use crate::state::AppState;
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{State, WebSocketUpgrade};
use axum::http::header::AUTHORIZATION;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use pulsegrid_shared::net::is_public_ip;
use pulsegrid_shared::{CheckResultPayload, DashboardEvent, ProbeToServer, ServerToProbe};
use sqlx::postgres::PgQueryResult;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Notify, mpsc};
use tokio::time::{Instant, MissedTickBehavior, interval_at};
use tracing::{error, info, warn};
use uuid::Uuid;

/// Largest WebSocket message or frame a probe may send.
const MAX_MESSAGE_BYTES: usize = 1 << 20;
/// Most results taken in one batch (probes send at most 50).
const MAX_RESULTS_PER_BATCH: usize = 500;
/// How often the server pings a probe (probes also send a heartbeat every 15 s).
const PING_INTERVAL: Duration = Duration::from_secs(15);
/// A probe that sends nothing for this long is disconnected.
const IDLE_TIMEOUT: Duration = Duration::from_secs(45);
/// Messages queued for one probe before it counts as stalled and is dropped.
const SEND_QUEUE: usize = 256;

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
    ClientIp(client_ip): ClientIp,
    State(state): State<AppState>,
) -> Response {
    let Some(raw_token) = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(bearer_token)
    else {
        return (StatusCode::UNAUTHORIZED, "missing bearer worker token").into_response();
    };

    if !token_allowed_from(raw_token, client_ip, is_forwarded(&headers)) {
        warn!(
            %client_ip,
            "refused a placeholder or short worker token from outside the private network; set BOOTSTRAP_WORKER_TOKEN to a long random value"
        );
        return (StatusCode::UNAUTHORIZED, "invalid worker token").into_response();
    }

    let worker: WorkerAuthRow =
        match sqlx::query_as("SELECT id, org_id, name, region FROM workers WHERE token_hash = $1")
            .bind(sha256_hex(raw_token))
            .fetch_optional(&state.pool)
            .await
        {
            Ok(Some(worker)) => worker,
            Ok(None) => return (StatusCode::UNAUTHORIZED, "invalid worker token").into_response(),
            Err(e) => {
                error!(error = %e, "worker token lookup failed");
                return (StatusCode::SERVICE_UNAVAILABLE, "database unavailable").into_response();
            }
        };

    ws.max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle_probe_socket(socket, state, worker))
}

/// Weak tokens (the published placeholder, or shorter than 32 characters) authenticate only a
/// direct connection from a private network address, such as the bundled probe on the compose
/// network: never a public client, and never a request relayed by a reverse proxy.
fn token_allowed_from(token: &str, client_ip: IpAddr, forwarded: bool) -> bool {
    !is_weak_secret(token) || (!forwarded && !is_public_ip(client_ip))
}

/// Whether a reverse proxy relayed the request.
fn is_forwarded(headers: &HeaderMap) -> bool {
    ["x-forwarded-for", "x-real-ip", "forwarded"]
        .iter()
        .any(|name| headers.contains_key(*name))
}

async fn handle_probe_socket(socket: WebSocket, state: AppState, worker: WorkerAuthRow) {
    let (tx, rx) = mpsc::channel::<ServerToProbe>(SEND_QUEUE);
    let (ws_sink, ws_stream) = socket.split();
    let writer = tokio::spawn(write_messages(ws_sink, rx));
    let mut session = Session {
        state: &state,
        worker: &worker,
        conn_id: Uuid::new_v4(),
        tx,
        close: Arc::new(Notify::new()),
        egress_guard: false,
        synced: false,
    };

    if let Err(e) =
        sqlx::query("UPDATE workers SET online = TRUE, last_seen_at = NOW() WHERE id = $1")
            .bind(worker.id)
            .execute(&state.pool)
            .await
    {
        error!(worker_id = %worker.id, error = %e, "failed to mark worker online");
    }
    state.hub.register(session.hub_entry()).await;
    let _ = state.events_tx.send(DashboardEvent::WorkerPresenceChanged {
        org_id: worker.org_id.clone(),
        worker_id: worker.id,
        name: worker.name.clone(),
        region: worker.region.clone(),
        online: true,
    });
    info!(worker_id = %worker.id, name = %worker.name, region = %worker.region, "probe worker connected");

    session.run(ws_stream).await;
    let conn_id = session.conn_id;

    writer.abort();
    // Another live session of the same worker (a reconnect that beat this socket's close)
    // keeps it online.
    if state.hub.unregister(worker.id, conn_id).await {
        if let Err(e) =
            sqlx::query("UPDATE workers SET online = FALSE, last_seen_at = NOW() WHERE id = $1")
                .bind(worker.id)
                .execute(&state.pool)
                .await
        {
            error!(worker_id = %worker.id, error = %e, "failed to mark worker offline");
        }
        let _ = state.events_tx.send(DashboardEvent::WorkerPresenceChanged {
            org_id: worker.org_id.clone(),
            worker_id: worker.id,
            name: worker.name.clone(),
            region: worker.region.clone(),
            online: false,
        });
    }
    info!(worker_id = %worker.id, "probe worker disconnected");
}

async fn write_messages(
    mut sink: SplitSink<WebSocket, Message>,
    mut rx: mpsc::Receiver<ServerToProbe>,
) {
    while let Some(msg) = rx.recv().await {
        let text = match serde_json::to_string(&msg) {
            Ok(text) => text,
            Err(e) => {
                error!(error = %e, "failed to serialize probe message");
                continue;
            }
        };
        if sink.send(Message::Text(text.into())).await.is_err() {
            break;
        }
    }
}

/// One probe connection.
struct Session<'a> {
    state: &'a AppState,
    worker: &'a WorkerAuthRow,
    conn_id: Uuid,
    tx: mpsc::Sender<ServerToProbe>,
    close: Arc<Notify>,
    /// Whether the probe announced `egress_guard` in its Hello. Until then (and for older
    /// probes, which ignore `restrict_private_targets`) monitors that need it are withheld.
    egress_guard: bool,
    /// Whether the probe has its current assignments.
    synced: bool,
}

impl Session<'_> {
    fn hub_entry(&self) -> ConnectedWorker {
        ConnectedWorker {
            worker_id: self.worker.id,
            conn_id: self.conn_id,
            org_id: self.worker.org_id.clone(),
            region: self.worker.region.clone(),
            tx: self.tx.clone(),
            close: self.close.clone(),
            egress_guard: self.egress_guard,
        }
    }

    /// Serves the session until the socket closes, the probe goes quiet or stops reading, the
    /// hub asks it to close, or its worker is deleted. Assignments follow the probe's Hello (which
    /// tells whether it can enforce private-target restrictions); a probe that sends none, or
    /// whose load failed, gets them on the next ping.
    async fn run(&mut self, mut stream: SplitStream<WebSocket>) {
        let welcome = ServerToProbe::Welcome {
            worker_id: self.worker.id,
            worker_name: self.worker.name.clone(),
            region: self.worker.region.clone(),
            heartbeat_interval_secs: PING_INTERVAL.as_secs(),
        };
        if self.tx.try_send(welcome).is_err() {
            return;
        }

        let close = self.close.clone();
        let mut ping = interval_at(Instant::now() + PING_INTERVAL, PING_INTERVAL);
        ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut last_frame = Instant::now();
        loop {
            tokio::select! {
                _ = close.notified() => {
                    info!(worker_id = %self.worker.id, "closing probe session at the server's request");
                    return;
                }
                _ = ping.tick() => {
                    if last_frame.elapsed() >= IDLE_TIMEOUT {
                        warn!(worker_id = %self.worker.id, "probe sent nothing for 45 s; closing the session");
                        return;
                    }
                    let ping = ServerToProbe::Ping { ts: Utc::now().timestamp_millis() };
                    if self.tx.try_send(ping).is_err() {
                        warn!(worker_id = %self.worker.id, "probe stopped reading; closing the session");
                        return;
                    }
                    if !self.synced {
                        self.push_assignments().await;
                    }
                }
                frame = stream.next() => {
                    let Some(Ok(frame)) = frame else {
                        return;
                    };
                    last_frame = Instant::now();
                    match frame {
                        Message::Text(text) => {
                            if !self.handle_message(&text).await {
                                return;
                            }
                        }
                        Message::Close(_) => return,
                        _ => {}
                    }
                }
            }
        }
    }

    /// Queues the worker's current assignments.
    async fn push_assignments(&mut self) {
        self.synced = match load_assignments_for_worker(
            self.state,
            self.worker.org_id.as_deref(),
            &self.worker.region,
            self.egress_guard,
        )
        .await
        {
            Ok(assignments) => self
                .tx
                .try_send(ServerToProbe::SyncAssignments { assignments })
                .is_ok(),
            Err(e) => {
                error!(worker_id = %self.worker.id, error = %e, "failed to load monitor assignments");
                false
            }
        };
    }

    /// Handles one probe message; false closes the session.
    async fn handle_message(&mut self, text: &str) -> bool {
        let msg = match serde_json::from_str::<ProbeToServer>(text) {
            Ok(msg) => msg,
            Err(e) => {
                warn!(worker_id = %self.worker.id, error = %e, "invalid probe frame");
                return true;
            }
        };
        let state = self.state;
        let pool = &state.pool;
        match msg {
            ProbeToServer::Hello {
                version,
                hostname,
                capabilities,
                ..
            } => {
                let egress_guard = capabilities.iter().any(|c| c == EGRESS_GUARD_CAPABILITY);
                let updated = sqlx::query(
                    r#"
                    UPDATE workers
                    SET version = $2, hostname = $3, capabilities = $4, last_seen_at = NOW(), online = TRUE
                    WHERE id = $1
                    "#,
                )
                .bind(self.worker.id)
                .bind(version)
                .bind(hostname)
                .bind(serde_json::json!(capabilities))
                .execute(pool)
                .await;
                if !worker_still_exists(self.worker.id, updated) {
                    return false;
                }
                if self.worker.org_id.is_none()
                    && !egress_guard
                    && self.state.config.private_targets != PrivateTargets::All
                {
                    warn!(
                        worker_id = %self.worker.id,
                        name = %self.worker.name,
                        "this shared probe cannot enforce private-target restrictions (upgrade it): monitors of organizations that may not reach private networks are not assigned to it"
                    );
                }
                self.egress_guard = egress_guard;
                self.state.hub.register(self.hub_entry()).await;
                self.push_assignments().await;
                true
            }
            ProbeToServer::Heartbeat {
                active_monitors,
                spooled_results,
            } => {
                let updated = sqlx::query(
                    r#"
                    UPDATE workers
                    SET active_monitors = $2, spooled_results = $3, last_seen_at = NOW(), online = TRUE
                    WHERE id = $1
                    "#,
                )
                .bind(self.worker.id)
                .bind(i32::try_from(active_monitors).unwrap_or(i32::MAX))
                .bind(i32::try_from(spooled_results).unwrap_or(i32::MAX))
                .execute(pool)
                .await;
                worker_still_exists(self.worker.id, updated)
            }
            ProbeToServer::Pong { .. } => {
                let updated = sqlx::query("UPDATE workers SET last_seen_at = NOW() WHERE id = $1")
                    .bind(self.worker.id)
                    .execute(pool)
                    .await;
                worker_still_exists(self.worker.id, updated)
            }
            ProbeToServer::Results { batch_id, results } => {
                self.handle_results(batch_id, results).await
            }
        }
    }

    /// Stores a result batch and acknowledges it. A batch that hit a database error is left
    /// unacknowledged so the probe sends it again; results it is not assigned, or an oversized
    /// batch, are dropped on purpose and acknowledged so the probe does not resend them.
    async fn handle_results(&self, batch_id: Uuid, results: Vec<CheckResultPayload>) -> bool {
        let worker = self.worker;
        if results.len() > MAX_RESULTS_PER_BATCH {
            warn!(worker_id = %worker.id, count = results.len(), "dropping an oversized result batch");
            return self.acknowledge(batch_id, 0);
        }

        match sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM workers WHERE id = $1)")
            .bind(worker.id)
            .fetch_one(&self.state.pool)
            .await
        {
            Ok(true) => {}
            Ok(false) => {
                warn!(worker_id = %worker.id, "worker was deleted; closing probe connection");
                return false;
            }
            Err(e) => {
                warn!(worker_id = %worker.id, %batch_id, error = %e, "could not verify the worker; leaving the batch unacknowledged");
                return true;
            }
        }

        let ids: Vec<Uuid> = results.iter().map(|r| r.monitor_id).collect();
        let assigned = match assigned_monitor_ids(
            &self.state.pool,
            worker.org_id.as_deref(),
            &worker.region,
            &ids,
        )
        .await
        {
            Ok(assigned) => assigned,
            Err(e) => {
                warn!(worker_id = %worker.id, %batch_id, error = %e, "could not check result assignments; leaving the batch unacknowledged");
                return true;
            }
        };
        let results: Vec<CheckResultPayload> = results
            .into_iter()
            .filter(|r| assigned.contains(&r.monitor_id))
            .collect();

        match ingest_check_results(self.state, Some(worker.id), &worker.region, results).await {
            Ok(accepted) => self.acknowledge(batch_id, accepted),
            Err(e) => {
                warn!(worker_id = %worker.id, %batch_id, error = %e, "storing results failed; leaving the batch unacknowledged so the probe resends it");
                true
            }
        }
    }

    fn acknowledge(&self, batch_id: Uuid, accepted: usize) -> bool {
        if self
            .tx
            .try_send(ServerToProbe::Ack { batch_id, accepted })
            .is_err()
        {
            warn!(worker_id = %self.worker.id, "probe stopped reading; closing the session");
            return false;
        }
        true
    }
}

/// A worker deleted while connected keeps its socket (its token no longer authenticates a
/// reconnect): a status update that matched no row closes the session.
fn worker_still_exists(worker_id: Uuid, updated: Result<PgQueryResult, sqlx::Error>) -> bool {
    match updated {
        Ok(result) if result.rows_affected() == 0 => {
            warn!(%worker_id, "worker was deleted; closing probe connection");
            false
        }
        Ok(_) => true,
        Err(e) => {
            warn!(%worker_id, error = %e, "failed to update worker status");
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn placeholder_token_only_from_private_direct_connections() {
        let placeholder = "pgw_change_me_local_probe_token";
        // The bundled probe on the compose network.
        assert!(token_allowed_from(placeholder, ip("172.18.0.5"), false));
        assert!(token_allowed_from(placeholder, ip("127.0.0.1"), false));
        // Anyone on the internet, directly or through a reverse proxy.
        assert!(!token_allowed_from(placeholder, ip("8.8.4.4"), false));
        assert!(!token_allowed_from(placeholder, ip("10.0.0.2"), true));
        // Short tokens count as weak too.
        assert!(!token_allowed_from(
            "pgw_0123456789abcdef",
            ip("9.9.9.9"),
            false
        ));
        // Generated worker tokens work from anywhere.
        let generated = "pgw_3f9a1c0b7e2d4f6a8b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e";
        assert!(token_allowed_from(generated, ip("9.9.9.9"), true));
    }

    #[test]
    fn proxy_headers_mark_a_request_forwarded() {
        let mut headers = HeaderMap::new();
        assert!(!is_forwarded(&headers));
        headers.insert("x-forwarded-for", "9.9.9.9".parse().unwrap());
        assert!(is_forwarded(&headers));
    }
}
