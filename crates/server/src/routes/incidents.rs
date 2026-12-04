use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::repositories::ownership::{Owned, require_owned};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use pulsegrid_shared::DashboardEvent;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct IncidentDto {
    pub id: Uuid,
    pub org_id: String,
    pub monitor_id: Option<Uuid>,
    pub title: String,
    pub status: String,
    pub severity: String,
    pub auto_created: bool,
    pub cause: Option<String>,
    pub started_at: DateTime<Utc>,
    pub acknowledged_at: Option<DateTime<Utc>>,
    pub resolved_at: Option<DateTime<Utc>>,
    pub created_by: Option<String>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct IncidentUpdateDto {
    pub id: Uuid,
    pub incident_id: Uuid,
    pub status: String,
    pub message: String,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct IncidentDetailDto {
    #[serde(flatten)]
    pub incident: IncidentDto,
    pub updates: Vec<IncidentUpdateDto>,
}

#[derive(Debug, Deserialize)]
pub struct CreateIncidentRequest {
    pub title: String,
    pub monitor_id: Option<Uuid>,
    #[serde(default = "default_severity")]
    pub severity: String,
    #[serde(default = "default_status")]
    pub status: String,
    pub message: String,
}

fn default_severity() -> String {
    "major".into()
}
fn default_status() -> String {
    "investigating".into()
}

#[derive(Debug, Deserialize)]
pub struct PostIncidentUpdateRequest {
    pub status: String,
    pub message: String,
}

pub async fn list_incidents(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<IncidentDto>>> {
    let org_id = auth.active_org(OrgRole::Member)?;

    let rows: Vec<IncidentDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, monitor_id, title, status, severity, auto_created, cause,
               started_at, acknowledged_at, resolved_at, created_by, updated_at
        FROM incidents
        WHERE org_id = $1
        ORDER BY (resolved_at IS NOT NULL) ASC, started_at DESC
        LIMIT 100
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn get_incident(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<IncidentDetailDto>> {
    require_owned(&state.pool, &auth, Owned::Incident, id, OrgRole::Member).await?;
    let incident: IncidentDto = sqlx::query_as(
        r#"
        SELECT id, org_id, monitor_id, title, status, severity, auto_created, cause,
               started_at, acknowledged_at, resolved_at, created_by, updated_at
        FROM incidents
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let updates: Vec<IncidentUpdateDto> = sqlx::query_as(
        r#"
        SELECT id, incident_id, status, message, created_by, created_at
        FROM incident_updates
        WHERE incident_id = $1
        ORDER BY created_at ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(IncidentDetailDto { incident, updates }))
}

pub async fn create_incident(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(mut req): Json<CreateIncidentRequest>,
) -> ApiResult<Json<IncidentDetailDto>> {
    let org_id = auth.active_org(OrgRole::Member)?;
    if req.title.trim().is_empty() {
        return Err(ApiError::BadRequest("incident title is required".into()));
    }
    if req.message.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "the first update needs a message".into(),
        ));
    }
    req.status = parse_incident_status(&req.status)?;
    req.severity = parse_severity(&req.severity)?;
    if let Some(mid) = req.monitor_id {
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM monitors WHERE id = $1 AND org_id = $2)",
        )
        .bind(mid)
        .bind(&org_id)
        .fetch_one(&state.pool)
        .await?;
        if !owned {
            return Err(ApiError::BadRequest("unknown monitor".into()));
        }
    }

    let incident: IncidentDto = sqlx::query_as(
        r#"
        INSERT INTO incidents (
            org_id, monitor_id, title, status, severity, auto_created, cause, created_by,
            acknowledged_at, resolved_at
        )
        VALUES (
            $1, $2, $3, $4, $5, FALSE, $6, $7,
            CASE WHEN $8 THEN NOW() END,
            CASE WHEN $4 = 'resolved' THEN NOW() END
        )
        RETURNING id, org_id, monitor_id, title, status, severity, auto_created, cause,
                  started_at, acknowledged_at, resolved_at, created_by, updated_at
        "#,
    )
    .bind(&org_id)
    .bind(req.monitor_id)
    .bind(req.title.trim())
    .bind(&req.status)
    .bind(&req.severity)
    .bind(&req.message)
    .bind(&auth.user.name)
    .bind(is_acknowledged_status(&req.status))
    .fetch_one(&state.pool)
    .await?;

    let update: IncidentUpdateDto = sqlx::query_as(
        r#"
        INSERT INTO incident_updates (incident_id, status, message, created_by)
        VALUES ($1, $2, $3, $4)
        RETURNING id, incident_id, status, message, created_by, created_at
        "#,
    )
    .bind(incident.id)
    .bind(&req.status)
    .bind(&req.message)
    .bind(&auth.user.name)
    .fetch_one(&state.pool)
    .await?;

    let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
        org_id: org_id.clone(),
        incident_id: incident.id,
        monitor_id: incident.monitor_id,
        status: incident.status.clone(),
        title: incident.title.clone(),
    });

    crate::services::notify::notify_status_page_subscribers(
        &state,
        crate::services::notify::SubscriberNotice {
            org_id,
            status_page_id: None,
            monitor_id: incident.monitor_id,
            event_type: "incident.created".into(),
            incident_id: Some(incident.id),
            subject: format!("Incident: {}", incident.title),
            body: format!(
                "{}\n\nStatus: {}\nSeverity: {}",
                req.message, incident.status, incident.severity
            ),
        },
    )
    .await;

    Ok(Json(IncidentDetailDto {
        incident,
        updates: vec![update],
    }))
}

