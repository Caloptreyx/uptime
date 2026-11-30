use crate::config::AppConfig;
use crate::notify::{
    AlertEvent, SubscriberNotice, dispatch_monitor_alert, notify_status_page_subscribers,
};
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
    interval_secs: i32,
    timeout_ms: i32,
    retries: i16,
    quorum_min_regions: i16,
    confirm_failures: i16,
    ssl_last_alert_threshold: Option<i32>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct RegionStateRow {
    region: String,
    status: String,
    consecutive_failures: i32,
    last_checked_at: DateTime<Utc>,
}

/// Checks whether a monitor is covered by any currently active maintenance window.
pub async fn is_monitor_in_maintenance(pool: &PgPool, org_id: &str, monitor_id: Uuid) -> bool {
    sqlx::query_scalar(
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
    .bind(org_id)
    .bind(monitor_id)
    .fetch_one(pool)
    .await
    .unwrap_or(false)
}

/// Extracts automatic SSL certificate telemetry (`issuer`, `not_after`, `days_remaining`)
/// from either a `tls` monitor's top-level metadata or an HTTPS monitor's nested `metadata.tls`.
fn extract_ssl_metadata(metadata: &serde_json::Value) -> Option<(Option<DateTime<Utc>>, Option<String>, i32)> {
    let source = if metadata.get("days_remaining").is_some() {
        metadata
    } else {
        metadata.get("tls")?
    };
    let days = source.get("days_remaining")?.as_i64()? as i32;
    let issuer = source
        .get("issuer")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let expires_at = source
        .get("not_after")
        .and_then(|v| v.as_str())
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc));
    Some((expires_at, issuer, days))
}

/// Maps remaining certificate days to the lowest crossed staged alert threshold (30, 14, 7, 1, or 0 for expired).
pub fn ssl_alert_threshold(days_remaining: i32) -> Option<i32> {
    if days_remaining <= 0 {
        Some(0)
    } else if days_remaining <= 1 {
        Some(1)
    } else if days_remaining <= 7 {
        Some(7)
    } else if days_remaining <= 14 {
        Some(14)
    } else if days_remaining <= 30 {
        Some(30)
    } else {
        None
    }
}

/// Computes the reporting freshness window (seconds) for a region before a dead/offline worker
/// stops masking outages from live regions.
/// Formula: `interval + (retries + 1) * ceil(timeout_ms / 1000) + retries * 10 + 30s` grace.
pub fn region_freshness_window_secs(interval_secs: i32, timeout_ms: i32, retries: i16) -> i64 {
    let interval = interval_secs.max(5) as i64;
    let timeout_s = ((timeout_ms.max(500) + 999) / 1000) as i64;
    let retries_i = retries.max(0) as i64;
    interval + (retries_i + 1) * timeout_s + retries_i * 10 + 30
}

/// Filters `monitor_region_state` rows to only fresh reporting regions (always keeping
/// `latest_region`). Falls back to all rows if none qualify so last known state is preserved.
pub(crate) fn filter_fresh_regions<'a>(
    regions: &'a [RegionStateRow],
    latest_region: &str,
    now: DateTime<Utc>,
    max_age_secs: i64,
) -> Vec<&'a RegionStateRow> {
    let cutoff = now - chrono::Duration::seconds(max_age_secs.max(30));
    let fresh: Vec<&RegionStateRow> = regions
        .iter()
        .filter(|r| r.region == latest_region || r.last_checked_at >= cutoff)
        .collect();
    if fresh.is_empty() {
        regions.iter().collect()
    } else {
        fresh
    }
}

