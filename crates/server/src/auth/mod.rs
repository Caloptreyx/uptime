//! Request authentication: Better Auth sessions, API tokens and organization roles.

mod api_token;
pub mod proxy;

use crate::error::ApiError;
use crate::state::AppState;
use api_token::authenticate_api_token;
use axum::extract::FromRequestParts;
use axum::http::StatusCode;
use axum::http::header::{AUTHORIZATION, COOKIE};
use axum::http::request::Parts;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

/// `AuthSessionInfo::id` of a request authenticated by an API token: this prefix, then the
/// token's row id.
const API_TOKEN_SESSION_PREFIX: &str = "token:";

/// The credential of an `Authorization: Bearer <token>` header value. The scheme is
/// case-insensitive (RFC 9110 §11.1), so `bearer pgk_...` works like `Bearer pgk_...`.
pub fn bearer_token(header_value: &str) -> Option<&str> {
    let (scheme, token) = header_value.trim().split_once(' ')?;
    let token = token.trim();
    (scheme.eq_ignore_ascii_case("bearer") && !token.is_empty()).then_some(token)
}

/// Whether a Better Auth ban is in force. `ban_ends_in_future` is `"banExpires" > NOW()` as
/// evaluated by Postgres: NULL for a ban without an end. A timed ban that has run out no longer
/// counts, even before Better Auth clears the flag on the user's next sign-in.
fn ban_in_force(banned: Option<bool>, ban_ends_in_future: Option<bool>) -> bool {
    banned.unwrap_or(false) && ban_ends_in_future.unwrap_or(true)
}

/// Better Auth may store comma-separated roles (`"user,admin"`).
fn has_admin_role(role: &str) -> bool {
    role.split(',')
        .any(|r| r.trim().eq_ignore_ascii_case("admin"))
}

/// What [`AuthContext::still_authorized`] reads back about a live session or API token.
#[derive(Debug, sqlx::FromRow)]
struct AccessRow {
    banned: Option<bool>,
    ban_ends_in_future: Option<bool>,
    role: Option<String>,
    is_member: bool,
}