#[derive(Debug, Deserialize)]
pub struct UpdateIncidentRequest {
    pub title: Option<String>,
    pub severity: Option<String>,
}

pub async fn update_incident(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateIncidentRequest>,
) -> ApiResult<Json<IncidentDto>> {
    require_owned(&state.pool, &auth, Owned::Incident, id, OrgRole::Member).await?;

    let new_title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let title_changed = new_title.is_some();
    let new_severity = req.severity.as_deref().map(parse_severity).transpose()?;

    let updated: IncidentDto = sqlx::query_as(
        r#"
        UPDATE incidents
        SET title = COALESCE($2, title),
            severity = COALESCE($3, severity),
            title_edited = CASE WHEN $4 THEN TRUE ELSE title_edited END,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, org_id, monitor_id, title, status, severity, auto_created, cause,
                  started_at, acknowledged_at, resolved_at, created_by, updated_at
        "#,
    )
    .bind(id)
    .bind(new_title)
    .bind(new_severity)
    .bind(title_changed)
    .fetch_one(&state.pool)
    .await?;

    let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
        org_id: updated.org_id.clone(),
        incident_id: updated.id,
        monitor_id: updated.monitor_id,
        status: updated.status.clone(),
        title: updated.title.clone(),
    });

    Ok(Json(updated))
}

pub async fn add_incident_update(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(mut req): Json<PostIncidentUpdateRequest>,
) -> ApiResult<Json<IncidentUpdateDto>> {
    let org_id = require_owned(&state.pool, &auth, Owned::Incident, id, OrgRole::Member).await?;
    let (title, monitor_id): (String, Option<Uuid>) =
        sqlx::query_as("SELECT title, monitor_id FROM incidents WHERE id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    req.status = parse_incident_status(&req.status)?;
    if req.message.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "write a message for this update".into(),
        ));
    }

    let resolved = req.status == "resolved";
    let acked = is_acknowledged_status(&req.status);

    sqlx::query(
        r#"
        UPDATE incidents
        SET status = $2,
            resolved_at = CASE WHEN $3 THEN COALESCE(resolved_at, NOW()) ELSE NULL END,
            acknowledged_at = CASE WHEN $4 THEN COALESCE(acknowledged_at, NOW()) ELSE acknowledged_at END,
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(id)
    .bind(&req.status)
    .bind(resolved)
    .bind(acked)
    .execute(&state.pool)
    .await?;

    let update: IncidentUpdateDto = sqlx::query_as(
        r#"
        INSERT INTO incident_updates (incident_id, status, message, created_by)
        VALUES ($1, $2, $3, $4)
        RETURNING id, incident_id, status, message, created_by, created_at
        "#,
    )
    .bind(id)
    .bind(&req.status)
    .bind(&req.message)
    .bind(&auth.user.name)
    .fetch_one(&state.pool)
    .await?;

    let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
        org_id: org_id.clone(),
        incident_id: id,
        monitor_id,
        status: req.status.clone(),
        title: title.clone(),
    });

    let event_type = if resolved {
        "incident.resolved"
    } else {
        "incident.updated"
    };

    crate::services::notify::notify_status_page_subscribers(
        &state,
        crate::services::notify::SubscriberNotice {
            org_id,
            status_page_id: None,
            monitor_id,
            event_type: event_type.into(),
            incident_id: Some(id),
            subject: format!("Update ({}): {}", req.status, title),
            body: format!("{}\n\nCurrent status: {}", req.message, req.status),
        },
    )
    .await;

    Ok(Json(update))
}

const INCIDENT_STATUSES: [&str; 5] = [
    "investigating",
    "acknowledged",
    "identified",
    "monitoring",
    "resolved",
];

/// Normalizes an incident status; unknown values would never leave "open" in the UI.
fn parse_incident_status(raw: &str) -> ApiResult<String> {
    let s = raw.trim().to_lowercase();
    if INCIDENT_STATUSES.contains(&s.as_str()) {
        Ok(s)
    } else {
        Err(ApiError::BadRequest(format!(
            "status must be one of: {}",
            INCIDENT_STATUSES.join(", ")
        )))
    }
}

/// Statuses that mean someone is working on the incident; they set `acknowledged_at`.
fn is_acknowledged_status(status: &str) -> bool {
    matches!(status, "acknowledged" | "identified" | "monitoring")
}

const INCIDENT_SEVERITIES: [&str; 3] = ["minor", "major", "critical"];

/// Normalizes a severity given by a user; unknown values are a 400, never silently dropped.
fn parse_severity(raw: &str) -> ApiResult<String> {
    let s = raw.trim().to_lowercase();
    if INCIDENT_SEVERITIES.contains(&s.as_str()) {
        Ok(s)
    } else {
        Err(ApiError::BadRequest(format!(
            "severity must be one of: {}",
            INCIDENT_SEVERITIES.join(", ")
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn severity_and_status_validation_is_strict_and_normalizing() {
        assert_eq!(parse_severity(" Critical ").unwrap(), "critical");
        assert!(
            parse_severity("sev1").is_err(),
            "unknown severities are rejected, not ignored"
        );
        assert_eq!(parse_incident_status("Monitoring").unwrap(), "monitoring");
        assert!(parse_incident_status("closed").is_err());
        for status in ["acknowledged", "identified", "monitoring"] {
            assert!(is_acknowledged_status(status), "{status}");
        }
        assert!(!is_acknowledged_status("investigating"));
        assert!(!is_acknowledged_status("resolved"));
    }
}
