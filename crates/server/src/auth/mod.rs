//! Request authentication: Better Auth sessions, API tokens and organization roles.

mod api_token;
pub mod proxy;

use api_token::authenticate_api_token;
use crate::state::AppState;
use crate::error::ApiError;
use axum::extract::FromRequestParts;
use axum::http::header::{AUTHORIZATION, COOKIE};
use axum::http::request::Parts;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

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
        self.user
            .role
            .split(',')
            .any(|r| r.trim().eq_ignore_ascii_case("admin"))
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
        if let Some(auth_hdr) = parts.headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) {
            if let Some(token) = auth_hdr.strip_prefix("Bearer ").map(str::trim) {
                if token.starts_with("pgk_") {
                    return authenticate_api_token(state, token).await;
                }
            }
        }

        let mut req = state
            .http
            .get(format!("{}/internal/session", state.config.auth_service_url));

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
            return Err(ApiError::Forbidden("your account has been suspended".into()));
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
