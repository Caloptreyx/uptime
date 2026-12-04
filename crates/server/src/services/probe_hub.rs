//! Registry of connected probe workers and their monitor assignments.

use crate::config::{AppConfig, is_weak_secret};
use crate::crypto::sha256_hex;
use crate::services::outbound::org_may_reach_private;
use crate::state::AppState;
use pulsegrid_shared::{MonitorAssignment, MonitorConfig, ServerToProbe};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{Notify, RwLock, mpsc};
use tracing::{error, info, warn};
use uuid::Uuid;

/// Shortest spacing between two on-demand checks of one monitor.
pub const TRIGGER_COOLDOWN: Duration = Duration::from_secs(10);

/// Hello capability of probes that enforce `MonitorAssignment::restrict_private_targets`.
pub const EGRESS_GUARD_CAPABILITY: &str = "egress_guard";

/// The bootstrap worker token the compose files and `.env.example` used to ship.
const PLACEHOLDER_WORKER_TOKEN: &str = "pgw_change_me_local_probe_token";

/// `pg_advisory_xact_lock` key serializing the bootstrap worker setup of replicas that start
/// together; outside the `hashtext` range the per-monitor locks use.
const BOOTSTRAP_LOCK_KEY: i64 = 0x5047_424f_4f54_5354;

/// SQL condition on `monitors` selecting what a worker runs: `$1` is the worker's organization
/// (NULL for a shared worker, which runs every organization's monitors) and `$2` its region.
/// Assignment pushes and result acceptance both use it, so a worker can only report what it was
/// given.
macro_rules! assigned_to_worker_sql {
    () => {
        "paused = FALSE AND monitor_type <> 'heartbeat' \
         AND ($1::text IS NULL OR org_id = $1) \
         AND (cardinality(assigned_regions) = 0 OR $2 = ANY(assigned_regions))"
    };
}

/// What [`ProbeHub::trigger_now`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TriggerOutcome {
    /// Queued for every connected worker that runs the monitor.
    Sent,
    /// No connected worker runs the monitor (or it is paused, a heartbeat monitor, or gone).
    NoWorker,
    /// The monitor already had an on-demand check less than [`TRIGGER_COOLDOWN`] ago.
    CoolingDown,
}

/// One live probe session.
#[derive(Clone)]
pub struct ConnectedWorker {
    pub worker_id: Uuid,
    /// Identifies this session. A worker that reconnects before its old socket is noticed dead
    /// briefly has two, and each one removes only itself.
    pub conn_id: Uuid,
    pub org_id: Option<String>,
    pub region: String,
    pub tx: mpsc::Sender<ServerToProbe>,
    /// Signalled to make the session close its socket.
    pub close: Arc<Notify>,
    /// Whether the probe announced [`EGRESS_GUARD_CAPABILITY`] in its Hello.
    pub egress_guard: bool,
}

#[derive(Default, Clone)]
pub struct ProbeHub {
    /// Live sessions by connection id.
    connections: Arc<RwLock<HashMap<Uuid, ConnectedWorker>>>,
    /// When each monitor last got an on-demand check.
    last_triggered: Arc<Mutex<HashMap<Uuid, Instant>>>,
}

impl ProbeHub {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn register(&self, conn: ConnectedWorker) {
        self.connections.write().await.insert(conn.conn_id, conn);
    }

    /// Removes session `conn_id`; true when `worker_id` has no session left and is now offline.
    pub async fn unregister(&self, worker_id: Uuid, conn_id: Uuid) -> bool {
        remove_session(&mut *self.connections.write().await, worker_id, conn_id)
    }

    /// Number of connected workers.
    pub async fn connected_count(&self) -> usize {
        let connections = self.connections.read().await;
        connections
            .values()
            .map(|c| c.worker_id)
            .collect::<HashSet<_>>()
            .len()
    }

    /// Closes every session of `worker_id`: a deleted worker must stop receiving assignments.
    pub async fn disconnect(&self, worker_id: Uuid) {
        self.connections.write().await.retain(|_, c| {
            if c.worker_id == worker_id {
                c.close.notify_one();
                false
            } else {
                true
            }
        });
    }

