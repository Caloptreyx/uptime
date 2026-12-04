//! Scheduled maintenance windows (organization-wide or per status page).

use super::*;

pub async fn list_maintenance(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<MaintenanceDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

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
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;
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
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM status_pages WHERE id = $1")
        .bind(page_id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;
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
    if !req.monitor_ids.is_empty() {
        let mut wanted = req.monitor_ids.clone();
        wanted.sort();
        wanted.dedup();
        let owned: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM monitors WHERE org_id = $1 AND id = ANY($2)",
        )
        .bind(org_id)
        .bind(&wanted)
        .fetch_one(&state.pool)
        .await?;
        if owned != wanted.len() as i64 {
            return Err(ApiError::BadRequest(
                "One or more selected monitors no longer exist. Reload and try again.".into(),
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
    .bind(&req.monitor_ids)
    .fetch_one(&state.pool)
    .await?;

    // Immediately sync if window is already active
    let _ = sync_maintenance_windows(&state).await;

    if req.notify_subscribers && req.starts_at > Utc::now() {
        notify_status_page_subscribers(
            &state.pool,
            &state.http,
            &state.config.public_url,
            state.config.smtp.as_ref(),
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
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM maintenance_windows WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    sqlx::query("DELETE FROM maintenance_windows WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    // Immediately restore any monitors that were in maintenance solely for this window
    let _ = sync_maintenance_windows(&state).await;

    Ok(Json(serde_json::json!({ "deleted": true })))
}
