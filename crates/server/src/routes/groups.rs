//! Monitor groups and colored tags.

use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Monitor Groups (collapsible / nested) & Colored Tags
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct MonitorGroupDto {
    pub id: Uuid,
    pub org_id: String,
    pub parent_id: Option<Uuid>,
    pub name: String,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateGroupRequest {
    pub name: String,
    pub parent_id: Option<Uuid>,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Debug, Deserialize)]
pub struct UpdateGroupRequest {
    pub name: Option<String>,
    pub parent_id: Option<Uuid>,
    #[serde(default)]
    pub clear_parent: bool,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct MonitorTagDto {
    pub id: Uuid,
    pub org_id: String,
    pub name: String,
    pub color: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateTagRequest {
    pub name: String,
    #[serde(default = "default_tag_color")]
    pub color: String,
}

fn default_tag_color() -> String {
    "#c6f19d".into()
}

fn validate_hex_color(raw: &str) -> ApiResult<String> {
    let v = raw.trim();
    let ok = v.starts_with('#')
        && (v.len() == 4 || v.len() == 7)
        && v[1..].chars().all(|c| c.is_ascii_hexdigit());
    if !ok {
        return Err(ApiError::BadRequest(
            "color must be a hex color like #c6f19d".into(),
        ));
    }
    Ok(v.to_lowercase())
}

pub async fn list_groups(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<MonitorGroupDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let groups: Vec<MonitorGroupDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, parent_id, name, sort_order, created_at
        FROM monitor_groups
        WHERE org_id = $1
        ORDER BY sort_order ASC, name ASC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(groups))
}

pub async fn create_group(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateGroupRequest>,
) -> ApiResult<Json<MonitorGroupDto>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::BadRequest("group name is required".into()));
    }

    if let Some(pid) = req.parent_id {
        let parent_org: Option<String> =
            sqlx::query_scalar("SELECT org_id FROM monitor_groups WHERE id = $1")
                .bind(pid)
                .fetch_optional(&state.pool)
                .await?;
        if parent_org.as_deref() != Some(org_id.as_str()) {
            return Err(ApiError::BadRequest("invalid parent_id".into()));
        }
    }

    let group: MonitorGroupDto = sqlx::query_as(
        r#"
        INSERT INTO monitor_groups (org_id, parent_id, name, sort_order)
        VALUES ($1, $2, $3, $4)
        RETURNING id, org_id, parent_id, name, sort_order, created_at
        "#,
    )
    .bind(&org_id)
    .bind(req.parent_id)
    .bind(name)
    .bind(req.sort_order)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(group))
}

pub async fn update_group(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateGroupRequest>,
) -> ApiResult<Json<MonitorGroupDto>> {
    let existing: MonitorGroupDto = sqlx::query_as(
        "SELECT id, org_id, parent_id, name, sort_order, created_at FROM monitor_groups WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    auth.require_org_role(&existing.org_id, OrgRole::Member)?;

    if req.parent_id == Some(id) {
        return Err(ApiError::BadRequest("a group cannot be its own parent".into()));
    }

    let next_parent = if req.clear_parent {
        None
    } else if req.parent_id.is_some() {
        req.parent_id
    } else {
        existing.parent_id
    };

    let next_name = req
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or(existing.name);

    let updated: MonitorGroupDto = sqlx::query_as(
        r#"
        UPDATE monitor_groups
        SET name = $2, parent_id = $3, sort_order = COALESCE($4, sort_order)
        WHERE id = $1
        RETURNING id, org_id, parent_id, name, sort_order, created_at
        "#,
    )
    .bind(id)
    .bind(&next_name)
    .bind(next_parent)
    .bind(req.sort_order)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(updated))
}

pub async fn delete_group(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM monitor_groups WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    sqlx::query("DELETE FROM monitor_groups WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn list_tags(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<MonitorTagDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let tags: Vec<MonitorTagDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, name, color, created_at
        FROM monitor_tags
        WHERE org_id = $1
        ORDER BY name ASC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(tags))
}

pub async fn create_tag(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateTagRequest>,
) -> ApiResult<Json<MonitorTagDto>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let name = req.name.trim().to_lowercase();
    if name.is_empty() || name.len() > 48 {
        return Err(ApiError::BadRequest(
            "tag name must be between 1 and 48 characters".into(),
        ));
    }
    let color = validate_hex_color(&req.color)?;

    let tag: MonitorTagDto = sqlx::query_as(
        r#"
        INSERT INTO monitor_tags (org_id, name, color)
        VALUES ($1, $2, $3)
        ON CONFLICT (org_id, name) DO UPDATE SET color = EXCLUDED.color
        RETURNING id, org_id, name, color, created_at
        "#,
    )
    .bind(&org_id)
    .bind(&name)
    .bind(&color)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(tag))
}

pub async fn delete_tag(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let row: (String, String) =
        sqlx::query_as("SELECT org_id, name FROM monitor_tags WHERE id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    auth.require_org_role(&row.0, OrgRole::Admin)?;

    sqlx::query("DELETE FROM monitor_tags WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    // Also remove tag from any monitors in this org
    let _ = sqlx::query("UPDATE monitors SET tags = array_remove(tags, $2) WHERE org_id = $1")
        .bind(&row.0)
        .bind(&row.1)
        .execute(&state.pool)
        .await;

    Ok(Json(serde_json::json!({ "deleted": true })))
}