    /// Pushes fresh assignments to the connected workers that can run `org_id`'s monitors: the
    /// shared workers and the organization's own. Never waits on a slow probe.
    pub async fn sync_org_workers(&self, state: &AppState, org_id: &str) {
        let targets: Vec<ConnectedWorker> = self
            .connections
            .read()
            .await
            .values()
            .filter(|c| c.org_id.as_deref().is_none_or(|o| o == org_id))
            .cloned()
            .collect();
        // Workers with the same organization, region and egress guard run the same list: load it
        // once.
        let mut loaded: HashMap<(Option<String>, String, bool), Vec<MonitorAssignment>> =
            HashMap::new();
        for conn in targets {
            let key = (conn.org_id.clone(), conn.region.clone(), conn.egress_guard);
            let cached = loaded.get(&key).cloned();
            let assignments = match cached {
                Some(assignments) => assignments,
                None => {
                    match load_assignments_for_worker(
                        state,
                        conn.org_id.as_deref(),
                        &conn.region,
                        conn.egress_guard,
                    )
                    .await
                    {
                        Ok(assignments) => {
                            loaded.insert(key, assignments.clone());
                            assignments
                        }
                        Err(e) => {
                            error!(worker_id = %conn.worker_id, error = %e, "failed to load monitor assignments");
                            continue;
                        }
                    }
                }
            };
            self.send_or_drop(&conn, ServerToProbe::SyncAssignments { assignments })
                .await;
        }
    }

    /// Asks the connected workers that run `monitor_id` for an immediate check, at most once per
    /// [`TRIGGER_COOLDOWN`] per monitor.
    pub async fn trigger_now(&self, state: &AppState, monitor_id: Uuid) -> TriggerOutcome {
        let monitor: Option<(String, Vec<String>)> = match sqlx::query_as(
            "SELECT org_id, assigned_regions FROM monitors WHERE id = $1 AND paused = FALSE AND monitor_type <> 'heartbeat'",
        )
        .bind(monitor_id)
        .fetch_optional(&state.pool)
        .await
        {
            Ok(monitor) => monitor,
            Err(e) => {
                error!(%monitor_id, error = %e, "failed to look up the monitor for an on-demand check");
                return TriggerOutcome::NoWorker;
            }
        };
        let Some((org_id, assigned_regions)) = monitor else {
            return TriggerOutcome::NoWorker;
        };

        let mut targets: Vec<ConnectedWorker> = self
            .connections
            .read()
            .await
            .values()
            .filter(|c| runs_monitor(c.org_id.as_deref(), &c.region, &org_id, &assigned_regions))
            .cloned()
            .collect();
        // Shared probes too old to enforce private-target restrictions do not run monitors that
        // need them (see `load_assignments_for_worker`).
        if targets
            .iter()
            .any(|c| c.org_id.is_none() && !c.egress_guard)
            && !org_may_reach_private(state, &org_id).await
        {
            targets.retain(|c| c.org_id.is_some() || c.egress_guard);
        }
        if targets.is_empty() {
            return TriggerOutcome::NoWorker;
        }

        let claimed = {
            let mut last = self
                .last_triggered
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            claim_trigger(&mut last, monitor_id, Instant::now())
        };
        if !claimed {
            return TriggerOutcome::CoolingDown;
        }

        let mut sent = false;
        for conn in &targets {
            sent |= self
                .send_or_drop(conn, ServerToProbe::TriggerNow { monitor_id })
                .await;
        }
        if sent {
            TriggerOutcome::Sent
        } else {
            TriggerOutcome::NoWorker
        }
    }

