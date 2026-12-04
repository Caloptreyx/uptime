//! Dead-man's switch for passive heartbeat / cron push monitors.

use crate::services::checks::ingest_check_results;
use crate::services::maintenance::window_covers_monitor_sql;
use crate::state::AppState;
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckResultPayload, CheckStatus, MonitorConfig};
use tracing::info;
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct HeartbeatMonitorRow {
    id: Uuid,
    name: String,
    config: serde_json::Value,
    last_heartbeat_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

/// Seconds without a ping before a heartbeat monitor is down. Saturates instead of overflowing
/// for huge configured intervals.
fn heartbeat_deadline_secs(expected_interval_secs: u64, grace_secs: u64) -> i64 {
    i64::try_from(expected_interval_secs.saturating_add(grace_secs)).unwrap_or(i64::MAX)
}

pub async fn evaluate_overdue_heartbeats(
    state: &AppState,
) -> anyhow::Result<()> {
    // Monitors already down need no second miss, and monitors in maintenance are not judged.
    let rows: Vec<HeartbeatMonitorRow> = sqlx::query_as(concat!(
        "SELECT m.id, m.name, m.config, m.last_heartbeat_at, m.created_at \
         FROM monitors m \
         WHERE m.monitor_type = 'heartbeat' AND m.paused = FALSE AND m.status <> 'down' \
           AND NOT EXISTS (SELECT 1 FROM maintenance_windows w WHERE ",
        window_covers_monitor_sql!(),
        ")"
    ))
    .fetch_all(&state.pool)
    .await?;

    let now = Utc::now();
    for row in rows {
        let Ok(MonitorConfig::Heartbeat(cfg)) = serde_json::from_value::<MonitorConfig>(row.config)
        else {
            continue;
        };
        let baseline = row.last_heartbeat_at.unwrap_or(row.created_at);
        let deadline_secs = heartbeat_deadline_secs(cfg.expected_interval_secs, cfg.grace_secs);
        let elapsed = (now - baseline).num_seconds();
        if elapsed <= deadline_secs {
            continue;
        }

        info!(monitor_id = %row.id, name = %row.name, elapsed, deadline_secs, "heartbeat overdue");
        let payload = CheckResultPayload {
            id: Uuid::new_v4(),
            monitor_id: row.id,
            checked_at: now,
            status: CheckStatus::Down,
            latency_ms: 0.0,
            timings: Default::default(),
            status_code: None,
            error: Some(format!(
                "Missed heartbeat: last beat {elapsed}s ago (limit {deadline_secs}s)"
            )),
            metadata: serde_json::json!({
                "elapsed_secs": elapsed,
                "deadline_secs": deadline_secs,
            }),
        };
        ingest_check_results(state, None, "heartbeat", vec![payload]).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deadline_saturates_instead_of_overflowing() {
        assert_eq!(heartbeat_deadline_secs(300, 60), 360);
        assert_eq!(heartbeat_deadline_secs(u64::MAX, 60), i64::MAX);
        assert_eq!(heartbeat_deadline_secs(i64::MAX as u64, 1), i64::MAX);
    }
}
