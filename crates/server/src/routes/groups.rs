//! Monitor groups and colored tags.
//!
//! Roles: Members create, rename and re-parent groups and tags; deleting either needs Admin.

use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::repositories::ownership::{Owned, require_owned};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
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
    let org_id = auth.active_org(OrgRole::Member)?;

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
    let org_id = auth.active_org(OrgRole::Member)?;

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
    let org_id =
        require_owned(&state.pool, &auth, Owned::MonitorGroup, id, OrgRole::Member).await?;
    let existing: MonitorGroupDto = sqlx::query_as(
        "SELECT id, org_id, parent_id, name, sort_order, created_at FROM monitor_groups WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let next_parent = if req.clear_parent {
        None
    } else if req.parent_id.is_some() {
        req.parent_id
    } else {
        existing.parent_id
    };

    if let (Some(pid), false) = (req.parent_id, req.clear_parent) {
        let parents: HashMap<Uuid, Option<Uuid>> = sqlx::query_as::<_, (Uuid, Option<Uuid>)>(
            "SELECT id, parent_id FROM monitor_groups WHERE org_id = $1",
        )
        .bind(&org_id)
        .fetch_all(&state.pool)
        .await?
        .into_iter()
        .collect();
        if !parents.contains_key(&pid) {
            return Err(ApiError::BadRequest("invalid parent_id".into()));
        }
        if creates_cycle(&parents, id, pid) {
            return Err(ApiError::BadRequest(
                "a group cannot be nested inside itself or one of its subgroups".into(),
            ));
        }
    }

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
    require_owned(&state.pool, &auth, Owned::MonitorGroup, id, OrgRole::Admin).await?;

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
    let org_id = auth.active_org(OrgRole::Member)?;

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
    let org_id = auth.active_org(OrgRole::Member)?;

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
    sqlx::query("UPDATE monitors SET tags = array_remove(tags, $2) WHERE org_id = $1")
        .bind(&row.0)
        .bind(&row.1)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

/// True when making `parent` the parent of `group` would put `group` into its own ancestry.
/// `parents` maps every group of the organization to its parent. An ancestry chain longer
/// than the number of groups means the stored data already loops, which is refused too.
fn creates_cycle(parents: &HashMap<Uuid, Option<Uuid>>, group: Uuid, parent: Uuid) -> bool {
    let mut current = Some(parent);
    let mut steps = 0usize;
    while let Some(id) = current {
        if id == group || steps > parents.len() {
            return true;
        }
        steps += 1;
        current = parents.get(&id).copied().flatten();
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_group_cycles() {
        let [a, b, c, d] = [
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        ];
        // a <- b <- c (c's parent is b, b's parent is a); d is a root.
        let parents: HashMap<Uuid, Option<Uuid>> =
            [(a, None), (b, Some(a)), (c, Some(b)), (d, None)]
                .into_iter()
                .collect();

        assert!(creates_cycle(&parents, a, a), "self parent");
        assert!(creates_cycle(&parents, a, c), "a under its grandchild");
        assert!(creates_cycle(&parents, b, c), "b under its child");
        assert!(!creates_cycle(&parents, c, d));
        assert!(!creates_cycle(&parents, d, c));
        assert!(!creates_cycle(&parents, b, a));

        // Stored data that already loops never hangs and is refused.
        let looped: HashMap<Uuid, Option<Uuid>> = [(a, Some(b)), (b, Some(a)), (d, None)]
            .into_iter()
            .collect();
        assert!(creates_cycle(&looped, d, a));
    }
}