    /// Queues `msg` for one session without waiting. A session whose queue is full (a probe that
    /// stopped reading) or closed is dropped and told to close; the probe resyncs on reconnect.
    async fn send_or_drop(&self, conn: &ConnectedWorker, msg: ServerToProbe) -> bool {
        let reason = match conn.tx.try_send(msg) {
            Ok(()) => return true,
            Err(TrySendError::Full(_)) => "send queue full",
            Err(TrySendError::Closed(_)) => "session closed",
        };
        warn!(worker_id = %conn.worker_id, reason, "dropping probe session");
        self.connections.write().await.remove(&conn.conn_id);
        conn.close.notify_one();
        false
    }
}

/// Removes session `conn_id` and reports whether `worker_id` has no session left.
fn remove_session(
    connections: &mut HashMap<Uuid, ConnectedWorker>,
    worker_id: Uuid,
    conn_id: Uuid,
) -> bool {
    connections.remove(&conn_id);
    !connections.values().any(|c| c.worker_id == worker_id)
}

/// Whether a worker of `worker_org` (None: shared) in `worker_region` runs a monitor of
/// `monitor_org` assigned to `assigned_regions` (empty: every region). Mirrors
/// `assigned_to_worker_sql!` for monitors already known to be active probe checks.
fn runs_monitor(
    worker_org: Option<&str>,
    worker_region: &str,
    monitor_org: &str,
    assigned_regions: &[String],
) -> bool {
    worker_org.is_none_or(|o| o == monitor_org)
        && (assigned_regions.is_empty() || assigned_regions.iter().any(|r| r == worker_region))
}

/// Records an on-demand check of `monitor_id` at `now` unless the last one was less than
/// [`TRIGGER_COOLDOWN`] ago. Expired entries are forgotten so the map stays small.
fn claim_trigger(last: &mut HashMap<Uuid, Instant>, monitor_id: Uuid, now: Instant) -> bool {
    last.retain(|_, at| now.saturating_duration_since(*at) < TRIGGER_COOLDOWN);
    if last.contains_key(&monitor_id) {
        return false;
    }
    last.insert(monitor_id, now);
    true
}

#[derive(sqlx::FromRow)]
struct AssignmentRow {
    id: Uuid,
    org_id: String,
    name: String,
    config: serde_json::Value,
    interval_secs: i32,
    timeout_ms: i32,
    retries: i16,
    revision: i64,
}

/// The monitors a worker runs. On a shared worker, monitors of organizations that may not reach
/// private networks (`PRIVATE_TARGETS`) are flagged so the probe refuses internal targets; a
/// probe without `egress_guard` (older releases ignore the flag) does not get them at all.
pub async fn load_assignments_for_worker(
    state: &AppState,
    worker_org_id: Option<&str>,
    worker_region: &str,
    egress_guard: bool,
) -> Result<Vec<MonitorAssignment>, sqlx::Error> {
    let rows: Vec<AssignmentRow> = sqlx::query_as(concat!(
        "SELECT id, org_id, name, config, interval_secs, timeout_ms, retries, revision \
         FROM monitors WHERE ",
        assigned_to_worker_sql!()
    ))
    .bind(worker_org_id)
    .bind(worker_region)
    .fetch_all(&state.pool)
    .await?;

    let shared = worker_org_id.is_none();
    let mut may_reach_private: HashMap<String, bool> = HashMap::new();
    let mut assignments = Vec::with_capacity(rows.len());
    for row in rows {
        let config = match serde_json::from_value::<MonitorConfig>(row.config) {
            Ok(config) => config,
            Err(e) => {
                warn!(monitor_id = %row.id, error = %e, "skipping monitor with an unreadable config");
                continue;
            }
        };
        let restrict_private_targets = if shared {
            let cached = may_reach_private.get(&row.org_id).copied();
            let allowed = match cached {
                Some(allowed) => allowed,
                None => {
                    let allowed = org_may_reach_private(state, &row.org_id).await;
                    may_reach_private.insert(row.org_id.clone(), allowed);
                    allowed
                }
            };
            !allowed
        } else {
            false
        };
        if restrict_private_targets && !egress_guard {
            continue;
        }
        assignments.push(MonitorAssignment {
            monitor_id: row.id,
            name: row.name,
            config,
            interval_secs: row.interval_secs.max(5) as u64,
            timeout_ms: row.timeout_ms.max(500) as u64,
            retries: row.retries.clamp(0, 5) as u8,
            revision: row.revision,
            restrict_private_targets,
        });
    }
    Ok(assignments)
}

