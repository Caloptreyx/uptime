//! Organization API tokens for the CLI, CI and GitOps sync.

use crate::auth::{AuthContext, OrgRole};
use crate::crypto::{generate_token, sha256_hex};
use crate::error::{ApiError, ApiResult};
use crate::repositories::ownership::{Owned, require_owned};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ApiTokenDto {
    pub id: Uuid,
    pub name: String,
    pub token_prefix: String,
    pub role: String,
    pub last_used_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateApiTokenRequest {
    pub name: String,
    #[serde(default = "default_token_role")]
    pub role: String,
    pub expires_in_days: Option<i64>,
}

fn default_token_role() -> String {
    "admin".into()
}

#[derive(Debug, Serialize)]
pub struct CreateApiTokenResponse {
    pub token: ApiTokenDto,
    pub raw_token: String,
}

pub async fn list_api_tokens(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<ApiTokenDto>>> {
    let org_id = auth.active_org(OrgRole::Admin)?;

    let rows: Vec<ApiTokenDto> = sqlx::query_as(
        r#"
        SELECT id, name, token_prefix, role, last_used_at, expires_at, created_at
        FROM api_tokens
        WHERE org_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

/// The organization role a new token carries. There is no read-only role yet: a `read` token
/// would act as a Member, who can create monitors and trigger checks, so it is refused rather
/// than silently granting writes.
fn parse_token_role(raw: &str) -> Result<OrgRole, String> {
    match raw.trim().to_lowercase().as_str() {
        "member" => Ok(OrgRole::Member),
        "admin" => Ok(OrgRole::Admin),
        "owner" => Ok(OrgRole::Owner),
        "read" => Err("read-only API tokens are not supported yet; \
                       use member (create and edit monitors), admin or owner"
            .into()),
        other => Err(format!(
            "unknown token role '{other}'; use member, admin or owner"
        )),
    }
}

pub async fn create_api_token(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateApiTokenRequest>,
) -> ApiResult<Json<CreateApiTokenResponse>> {
    let org_id = auth.active_org(OrgRole::Admin)?;
    // A leaked short-lived token must not be able to leave a permanent one behind.
    if auth.api_token_id().is_some() {
        return Err(ApiError::Forbidden(
            "API tokens cannot create other API tokens; sign in to the dashboard to create one"
                .into(),
        ));
    }
    // Tokens act as their creator's membership (see `authenticate_api_token`), so a server admin
    // must join the organization before issuing one for it.
    let Some(creator_role) = auth.org_role(&org_id) else {
        return Err(ApiError::BadRequest(
            "join this organization before creating an API token for it".into(),
        ));
    };

    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::BadRequest("token name is required".into()));
    }
    let role = parse_token_role(&req.role).map_err(ApiError::BadRequest)?;
    if role > creator_role {
        return Err(ApiError::Forbidden(format!(
            "you cannot create a token with a higher role than your own ({})",
            creator_role.as_str()
        )));
    }
    let role = role.as_str();

    let expires_at = match req.expires_in_days {
        None => None,
        Some(days @ 1..=3650) => Some(Utc::now() + chrono::Duration::days(days)),
        Some(_) => {
            return Err(ApiError::BadRequest(
                "expires_in_days must be between 1 and 3650, or omitted for a token that never expires"
                    .into(),
            ));
        }
    };

    let raw_token = generate_token("pgk");
    let token_hash = sha256_hex(&raw_token);
    let token_prefix: String = raw_token.chars().take(12).collect();

    let token: ApiTokenDto = sqlx::query_as(
        r#"
        INSERT INTO api_tokens (org_id, user_id, name, token_hash, token_prefix, role, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, token_prefix, role, last_used_at, expires_at, created_at
        "#,
    )
    .bind(&org_id)
    .bind(&auth.user.id)
    .bind(name)
    .bind(&token_hash)
    .bind(&token_prefix)
    .bind(role)
    .bind(expires_at)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(CreateApiTokenResponse { token, raw_token }))
}

pub async fn delete_api_token(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    require_owned(&state.pool, &auth, Owned::ApiToken, id, OrgRole::Admin).await?;

    sqlx::query("DELETE FROM api_tokens WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_roles_parse_and_read_is_refused() {
        assert_eq!(parse_token_role("member"), Ok(OrgRole::Member));
        assert_eq!(parse_token_role(" Admin "), Ok(OrgRole::Admin));
        assert_eq!(parse_token_role("OWNER"), Ok(OrgRole::Owner));
        // `read` used to map to Member, which can create monitors and trigger checks.
        assert!(parse_token_role("read").unwrap_err().contains("read-only"));
        assert!(parse_token_role("Read").is_err());
        assert!(
            parse_token_role("superuser")
                .unwrap_err()
                .contains("unknown token role")
        );
    }
}
