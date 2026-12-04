//! Same-origin reverse proxy for the Better Auth service (`/api/auth/*`).

use crate::client_ip::{ClientIp, peer_ip};
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{CONNECTION, CONTENT_LENGTH, HOST};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use std::sync::LazyLock;

/// Connection-scoped headers (RFC 9110 §7.6.1) that a proxy must not pass on, in either direction.
const HOP_BY_HOP: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

static PROXY_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .expect("build auth proxy client")
});

/// Transparently reverse-proxies `/api/auth/*` to the Better Auth service so the browser
/// communicates with a single origin and receives first-party HttpOnly session cookies.
pub async fn proxy_better_auth(
    State(state): State<AppState>,
    ClientIp(client_ip): ClientIp,
    req: Request,
) -> Response {
    let (parts, body) = req.into_parts();
    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/api/auth");
    let Some(target_url) = upstream_url(&state.config.auth_service_url, path_and_query) else {
        return (StatusCode::BAD_REQUEST, "invalid auth path").into_response();
    };

    let peer_trusted = state
        .config
        .trusted_proxies
        .is_trusted(peer_ip(&parts.extensions));
    let (forwarded_host, forwarded_proto) = forwarded_host_proto(
        peer_trusted,
        &parts.headers,
        parts.uri.authority().map(|a| a.as_str()),
    );

    let mut headers = parts.headers;
    strip_hop_by_hop(&mut headers);
    // reqwest sets Host and Content-Length for the upstream request itself. Better Auth
    // rate-limits sign-in by `X-Forwarded-For`: send it exactly one address, the one resolved
    // through TRUSTED_PROXIES (client_ip.rs), and drop whatever the client sent.
    for name in [
        "host",
        "content-length",
        "x-forwarded-for",
        "x-real-ip",
        "forwarded",
        "x-forwarded-host",
        "x-forwarded-proto",
    ] {
        headers.remove(name);
    }
    if let Ok(value) = HeaderValue::from_str(&client_ip.to_string()) {
        headers.insert("x-forwarded-for", value);
    }
    if let Some(value) = forwarded_host {
        headers.insert("x-forwarded-host", value);
    }
    if let Some(value) = forwarded_proto {
        headers.insert("x-forwarded-proto", value);
    }

    let body_bytes = match axum::body::to_bytes(body, 2 * 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => return (StatusCode::BAD_REQUEST, "request body too large").into_response(),
    };
    let mut builder = PROXY_CLIENT
        .request(parts.method, target_url)
        .headers(headers);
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
    let mut response_headers = upstream.headers().clone();
    strip_hop_by_hop(&mut response_headers);
    // The body is buffered; axum sets the length of what is actually sent.
    response_headers.remove(CONTENT_LENGTH);
    let bytes = match upstream.bytes().await {
        Ok(b) => b,
        Err(e) => {
            tracing::error!(error = %e, "Better Auth proxy: reading the upstream response failed");
            return (
                StatusCode::BAD_GATEWAY,
                "auth service response was interrupted",
            )
                .into_response();
        }
    };

    let mut response = Response::new(Body::from(bytes));
    *response.status_mut() = status;
    *response.headers_mut() = response_headers;
    response
}

/// The Better Auth URL a proxied request goes to, or `None` when its path could leave
/// `/api/auth/` on the auth service. The `url` crate resolves dot segments, including encoded
/// ones (`%2e%2e`), so `/api/auth/../../internal/session` would otherwise reach routes that are
/// not part of the public auth API. Segments that decode to `.`/`..` or contain an (encoded)
/// slash or backslash are refused outright, and the resolved path must still be under the
/// auth service's `/api/auth/`.
fn upstream_url(auth_service_url: &str, path_and_query: &str) -> Option<reqwest::Url> {
    let path = path_and_query.split('?').next().unwrap_or_default();
    if !path.starts_with("/api/auth/") || path.split(['/', '\\']).any(is_unsafe_segment) {
        return None;
    }
    let base = reqwest::Url::parse(auth_service_url).ok()?;
    let url = reqwest::Url::parse(&format!("{auth_service_url}{path_and_query}")).ok()?;
    let prefix = format!("{}/api/auth/", base.path().trim_end_matches('/'));
    (url.origin() == base.origin() && url.path().starts_with(&prefix)).then_some(url)
}

/// A path segment that is a dot segment or hides a separator once percent-decoded (up to three
/// times, so double-encoded `%252e%252e` is caught too).
fn is_unsafe_segment(segment: &str) -> bool {
    let mut bytes = segment.as_bytes().to_vec();
    for _ in 0..3 {
        if bytes == b"." || bytes == b".." || bytes.iter().any(|b| *b == b'/' || *b == b'\\') {
            return true;
        }
        let decoded = percent_decode(&bytes);
        if decoded == bytes {
            return false;
        }
        bytes = decoded;
    }
    bytes == b"." || bytes == b".." || bytes.iter().any(|b| *b == b'/' || *b == b'\\')
}

