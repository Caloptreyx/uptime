//! Scheduled maintenance windows (organization-wide or per status page).

use super::public::invalidate_public_status_cache;
use super::*;
use crate::repositories::ownership::{Owned, require_owned};

pub async fn list_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<MaintenanceDto>>> {
    let org_id = auth.active_org(OrgRole::Member)?;

    let rows: Vec<MaintenanceDto> = sqlx::query_as(
        r#"
        SELECT id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at
        FROM maintenance_windows
        WHERE org_id = $1
        ORDER BY starts_at DESC
        LIMIT 100
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn create_org_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateMaintenanceRequest>,
) -> ApiResult<Json<MaintenanceDto>> {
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
) -> ApiResult<Json<MaintenanceDto>> {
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

async fn insert_maintenance(
    state: &AppState,
    org_id: &str,
    status_page_id: Option<Uuid>,
    req: CreateMaintenanceRequest,
) -> ApiResult<Json<MaintenanceDto>> {
    if req.title.trim().is_empty() {
        return Err(ApiError::BadRequest("Maintenance title is required".into()));
    }
    if req.ends_at <= req.starts_at {
        return Err(ApiError::BadRequest(
            "The end time must be after the start time".into(),
        ));
    }
    if req.ends_at <= Utc::now() {
        return Err(ApiError::BadRequest(
            "This window has already ended. Pick an end time in the future.".into(),
        ));
    }
    let mut monitor_ids = req.monitor_ids.clone();
    monitor_ids.sort();
    monitor_ids.dedup();
    if !monitor_ids.is_empty() {
        let owned: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM monitors WHERE org_id = $1 AND id = ANY($2)")
                .bind(org_id)
                .bind(&monitor_ids)
                .fetch_one(&state.pool)
                .await?;
        if owned != monitor_ids.len() as i64 {
            return Err(ApiError::BadRequest(
                "One or more selected monitors no longer exist. Reload and try again.".into(),
            ));
        }
    } else if let Some(page_id) = status_page_id {
        // An empty list puts every monitor of the organization into maintenance; a page's
        // window with none selected means the monitors on that page.
        monitor_ids = sqlx::query_scalar(
            "SELECT monitor_id FROM status_page_monitors WHERE status_page_id = $1 ORDER BY monitor_id",
        )
        .bind(page_id)
        .fetch_all(&state.pool)
        .await?;
        if monitor_ids.is_empty() {
            return Err(ApiError::BadRequest(
                "This status page has no monitors yet. Add monitors to it first, or choose the monitors the maintenance covers.".into(),
            ));
        }
    }

    let row: MaintenanceDto = sqlx::query_as(
        r#"
        INSERT INTO maintenance_windows (org_id, status_page_id, title, description, starts_at, ends_at, monitor_ids)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, status_page_id, title, description, starts_at, ends_at, monitor_ids, created_at
        "#,
    )
    .bind(org_id)
    .bind(status_page_id)
    .bind(req.title.trim())
    .bind(&req.description)
    .bind(req.starts_at)
    .bind(req.ends_at)
    .bind(&monitor_ids)
    .fetch_one(&state.pool)
    .await?;
    invalidate_public_status_cache();

    // Immediately sync if window is already active
    if let Err(e) = sync_maintenance_windows(state).await {
        tracing::warn!(error = %e, "maintenance sync after create failed");
    }

    if req.notify_subscribers && req.starts_at > Utc::now() {
        notify_status_page_subscribers(
            state,
            SubscriberNotice {
                org_id: org_id.to_string(),
                status_page_id,
                monitor_id: None,
                event_type: "maintenance.scheduled".into(),
                incident_id: None,
                subject: format!("Scheduled maintenance: {}", row.title),
                body: format!(
                    "Maintenance \"{}\" has been scheduled.\n\nWindow: {} to {}\n\n{}",
                    row.title,
                    row.starts_at.to_rfc3339(),
                    row.ends_at.to_rfc3339(),
                    row.description.as_deref().unwrap_or("No additional notes.")
                ),
            },
        )
        .await;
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
