//! Scheduled maintenance windows (organization-wide or per status page).

use super::public::invalidate_public_status_cache;
use super::*;
use crate::repositories::ownership::{Owned, require_owned};

/// Column list matching [`MaintenanceWindowDto`].
macro_rules! window_columns {
    () => {
        "id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at, \
         notify_subscribers"
    };
}

pub async fn list_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<MaintenanceWindowDto>>> {
    let org_id = auth.active_org(OrgRole::Member)?;

    let rows: Vec<MaintenanceWindowDto> = sqlx::query_as(concat!(
        "SELECT ",
        window_columns!(),
        " FROM maintenance_windows WHERE org_id = $1 ORDER BY starts_at DESC LIMIT 100"
    ))
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn create_org_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateMaintenanceRequest>,
) -> ApiResult<Json<MaintenanceWindowDto>> {
    let org_id = auth.active_org(OrgRole::Admin)?;
    if let Some(page_id) = req.status_page_id {
        // The page must belong to the caller's org, or the window would show on another tenant's page.
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM status_pages WHERE id = $1 AND org_id = $2)",
        )
        .bind(page_id)
        .bind(&org_id)
        .fetch_one(&state.pool)
        .await?;
        if !owned {
            return Err(ApiError::NotFound("status page not found".into()));
        }
    }
    insert_maintenance(&state, &org_id, req.status_page_id, req).await
}

pub async fn create_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(page_id): Path<Uuid>,
    Json(req): Json<CreateMaintenanceRequest>,
) -> ApiResult<Json<MaintenanceWindowDto>> {
    let org_id = require_owned(
        &state.pool,
        &auth,
        Owned::StatusPage,
        page_id,
        OrgRole::Admin,
    )
    .await?;
    insert_maintenance(&state, &org_id, Some(page_id), req).await
}

