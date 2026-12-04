use crate::auth::bearer_token;
use crate::client_ip::PeerIp;
use crate::crypto::constant_time_eq;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::header::{AUTHORIZATION, CONTENT_TYPE};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use pulsegrid_shared::net::is_public_ip;
use serde::Deserialize;
use std::fmt::Write as _;
use std::net::IpAddr;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct MetricsQuery {
    pub token: Option<String>,
}

#[derive(sqlx::FromRow)]
struct MonitorMetricRow {
    id: Uuid,
    org_id: String,
    name: String,
    monitor_type: String,
    status: String,
    paused: bool,
}

#[derive(sqlx::FromRow)]
struct RegionLatencyRow {
    monitor_id: Uuid,
    org_id: String,
    monitor_name: String,
    region: String,
    last_latency_ms: f32,
}

#[derive(sqlx::FromRow)]
struct MonitorUptimeRow {
    monitor_id: Uuid,
    org_id: String,
    monitor_name: String,
    uptime_ratio: f64,
}

#[derive(sqlx::FromRow)]
struct WorkerMetricRow {
    id: Uuid,
    org_id: Option<String>,
    name: String,
    region: String,
    online: bool,
    active_monitors: i32,
    spooled_results: i32,
}

#[derive(sqlx::FromRow)]
struct OpenIncidentCountRow {
    org_id: String,
    severity: String,
    count: i64,
}

#[derive(sqlx::FromRow)]
struct CheckVolumeRow {
    org_id: String,
    status: i16,
    count: i64,
}

fn prom_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            c => out.push(c),
        }
    }
    out
}

/// Who may read `/metrics`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MetricsAccess {
    Allowed,
    /// `METRICS_TOKEN` is set and the request did not carry it.
    Unauthorized,
    /// No token configured and the client is not on a private network: answer as if the
    /// endpoint did not exist.
    Hidden,
}

/// With `METRICS_TOKEN` set, the token decides (header or `?token=`). Without it, only clients
/// whose resolved address is not public (Prometheus on the same Docker network or LAN) get the
/// metrics, unless `METRICS_PUBLIC=true`. A request relayed by a proxy that is not in
/// TRUSTED_PROXIES counts as public: its peer is private, but the real client is unknown.
fn metrics_access(
    expected_token: Option<&str>,
    provided_token: Option<&str>,
    metrics_public: bool,
    client_ip: IpAddr,
    via_untrusted_proxy: bool,
) -> MetricsAccess {
    if let Some(expected) = expected_token {
        return if provided_token
            .is_some_and(|p| constant_time_eq(p.as_bytes(), expected.as_bytes()))
        {
            MetricsAccess::Allowed
        } else {
            MetricsAccess::Unauthorized
        };
    }
    if metrics_public || (!via_untrusted_proxy && !is_public_ip(client_ip)) {
        MetricsAccess::Allowed
    } else {
        MetricsAccess::Hidden
    }
}

/// Whether the request carries forwarding headers although its peer is not a trusted proxy,
/// i.e. it came through a reverse proxy the server was not told about.
fn forwarded_by_untrusted_peer(peer_trusted: bool, headers: &HeaderMap) -> bool {
    !peer_trusted
        && ["x-forwarded-for", "x-real-ip", "forwarded"]
            .iter()
            .any(|h| headers.contains_key(*h))
}