impl AccessRow {
    /// Access holds when the user is not banned and still belongs to the organization (or, for a
    /// connection opened by a server admin, still holds the server admin role).
    fn grants(&self, org_id: Option<&str>, was_server_admin: bool) -> bool {
        if ban_in_force(self.banned, self.ban_ends_in_future) {
            return false;
        }
        org_id.is_none()
            || self.is_member
            || (was_server_admin && self.role.as_deref().is_some_and(has_admin_role))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrgRole {
    Member = 1,
    Admin = 2,
    Owner = 3,
}

impl OrgRole {
    pub fn parse(role: &str) -> Self {
        // Better Auth org plugin may store comma-separated roles like "owner" or "admin"
        let lower = role.to_lowercase();
        if lower.split(',').any(|r| r.trim() == "owner") {
            Self::Owner
        } else if lower.split(',').any(|r| r.trim() == "admin") {
            Self::Admin
        } else {
            Self::Member
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Member => "member",
            Self::Admin => "admin",
            Self::Owner => "owner",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthUser {
    pub id: String,
    pub email: String,
    pub name: String,
    pub role: String,
    pub banned: bool,
    #[serde(default, rename = "twoFactorEnabled")]
    pub two_factor_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrgMembership {
    #[serde(rename = "organizationId")]
    pub organization_id: String,
    pub role: String,
    pub name: String,
    pub slug: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthSessionInfo {
    pub id: String,
    #[serde(rename = "activeOrganizationId")]
    pub active_organization_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthContext {
    pub user: AuthUser,
    pub session: AuthSessionInfo,
    pub memberships: Vec<OrgMembership>,
}

#[derive(Debug, Deserialize)]
struct InternalSessionResponse {
    authenticated: bool,
    user: Option<AuthUser>,
    session: Option<AuthSessionInfo>,
    memberships: Option<Vec<OrgMembership>>,
}

impl AuthContext {
    pub fn is_server_admin(&self) -> bool {
        has_admin_role(&self.user.role)
    }

    /// The API token this request authenticated with; `None` for a browser session.
    pub fn api_token_id(&self) -> Option<Uuid> {
        self.session
            .id
            .strip_prefix(API_TOKEN_SESSION_PREFIX)
            .and_then(|id| id.parse().ok())
    }

    /// Re-checks, for a long-lived connection such as the event stream, that the credential this
    /// context was built from still grants access to `org_id`: the session row (or API token)
    /// still exists and has not expired, the user is not banned, and they are still a member
    /// (or still a server admin, if they connected as one).
    pub async fn still_authorized(
        &self,
        pool: &PgPool,
        org_id: Option<&str>,
    ) -> Result<bool, sqlx::Error> {
        let row: Option<AccessRow> = match self.api_token_id() {
            Some(token_id) => {
                sqlx::query_as(
                    r#"
                    SELECT
                        u.banned,
                        (u."banExpires" > NOW()) AS ban_ends_in_future,
                        u.role,
                        EXISTS (
                            SELECT 1 FROM "member" m
                            WHERE m."organizationId" = $3 AND m."userId" = u.id
                        ) AS is_member
                    FROM api_tokens t
                    JOIN "user" u ON u.id = t.user_id
                    WHERE t.id = $1
                      AND t.user_id = $2
                      AND (t.expires_at IS NULL OR t.expires_at > NOW())
                    "#,
                )
                .bind(token_id)
                .bind(&self.user.id)
                .bind(org_id)
                .fetch_optional(pool)
                .await?
            }
            None => {
                sqlx::query_as(
                    r#"
                    SELECT
                        u.banned,
                        (u."banExpires" > NOW()) AS ban_ends_in_future,
                        u.role,
                        EXISTS (
                            SELECT 1 FROM "member" m
                            WHERE m."organizationId" = $3 AND m."userId" = u.id
                        ) AS is_member
                    FROM "session" s
                    JOIN "user" u ON u.id = s."userId"
                    WHERE s.id = $1
                      AND s."userId" = $2
                      AND s."expiresAt" > NOW()
                    "#,
                )
                .bind(&self.session.id)
                .bind(&self.user.id)
                .bind(org_id)
                .fetch_optional(pool)
                .await?
            }
        };
        Ok(row.is_some_and(|r| r.grants(org_id, self.is_server_admin())))
    }

    pub fn require_server_admin(&self) -> Result<(), ApiError> {
        if self.is_server_admin() {
            Ok(())
        } else {
            Err(ApiError::Forbidden(
                "server administrator role required".into(),
            ))
        }
    }

    pub fn active_org_id(&self) -> Result<String, ApiError> {
        self.session
            .active_organization_id
            .clone()
            .or_else(|| self.memberships.first().map(|m| m.organization_id.clone()))
            .ok_or_else(|| {
                ApiError::BadRequest(
                    "no active organization selected; create or join an organization first".into(),
                )
            })
    }

    /// The active organization, after checking the caller holds at least `min_role` in it.
    pub fn active_org(&self, min_role: OrgRole) -> Result<String, ApiError> {
        let org_id = self.active_org_id()?;
        self.require_org_role(&org_id, min_role)?;
        Ok(org_id)
    }

    pub fn org_role(&self, org_id: &str) -> Option<OrgRole> {
        self.memberships
            .iter()
            .find(|m| m.organization_id == org_id)
            .map(|m| OrgRole::parse(&m.role))
    }

    /// Enforces that the caller belongs to `org_id` with at least `min_role`
    /// (or is a Server Admin, who holds full platform authority).
    pub fn require_org_role(&self, org_id: &str, min_role: OrgRole) -> Result<(), ApiError> {
        if self.is_server_admin() {
            return Ok(());
        }
        match self.org_role(org_id) {
            Some(role) if role >= min_role => Ok(()),
            Some(role) => Err(ApiError::Forbidden(format!(
                "this action requires the {} role or higher in this organization (your role: {})",
                min_role.as_str(),
                role.as_str()
            ))),
            None => Err(ApiError::Forbidden(
                "you are not a member of this organization".into(),
            )),
        }
    }
}

impl FromRequestParts<AppState> for AuthContext {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // Fast path: PulseGrid API token (`Authorization: Bearer pgk_...`) for CLI/Terraform/CI
        if let Some(token) = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(bearer_token)
            .filter(|t| t.starts_with("pgk_"))
        {
            return authenticate_api_token(state, token).await;
        }

        let mut req = state.http.get(format!(
            "{}/internal/session",
            state.config.auth_service_url
        ));

        if let Some(cookie) = parts.headers.get(COOKIE) {
            req = req.header(COOKIE, cookie);
        }
        if let Some(auth) = parts.headers.get(AUTHORIZATION) {
            req = req.header(AUTHORIZATION, auth);
        }

        let resp = req.send().await.map_err(|e| {
            tracing::error!(error = %e, "failed to reach Better Auth service");
            ApiError::Internal("authentication service unavailable".into())
        })?;

        if resp.status() == StatusCode::UNAUTHORIZED {
            return Err(ApiError::Unauthorized("authentication required".into()));
        }
        if !resp.status().is_success() {
            return Err(ApiError::Unauthorized("invalid session".into()));
        }

        let payload: InternalSessionResponse = resp
            .json()
            .await
            .map_err(|_| ApiError::Internal("malformed auth session response".into()))?;

        if !payload.authenticated {
            return Err(ApiError::Unauthorized("authentication required".into()));
        }

        let user = payload
            .user
            .ok_or_else(|| ApiError::Unauthorized("missing user in session".into()))?;
        if user.banned {
            return Err(ApiError::Forbidden(
                "your account has been suspended".into(),
            ));
        }

        let session = payload
            .session
            .ok_or_else(|| ApiError::Unauthorized("missing session object".into()))?;

        // Allow explicit X-Organization-Id header override if user has access
        let mut ctx = AuthContext {
            user,
            session,
            memberships: payload.memberships.unwrap_or_default(),
        };
        if let Some(org_hdr) = parts
            .headers
            .get("x-organization-id")
            .and_then(|v| v.to_str().ok())
            .filter(|s| !s.trim().is_empty())
        {
            if ctx.is_server_admin() || ctx.org_role(org_hdr).is_some() {
                ctx.session.active_organization_id = Some(org_hdr.to_string());
            }
        }

        Ok(ctx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn access(
        banned: Option<bool>,
        ends_in_future: Option<bool>,
        role: &str,
        member: bool,
    ) -> AccessRow {
        AccessRow {
            banned,
            ban_ends_in_future: ends_in_future,
            role: Some(role.into()),
            is_member: member,
        }
    }

    #[test]
    fn bearer_scheme_is_case_insensitive() {
        assert_eq!(bearer_token("Bearer pgk_abc"), Some("pgk_abc"));
        assert_eq!(bearer_token("bearer pgk_abc"), Some("pgk_abc"));
        assert_eq!(bearer_token("BEARER   pgk_abc  "), Some("pgk_abc"));
        assert_eq!(bearer_token("Basic dXNlcjpwYXNz"), None);
        assert_eq!(bearer_token("Bearer "), None);
        assert_eq!(bearer_token("Bearerpgk_abc"), None);
    }

    #[test]
    fn expired_timed_bans_no_longer_apply() {
        // Permanent ban: banExpires is NULL, so the comparison is NULL.
        assert!(ban_in_force(Some(true), None));
        // Timed ban still running.
        assert!(ban_in_force(Some(true), Some(true)));
        // Timed ban that has run out but was not yet cleared by a sign-in.
        assert!(!ban_in_force(Some(true), Some(false)));
        assert!(!ban_in_force(Some(false), None));
        assert!(!ban_in_force(None, None));
    }

    #[test]
    fn revalidation_ends_access_for_banned_or_removed_users() {
        let org = Some("org_1");
        assert!(access(Some(false), None, "user", true).grants(org, false));
        assert!(!access(Some(true), None, "user", true).grants(org, false));
        assert!(access(Some(true), Some(false), "user", true).grants(org, false));
        // Removed from the organization.
        assert!(!access(None, None, "user", false).grants(org, false));
        // A server admin watching an org they are not a member of keeps access only while
        // they are still a server admin.
        assert!(access(None, None, "user,admin", false).grants(org, true));
        assert!(!access(None, None, "user", false).grants(org, true));
        // A member who was never a server admin does not gain access from the role column.
        assert!(!access(None, None, "admin", false).grants(org, false));
        // Without an active organization only the ban matters.
        assert!(access(None, None, "user", false).grants(None, false));
    }

    #[test]
    fn api_token_contexts_are_recognised() {
        let id = Uuid::new_v4();
        let ctx = |session_id: String| AuthContext {
            user: AuthUser {
                id: "u1".into(),
                email: "a@example.com".into(),
                name: "A".into(),
                role: "user".into(),
                banned: false,
                two_factor_enabled: false,
            },
            session: AuthSessionInfo {
                id: session_id,
                active_organization_id: None,
            },
            memberships: vec![],
        };
        assert_eq!(
            ctx(format!("{API_TOKEN_SESSION_PREFIX}{id}")).api_token_id(),
            Some(id)
        );
        assert_eq!(ctx("q9Xb2session".into()).api_token_id(), None);
    }
}