/// Of `monitor_ids`, those the worker is assigned: results for anything else (another
/// organization's monitors, heartbeat monitors, other regions) are not accepted from it.
pub async fn assigned_monitor_ids(
    pool: &PgPool,
    worker_org_id: Option<&str>,
    worker_region: &str,
    monitor_ids: &[Uuid],
) -> Result<HashSet<Uuid>, sqlx::Error> {
    let ids: Vec<Uuid> = sqlx::query_scalar(concat!(
        "SELECT id FROM monitors WHERE id = ANY($3) AND ",
        assigned_to_worker_sql!()
    ))
    .bind(worker_org_id)
    .bind(worker_region)
    .bind(monitor_ids)
    .fetch_all(pool)
    .await?;
    Ok(ids.into_iter().collect())
}

/// Keeps the global probe worker configured by `BOOTSTRAP_WORKER_*` as one row flagged
/// `bootstrap`: a new token replaces the old one, and unsetting the token removes the worker.
/// Workers still holding the token the compose files used to ship are revoked either way.
pub async fn ensure_bootstrap_worker(pool: &PgPool, config: &AppConfig) {
    let result = match (
        &config.bootstrap_worker_name,
        &config.bootstrap_worker_region,
        &config.bootstrap_worker_token,
    ) {
        (Some(name), Some(region), Some(token)) => {
            if is_weak_secret(token) {
                warn!(
                    "BOOTSTRAP_WORKER_TOKEN is the published placeholder or shorter than 32 characters: \
                     the bundled probe is only accepted from private network addresses. Set \
                     BOOTSTRAP_WORKER_TOKEN to a long random value (for example `openssl rand -hex 32`) \
                     for both the server and the probe"
                );
            }
            upsert_bootstrap_worker(pool, name, &region.to_lowercase(), token).await
        }
        _ => remove_bootstrap_worker(pool).await,
    };
    if let Err(e) = result {
        error!(error = %e, "failed to set up the bootstrap probe worker");
    }
}

async fn upsert_bootstrap_worker(
    pool: &PgPool,
    name: &str,
    region: &str,
    token: &str,
) -> Result<(), sqlx::Error> {
    let token_hash = sha256_hex(token);
    let token_prefix: String = token.chars().take(12).collect();
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(BOOTSTRAP_LOCK_KEY)
        .execute(&mut *tx)
        .await?;

    // First start with the `bootstrap` flag: adopt the global worker earlier versions seeded
    // (the one holding the current token, else the newest under this name). The other rows under
    // this name hold tokens the operator has since replaced, which those versions never revoked.
    let adopted: Option<Uuid> = sqlx::query_scalar(
        r#"
        UPDATE workers SET bootstrap = TRUE
        WHERE id = (
            SELECT id FROM workers
            WHERE org_id IS NULL AND (name = $1 OR token_hash = $2)
            ORDER BY (token_hash = $2) DESC, created_at DESC
            LIMIT 1
        )
          AND NOT EXISTS (SELECT 1 FROM workers WHERE bootstrap)
        RETURNING id
        "#,
    )
    .bind(name)
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;
    if adopted.is_some() {
        let revoked =
            sqlx::query("DELETE FROM workers WHERE org_id IS NULL AND name = $1 AND NOT bootstrap")
                .bind(name)
                .execute(&mut *tx)
                .await?
                .rows_affected();
        if revoked > 0 {
            warn!(
                revoked,
                "revoked bootstrap probe workers holding earlier BOOTSTRAP_WORKER_TOKEN values"
            );
        }
    }

    sqlx::query(
        r#"
        INSERT INTO workers (org_id, name, region, token_hash, token_prefix, bootstrap)
        VALUES (NULL, $1, $2, $3, $4, TRUE)
        ON CONFLICT (bootstrap) WHERE bootstrap DO UPDATE
        SET org_id = NULL,
            name = EXCLUDED.name,
            region = EXCLUDED.region,
            token_hash = EXCLUDED.token_hash,
            token_prefix = EXCLUDED.token_prefix
        "#,
    )
    .bind(name)
    .bind(region)
    .bind(&token_hash)
    .bind(&token_prefix)
    .execute(&mut *tx)
    .await?;

    revoke_placeholder_workers(&mut tx).await?;
    tx.commit().await?;
    info!(%name, %region, "ensured bootstrap global probe worker");
    Ok(())
}

