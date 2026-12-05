//! Scheduled maintenance windows: move monitors in and out of `maintenance` and notify
//! status page subscribers when a window starts and ends.

use crate::services::checks::{
    RegionStateRow, compute_quorum_status, filter_fresh_reporters, region_freshness_window_secs,
    region_views,
};
use crate::services::notify::{SubscriberNotice, notify_status_page_subscribers};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckStatus, DashboardEvent};
use sqlx::PgPool;
use tracing::error;
use uuid::Uuid;

/// SQL condition: maintenance window `w` is active now and covers monitor `m` (the window lists
/// it, or lists no monitors and so covers the whole organization). The one definition of "this
/// monitor is in maintenance" for ingest, the heartbeat watcher and this watcher.
macro_rules! window_covers_monitor_sql {
    () => {
        "w.org_id = m.org_id AND w.starts_at <= NOW() AND w.ends_at >= NOW() \
         AND (cardinality(w.monitor_ids) = 0 OR m.id = ANY(w.monitor_ids))"
    };
}
pub(crate) use window_covers_monitor_sql;

#[derive(sqlx::FromRow)]
struct ActiveMaintenanceRow {
    id: Uuid,
    org_id: String,
    status_page_id: Option<Uuid>,
    title: String,
    description: Option<String>,
    ends_at: DateTime<Utc>,
    notified_start: bool,
    notify_subscribers: bool,
}

#[derive(sqlx::FromRow)]
struct EndedMaintenanceRow {
    id: Uuid,
    org_id: String,
    status_page_id: Option<Uuid>,
    title: String,
    notify_subscribers: bool,
}

#[derive(sqlx::FromRow)]
struct LeavingMonitorRow {
    org_id: String,
    interval_secs: i32,
    timeout_ms: i32,
    retries: i16,
    quorum_min_regions: i16,
    confirm_failures: i16,
}