fn percent_decode(input: &[u8]) -> Vec<u8> {
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let mut out = Vec::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        if input[i] == b'%' && i + 2 < input.len() {
            if let (Some(hi), Some(lo)) = (hex(input[i + 1]), hex(input[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(input[i]);
        i += 1;
    }
    out
}

/// `X-Forwarded-Host` / `X-Forwarded-Proto` for the upstream request. A trusted proxy's values
/// (TRUSTED_PROXIES) are passed on; for anyone else they are client-controlled, so the host is
/// the one the request arrived with and no protocol is claimed.
fn forwarded_host_proto(
    peer_trusted: bool,
    headers: &HeaderMap,
    authority: Option<&str>,
) -> (Option<HeaderValue>, Option<HeaderValue>) {
    let from_proxy = |name: &str| {
        if peer_trusted {
            headers.get(name).cloned()
        } else {
            None
        }
    };
    let host = from_proxy("x-forwarded-host")
        .or_else(|| headers.get(HOST).cloned())
        .or_else(|| authority.and_then(|a| HeaderValue::from_str(a).ok()));
    (host, from_proxy("x-forwarded-proto"))
}

/// Removes hop-by-hop headers, including any the `Connection` header names.
fn strip_hop_by_hop(headers: &mut HeaderMap) {
    let listed: Vec<HeaderName> = headers
        .get_all(CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|name| HeaderName::from_bytes(name.trim().as_bytes()).ok())
        .collect();
    for name in listed {
        headers.remove(name);
    }
    for name in HOP_BY_HOP {
        headers.remove(*name);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "http://auth:4101";

    fn target(path: &str) -> Option<String> {
        upstream_url(BASE, path).map(|u| u.to_string())
    }

    #[test]
    fn proxies_normal_auth_paths() {
        assert_eq!(
            target("/api/auth/sign-in/email").as_deref(),
            Some("http://auth:4101/api/auth/sign-in/email")
        );
        assert_eq!(
            target("/api/auth/callback/github?code=a%2Fb&state=..").as_deref(),
            Some("http://auth:4101/api/auth/callback/github?code=a%2Fb&state=..")
        );
        // Dots inside a segment are not dot segments.
        assert!(target("/api/auth/.well-known/openid-configuration").is_some());
        assert!(target("/api/auth/two-factor/verify-totp").is_some());
    }

    #[test]
    fn rejects_raw_dot_segments() {
        assert_eq!(target("/api/auth/../../internal/session"), None);
        assert_eq!(target("/api/auth/../health"), None);
        assert_eq!(target("/api/auth/./sign-in"), None);
        assert_eq!(target("/api/auth/x/..\\..\\internal/session"), None);
    }

    #[test]
    fn rejects_encoded_dot_segments_and_separators() {
        assert_eq!(target("/api/auth/%2e%2e/%2e%2e/internal/session"), None);
        assert_eq!(target("/api/auth/%2E%2E/health"), None);
        assert_eq!(target("/api/auth/.%2e/health"), None);
        assert_eq!(target("/api/auth/%252e%252e/health"), None);
        assert_eq!(target("/api/auth/..%2f..%2finternal/session"), None);
        assert_eq!(target("/api/auth/x%5c..%5cinternal"), None);
    }

    #[test]
    fn requires_the_auth_prefix_under_the_service_base_path() {
        assert_eq!(target("/internal/session"), None);
        assert_eq!(target("/api/authx/sign-in"), None);
        assert_eq!(
            upstream_url("http://auth:4101/prefix", "/api/auth/session").map(|u| u.to_string()),
            Some("http://auth:4101/prefix/api/auth/session".into())
        );
    }

    #[test]
    fn forwarded_host_is_only_believed_from_trusted_proxies() {
        let mut h = HeaderMap::new();
        h.insert(HOST, HeaderValue::from_static("uptime.example.com"));
        h.insert("x-forwarded-host", HeaderValue::from_static("evil.example"));
        h.insert("x-forwarded-proto", HeaderValue::from_static("https"));

        let (host, proto) = forwarded_host_proto(false, &h, None);
        assert_eq!(host.unwrap(), "uptime.example.com");
        assert!(proto.is_none());

        let (host, proto) = forwarded_host_proto(true, &h, None);
        assert_eq!(host.unwrap(), "evil.example");
        assert_eq!(proto.unwrap(), "https");

        // A trusted proxy that sent no X-Forwarded-Host: fall back to Host, then the URI authority.
        let mut only_host = HeaderMap::new();
        only_host.insert(HOST, HeaderValue::from_static("uptime.example.com"));
        assert_eq!(
            forwarded_host_proto(true, &only_host, None).0.unwrap(),
            "uptime.example.com"
        );
        assert_eq!(
            forwarded_host_proto(false, &HeaderMap::new(), Some("h2.example"))
                .0
                .unwrap(),
            "h2.example"
        );
    }

    #[test]
    fn strips_hop_by_hop_headers_including_connection_listed_ones() {
        let mut h = HeaderMap::new();
        h.insert(
            CONNECTION,
            HeaderValue::from_static("keep-alive, X-Custom-Hop"),
        );
        h.insert("keep-alive", HeaderValue::from_static("timeout=5"));
        h.insert("x-custom-hop", HeaderValue::from_static("1"));
        h.insert("transfer-encoding", HeaderValue::from_static("chunked"));
        h.insert("upgrade", HeaderValue::from_static("websocket"));
        h.insert("te", HeaderValue::from_static("trailers"));
        h.insert("proxy-authorization", HeaderValue::from_static("Basic x"));
        h.append("set-cookie", HeaderValue::from_static("a=1"));
        h.append("set-cookie", HeaderValue::from_static("b=2"));
        h.insert("content-type", HeaderValue::from_static("application/json"));

        strip_hop_by_hop(&mut h);

        let mut left: Vec<&str> = h.keys().map(|k| k.as_str()).collect();
        left.sort_unstable();
        assert_eq!(left, vec!["content-type", "set-cookie"]);
        assert_eq!(h.get_all("set-cookie").iter().count(), 2);
    }
}
