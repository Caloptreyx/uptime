use crate::notify::{AlertEvent, dispatch_monitor_alert};
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckResultPayload, CheckStatus, DashboardEvent, MonitorConfig};
use reqwest::Client;
use sqlx::PgPool;
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::{error, info, warn};
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct MonitorMetaRow {
    id: Uuid,
    org_id: String,
    name: String,
    status: String,
    quorum_min_regions: i16,
    confirm_failures: i16,
}

#[derive(sqlx::FromRow)]
pub(crate) struct RegionStateRow {
    status: String,
    consecutive_failures: i32,
}

/// Processes a batch of check results from a probe worker:
/// 1. Stores time-series rows in TimescaleDB `check_results`
/// 2. Updates per-region state in `monitor_region_state`
/// 3. Evaluates multi-region quorum + maintenance window suppression
/// 4. Opens/resolves auto-incidents & triggers notification dispatch
/// 5. Emits real-time SSE events
pub async fn ingest_check_results(
    pool: &PgPool,
    http: &Client,
    events_tx: &broadcast::Sender<DashboardEvent>,
    worker_id: Option<Uuid>,
    region: &str,
    results: Vec<CheckResultPayload>,
) -> usize {
    let mut accepted = 0usize;

    for res in results {
        let monitor: Option<MonitorMetaRow> = sqlx::query_as(
            r#"
            SELECT id, org_id, name, status, quorum_min_regions, confirm_failures
            FROM monitors
            WHERE id = $1
            "#,
        )
        .bind(res.monitor_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();

        let Some(monitor) = monitor else {
            continue;
        };

        // 1. Insert into TimescaleDB hypertable
        let insert_res = sqlx::query(
            r#"
            INSERT INTO check_results (
                checked_at, id, monitor_id, org_id, worker_id, region,
                status, latency_ms, dns_ms, tcp_ms, tls_ms, ttfb_ms,
                status_code, error, metadata
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            "#,
        )
        .bind(res.checked_at)
        .bind(res.id)
        .bind(monitor.id)
        .bind(&monitor.org_id)
        .bind(worker_id)
        .bind(region)
        .bind(res.status.as_smallint())
        .bind(res.latency_ms)
        .bind(res.timings.dns_ms)
        .bind(res.timings.tcp_ms)
        .bind(res.timings.tls_ms)
        .bind(res.timings.ttfb_ms)
        .bind(res.status_code)
        .bind(&res.error)
        .bind(&res.metadata)
        .execute(pool)
        .await;

        if let Err(e) = insert_res {
            error!(monitor_id = %monitor.id, error = %e, "failed to insert check_result");
            continue;
        }
        accepted += 1;

        let _ = events_tx.send(DashboardEvent::CheckRecorded {
            org_id: monitor.org_id.clone(),
            monitor_id: monitor.id,
            region: region.to_string(),
            status: res.status,
            latency_ms: res.latency_ms,
            checked_at: res.checked_at,
            metadata: res.metadata.clone(),
        });

        // 2. Update per-region state
        let is_down = res.status == CheckStatus::Down;
        let _ = sqlx::query(
            r#"
            INSERT INTO monitor_region_state (
                monitor_id, region, worker_id, status,
                consecutive_failures, consecutive_successes,
                last_latency_ms, last_error, last_metadata,
                last_checked_at, status_since
            )
            VALUES (
                $1, $2, $3, $4,
                CASE WHEN $5 THEN 1 ELSE 0 END,
                CASE WHEN $5 THEN 0 ELSE 1 END,
                $6, $7, $8, $9, $9
            )
            ON CONFLICT (monitor_id, region) DO UPDATE SET
                worker_id = EXCLUDED.worker_id,
                status = EXCLUDED.status,
                consecutive_failures = CASE WHEN $5 THEN monitor_region_state.consecutive_failures + 1 ELSE 0 END,
                consecutive_successes = CASE WHEN $5 THEN 0 ELSE monitor_region_state.consecutive_successes + 1 END,
                last_latency_ms = EXCLUDED.last_latency_ms,
                last_error = EXCLUDED.last_error,
                last_metadata = EXCLUDED.last_metadata,
                last_checked_at = EXCLUDED.last_checked_at,
                status_since = CASE
                    WHEN monitor_region_state.status <> EXCLUDED.status THEN EXCLUDED.last_checked_at
                    ELSE monitor_region_state.status_since
                END
            "#,
        )
        .bind(monitor.id)
        .bind(region)
        .bind(worker_id)
        .bind(res.status.as_str())
        .bind(is_down)
        .bind(res.latency_ms)
        .bind(&res.error)
        .bind(&res.metadata)
        .bind(res.checked_at)
        .execute(pool)
        .await;

        // 3. Evaluate quorum across all reporting regions
        evaluate_monitor_quorum(
            pool,
            http,
            events_tx,
            &monitor,
            region,
            res.checked_at,
            res.error.as_deref(),
        )
        .await;
    }

    accepted
}

async fn evaluate_monitor_quorum(
    pool: &PgPool,
    http: &Client,
    events_tx: &broadcast::Sender<DashboardEvent>,
    monitor: &MonitorMetaRow,
    latest_region: &str,
    checked_at: DateTime<Utc>,
    latest_error: Option<&str>,
) {
    // Check if monitor is currently under an active maintenance window
    let in_maintenance: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS(
            SELECT 1 FROM maintenance_windows
            WHERE org_id = $1
              AND starts_at <= NOW()
              AND ends_at >= NOW()
              AND (cardinality(monitor_ids) = 0 OR $2 = ANY(monitor_ids))
        )
        "#,
    )
    .bind(&monitor.org_id)
    .bind(monitor.id)
    .fetch_one(pool)
    .await
    .unwrap_or(false);

    let regions: Vec<RegionStateRow> = sqlx::query_as(
        "SELECT status, consecutive_failures FROM monitor_region_state WHERE monitor_id = $1",
    )
    .bind(monitor.id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let new_status = if in_maintenance {
        CheckStatus::Maintenance
    } else {
        compute_quorum_status(
            &regions,
            monitor.quorum_min_regions.max(1) as usize,
            monitor.confirm_failures.max(1) as i32,
        )
    };

    let old_status = CheckStatus::from_str_lossy(&monitor.status);

    let _ = sqlx::query(
        r#"
        UPDATE monitors
        SET status = $2,
            last_checked_at = $3,
            status_since = CASE WHEN status <> $2 THEN $3 ELSE status_since END,
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(monitor.id)
    .bind(new_status.as_str())
    .bind(checked_at)
    .execute(pool)
    .await;

    if old_status != new_status {
        let _ = events_tx.send(DashboardEvent::MonitorStatusChanged {
            org_id: monitor.org_id.clone(),
            monitor_id: monitor.id,
            old_status,
            new_status,
            changed_at: checked_at,
        });

        handle_status_transition(
            pool,
            http,
            events_tx,
            monitor,
            old_status,
            new_status,
            latest_region,
            latest_error,
        )
        .await;
    }
}

pub fn compute_quorum_status(
    regions: &[RegionStateRow],
    quorum_min_regions: usize,
    confirm_failures: i32,
) -> CheckStatus {
    if regions.is_empty() {
        return CheckStatus::Pending;
    }
    let effective_quorum = quorum_min_regions.min(regions.len()).max(1);
    let confirmed_down = regions
        .iter()
        .filter(|r| r.status == "down" && r.consecutive_failures >= confirm_failures)
        .count();
    if confirmed_down >= effective_quorum {
        return CheckStatus::Down;
    }

    let any_degraded_or_flapping = regions
        .iter()
        .any(|r| r.status == "degraded" || r.status == "down");
    if any_degraded_or_flapping {
        CheckStatus::Degraded
    } else {
        CheckStatus::Up
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_status_transition(
    pool: &PgPool,
    http: &Client,
    events_tx: &broadcast::Sender<DashboardEvent>,
    monitor: &MonitorMetaRow,
    old_status: CheckStatus,
    new_status: CheckStatus,
    region: &str,
    error_detail: Option<&str>,
) {
    match new_status {
        CheckStatus::Down => {
            // Check if an open auto-incident already exists
            let existing: Option<Uuid> = sqlx::query_scalar(
                "SELECT id FROM incidents WHERE monitor_id = $1 AND resolved_at IS NULL AND auto_created = TRUE LIMIT 1",
            )
            .bind(monitor.id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();

            let cause = error_detail.unwrap_or("Monitor failed quorum health check");
            let incident_id = if let Some(id) = existing {
                id
            } else {
                let title = format!("{} is down", monitor.name);
                let created: Option<Uuid> = sqlx::query_scalar(
                    r#"
                    INSERT INTO incidents (org_id, monitor_id, title, status, severity, auto_created, cause)
                    VALUES ($1, $2, $3, 'investigating', 'major', TRUE, $4)
                    RETURNING id
                    "#,
                )
                .bind(&monitor.org_id)
                .bind(monitor.id)
                .bind(&title)
                .bind(cause)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten();

                if let Some(inc_id) = created {
                    let _ = sqlx::query(
                        "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'investigating', $2)",
                    )
                    .bind(inc_id)
                    .bind(format!("Detected outage from region `{region}`: {cause}"))
                    .execute(pool)
                    .await;

                    let _ = events_tx.send(DashboardEvent::IncidentUpdated {
                        org_id: monitor.org_id.clone(),
                        incident_id: inc_id,
                        monitor_id: Some(monitor.id),
                        status: "investigating".into(),
                        title: title.clone(),
                    });
                    inc_id
                } else {
                    return;
                }
            };

            dispatch_monitor_alert(
                pool,
                http,
                AlertEvent {
                    monitor_id: Some(monitor.id),
                    monitor_name: monitor.name.clone(),
                    org_id: monitor.org_id.clone(),
                    status: "down".into(),
                    title: format!("DOWN: {}", monitor.name),
                    message: format!("Error ({region}): {cause}"),
                    region: Some(region.to_string()),
                    incident_id: Some(incident_id),
                },
            )
            .await;
        }
        CheckStatus::Up if old_status == CheckStatus::Down => {
            // Auto-resolve any open auto-incident
            let resolved_ids: Vec<(Uuid, String)> = sqlx::query_as(
                r#"
                UPDATE incidents
                SET status = 'resolved', resolved_at = NOW(), updated_at = NOW()
                WHERE monitor_id = $1 AND resolved_at IS NULL AND auto_created = TRUE
                RETURNING id, title
                "#,
            )
            .bind(monitor.id)
            .fetch_all(pool)
            .await
            .unwrap_or_default();

            for (inc_id, title) in &resolved_ids {
                let _ = sqlx::query(
                    "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'resolved', $2)",
                )
                .bind(inc_id)
                .bind(format!("Service recovered cleanly in region `{region}`."))
                .execute(pool)
                .await;

                let _ = events_tx.send(DashboardEvent::IncidentUpdated {
                    org_id: monitor.org_id.clone(),
                    incident_id: *inc_id,
                    monitor_id: Some(monitor.id),
                    status: "resolved".into(),
                    title: title.clone(),
                });
            }

            dispatch_monitor_alert(
                pool,
                http,
                AlertEvent {
                    monitor_id: Some(monitor.id),
                    monitor_name: monitor.name.clone(),
                    org_id: monitor.org_id.clone(),
                    status: "up".into(),
                    title: format!("RECOVERED: {}", monitor.name),
                    message: format!("{} is back online ({region}).", monitor.name),
                    region: Some(region.to_string()),
                    incident_id: resolved_ids.first().map(|(id, _)| *id),
                },
            )
            .await;
        }
        CheckStatus::Degraded if old_status == CheckStatus::Up => {
            let reason = error_detail.unwrap_or("Monitor entered degraded state");
            dispatch_monitor_alert(
                pool,
                http,
                AlertEvent {
                    monitor_id: Some(monitor.id),
                    monitor_name: monitor.name.clone(),
                    org_id: monitor.org_id.clone(),
                    status: "degraded".into(),
                    title: format!("DEGRADED: {}", monitor.name),
                    message: format!("Warning ({region}): {reason}"),
                    region: Some(region.to_string()),
                    incident_id: None,
                },
            )
            .await;
        }
        _ => {}
    }
}

/// Background Dead-Man's Switch watcher for passive Heartbeat / Cron Push monitors.
pub fn spawn_heartbeat_watcher(
    pool: PgPool,
    http: Client,
    events_tx: broadcast::Sender<DashboardEvent>,
) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(10));
        loop {
            tick.tick().await;
            if let Err(e) = evaluate_overdue_heartbeats(&pool, &http, &events_tx).await {
                warn!(error = %e, "heartbeat watcher pass failed");
            }
        }
    });
}

#[derive(sqlx::FromRow)]
struct HeartbeatMonitorRow {
    id: Uuid,
    name: String,
    config: serde_json::Value,
    status: String,
    last_heartbeat_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

async fn evaluate_overdue_heartbeats(
    pool: &PgPool,
    http: &Client,
    events_tx: &broadcast::Sender<DashboardEvent>,
) -> anyhow::Result<()> {
    let rows: Vec<HeartbeatMonitorRow> = sqlx::query_as(
        r#"
        SELECT id, name, config, status, last_heartbeat_at, created_at
        FROM monitors
        WHERE monitor_type = 'heartbeat' AND paused = FALSE
        "#,
    )
    .fetch_all(pool)
    .await?;

    let now = Utc::now();
    for row in rows {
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
            ingest_check_results(pool, http, events_tx, None, "heartbeat", vec![payload]).await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quorum_requires_k_confirmed_regions() {
        let states = vec![
            RegionStateRow { status: "down".into(), consecutive_failures: 2 },
            RegionStateRow { status: "up".into(), consecutive_failures: 0 },
            RegionStateRow { status: "up".into(), consecutive_failures: 0 },
        ];
        // Quorum of 2 should NOT fire down when only 1 region fails -> Degraded instead
        assert_eq!(compute_quorum_status(&states, 2, 2), CheckStatus::Degraded);
        // Quorum of 1 fires Down
        assert_eq!(compute_quorum_status(&states, 1, 2), CheckStatus::Down);
        // Requiring 3 consecutive failures suppresses single/double blip
        assert_eq!(compute_quorum_status(&states, 1, 3), CheckStatus::Degraded);
    }
}