pub async fn get_prometheus_metrics(
    State(state): State<AppState>,
    PeerIp(peer): PeerIp,
    headers: HeaderMap,
    Query(query): Query<MetricsQuery>,
) -> Response {
    let trusted = &state.config.trusted_proxies;
    let provided = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(bearer_token)
        .or_else(|| query.token.as_deref().map(str::trim));
    let access = metrics_access(
        state.config.metrics_token.as_deref(),
        provided,
        state.config.metrics_public,
        trusted.client_ip(peer, &headers),
        forwarded_by_untrusted_peer(trusted.is_trusted(peer), &headers),
    );
    match access {
        MetricsAccess::Allowed => {}
        MetricsAccess::Unauthorized => {
            return (
                StatusCode::UNAUTHORIZED,
                "invalid or missing metrics bearer token",
            )
                .into_response();
        }
        MetricsAccess::Hidden => return StatusCode::NOT_FOUND.into_response(),
    }

    let mut body = String::with_capacity(8192);

    // 1. Monitor status gauges
    let monitors: Vec<MonitorMetricRow> = sqlx::query_as(
        "SELECT id, org_id, name, monitor_type, status, paused FROM monitors ORDER BY name ASC",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let _ = writeln!(
        body,
        "# HELP pulsegrid_monitor_up Current health state of each monitor (1=up, 0.5=degraded, 0=down, -1=paused/maintenance/pending)."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_monitor_up gauge");
    for m in &monitors {
        let val = if m.paused {
            -1.0
        } else {
            match m.status.as_str() {
                "up" => 1.0,
                "degraded" => 0.5,
                "down" => 0.0,
                _ => -1.0,
            }
        };
        let _ = writeln!(
            body,
            "pulsegrid_monitor_up{{monitor_id=\"{}\",monitor_name=\"{}\",monitor_type=\"{}\",org_id=\"{}\",status=\"{}\"}} {}",
            m.id,
            prom_escape(&m.name),
            prom_escape(&m.monitor_type),
            prom_escape(&m.org_id),
            prom_escape(if m.paused { "paused" } else { &m.status }),
            val
        );
    }

    // 2. Per-region latest latency: the most recent of the region's workers, one series per region.
    let latencies: Vec<RegionLatencyRow> = sqlx::query_as(
        r#"
        SELECT DISTINCT ON (r.monitor_id, r.region)
            r.monitor_id, m.org_id, m.name AS monitor_name, r.region, r.last_latency_ms
        FROM monitor_region_state r
        JOIN monitors m ON m.id = r.monitor_id
        WHERE r.last_latency_ms IS NOT NULL
        ORDER BY r.monitor_id, r.region, r.last_checked_at DESC
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let _ = writeln!(
        body,
        "\n# HELP pulsegrid_monitor_latency_ms Latest measured response latency in milliseconds per region."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_monitor_latency_ms gauge");
    for r in &latencies {
        let _ = writeln!(
            body,
            "pulsegrid_monitor_latency_ms{{monitor_id=\"{}\",monitor_name=\"{}\",org_id=\"{}\",region=\"{}\"}} {:.3}",
            r.monitor_id,
            prom_escape(&r.monitor_name),
            prom_escape(&r.org_id),
            prom_escape(&r.region),
            r.last_latency_ms
        );
    }

    // 3. 24h uptime ratio (0.0 .. 1.0)
    let uptimes: Vec<MonitorUptimeRow> = sqlx::query_as(
        r#"
        SELECT
            c.monitor_id,
            m.org_id,
            m.name AS monitor_name,
            (COUNT(*) FILTER (WHERE c.status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) AS uptime_ratio
        FROM check_results c
        JOIN monitors m ON m.id = c.monitor_id
        WHERE c.checked_at >= NOW() - INTERVAL '24 hours'
        GROUP BY c.monitor_id, m.org_id, m.name
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let _ = writeln!(
        body,
        "\n# HELP pulsegrid_monitor_uptime_24h_ratio Rolling 24-hour uptime ratio (0.0 to 1.0)."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_monitor_uptime_24h_ratio gauge");
    for u in &uptimes {
        let _ = writeln!(
            body,
            "pulsegrid_monitor_uptime_24h_ratio{{monitor_id=\"{}\",monitor_name=\"{}\",org_id=\"{}\"}} {:.6}",
            u.monitor_id,
            prom_escape(&u.monitor_name),
            prom_escape(&u.org_id),
            u.uptime_ratio
        );
    }

    // 4. Probe worker fleet metrics
    let workers: Vec<WorkerMetricRow> = sqlx::query_as(
        "SELECT id, org_id, name, region, online, active_monitors, spooled_results FROM workers ORDER BY region ASC, name ASC",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let _ = writeln!(
        body,
        "\n# HELP pulsegrid_worker_online Distributed probe connection status (1=online, 0=offline)."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_worker_online gauge");
    for w in &workers {
        let scope = if w.org_id.is_none() { "global" } else { "org" };
        let _ = writeln!(
            body,
            "pulsegrid_worker_online{{worker_id=\"{}\",worker_name=\"{}\",region=\"{}\",scope=\"{}\"}} {}",
            w.id,
            prom_escape(&w.name),
            prom_escape(&w.region),
            scope,
            if w.online { 1 } else { 0 }
        );
    }

    let _ = writeln!(
        body,
        "\n# HELP pulsegrid_worker_active_monitors Number of monitors currently scheduled on each probe worker."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_worker_active_monitors gauge");
    for w in &workers {
        let _ = writeln!(
            body,
            "pulsegrid_worker_active_monitors{{worker_id=\"{}\",worker_name=\"{}\",region=\"{}\"}} {}",
            w.id,
            prom_escape(&w.name),
            prom_escape(&w.region),
            w.active_monitors
        );
    }

    let _ = writeln!(
        body,
        "\n# HELP pulsegrid_worker_spooled_results Locally spooled check results waiting for flush on each probe."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_worker_spooled_results gauge");
    for w in &workers {
        let _ = writeln!(
            body,
            "pulsegrid_worker_spooled_results{{worker_id=\"{}\",worker_name=\"{}\",region=\"{}\"}} {}",
            w.id,
            prom_escape(&w.name),
            prom_escape(&w.region),
            w.spooled_results
        );
    }

    // 5. Open incidents
    let incidents: Vec<OpenIncidentCountRow> = sqlx::query_as(
        "SELECT org_id, severity, COUNT(*)::bigint AS count FROM incidents WHERE resolved_at IS NULL GROUP BY org_id, severity",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let _ = writeln!(
        body,
        "\n# HELP pulsegrid_incidents_open Number of currently unresolved incidents."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_incidents_open gauge");
    for row in &incidents {
        let _ = writeln!(
            body,
            "pulsegrid_incidents_open{{org_id=\"{}\",severity=\"{}\"}} {}",
            prom_escape(&row.org_id),
            prom_escape(&row.severity),
            row.count
        );
    }

    // 6. 24h check volume
    let checks: Vec<CheckVolumeRow> = sqlx::query_as(
        "SELECT org_id, status, COUNT(*)::bigint AS count FROM check_results WHERE checked_at >= NOW() - INTERVAL '24 hours' GROUP BY org_id, status",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let _ = writeln!(
        body,
        "\n# HELP pulsegrid_checks_24h_total Check executions recorded in TimescaleDB over the last 24 hours."
    );
    let _ = writeln!(body, "# TYPE pulsegrid_checks_24h_total gauge");
    for row in &checks {
        let label = match row.status {
            0 => "down",
            1 => "up",
            2 => "degraded",
            4 => "maintenance",
            _ => "pending",
        };
        let _ = writeln!(
            body,
            "pulsegrid_checks_24h_total{{org_id=\"{}\",status=\"{}\"}} {}",
            prom_escape(&row.org_id),
            label,
            row.count
        );
    }

    (
        [(CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")],
        body,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn token_decides_when_configured() {
        let lan = ip("10.0.0.5");
        assert_eq!(
            metrics_access(Some("s3cret"), Some("s3cret"), false, ip("8.8.4.4"), false),
            MetricsAccess::Allowed
        );
        assert_eq!(
            metrics_access(Some("s3cret"), Some("wrong"), true, lan, false),
            MetricsAccess::Unauthorized
        );
        // A private address does not replace a configured token.
        assert_eq!(
            metrics_access(Some("s3cret"), None, false, lan, false),
            MetricsAccess::Unauthorized
        );
    }

    #[test]
    fn without_token_only_private_clients_are_served() {
        assert_eq!(
            metrics_access(None, None, false, ip("172.18.0.4"), false),
            MetricsAccess::Allowed
        );
        assert_eq!(
            metrics_access(None, None, false, ip("127.0.0.1"), false),
            MetricsAccess::Allowed
        );
        assert_eq!(
            metrics_access(None, None, false, ip("fd00::12"), false),
            MetricsAccess::Allowed
        );
        assert_eq!(
            metrics_access(None, None, false, ip("8.8.4.4"), false),
            MetricsAccess::Hidden
        );
        assert_eq!(
            metrics_access(None, None, false, ip("2001:4860::8888"), false),
            MetricsAccess::Hidden
        );
        // An unknown reverse proxy in front: the private peer is not the real client.
        assert_eq!(
            metrics_access(None, None, false, ip("172.18.0.2"), true),
            MetricsAccess::Hidden
        );
        // METRICS_PUBLIC=true restores the open endpoint.
        assert_eq!(
            metrics_access(None, None, true, ip("8.8.4.4"), true),
            MetricsAccess::Allowed
        );
    }

    #[test]
    fn forwarding_headers_from_untrusted_peers_are_detected() {
        let mut h = HeaderMap::new();
        assert!(!forwarded_by_untrusted_peer(false, &h));
        h.insert("x-forwarded-for", HeaderValue::from_static("8.8.4.4"));
        assert!(forwarded_by_untrusted_peer(false, &h));
        assert!(!forwarded_by_untrusted_peer(true, &h));
        let mut fwd = HeaderMap::new();
        fwd.insert("forwarded", HeaderValue::from_static("for=8.8.4.4"));
        assert!(forwarded_by_untrusted_peer(false, &fwd));
    }
}
