//! Background loops started once at boot.

use crate::services::{heartbeats, maintenance};
use crate::state::AppState;
use std::time::Duration;
use tracing::warn;

/// Starts the heartbeat (dead-man's switch) and maintenance window watchers.
pub fn spawn_all(state: &AppState) {
    let hb = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(10));
        loop {
            tick.tick().await;
            if let Err(e) = heartbeats::evaluate_overdue_heartbeats(&hb).await {
                warn!(error = %e, "heartbeat watcher pass failed");
            }
        }
    });

    let mw = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        loop {
            tick.tick().await;
            if let Err(e) = maintenance::sync_maintenance_windows(&mw).await {
                warn!(error = %e, "maintenance watcher pass failed");
            }
        }
    });
}
