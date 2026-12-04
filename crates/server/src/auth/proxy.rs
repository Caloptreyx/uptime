//! Same-origin reverse proxy for the Better Auth service (`/api/auth/*`).

use crate::client_ip::ClientIp;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::HOST;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};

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