/// Processes a batch of check results from a probe worker:
/// 1. Stores time-series rows in TimescaleDB `check_results`
/// 2. Acquires a per-monitor Postgres advisory lock for multi-replica HA safety
/// 3. Updates per-region state in `monitor_region_state` + automatic HTTPS SSL tracking
/// 4. Evaluates multi-region quorum (excluding stale offline regions) + maintenance suppression
/// 5. Opens/updates/resolves auto-incidents without timeline spam & dispatches alerts/subscribers
/// 6. Emits real-time SSE events
pub async fn ingest_check_results(
    pool: &PgPool,
    http: &Client,
    config: &AppConfig,
    events_tx: &broadcast::Sender<DashboardEvent>,
    worker_id: Option<Uuid>,
    region: &str,
    results: Vec<CheckResultPayload>,
) -> usize {
    let mut accepted = 0usize;

    for res in results {
        // 1. Insert into TimescaleDB hypertable first (append-only, no lock contention).
        //    Results for paused or deleted monitors (in-flight checks, spooled batches) are dropped.
        let monitor_org: Option<String> =
            sqlx::query_scalar("SELECT org_id FROM monitors WHERE id = $1 AND paused = FALSE")
                .bind(res.monitor_id)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten();

        let Some(org_id) = monitor_org else {
            continue;
        };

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
        .bind(res.monitor_id)
        .bind(&org_id)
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
            error!(monitor_id = %res.monitor_id, error = %e, "failed to insert check_result");
            continue;
        }
        accepted += 1;

        let _ = events_tx.send(DashboardEvent::CheckRecorded {
            org_id: org_id.clone(),
            monitor_id: res.monitor_id,
            region: region.to_string(),
            status: res.status,
            latency_ms: res.latency_ms,
            checked_at: res.checked_at,
            metadata: res.metadata.clone(),
        });

        // 2. Serialize per-monitor state evaluation across multi-replica server instances
        let Ok(mut tx) = pool.begin().await else {
            continue;
        };

        let _ = sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(res.monitor_id.to_string())
            .execute(&mut *tx)
            .await;

        let monitor: Option<MonitorMetaRow> = sqlx::query_as(
            r#"
            SELECT id, org_id, name, status, interval_secs, timeout_ms, retries,
                   quorum_min_regions, confirm_failures, ssl_last_alert_threshold
            FROM monitors
            WHERE id = $1
            "#,
        )
        .bind(res.monitor_id)
        .fetch_optional(&mut *tx)
        .await
        .ok()
        .flatten();

        let Some(monitor) = monitor else {
            let _ = tx.rollback().await;
            continue;
        };

        // 3. Update per-region state inside the locked transaction
        let is_down = res.status == CheckStatus::Down;
        let region_updated = sqlx::query(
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
            WHERE monitor_region_state.last_checked_at <= EXCLUDED.last_checked_at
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
        .execute(&mut *tx)
        .await
        .map(|r| r.rows_affected() > 0)
        .unwrap_or(false);

        if !region_updated {
            // A late result (drained from a probe's disk spool, or a slow retry) that is older
            // than the region's latest state stays in the history only, so it cannot roll the
            // monitor back to a stale status or reopen a resolved incident.
            let _ = tx.rollback().await;
            continue;
        }

        // 4. Automatic SSL certificate tracking + staged 30/14/7/1d alert detection
        let mut ssl_alert_to_send: Option<(i32, i32, Option<String>)> = None;
        if let Some((expires_at, issuer, days_remaining)) = extract_ssl_metadata(&res.metadata) {
            let crossed = ssl_alert_threshold(days_remaining);
            let next_threshold = match (crossed, monitor.ssl_last_alert_threshold) {
                (Some(t), None) => {
                    ssl_alert_to_send = Some((t, days_remaining, issuer.clone()));
                    Some(t)
                }
                (Some(t), Some(prev)) if t < prev => {
                    ssl_alert_to_send = Some((t, days_remaining, issuer.clone()));
                    Some(t)
                }
                (Some(_), Some(prev)) => Some(prev),
                (None, _) => None, // Certificate renewed (> 30d) -> reset alert state
            };

            let _ = sqlx::query(
                r#"
                UPDATE monitors
                SET ssl_expires_at = $2,
                    ssl_issuer = $3,
                    ssl_days_remaining = $4,
                    ssl_last_alert_threshold = $5
                WHERE id = $1
                "#,
            )
            .bind(monitor.id)
            .bind(expires_at)
            .bind(&issuer)
            .bind(days_remaining)
            .bind(next_threshold)
            .execute(&mut *tx)
            .await;
        }

        // 5. Evaluate quorum using fresh reporting regions (so offline workers never mask outages)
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
        .fetch_one(&mut *tx)
        .await
        .unwrap_or(false);

        let all_regions: Vec<RegionStateRow> = sqlx::query_as(
            "SELECT region, status, consecutive_failures, last_checked_at FROM monitor_region_state WHERE monitor_id = $1",
        )
        .bind(monitor.id)
        .fetch_all(&mut *tx)
        .await
        .unwrap_or_default();

        let max_age = region_freshness_window_secs(
            monitor.interval_secs,
            monitor.timeout_ms,
            monitor.retries,
        );
        let fresh_regions = filter_fresh_regions(&all_regions, region, res.checked_at, max_age);

        let mut failing_regions: Vec<String> = fresh_regions
            .iter()
            .filter(|r| r.status == "down" && r.consecutive_failures >= monitor.confirm_failures.max(1) as i32)
            .map(|r| r.region.clone())
            .collect();
        failing_regions.sort();
        failing_regions.dedup();

        let new_status = if in_maintenance {
            CheckStatus::Maintenance
        } else {
            compute_quorum_status_refs(
                &fresh_regions,
                monitor.quorum_min_regions.max(1) as usize,
                monitor.confirm_failures.max(1) as i32,
            )
        };

        let old_status = CheckStatus::from_str_lossy(&monitor.status);
        let alert_degraded = should_alert_degraded(
            old_status,
            &fresh_regions,
            region,
            monitor.confirm_failures.max(1) as i32,
        );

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
        .bind(res.checked_at)
        .execute(&mut *tx)
        .await;

        let transition_actions = apply_incident_state_tx(
            &mut tx,
            &monitor,
            old_status,
            new_status,
            region,
            &failing_regions,
            res.error.as_deref(),
            alert_degraded,
        )
        .await;

        if tx.commit().await.is_err() {
            continue;
        }

        // 6. Emit SSE events and dispatch external notifications outside the DB transaction
        if old_status != new_status {
            let _ = events_tx.send(DashboardEvent::MonitorStatusChanged {
                org_id: monitor.org_id.clone(),
                monitor_id: monitor.id,
                old_status,
                new_status,
                changed_at: res.checked_at,
            });
        }

        for ev in transition_actions.events {
            let _ = events_tx.send(ev);
        }
        for alert in transition_actions.alerts {
            dispatch_monitor_alert(pool, http, alert).await;
        }
        for notice in transition_actions.subscriber_notices {
            notify_status_page_subscribers(
                pool,
                http,
                &config.public_url,
                config.smtp.as_ref(),
                notice,
            )
            .await;
        }

        if let Some((threshold, days, issuer)) = ssl_alert_to_send {
            let issuer_note = issuer
                .map(|i| format!(" (Issuer: {i})"))
                .unwrap_or_default();
            let (status_str, title, msg) = if threshold == 0 {
                (
                    "down".to_string(),
                    format!("SSL EXPIRED: {}", monitor.name),
                    format!("TLS certificate has expired ({days}d){issuer_note}."),
                )
            } else {
                (
                    "degraded".to_string(),
                    format!("SSL EXPIRING ({days}d): {}", monitor.name),
                    format!(
                        "TLS certificate expires in {days} day(s) (crossed {threshold}-day threshold){issuer_note}."
                    ),
                )
            };
            dispatch_monitor_alert(
                pool,
                http,
                AlertEvent {
                    monitor_id: Some(monitor.id),
                    monitor_name: monitor.name.clone(),
                    org_id: monitor.org_id.clone(),
                    status: status_str,
                    title,
                    message: msg,
                    region: Some(region.to_string()),
                    incident_id: None,
                },
            )
            .await;
        }
    }

    accepted
}

