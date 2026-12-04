//! Background loops started once at boot. With several replicas only the one holding the
//! watcher lock runs them, so overdue heartbeats and maintenance transitions are not processed
//! twice.

use crate::routes::status_pages::public::prune_auth_attempts;
use crate::services::{heartbeats, maintenance};
use crate::state::AppState;
use sqlx::{Connection, PgConnection};
use std::time::Duration;
use tokio::time::{MissedTickBehavior, interval};
use tracing::{info, warn};

/// Session-level advisory lock held by the replica that runs the watchers; outside the
/// `hashtext` range the per-monitor locks use.
const WATCHER_LOCK_KEY: i64 = 0x5047_5741_5443_4852;
/// How often a replica without the lock retries, and the leader checks its lock connection.
const LEADER_CHECK: Duration = Duration::from_secs(30);
const HEARTBEAT_EVERY: Duration = Duration::from_secs(10);
const MAINTENANCE_EVERY: Duration = Duration::from_secs(15);
const PRUNE_EVERY: Duration = Duration::from_secs(600);

/// Starts the heartbeat (dead-man's switch) and maintenance window watchers.
pub fn spawn_all(state: &AppState) {
    let state = state.clone();
    tokio::spawn(async move {
        loop {
            match take_watcher_lock(&state.config.database_url).await {
                Ok(Some(lock)) => {
                    info!("this replica runs the background watchers");
                    run_watchers(&state, lock).await;
                }
                Ok(None) => {}
                Err(e) => warn!(error = %e, "could not take the watcher lock"),
            }
            tokio::time::sleep(LEADER_CHECK).await;
        }
    });
}

/// Opens a dedicated connection and takes the watcher lock on it; `None` while another replica
/// holds it. The lock lasts as long as the connection. Short server-side TCP keepalives make
/// Postgres drop the session of a replica whose host vanished, so the lock does not stay held
/// for hours.
async fn take_watcher_lock(database_url: &str) -> Result<Option<PgConnection>, sqlx::Error> {
    let mut conn = PgConnection::connect(database_url).await?;
    sqlx::query(
        "SELECT set_config('tcp_keepalives_idle', '30', false), \
                set_config('tcp_keepalives_interval', '10', false), \
                set_config('tcp_keepalives_count', '3', false)",
    )
    .execute(&mut conn)
    .await?;
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(WATCHER_LOCK_KEY)
        .fetch_one(&mut conn)
        .await?;
    if locked {
        Ok(Some(conn))
    } else {
        let _ = conn.close().await;
        Ok(None)
    }
}

/// Runs the watchers until the connection holding the watcher lock fails.
async fn run_watchers(state: &AppState, mut lock: PgConnection) {
    let mut heartbeat_tick = interval(HEARTBEAT_EVERY);
    let mut maintenance_tick = interval(MAINTENANCE_EVERY);
    let mut prune_tick = interval(PRUNE_EVERY);
    let mut lock_tick = interval(LEADER_CHECK);
    for tick in [
        &mut heartbeat_tick,
        &mut maintenance_tick,
        &mut prune_tick,
        &mut lock_tick,
    ] {
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    }

    loop {
        tokio::select! {
            _ = heartbeat_tick.tick() => {
                if let Err(e) = heartbeats::evaluate_overdue_heartbeats(state).await {
                    warn!(error = %e, "heartbeat watcher pass failed");
                }
            }
            _ = maintenance_tick.tick() => {
                if let Err(e) = maintenance::sync_maintenance_windows(state).await {
                    warn!(error = %e, "maintenance watcher pass failed");
                }
            }
            _ = prune_tick.tick() => {
                if let Err(e) = prune_auth_attempts(&state.pool).await {
                    warn!(error = %e, "failed to prune status page unlock attempts");
                }
            }
            _ = lock_tick.tick() => {
                if let Err(e) = lock.ping().await {
                    warn!(error = %e, "lost the connection holding the watcher lock; retrying");
                    return;
                }
            }
        }
    }
}
