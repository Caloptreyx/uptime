//! Batched check history for every monitor of an organization, so the dashboard draws the status
//! strips of its monitor list and overview with one request instead of one detail call per monitor.

use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Query, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HistoryWindow {
    /// 24 hourly slots.
    Day,
    /// 90 daily slots.
    Quarter,
}

impl HistoryWindow {
    fn parse(raw: Option<&str>) -> Option<Self> {
        match raw.map(str::trim).unwrap_or("24h") {
            "24h" => Some(Self::Day),
            "90d" => Some(Self::Quarter),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Day => "24h",
            Self::Quarter => "90d",
        }
    }

    fn bucket_secs(self) -> i64 {
        match self {
            Self::Day => 3_600,
            Self::Quarter => 86_400,
        }
    }

    fn slots(self) -> usize {
        match self {
            Self::Day => 24,
            Self::Quarter => 90,
        }
    }
}

/// Start of the first slot. Slots are whole UTC hours or days and the last one holds `now`.
fn window_start(now: DateTime<Utc>, window: HistoryWindow) -> DateTime<Utc> {
    let secs = window.bucket_secs();
    let current = now.timestamp().div_euclid(secs) * secs;
    DateTime::from_timestamp(current - secs * (window.slots() as i64 - 1), 0).unwrap_or(now)
}

#[derive(Debug, Deserialize)]
pub struct HistoryQuery {
    /// `24h` (default) or `90d`.
    pub window: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct SlotRow {
    monitor_id: Uuid,
    slot: i64,
    total: i64,
    up: i64,
    degraded: i64,
    down: i64,
    maintenance: i64,
    avg_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistorySlot {
    pub total: i64,
    pub up: i64,
    pub degraded: i64,
    pub down: i64,
    pub maintenance: i64,
    pub avg_ms: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct MonitorHistory {
    pub monitor_id: Uuid,
    /// One entry per slot, oldest first; `null` where no check ran.
    pub slots: Vec<Option<HistorySlot>>,
}

#[derive(Debug, Serialize)]
pub struct MonitorHistoryResponse {
    pub window: &'static str,
    pub bucket_secs: i64,
    pub start: DateTime<Utc>,
    pub monitors: Vec<MonitorHistory>,
}

/// Places aggregated rows into fixed slots. Every listed monitor gets a full row of slots, rows
/// outside the window (or for monitors not listed) are dropped.
fn fill_slots(monitor_ids: &[Uuid], rows: Vec<SlotRow>, slots: usize) -> Vec<MonitorHistory> {
    let mut by_monitor: HashMap<Uuid, Vec<Option<HistorySlot>>> = monitor_ids
        .iter()
        .map(|id| (*id, vec![None; slots]))
        .collect();
    for r in rows {
        let Ok(idx) = usize::try_from(r.slot) else {
            continue;
        };
        if let Some(cell) = by_monitor
            .get_mut(&r.monitor_id)
            .and_then(|s| s.get_mut(idx))
        {
            *cell = Some(HistorySlot {
                total: r.total,
                up: r.up,
                degraded: r.degraded,
                down: r.down,
                maintenance: r.maintenance,
                avg_ms: r.avg_ms,
            });
        }
    }
    monitor_ids
        .iter()
        .filter_map(|id| {
            by_monitor.remove(id).map(|slots| MonitorHistory {
                monitor_id: *id,
                slots,
            })
        })
        .collect()
}

/// `GET /api/v1/monitors/history?window=24h|90d`: per-slot check counts by state and the mean
/// latency for every monitor of the active organization.
pub async fn get_monitor_history(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(q): Query<HistoryQuery>,
) -> ApiResult<Json<MonitorHistoryResponse>> {
    let org_id = auth.active_org(OrgRole::Member)?;
    let window = HistoryWindow::parse(q.window.as_deref())
        .ok_or_else(|| ApiError::BadRequest("window must be 24h or 90d".into()))?;
    let start = window_start(Utc::now(), window);

    let monitor_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM monitors WHERE org_id = $1 ORDER BY created_at DESC")
            .bind(&org_id)
            .fetch_all(&state.pool)
            .await?;

    let rows: Vec<SlotRow> = sqlx::query_as(
        r#"
        SELECT
            monitor_id,
            floor((extract(epoch FROM checked_at)::double precision - $2) / $3)::bigint AS slot,
            COUNT(*)::bigint AS total,
            COUNT(*) FILTER (WHERE status = 1)::bigint AS up,
            COUNT(*) FILTER (WHERE status = 2)::bigint AS degraded,
            COUNT(*) FILTER (WHERE status = 0)::bigint AS down,
            COUNT(*) FILTER (WHERE status = 4)::bigint AS maintenance,
            AVG(latency_ms)::double precision AS avg_ms
        FROM check_results
        WHERE org_id = $1 AND checked_at >= $4
        GROUP BY monitor_id, slot
        "#,
    )
    .bind(&org_id)
    .bind(start.timestamp() as f64)
    .bind(window.bucket_secs() as f64)
    .bind(start)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(MonitorHistoryResponse {
        window: window.label(),
        bucket_secs: window.bucket_secs(),
        start,
        monitors: fill_slots(&monitor_ids, rows, window.slots()),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn row(monitor_id: Uuid, slot: i64, total: i64, down: i64) -> SlotRow {
        SlotRow {
            monitor_id,
            slot,
            total,
            up: total - down,
            degraded: 0,
            down,
            maintenance: 0,
            avg_ms: Some(42.0),
        }
    }

    #[test]
    fn parses_known_windows_only() {
        assert_eq!(HistoryWindow::parse(None), Some(HistoryWindow::Day));
        assert_eq!(HistoryWindow::parse(Some("24h")), Some(HistoryWindow::Day));
        assert_eq!(
            HistoryWindow::parse(Some(" 90d ")),
            Some(HistoryWindow::Quarter)
        );
        assert_eq!(HistoryWindow::parse(Some("7d")), None);
    }

    #[test]
    fn window_ends_with_the_current_slot() {
        let now = Utc.with_ymd_and_hms(2026, 12, 4, 4, 27, 13).unwrap();
        assert_eq!(
            window_start(now, HistoryWindow::Day),
            Utc.with_ymd_and_hms(2026, 12, 3, 5, 0, 0).unwrap()
        );
        assert_eq!(
            window_start(now, HistoryWindow::Quarter),
            Utc.with_ymd_and_hms(2026, 9, 6, 0, 0, 0).unwrap()
        );
    }

    #[test]
    fn fills_every_monitor_and_drops_rows_outside_the_window() {
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        let stranger = Uuid::from_u128(3);
        let rows = vec![
            row(a, 0, 60, 0),
            row(a, 23, 60, 5),
            row(a, 24, 60, 60),
            row(a, -1, 60, 60),
            row(stranger, 3, 60, 0),
        ];
        let history = fill_slots(&[a, b], rows, 24);
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].monitor_id, a);
        assert_eq!(history[0].slots.len(), 24);
        assert_eq!(history[0].slots[0].as_ref().map(|s| s.down), Some(0));
        assert_eq!(history[0].slots[23].as_ref().map(|s| s.down), Some(5));
        assert_eq!(history[0].slots.iter().filter(|s| s.is_some()).count(), 2);
        assert_eq!(history[1].monitor_id, b);
        assert!(history[1].slots.iter().all(Option::is_none));
    }
}