#[derive(Default)]
struct TransitionActions {
    events: Vec<DashboardEvent>,
    alerts: Vec<AlertEvent>,
    subscriber_notices: Vec<SubscriberNotice>,
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn compute_quorum_status(
    regions: &[RegionStateRow],
    quorum_min_regions: usize,
    confirm_failures: i32,
) -> CheckStatus {
    let refs: Vec<&RegionStateRow> = regions.iter().collect();
    compute_quorum_status_refs(&refs, quorum_min_regions, confirm_failures)
}

fn compute_quorum_status_refs(
    regions: &[&RegionStateRow],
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

#[derive(sqlx::FromRow)]
struct OpenAutoIncidentRow {
    id: Uuid,
    title: String,
    last_failing_regions: Vec<String>,
}

/// Applies incident creation, anti-spam failing-region updates, and auto-resolution inside
/// the per-monitor advisory-locked transaction, returning external notifications to dispatch after commit.
async fn apply_incident_state_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    monitor: &MonitorMetaRow,
    old_status: CheckStatus,
    new_status: CheckStatus,
    region: &str,
    failing_regions: &[String],
    error_detail: Option<&str>,
    alert_degraded: bool,
) -> TransitionActions {
    let mut actions = TransitionActions::default();

    let effective_regions: Vec<String> = if failing_regions.is_empty() {
        vec![region.to_string()]
    } else {
        failing_regions.to_vec()
    };

    match new_status {
        CheckStatus::Down => {
            let existing: Option<OpenAutoIncidentRow> = sqlx::query_as(
                r#"
                SELECT id, title, last_failing_regions
                FROM incidents
                WHERE monitor_id = $1 AND resolved_at IS NULL AND auto_created = TRUE
                ORDER BY started_at DESC
                LIMIT 1
                "#,
            )
            .bind(monitor.id)
            .fetch_optional(&mut **tx)
            .await
            .ok()
            .flatten();

            let cause = error_detail.unwrap_or("Monitor failed quorum health check");

            if let Some(inc) = existing {
                // Anti-spam guard (UptimeKit PR #209 / #217):
                // Never overwrite user-edited/merged titles, and only append a timeline update
                // when the set of failing regions actually changes.
                if inc.last_failing_regions != effective_regions {
                    let region_list = effective_regions.join(", ");
                    let msg = format!(
                        "Failing regions updated to [{region_list}]. Latest error ({region}): {cause}"
                    );
                    let _ = sqlx::query(
                        "UPDATE incidents SET last_failing_regions = $2, updated_at = NOW() WHERE id = $1",
                    )
                    .bind(inc.id)
                    .bind(&effective_regions)
                    .execute(&mut **tx)
                    .await;

                    let _ = sqlx::query(
                        "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'investigating', $2)",
                    )
                    .bind(inc.id)
                    .bind(&msg)
                    .execute(&mut **tx)
                    .await;

                    actions.events.push(DashboardEvent::IncidentUpdated {
                        org_id: monitor.org_id.clone(),
                        incident_id: inc.id,
                        monitor_id: Some(monitor.id),
                        status: "investigating".into(),
                        title: inc.title.clone(),
                    });
                }

                // Only dispatch DOWN alert & subscriber notice on the actual transition into Down
                if old_status != CheckStatus::Down {
                    actions.alerts.push(AlertEvent {
                        monitor_id: Some(monitor.id),
                        monitor_name: monitor.name.clone(),
                        org_id: monitor.org_id.clone(),
                        status: "down".into(),
                        title: format!("DOWN: {}", monitor.name),
                        message: format!("Error ({region}): {cause}"),
                        region: Some(region.to_string()),
                        incident_id: Some(inc.id),
                    });
                }
            } else {
                let title = format!("{} is down", monitor.name);
                let created: Option<Uuid> = sqlx::query_scalar(
                    r#"
                    INSERT INTO incidents (
                        org_id, monitor_id, title, status, severity,
                        auto_created, cause, last_failing_regions
                    )
                    VALUES ($1, $2, $3, 'investigating', 'major', TRUE, $4, $5)
                    RETURNING id
                    "#,
                )
                .bind(&monitor.org_id)
                .bind(monitor.id)
                .bind(&title)
                .bind(cause)
                .bind(&effective_regions)
                .fetch_optional(&mut **tx)
                .await
                .ok()
                .flatten();

                let Some(inc_id) = created else {
                    return actions;
                };

                let region_list = effective_regions.join(", ");
                let _ = sqlx::query(
                    "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'investigating', $2)",
                )
                .bind(inc_id)
                .bind(format!("Detected outage from [{region_list}]: {cause}"))
                .execute(&mut **tx)
                .await;

                actions.events.push(DashboardEvent::IncidentUpdated {
                    org_id: monitor.org_id.clone(),
                    incident_id: inc_id,
                    monitor_id: Some(monitor.id),
                    status: "investigating".into(),
                    title: title.clone(),
                });

                actions.alerts.push(AlertEvent {
                    monitor_id: Some(monitor.id),
                    monitor_name: monitor.name.clone(),
                    org_id: monitor.org_id.clone(),
                    status: "down".into(),
                    title: format!("DOWN: {}", monitor.name),
                    message: format!("Error ({region}): {cause}"),
                    region: Some(region.to_string()),
                    incident_id: Some(inc_id),
                });

                actions.subscriber_notices.push(SubscriberNotice {
                    org_id: monitor.org_id.clone(),
                    status_page_id: None,
                    monitor_id: Some(monitor.id),
                    event_type: "incident.created".into(),
                    incident_id: Some(inc_id),
                    subject: format!("Incident opened: {}", title),
                    body: format!(
                        "We detected an outage affecting {}.\n\nRegions: {}\nDetails: {}\nStatus: Investigating",
                        monitor.name, region_list, cause
                    ),
                });
            }
        }
        CheckStatus::Up => {
            // Resolve on every healthy evaluation rather than only on a direct Down -> Up edge:
            // a monitor can also recover through Degraded (one slow response after an outage) or
            // leave a maintenance window as Up, and the open incident must not stay stuck.
            // The partial index on open incidents keeps this a cheap no-op in the common case.
            let resolved_ids: Vec<(Uuid, String)> = sqlx::query_as(
                r#"
                UPDATE incidents
                SET status = 'resolved', resolved_at = NOW(), last_failing_regions = '{}', updated_at = NOW()
                WHERE monitor_id = $1 AND resolved_at IS NULL AND auto_created = TRUE
                RETURNING id, title
                "#,
            )
            .bind(monitor.id)
            .fetch_all(&mut **tx)
            .await
            .unwrap_or_default();

            if resolved_ids.is_empty() && old_status != CheckStatus::Down {
                return actions;
            }

            for (inc_id, title) in &resolved_ids {
                let _ = sqlx::query(
                    "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'resolved', $2)",
                )
                .bind(inc_id)
                .bind(format!("Service recovered, confirmed from {region}."))
                .execute(&mut **tx)
                .await;

                actions.events.push(DashboardEvent::IncidentUpdated {
                    org_id: monitor.org_id.clone(),
                    incident_id: *inc_id,
                    monitor_id: Some(monitor.id),
                    status: "resolved".into(),
                    title: title.clone(),
                });
            }

            actions.alerts.push(AlertEvent {
                monitor_id: Some(monitor.id),
                monitor_name: monitor.name.clone(),
                org_id: monitor.org_id.clone(),
                status: "up".into(),
                title: format!("RECOVERED: {}", monitor.name),
                message: format!("{} is back online ({region}).", monitor.name),
                region: Some(region.to_string()),
                incident_id: resolved_ids.first().map(|(id, _)| *id),
            });

            actions.subscriber_notices.push(SubscriberNotice {
                org_id: monitor.org_id.clone(),
                status_page_id: None,
                monitor_id: Some(monitor.id),
                event_type: "incident.resolved".into(),
                incident_id: resolved_ids.first().map(|(id, _)| *id),
                subject: format!("Resolved: {} is operational", monitor.name),
                body: format!(
                    "{} has recovered and is operating normally again (confirmed from region {}).",
                    monitor.name, region
                ),
            });
        }
        CheckStatus::Degraded if alert_degraded => {
            let reason = error_detail.unwrap_or("Monitor entered degraded state");
            actions.alerts.push(AlertEvent {
                monitor_id: Some(monitor.id),
                monitor_name: monitor.name.clone(),
                org_id: monitor.org_id.clone(),
                status: "degraded".into(),
                title: format!("DEGRADED: {}", monitor.name),
                message: format!("Warning ({region}): {reason}"),
                region: Some(region.to_string()),
                incident_id: None,
            });
        }
        _ => {}
    }

    actions
}

/// Decides whether a transition into `Degraded` is worth a DEGRADED alert. A single failed
/// check that has not reached `confirm_failures` yet stays silent (that is what the setting is
/// for); a region that reports `degraded` itself (slow response, expiring certificate) or a
/// region that just confirmed its failures without enough regions for a Down quorum does alert.
fn should_alert_degraded(
    old_status: CheckStatus,
    regions: &[&RegionStateRow],
    region: &str,
    confirm_failures: i32,
) -> bool {
    match old_status {
        CheckStatus::Up => regions.iter().any(|r| {
            r.status == "degraded" || (r.status == "down" && r.consecutive_failures >= confirm_failures)
        }),
        CheckStatus::Degraded => regions.iter().any(|r| {
            r.region == region && r.status == "down" && r.consecutive_failures == confirm_failures
        }),
        _ => false,
    }
}

/// Background Dead-Man's Switch watcher for passive Heartbeat / Cron Push monitors.
pub fn spawn_heartbeat_watcher(
    pool: PgPool,
    http: Client,
    config: AppConfig,
    events_tx: broadcast::Sender<DashboardEvent>,
) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(10));
        loop {
            tick.tick().await;
            if let Err(e) = evaluate_overdue_heartbeats(&pool, &http, &config, &events_tx).await {
                warn!(error = %e, "heartbeat watcher pass failed");
            }
        }
    });
}

