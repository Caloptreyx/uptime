use crate::AppState;
use crate::client_ip::ClientIp;
use crate::error::ApiError;
use axum::body::Body;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::header::{AUTHORIZATION, COOKIE, HOST};
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub fn hash_api_token(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    hex::encode(hasher.finalize())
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
    org_name: String,
    org_slug: String,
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

async fn authenticate_api_token(state: &AppState, raw_token: &str) -> Result<AuthContext, ApiError> {
    let token_hash = hash_api_token(raw_token);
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
        return Err(ApiError::Unauthorized("invalid or expired API token".into()));
    };
    if row.user_banned.unwrap_or(false) {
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
            id: format!("token:{}", row.id),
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

/// Transparently reverse-proxies `/api/auth/*` to the Better Auth service so the browser
/// communicates with a single origin and receives first-party HttpOnly session cookies.
pub async fn proxy_better_auth(
    State(state): State<AppState>,
    ClientIp(client_ip): ClientIp,
    req: Request,
) -> Response {
    static PROXY_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let client = PROXY_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .expect("build auth proxy client")
    });

    let method = req.method().clone();
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/api/auth");
    let target_url = format!("{}{}", state.config.auth_service_url, path_and_query);

    // Better Auth rate-limits sign-in by `X-Forwarded-For`. Send it exactly one address, the one
    // resolved through TRUSTED_PROXIES (client_ip.rs), and drop whatever the client sent.
    let has_forwarded_host = req.headers().contains_key("x-forwarded-host");
    let mut builder = client.request(method, &target_url);
    for (name, value) in req.headers() {
        if name == HOST {
            if !has_forwarded_host {
                builder = builder.header("x-forwarded-host", value);
            }
            continue;
        }
        if name == "x-forwarded-for" || name == "x-real-ip" || name == "forwarded" {
            continue;
        }
        builder = builder.header(name, value);
    }
    builder = builder.header("x-forwarded-for", client_ip.to_string());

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