pub async fn sync_maintenance_windows(state: &AppState) -> anyhow::Result<()> {
    let (pool, events_tx) = (&state.pool, &state.events_tx);
    let now = Utc::now();

    // 1. Enter maintenance for active windows & notify subscribers once
    let active: Vec<ActiveMaintenanceRow> = sqlx::query_as(
        r#"
        SELECT id, org_id, status_page_id, title, description, ends_at, notified_start,
               notify_subscribers
        FROM maintenance_windows
        WHERE starts_at <= NOW() AND ends_at >= NOW()
        "#,
    )
    .fetch_all(pool)
    .await?;

    for win in active {
        // Report each monitor's real previous status in the SSE event (not a guessed `up`).
        let affected: Vec<(Uuid, String)> = match sqlx::query_as(concat!(
            "UPDATE monitors target \
             SET status = 'maintenance', status_since = NOW(), updated_at = NOW() \
             FROM ( \
                 SELECT m.id, m.status \
                 FROM monitors m \
                 JOIN maintenance_windows w ON ",
            window_covers_monitor_sql!(),
            " WHERE w.id = $1 AND m.paused = FALSE AND m.status <> 'maintenance' \
                 FOR UPDATE OF m \
             ) prev \
             WHERE target.id = prev.id \
             RETURNING target.id, prev.status"
        ))
        .bind(win.id)
        .fetch_all(pool)
        .await
        {
            Ok(affected) => affected,
            Err(e) => {
                error!(window_id = %win.id, error = %e, "failed to move monitors into maintenance");
                Vec::new()
            }
        };

        for (mid, prev_status) in affected {
            let _ = events_tx.send(DashboardEvent::MonitorStatusChanged {
                org_id: win.org_id.clone(),
                monitor_id: mid,
                old_status: CheckStatus::from_str_lossy(&prev_status),
                new_status: CheckStatus::Maintenance,
                changed_at: now,
            });
        }

        // The start is recorded either way, so turning notices on later never sends a late
        // "started"; only windows that notify subscribers send it.
        if !win.notified_start
            && claim_notification(
                pool,
                "UPDATE maintenance_windows SET notified_start = TRUE WHERE id = $1 AND notified_start = FALSE",
                win.id,
            )
            .await
            && win.notify_subscribers
        {
            notify_status_page_subscribers(
                state,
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
    let leaving: Vec<Uuid> = sqlx::query_scalar(concat!(
        "SELECT m.id FROM monitors m \
         WHERE m.status = 'maintenance' \
           AND NOT EXISTS (SELECT 1 FROM maintenance_windows w WHERE ",
        window_covers_monitor_sql!(),
        ")"
    ))
    .fetch_all(pool)
    .await?;

    for monitor_id in leaving {
        match leave_maintenance(pool, monitor_id).await {
            Ok(Some((org_id, restored))) => {
                let _ = events_tx.send(DashboardEvent::MonitorStatusChanged {
                    org_id,
                    monitor_id,
                    old_status: CheckStatus::Maintenance,
                    new_status: restored,
                    changed_at: now,
                });
            }
            Ok(None) => {}
            Err(e) => error!(%monitor_id, error = %e, "failed to take monitor out of maintenance"),
        }
    }

    // 3. Notify subscribers once for windows that just finished
    let ended: Vec<EndedMaintenanceRow> = sqlx::query_as(
        r#"
        SELECT id, org_id, status_page_id, title, notify_subscribers
        FROM maintenance_windows
        WHERE ends_at < NOW() AND notified_start = TRUE AND notified_end = FALSE
        "#,
    )
    .fetch_all(pool)
    .await?;

    for win in ended {
        if !claim_notification(
            pool,
            "UPDATE maintenance_windows SET notified_end = TRUE WHERE id = $1 AND notified_end = FALSE",
            win.id,
        )
        .await
            || !win.notify_subscribers
        {
            continue;
        }

        notify_status_page_subscribers(
            state,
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

/// Sets a once-only notification flag (`sql` updates it `WHERE … = FALSE`). True only for the
/// pass that flipped it, so concurrent passes (the watcher and an admin request, or two
/// replicas) notify subscribers once.
async fn claim_notification(pool: &PgPool, sql: &'static str, window_id: Uuid) -> bool {
    match sqlx::query(sql).bind(window_id).execute(pool).await {
        Ok(result) => result.rows_affected() == 1,
        Err(e) => {
            error!(%window_id, error = %e, "failed to record a maintenance notification");
            false
        }
    }
}

/// Restores a monitor's status from its fresh region states, under the per-monitor lock ingest
/// uses and only while it is still in maintenance with no window covering it, so a status an
/// ingest committed in the meantime is kept. Returns the organization and the restored status
/// when this pass changed it.
async fn leave_maintenance(
    pool: &PgPool,
    monitor_id: Uuid,
) -> Result<Option<(String, CheckStatus)>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(monitor_id.to_string())
        .execute(&mut *tx)
        .await?;

    let monitor: Option<LeavingMonitorRow> = sqlx::query_as(
        r#"
        SELECT org_id, interval_secs, timeout_ms, retries, quorum_min_regions, confirm_failures
        FROM monitors
        WHERE id = $1 AND status = 'maintenance'
        "#,
    )
    .bind(monitor_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(monitor) = monitor else {
        return Ok(None);
    };

    let reporters: Vec<RegionStateRow> = sqlx::query_as(
        "SELECT region, reporter, status, consecutive_failures, last_checked_at FROM monitor_region_state WHERE monitor_id = $1",
    )
    .bind(monitor_id)
    .fetch_all(&mut *tx)
    .await?;
    let max_age =
        region_freshness_window_secs(monitor.interval_secs, monitor.timeout_ms, monitor.retries);
    let fresh = filter_fresh_reporters(&reporters, None, Utc::now(), max_age);
    let restored = compute_quorum_status(
        &region_views(fresh.iter().copied()),
        monitor.quorum_min_regions.max(1) as usize,
        monitor.confirm_failures.max(1) as i32,
    );

    let updated = sqlx::query(concat!(
        "UPDATE monitors m SET status = $2, status_since = NOW(), updated_at = NOW() \
         WHERE m.id = $1 AND m.status = 'maintenance' \
           AND NOT EXISTS (SELECT 1 FROM maintenance_windows w WHERE ",
        window_covers_monitor_sql!(),
        ")"
    ))
    .bind(monitor_id)
    .bind(restored.as_str())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;

    Ok((updated == 1).then_some((monitor.org_id, restored)))
}