/// The checks every new or edited window passes.
fn validate_window(
    title: &str,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Result<(), String> {
    if title.trim().is_empty() {
        return Err("Maintenance title is required".into());
    }
    if ends_at <= starts_at {
        return Err("The end time must be after the start time".into());
    }
    if ends_at <= now {
        return Err("This window has already ended. Pick an end time in the future.".into());
    }
    Ok(())
}

/// Times and notification state of a window, before or after an edit.
#[derive(Debug, Clone, Copy, PartialEq)]
struct WindowState {
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    notified_start: bool,
    notified_end: bool,
}

/// Applies new times to a window and works out its notification state:
/// - a window that has ended can no longer change;
/// - a running window given an end time that has passed ends now (it closes, monitors leave
///   maintenance and subscribers get the "completed" notice once);
/// - a window moved to start in the future reopens: it notifies "started" again when it starts;
/// - otherwise the start notice already sent stays sent and the end notice is still to come.
fn plan_window_update(
    current: WindowState,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Result<WindowState, String> {
    if current.ends_at <= now {
        return Err("This window has ended and can no longer be changed.".into());
    }
    if ends_at <= starts_at {
        return Err("The end time must be after the start time".into());
    }
    let running = current.starts_at <= now && starts_at <= now;
    if ends_at <= now {
        if !running {
            return Err("This window has already ended. Pick an end time in the future.".into());
        }
        return Ok(WindowState {
            starts_at,
            ends_at: now,
            notified_start: current.notified_start,
            notified_end: false,
        });
    }
    Ok(WindowState {
        starts_at,
        ends_at,
        notified_start: if starts_at > now {
            false
        } else {
            current.notified_start
        },
        notified_end: false,
    })
}

/// Checks a window's monitor list (deduplicated, all in the organization). A page's window with
/// none selected covers the monitors on that page; an organization window with none covers every
/// monitor of the organization.
async fn resolve_window_monitors(
    pool: &sqlx::PgPool,
    org_id: &str,
    status_page_id: Option<Uuid>,
    requested: &[Uuid],
) -> ApiResult<Vec<Uuid>> {
    let mut monitor_ids = requested.to_vec();
    monitor_ids.sort();
    monitor_ids.dedup();
    if !monitor_ids.is_empty() {
        let owned: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM monitors WHERE org_id = $1 AND id = ANY($2)")
                .bind(org_id)
                .bind(&monitor_ids)
                .fetch_one(pool)
                .await?;
        if owned != monitor_ids.len() as i64 {
            return Err(ApiError::BadRequest(
                "One or more selected monitors no longer exist. Reload and try again.".into(),
            ));
        }
    } else if let Some(page_id) = status_page_id {
        monitor_ids = sqlx::query_scalar(
            "SELECT monitor_id FROM status_page_monitors WHERE status_page_id = $1 ORDER BY monitor_id",
        )
        .bind(page_id)
        .fetch_all(pool)
        .await?;
        if monitor_ids.is_empty() {
            return Err(ApiError::BadRequest(
                "This status page has no monitors yet. Add monitors to it first, or choose the monitors the maintenance covers.".into(),
            ));
        }
    }
    Ok(monitor_ids)
}

/// What a create request's `notify_subscribers` means: the stored setting (which gates the start
/// and end notices) and whether to send the "scheduled" notice now. Omitted keeps the behaviour
/// from before the setting was stored: start and end notices, no "scheduled" notice.
fn notify_choice(
    requested: Option<bool>,
    starts_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> (bool, bool) {
    match requested {
        None => (true, false),
        Some(notify) => (notify, notify && starts_at > now),
    }
}

fn scheduled_notice(org_id: &str, window: &MaintenanceDto, rescheduled: bool) -> SubscriberNotice {
    let (subject, lead) = if rescheduled {
        ("Maintenance rescheduled", "has been rescheduled")
    } else {
        ("Scheduled maintenance", "has been scheduled")
    };
    SubscriberNotice {
        org_id: org_id.to_string(),
        status_page_id: window.status_page_id,
        monitor_id: None,
        event_type: "maintenance.scheduled".into(),
        incident_id: None,
        subject: format!("{subject}: {}", window.title),
        body: format!(
            "Maintenance \"{}\" {lead}.\n\nWindow: {} to {}\n\n{}",
            window.title,
            window.starts_at.to_rfc3339(),
            window.ends_at.to_rfc3339(),
            window
                .description
                .as_deref()
                .unwrap_or("No additional notes.")
        ),
    }
}

async fn insert_maintenance(
    state: &AppState,
    org_id: &str,
    status_page_id: Option<Uuid>,
    req: CreateMaintenanceRequest,
) -> ApiResult<Json<MaintenanceWindowDto>> {
    let now = Utc::now();
    validate_window(&req.title, req.starts_at, req.ends_at, now).map_err(ApiError::BadRequest)?;
    let (notify, announce) = notify_choice(req.notify_subscribers, req.starts_at, now);
    let monitor_ids =
        resolve_window_monitors(&state.pool, org_id, status_page_id, &req.monitor_ids).await?;

    let row: MaintenanceWindowDto = sqlx::query_as(concat!(
        "INSERT INTO maintenance_windows \
         (org_id, status_page_id, title, description, starts_at, ends_at, monitor_ids, notify_subscribers) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ",
        window_columns!()
    ))
    .bind(org_id)
    .bind(status_page_id)
    .bind(req.title.trim())
    .bind(&req.description)
    .bind(req.starts_at)
    .bind(req.ends_at)
    .bind(&monitor_ids)
    .bind(notify)
    .fetch_one(&state.pool)
    .await?;
    invalidate_public_status_cache();

    // Immediately sync if window is already active
    if let Err(e) = sync_maintenance_windows(state).await {
        tracing::warn!(error = %e, "maintenance sync after create failed");
    }

    if announce {
        notify_status_page_subscribers(state, scheduled_notice(org_id, &row.window, false)).await;
    }

    Ok(Json(row))
}

#[derive(sqlx::FromRow)]
struct StoredWindowRow {
    status_page_id: Option<Uuid>,
    title: String,
    description: Option<String>,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    monitor_ids: Vec<Uuid>,
    notify_subscribers: bool,
    notified_start: bool,
    notified_end: bool,
}

/// `PATCH /api/v1/maintenance/{id}`: edit a window that has not ended. Monitors move in and out
/// of maintenance at once, and subscribers hear about new times when the window is still ahead.
pub async fn update_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateMaintenanceRequest>,
) -> ApiResult<Json<MaintenanceWindowDto>> {
    let org_id = require_owned(
        &state.pool,
        &auth,
        Owned::MaintenanceWindow,
        id,
        OrgRole::Admin,
    )
    .await?;
    let stored: StoredWindowRow = sqlx::query_as(
        r#"
        SELECT status_page_id, title, description, starts_at, ends_at, monitor_ids,
               notify_subscribers, notified_start, notified_end
        FROM maintenance_windows WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let now = Utc::now();
    let title = req.title.unwrap_or(stored.title);
    let starts_at = req.starts_at.unwrap_or(stored.starts_at);
    let ends_at = req.ends_at.unwrap_or(stored.ends_at);
    if title.trim().is_empty() {
        return Err(ApiError::BadRequest("Maintenance title is required".into()));
    }
    let plan = plan_window_update(
        WindowState {
            starts_at: stored.starts_at,
            ends_at: stored.ends_at,
            notified_start: stored.notified_start,
            notified_end: stored.notified_end,
        },
        starts_at,
        ends_at,
        now,
    )
    .map_err(ApiError::BadRequest)?;
    let description = match req.description {
        Some(d) if d.trim().is_empty() => None,
        Some(d) => Some(d),
        None => stored.description,
    };
    let monitor_ids = match &req.monitor_ids {
        Some(ids) => {
            resolve_window_monitors(&state.pool, &org_id, stored.status_page_id, ids).await?
        }
        None => stored.monitor_ids,
    };
    let notify = req.notify_subscribers.unwrap_or(stored.notify_subscribers);

    let row: MaintenanceWindowDto = sqlx::query_as(concat!(
        "UPDATE maintenance_windows \
         SET title = $2, description = $3, starts_at = $4, ends_at = $5, monitor_ids = $6, \
             notify_subscribers = $7, notified_start = $8, notified_end = $9 \
         WHERE id = $1 RETURNING ",
        window_columns!()
    ))
    .bind(id)
    .bind(title.trim())
    .bind(&description)
    .bind(plan.starts_at)
    .bind(plan.ends_at)
    .bind(&monitor_ids)
    .bind(notify)
    .bind(plan.notified_start)
    .bind(plan.notified_end)
    .fetch_one(&state.pool)
    .await?;
    invalidate_public_status_cache();

    // Enter or leave maintenance for the new times and monitors, and send due start/end notices.
    if let Err(e) = sync_maintenance_windows(&state).await {
        tracing::warn!(error = %e, "maintenance sync after update failed");
    }

    let moved = plan.starts_at != stored.starts_at || plan.ends_at != stored.ends_at;
    if notify && moved && plan.starts_at > now {
        notify_status_page_subscribers(&state, scheduled_notice(&org_id, &row.window, true)).await;
    }

    Ok(Json(row))
}

pub async fn delete_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    require_owned(
        &state.pool,
        &auth,
        Owned::MaintenanceWindow,
        id,
        OrgRole::Admin,
    )
    .await?;

    sqlx::query("DELETE FROM maintenance_windows WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    invalidate_public_status_cache();

    // Immediately restore any monitors that were in maintenance solely for this window
    if let Err(e) = sync_maintenance_windows(&state).await {
        tracing::warn!(error = %e, "maintenance sync after delete failed");
    }

    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn at(h: u32, m: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 5, h, m, 0).unwrap()
    }

    fn window(starts_at: DateTime<Utc>, ends_at: DateTime<Utc>, started: bool) -> WindowState {
        WindowState {
            starts_at,
            ends_at,
            notified_start: started,
            notified_end: false,
        }
    }

    #[test]
    fn new_and_edited_windows_are_validated_alike() {
        let now = at(12, 0);
        assert!(validate_window("Database upgrade", at(13, 0), at(14, 0), now).is_ok());
        assert!(validate_window("  ", at(13, 0), at(14, 0), now).is_err());
        assert!(validate_window("Upgrade", at(14, 0), at(13, 0), now).is_err());
        assert!(validate_window("Upgrade", at(10, 0), at(11, 0), now).is_err());

        let upcoming = window(at(13, 0), at(14, 0), false);
        assert!(plan_window_update(upcoming, at(14, 0), at(13, 30), now).is_err());
        assert!(plan_window_update(upcoming, at(10, 0), at(11, 0), now).is_err());
    }

    #[test]
    fn notify_setting_from_a_create_request() {
        let now = at(12, 0);
        assert_eq!(notify_choice(None, at(13, 0), now), (true, false));
        assert_eq!(notify_choice(Some(true), at(13, 0), now), (true, true));
        assert_eq!(notify_choice(Some(true), at(11, 0), now), (true, false));
        assert_eq!(notify_choice(Some(false), at(13, 0), now), (false, false));
    }

    #[test]
    fn ended_windows_cannot_change() {
        let now = at(12, 0);
        let ended = WindowState {
            starts_at: at(9, 0),
            ends_at: at(10, 0),
            notified_start: true,
            notified_end: true,
        };
        assert!(plan_window_update(ended, at(9, 0), at(15, 0), now).is_err());
    }

    #[test]
    fn running_window_ending_in_the_past_closes_now() {
        let now = at(12, 0);
        let running = window(at(11, 0), at(13, 0), true);
        let plan = plan_window_update(running, at(11, 0), at(11, 30), now).unwrap();
        assert_eq!(plan.ends_at, now);
        assert!(plan.notified_start, "the start notice already went out");
        assert!(!plan.notified_end, "the completed notice is still to send");
    }

    #[test]
    fn window_moved_to_the_future_reopens() {
        let now = at(12, 0);
        let running = window(at(11, 0), at(13, 0), true);
        let plan = plan_window_update(running, at(15, 0), at(16, 0), now).unwrap();
        assert_eq!((plan.starts_at, plan.ends_at), (at(15, 0), at(16, 0)));
        assert!(
            !plan.notified_start,
            "it notifies again when it really starts"
        );
        assert!(!plan.notified_end);
    }

    #[test]
    fn extending_a_running_window_keeps_its_start_notice() {
        let now = at(12, 0);
        let running = window(at(11, 0), at(13, 0), true);
        let plan = plan_window_update(running, at(11, 0), at(14, 0), now).unwrap();
        assert_eq!(plan.ends_at, at(14, 0));
        assert!(plan.notified_start);
    }
}
