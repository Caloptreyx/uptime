//! Scheduled maintenance windows: move monitors in and out of `maintenance` and notify
//! status page subscribers when a window starts and ends.

use crate::services::checks::{
    MonitorMetaRow,
    RegionStateRow,
    compute_quorum_status_refs,
    filter_fresh_regions,
    region_freshness_window_secs,
};
use crate::services::notify::{SubscriberNotice, notify_status_page_subscribers};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckStatus, DashboardEvent};
use uuid::Uuid;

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
    state: &AppState,
) -> anyhow::Result<()> {
    let (pool, http, config, events_tx) = (&state.pool, &state.http, &state.config, &state.events_tx);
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