async fn remove_bootstrap_worker(pool: &PgPool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let removed = sqlx::query("DELETE FROM workers WHERE bootstrap")
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if removed > 0 {
        info!("BOOTSTRAP_WORKER_TOKEN is not set: removed the bootstrap probe worker");
    }
    revoke_placeholder_workers(&mut tx).await?;
    tx.commit().await
}

/// Deletes workers holding the published placeholder token, unless it is the configured
/// bootstrap token (then the weak-token rule in `/ws/probe` keeps it on private networks).
async fn revoke_placeholder_workers(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
) -> Result<(), sqlx::Error> {
    let revoked = sqlx::query("DELETE FROM workers WHERE token_hash = $1 AND NOT bootstrap")
        .bind(sha256_hex(PLACEHOLDER_WORKER_TOKEN))
        .execute(&mut **tx)
        .await?
        .rows_affected();
    if revoked > 0 {
        warn!(
            revoked,
            "revoked probe workers using the published placeholder token"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(worker_id: Uuid) -> ConnectedWorker {
        let (tx, _rx) = mpsc::channel(1);
        ConnectedWorker {
            worker_id,
            conn_id: Uuid::new_v4(),
            org_id: None,
            region: "eu".into(),
            tx,
            close: Arc::new(Notify::new()),
            egress_guard: true,
        }
    }

    #[test]
    fn old_session_ending_keeps_the_new_one_registered() {
        let worker = Uuid::new_v4();
        let old = session(worker);
        let new = session(worker);
        let mut connections = HashMap::new();
        connections.insert(old.conn_id, old.clone());
        connections.insert(new.conn_id, new.clone());

        // The stale socket closes after the probe already reconnected: the worker stays online.
        assert!(!remove_session(&mut connections, worker, old.conn_id));
        assert!(connections.contains_key(&new.conn_id));
        // A session the hub already dropped (stalled queue) changes nothing either.
        assert!(!remove_session(&mut connections, worker, old.conn_id));
        assert!(connections.contains_key(&new.conn_id));
        // The last session ending takes the worker offline.
        assert!(remove_session(&mut connections, worker, new.conn_id));
        assert!(connections.is_empty());
    }

    #[test]
    fn trigger_cooldown_is_per_monitor() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let t0 = Instant::now();
        let mut last = HashMap::new();
        assert!(claim_trigger(&mut last, a, t0));
        assert!(!claim_trigger(&mut last, a, t0 + Duration::from_secs(5)));
        assert!(claim_trigger(&mut last, b, t0 + Duration::from_secs(5)));
        assert!(claim_trigger(&mut last, a, t0 + TRIGGER_COOLDOWN));
        // Expired entries are pruned instead of accumulating.
        assert!(claim_trigger(&mut last, b, t0 + Duration::from_secs(60)));
        assert_eq!(last.len(), 1);
    }

    #[test]
    fn triggers_reach_only_workers_that_run_the_monitor() {
        let everywhere: Vec<String> = Vec::new();
        let eu_only = vec!["eu".to_string()];
        assert!(runs_monitor(None, "us", "org-a", &everywhere));
        assert!(runs_monitor(Some("org-a"), "eu", "org-a", &eu_only));
        assert!(!runs_monitor(Some("org-b"), "eu", "org-a", &everywhere));
        assert!(!runs_monitor(None, "us", "org-a", &eu_only));
    }
}
