//! Organization API tokens (`Authorization: Bearer pgk_...`).

use super::{
    API_TOKEN_SESSION_PREFIX, AuthContext, AuthSessionInfo, AuthUser, OrgMembership, OrgRole,
    ban_in_force,
};
use crate::crypto::sha256_hex;
use crate::error::ApiError;
use crate::state::AppState;
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct ApiTokenLookupRow {
    id: Uuid,
    org_id: String,
    user_id: String,
    role: String,
    member_role: Option<String>,
    user_email: String,
    user_name: String,
    user_banned: Option<bool>,
    user_ban_ends_in_future: Option<bool>,
    org_name: String,
    org_slug: String,
}

pub(super) async fn authenticate_api_token(
    state: &AppState,
    raw_token: &str,
) -> Result<AuthContext, ApiError> {
    let token_hash = sha256_hex(raw_token);
    let row: Option<ApiTokenLookupRow> = sqlx::query_as(
        r#"
        SELECT
            t.id,
            t.org_id,
            t.user_id,
            t.role,
            m.role AS member_role,
            u.email AS user_email,
            u.name AS user_name,
            u.banned AS user_banned,
            (u."banExpires" > NOW()) AS user_ban_ends_in_future,
            o.name AS org_name,
            o.slug AS org_slug
        FROM api_tokens t
        JOIN "user" u ON u.id = t.user_id
        JOIN "organization" o ON o.id = t.org_id
        LEFT JOIN "member" m ON m."organizationId" = t.org_id AND m."userId" = t.user_id
        WHERE t.token_hash = $1
          AND (t.expires_at IS NULL OR t.expires_at > NOW())
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "API token lookup failed");
        ApiError::Internal("failed to validate API token".into())
    })?;

    let Some(row) = row else {
        return Err(ApiError::Unauthorized(
            "invalid or expired API token".into(),
        ));
    };
    if ban_in_force(row.user_banned, row.user_ban_ends_in_future) {
        return Err(ApiError::Forbidden("account suspended".into()));
    }
    // A token never outlives or outranks its creator's membership: removing someone from the
    // organization disables their tokens, and demoting them caps what their tokens can do.
    let Some(member_role) = row.member_role.as_deref() else {
        return Err(ApiError::Forbidden(
            "the user who created this API token is no longer a member of the organization".into(),
        ));
    };
    let effective_role = OrgRole::parse(&row.role).min(OrgRole::parse(member_role));

    // Update last_used_at in background so auth path stays non-blocking
    let pool = state.pool.clone();
    let token_id = row.id;
    tokio::spawn(async move {
        let _ = sqlx::query("UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1")
            .bind(token_id)
            .execute(&pool)
            .await;
    });

    Ok(AuthContext {
        user: AuthUser {
            id: row.user_id,
            email: row.user_email,
            name: row.user_name,
            // Tokens are scoped to one organization and its role; they never carry the
            // creator's instance-wide server admin authority.
            role: "user".into(),
            banned: false,
            two_factor_enabled: false,
        },
        session: AuthSessionInfo {
            id: format!("{API_TOKEN_SESSION_PREFIX}{}", row.id),
            active_organization_id: Some(row.org_id.clone()),
        },
        memberships: vec![OrgMembership {
            organization_id: row.org_id,
            role: effective_role.as_str().into(),
            name: row.org_name,
            slug: row.org_slug,
        }],
    })
}
