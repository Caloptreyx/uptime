use crate::AppState;
use crate::error::ApiError;
use axum::body::Body;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::header::{AUTHORIZATION, COOKIE, HOST};
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthUser {
    pub id: String,
    pub email: String,
    pub name: String,
    pub role: String,
    pub banned: bool,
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
            Some(_) => Err(ApiError::Forbidden(format!(
                "organization role {min_role:?} or higher required"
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

/// Transparently reverse-proxies `/api/auth/*` to the Better Auth service so the browser
/// communicates with a single origin and receives first-party HttpOnly session cookies.
pub async fn proxy_better_auth(State(state): State<AppState>, req: Request) -> Response {
    let method = req.method().clone();
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/api/auth");
    let target_url = format!("{}{}", state.config.auth_service_url, path_and_query);

    let mut builder = state.http.request(method, &target_url);
    for (name, value) in req.headers() {
        if name == HOST {
            continue;
        }
        builder = builder.header(name, value);
    }

    let body_bytes = match axum::body::to_bytes(req.into_body(), 2 * 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => return (StatusCode::BAD_REQUEST, "request body too large").into_response(),
    };
    if !body_bytes.is_empty() {
        builder = builder.body(body_bytes);
    }

    let upstream = match builder.send().await {
        Ok(r) => r,
        Err(e) => {
            tracing::error!(error = %e, "Better Auth proxy error");
            return (StatusCode::BAD_GATEWAY, "auth service unavailable").into_response();
        }
    };

    let status = upstream.status();
    let headers = upstream.headers().clone();
    let bytes = upstream.bytes().await.unwrap_or_default();

    let mut response = Response::builder().status(status);
    for (name, value) in headers.iter() {
        if name == "transfer-encoding" || name == "content-length" {
            continue;
        }
        if let Ok(hv) = HeaderValue::from_bytes(value.as_bytes()) {
            response = response.header(name, hv);
        }
    }

    response
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