/// Background Scheduled Maintenance watcher:
/// - Automatically sets affected monitors to `maintenance` when a window begins
/// - Suppresses false alerts & notifies status page subscribers at window start/end
/// - Restores monitors out of `maintenance` immediately when a window concludes
pub fn spawn_maintenance_watcher(
    pool: PgPool,
    http: Client,
    config: AppConfig,
    events_tx: broadcast::Sender<DashboardEvent>,
) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        loop {
            tick.tick().await;
            if let Err(e) = sync_maintenance_windows(&pool, &http, &config, &events_tx).await {
                warn!(error = %e, "maintenance watcher pass failed");
            }
        }
    });
}

#[derive(sqlx::FromRow)]
struct ActiveMaintenanceRow {
    id: Uuid,
    org_id: String,
    status_page_id: Option<Uuid>,
    title: String,
    description: Option<String>,
    ends_at: DateTime<Utc>,
    monitor_ids: Vec<Uuid>,
    notified_start: bool,
}

#[derive(sqlx::FromRow)]
struct EndedMaintenanceRow {
    id: Uuid,
    org_id: String,
    status_page_id: Option<Uuid>,
    title: String,
    monitor_ids: Vec<Uuid>,
}

pub async fn sync_maintenance_windows(
    pool: &PgPool,
    http: &Client,
    config: &AppConfig,
    events_tx: &broadcast::Sender<DashboardEvent>,
) -> anyhow::Result<()> {
    let now = Utc::now();

    // 1. Enter maintenance for active windows & notify subscribers once
    let active: Vec<ActiveMaintenanceRow> = sqlx::query_as(
        r#"
        SELECT id, org_id, status_page_id, title, description, ends_at, monitor_ids, notified_start
        FROM maintenance_windows
        WHERE starts_at <= NOW() AND ends_at >= NOW()
        "#,
    )
    .fetch_all(pool)
    .await?;

    for win in active {
        // Report each monitor's real previous status in the SSE event (not a guessed `up`).
        let affected: Vec<(Uuid, String)> = sqlx::query_as(
            r#"
            UPDATE monitors m
            SET status = 'maintenance', status_since = NOW(), updated_at = NOW()
            FROM (
                SELECT id, status
                FROM monitors
                WHERE org_id = $1 AND paused = FALSE AND status <> 'maintenance'
                  AND (cardinality($2::uuid[]) = 0 OR id = ANY($2))
                FOR UPDATE
            ) prev
            WHERE m.id = prev.id
            RETURNING m.id, prev.status
            "#,
        )
        .bind(&win.org_id)
        .bind(&win.monitor_ids)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        for (mid, prev_status) in affected {
            let _ = events_tx.send(DashboardEvent::MonitorStatusChanged {
                org_id: win.org_id.clone(),
                monitor_id: mid,
                old_status: CheckStatus::from_str_lossy(&prev_status),
                new_status: CheckStatus::Maintenance,
                changed_at: now,
            });
        }

        if !win.notified_start {
            let _ = sqlx::query(
                "UPDATE maintenance_windows SET notified_start = TRUE WHERE id = $1",
            )
            .bind(win.id)
            .execute(pool)
            .await;

            notify_status_page_subscribers(
                pool,
                http,
                &config.public_url,
                config.smtp.as_ref(),
                SubscriberNotice {
                    org_id: win.org_id.clone(),
                    status_page_id: win.status_page_id,
                    monitor_id: None,
                    event_type: "maintenance.started".into(),
                    incident_id: None,
                    subject: format!("Maintenance started: {}", win.title),
                    body: format!(
                        "Scheduled maintenance \"{}\" is now in progress.\n\n{}\nScheduled end: {}",
                        win.title,
                        win.description
                            .as_deref()
                            .unwrap_or("Alerting is suppressed during this maintenance window."),
                        win.ends_at.to_rfc3339()
                    ),
                },
            )
            .await;
        }
    }

    // 2. Exit maintenance for monitors no longer covered by any active window
    let stuck_monitors: Vec<MonitorMetaRow> = sqlx::query_as(
        r#"
        SELECT m.id, m.org_id, m.name, m.status, m.interval_secs, m.timeout_ms, m.retries,
               m.quorum_min_regions, m.confirm_failures, m.ssl_last_alert_threshold
        FROM monitors m
        WHERE m.status = 'maintenance'
          AND NOT EXISTS (
              SELECT 1 FROM maintenance_windows w
              WHERE w.org_id = m.org_id
                AND w.starts_at <= NOW()
                AND w.ends_at >= NOW()
                AND (cardinality(w.monitor_ids) = 0 OR m.id = ANY(w.monitor_ids))
          )
        "#,
    )
    .fetch_all(pool)
    .await?;

    for m in stuck_monitors {
        let regions: Vec<RegionStateRow> = sqlx::query_as(
            "SELECT region, status, consecutive_failures, last_checked_at FROM monitor_region_state WHERE monitor_id = $1",
        )
        .bind(m.id)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        let max_age = region_freshness_window_secs(m.interval_secs, m.timeout_ms, m.retries);
        let fresh = filter_fresh_regions(&regions, "", now, max_age);
        let restored = compute_quorum_status_refs(
            &fresh,
            m.quorum_min_regions.max(1) as usize,
            m.confirm_failures.max(1) as i32,
        );

        let _ = sqlx::query(
            "UPDATE monitors SET status = $2, status_since = NOW(), updated_at = NOW() WHERE id = $1",
        )
        .bind(m.id)
        .bind(restored.as_str())
        .execute(pool)
        .await;

        let _ = events_tx.send(DashboardEvent::MonitorStatusChanged {
            org_id: m.org_id.clone(),
            monitor_id: m.id,
            old_status: CheckStatus::Maintenance,
            new_status: restored,
            changed_at: now,
        });
    }

    // 3. Notify subscribers once for windows that just finished
    let ended: Vec<EndedMaintenanceRow> = sqlx::query_as(
        r#"
        SELECT id, org_id, status_page_id, title, monitor_ids
        FROM maintenance_windows
        WHERE ends_at < NOW() AND notified_start = TRUE AND notified_end = FALSE
        "#,
    )
    .fetch_all(pool)
    .await?;

    for win in ended {
        let _ = win.monitor_ids;
        let _ = sqlx::query("UPDATE maintenance_windows SET notified_end = TRUE WHERE id = $1")
            .bind(win.id)
            .execute(pool)
            .await;

        notify_status_page_subscribers(
            pool,
            http,
            &config.public_url,
            config.smtp.as_ref(),
            SubscriberNotice {
                org_id: win.org_id,
                status_page_id: win.status_page_id,
                monitor_id: None,
                event_type: "maintenance.completed".into(),
                incident_id: None,
                subject: format!("Maintenance completed: {}", win.title),
                body: format!(
                    "Scheduled maintenance \"{}\" has completed. Normal monitoring and alerting have resumed.",
                    win.title
                ),
            },
        )
        .await;
    }

    Ok(())
}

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

