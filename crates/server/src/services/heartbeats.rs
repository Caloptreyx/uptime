//! Dead-man's switch for passive heartbeat / cron push monitors.

use crate::services::checks::{ingest_check_results, is_monitor_in_maintenance};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckResultPayload, CheckStatus, MonitorConfig};
use tracing::{error, info};
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct HeartbeatMonitorRow {
    id: Uuid,
    org_id: String,
    name: String,
    config: serde_json::Value,
    status: String,
    last_heartbeat_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

pub async fn evaluate_overdue_heartbeats(
    state: &AppState,
) -> anyhow::Result<()> {
    let pool = &state.pool;
    let rows: Vec<HeartbeatMonitorRow> = sqlx::query_as(
        r#"
        SELECT id, org_id, name, config, status, last_heartbeat_at, created_at
        FROM monitors
        WHERE monitor_type = 'heartbeat' AND paused = FALSE
        "#,
    )
    .fetch_all(pool)
    .await?;

    let now = Utc::now();
    for row in rows {
        if is_monitor_in_maintenance(pool, &row.org_id, row.id).await {
            continue;
        }
        let Ok(MonitorConfig::Heartbeat(cfg)) = serde_json::from_value::<MonitorConfig>(row.config)
        else {
            continue;
        };
        let baseline = row.last_heartbeat_at.unwrap_or(row.created_at);
        let deadline_secs = (cfg.expected_interval_secs + cfg.grace_secs) as i64;
        let elapsed = (now - baseline).num_seconds();

        if elapsed > deadline_secs && row.status != "down" {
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
            ingest_check_results(
                state,
                None,
                "heartbeat",
                vec![payload],
            )
            .await;
        }
    }
    Ok(())
}
