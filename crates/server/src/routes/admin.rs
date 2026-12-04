use crate::auth::AuthContext;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct AdminStatsResponse {
    pub total_users: i64,
    pub total_organizations: i64,
    pub total_monitors: i64,
    pub total_workers: i64,
    pub online_workers: i64,
    pub checks_last_24h: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AdminUserRow {
    pub id: String,
    pub name: String,
    pub email: String,
    pub role: Option<String>,
    pub banned: Option<bool>,
    pub created_at: DateTime<Utc>,
    pub org_count: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AdminOrgRow {
    pub id: String,
    pub name: String,
    pub slug: Option<String>,
    pub created_at: DateTime<Utc>,
    pub member_count: i64,
    pub monitor_count: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateUserRoleRequest {
    pub role: String, // "admin" | "user"
}

#[derive(Debug, Deserialize)]
pub struct SetUserBannedRequest {
    pub banned: bool,
    pub reason: Option<String>,
}

/// Server Admin instance-wide statistics.
pub async fn admin_stats(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<AdminStatsResponse>> {
    auth.require_server_admin()?;

    let total_users: i64 = sqlx::query_scalar(r#"SELECT COUNT(*)::bigint FROM "user""#)
        .fetch_one(&state.pool)
        .await
        .unwrap_or(0);
    let total_organizations: i64 =
        sqlx::query_scalar(r#"SELECT COUNT(*)::bigint FROM "organization""#)
            .fetch_one(&state.pool)
            .await
            .unwrap_or(0);
    let total_monitors: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM monitors")
        .fetch_one(&state.pool)
        .await
        .unwrap_or(0);
    let (total_workers, online_workers): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*)::bigint, COUNT(*) FILTER (WHERE online)::bigint FROM workers",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap_or((0, 0));
    let checks_last_24h: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM check_results WHERE checked_at >= NOW() - INTERVAL '24 hours'",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);

    Ok(Json(AdminStatsResponse {
        total_users,
        total_organizations,
        total_monitors,
        total_workers,
        online_workers,
        checks_last_24h,
    }))
}

/// Lists all registered users across the server (Server Admin only).
pub async fn admin_list_users(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<AdminUserRow>>> {
    auth.require_server_admin()?;

    let rows: Vec<AdminUserRow> = sqlx::query_as(
        r#"
        SELECT
            u.id,
            u.name,
            u.email,
            u.role,
            u.banned,
            u."createdAt" AS created_at,
            (SELECT COUNT(*)::bigint FROM "member" m WHERE m."userId" = u.id) AS org_count
        FROM "user" u
        ORDER BY u."createdAt" DESC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

/// Updates a user's server-level role (`admin` or `user`).
pub async fn admin_set_user_role(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(user_id): Path<String>,
    Json(req): Json<UpdateUserRoleRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    auth.require_server_admin()?;
    if req.role != "admin" && req.role != "user" {
        return Err(ApiError::BadRequest(
            "server role must be 'admin' or 'user'".into(),
        ));
    }
    if user_id == auth.user.id && req.role != "admin" {
        return Err(ApiError::BadRequest(
            "you cannot demote your own server admin account".into(),
        ));
    }

    let result = sqlx::query(r#"UPDATE "user" SET role = $2, "updatedAt" = NOW() WHERE id = $1"#)
        .bind(&user_id)
        .bind(&req.role)
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound("user not found".into()));
    }

    Ok(Json(serde_json::json!({ "ok": true, "role": req.role })))
}

/// Bans or unbans a user across the entire server.
pub async fn admin_set_user_banned(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(user_id): Path<String>,
    Json(req): Json<SetUserBannedRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    auth.require_server_admin()?;
    if user_id == auth.user.id {
        return Err(ApiError::BadRequest("you cannot ban yourself".into()));
    }

    // Unbanning clears the reason and any expiry Better Auth may have stored; bans set here
    // are permanent until an admin lifts them.
    let result = sqlx::query(
        r#"UPDATE "user"
           SET banned = $2,
               "banReason" = CASE WHEN $2 THEN $3 ELSE NULL END,
               "banExpires" = NULL,
               "updatedAt" = NOW()
           WHERE id = $1"#,
    )
    .bind(&user_id)
    .bind(req.banned)
    .bind(&req.reason)
    .execute(&state.pool)
    .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound("user not found".into()));
    }

    if req.banned {
        let _ = sqlx::query(r#"DELETE FROM "session" WHERE "userId" = $1"#)
            .bind(&user_id)
            .execute(&state.pool)
            .await;
    }

    Ok(Json(
        serde_json::json!({ "ok": true, "banned": req.banned }),
    ))
}

/// Lists all organizations on the server with member & monitor counts (Server Admin only).
pub async fn admin_list_organizations(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<AdminOrgRow>>> {
    auth.require_server_admin()?;

    let rows: Vec<AdminOrgRow> = sqlx::query_as(
        r#"
        SELECT
            o.id,
            o.name,
            o.slug,
            o."createdAt" AS created_at,
            (SELECT COUNT(*)::bigint FROM "member" m WHERE m."organizationId" = o.id) AS member_count,
            (SELECT COUNT(*)::bigint FROM monitors mon WHERE mon.org_id = o.id) AS monitor_count
        FROM "organization" o
        ORDER BY o."createdAt" DESC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}