async fn evaluate_overdue_heartbeats(
    pool: &PgPool,
    http: &Client,
    config: &AppConfig,
    events_tx: &broadcast::Sender<DashboardEvent>,
) -> anyhow::Result<()> {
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
                pool,
                http,
                config,
                events_tx,
                None,
                "heartbeat",
                vec![payload],
            )
            .await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quorum_requires_k_confirmed_regions() {
        let now = Utc::now();
        let states = vec![
            RegionStateRow {
                region: "us-east".into(),
                status: "down".into(),
                consecutive_failures: 2,
                last_checked_at: now,
            },
            RegionStateRow {
                region: "eu-central".into(),
                status: "up".into(),
                consecutive_failures: 0,
                last_checked_at: now,
            },
            RegionStateRow {
                region: "ap-south".into(),
                status: "up".into(),
                consecutive_failures: 0,
                last_checked_at: now,
            },
        ];
        assert_eq!(compute_quorum_status(&states, 2, 2), CheckStatus::Degraded);
        assert_eq!(compute_quorum_status(&states, 1, 2), CheckStatus::Down);
        assert_eq!(compute_quorum_status(&states, 1, 3), CheckStatus::Degraded);
    }

    #[test]
    fn stale_offline_region_does_not_mask_outage() {
        let now = Utc::now();
        let stale = now - chrono::Duration::minutes(15);
        let states = vec![
            RegionStateRow {
                region: "us-east".into(),
                status: "down".into(),
                consecutive_failures: 2,
                last_checked_at: now,
            },
            RegionStateRow {
                region: "eu-dead-vps".into(),
                status: "up".into(),
                consecutive_failures: 0,
                last_checked_at: stale,
            },
        ];
        let max_age = region_freshness_window_secs(60, 10_000, 1);
        let fresh = filter_fresh_regions(&states, "us-east", now, max_age);
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].region, "us-east");
        // Even with quorum_min_regions = 2, effective quorum adapts to the 1 live reporting region
        assert_eq!(compute_quorum_status_refs(&fresh, 2, 2), CheckStatus::Down);
    }

    #[test]
    fn ssl_thresholds_step_down_cleanly() {
        assert_eq!(ssl_alert_threshold(45), None);
        assert_eq!(ssl_alert_threshold(30), Some(30));
        assert_eq!(ssl_alert_threshold(14), Some(14));
        assert_eq!(ssl_alert_threshold(7), Some(7));
        assert_eq!(ssl_alert_threshold(1), Some(1));
        assert_eq!(ssl_alert_threshold(0), Some(0));
    }

    #[test]
    fn degraded_alert_waits_for_confirmed_failures() {
        let now = Utc::now();
        let row = |region: &str, status: &str, failures: i32| RegionStateRow {
            region: region.into(),
            status: status.into(),
            consecutive_failures: failures,
            last_checked_at: now,
        };
        let first_failure = [row("eu", "down", 1)];
        let refs: Vec<&RegionStateRow> = first_failure.iter().collect();
        assert!(!should_alert_degraded(CheckStatus::Up, &refs, "eu", 2));

        let slow = [row("eu", "degraded", 0)];
        let refs: Vec<&RegionStateRow> = slow.iter().collect();
        assert!(should_alert_degraded(CheckStatus::Up, &refs, "eu", 2));

        // One region confirms its failures but the quorum needs two: alert once, on the crossing.
        let partial = [row("eu", "down", 2), row("us", "up", 0)];
        let refs: Vec<&RegionStateRow> = partial.iter().collect();
        assert!(should_alert_degraded(CheckStatus::Degraded, &refs, "eu", 2));
        let still_partial = [row("eu", "down", 3), row("us", "up", 0)];
        let refs: Vec<&RegionStateRow> = still_partial.iter().collect();
        assert!(!should_alert_degraded(CheckStatus::Degraded, &refs, "eu", 2));
    }
}
