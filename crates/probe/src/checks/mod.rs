pub mod dns;
pub mod external_status;
pub mod game;
pub mod grpc;
pub mod http;
pub mod icmp;
pub mod rdap;
pub mod synthetic;
pub mod tcp;
pub mod tls;
pub mod udp;

use chrono::Utc;
use pulsegrid_shared::{
    CheckResultPayload, CheckStatus, MonitorAssignment, MonitorConfig, TimingBreakdown,
};
use std::time::Duration;
use uuid::Uuid;

pub struct SingleCheckOutcome {
    pub status: CheckStatus,
    pub latency_ms: f32,
    pub timings: TimingBreakdown,
    pub status_code: Option<i32>,
    pub error: Option<String>,
    pub metadata: serde_json::Value,
}

impl SingleCheckOutcome {
    pub fn up(latency_ms: f32, timings: TimingBreakdown, metadata: serde_json::Value) -> Self {
        Self {
            status: CheckStatus::Up,
            latency_ms,
            timings,
            status_code: None,
            error: None,
            metadata,
        }
    }

    pub fn down(latency_ms: f32, error: impl Into<String>) -> Self {
        Self {
            status: CheckStatus::Down,
            latency_ms,
            timings: TimingBreakdown {
                total_ms: Some(latency_ms),
                ..Default::default()
            },
            status_code: None,
            error: Some(error.into()),
            metadata: serde_json::json!({}),
        }
    }
}

/// Renders an error with its `source()` chain. reqwest and tonic keep the useful part
/// ("Connection refused", "certificate has expired") in the sources, behind a generic
/// "error sending request" or "transport error" message.
pub fn error_chain(err: &dyn std::error::Error) -> String {
    let mut out = err.to_string();
    let mut source = err.source();
    while let Some(s) = source {
        let text = s.to_string();
        if !out.contains(&text) {
            out.push_str(": ");
            out.push_str(&text);
        }
        source = s.source();
    }
    out
}

pub async fn execute_with_retries(assignment: &MonitorAssignment) -> CheckResultPayload {
    let timeout = Duration::from_millis(assignment.timeout_ms.clamp(500, 120_000));
    let attempts = assignment.retries.saturating_add(1).min(5);
    let mut last_outcome = SingleCheckOutcome::down(0.0, "check did not run");

    for attempt in 0..attempts {
        let outcome = run_once(&assignment.config, timeout).await;
        if outcome.status == CheckStatus::Up || outcome.status == CheckStatus::Degraded {
            last_outcome = outcome;
            break;
        }
        last_outcome = outcome;
        if attempt + 1 < attempts {
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    }

    CheckResultPayload {
        id: Uuid::new_v4(),
        monitor_id: assignment.monitor_id,
        checked_at: Utc::now(),
        status: last_outcome.status,
        latency_ms: last_outcome.latency_ms,
        timings: last_outcome.timings,
        status_code: last_outcome.status_code,
        error: last_outcome.error,
        metadata: last_outcome.metadata,
    }
}

async fn run_once(config: &MonitorConfig, timeout: Duration) -> SingleCheckOutcome {
    match config {
        MonitorConfig::Http(c) => http::check_http(c, timeout).await,
        MonitorConfig::HttpKeyword(c) => http::check_http_keyword(c, timeout).await,
        MonitorConfig::HttpJson(c) => http::check_http_json(c, timeout).await,
        MonitorConfig::HttpSynthetic(c) => synthetic::check_synthetic(c, timeout).await,
        MonitorConfig::Tcp(c) => tcp::check_tcp(c, timeout).await,
        MonitorConfig::Udp(c) => udp::check_udp(c, timeout).await,
        MonitorConfig::Icmp(c) => icmp::check_icmp(c, timeout).await,
        MonitorConfig::Grpc(c) => grpc::check_grpc(c, timeout).await,
        MonitorConfig::Dns(c) => dns::check_dns(c, timeout).await,
        MonitorConfig::Tls(c) => tls::check_tls(c, timeout).await,
        MonitorConfig::Rdap(c) => rdap::check_rdap(c, timeout).await,
        MonitorConfig::MinecraftJava(c) => game::minecraft_java::check(c, timeout).await,
        MonitorConfig::MinecraftBedrock(c) => game::minecraft_bedrock::check(c, timeout).await,
        MonitorConfig::SourceA2s(c) => game::source_a2s::check(c, timeout).await,
        MonitorConfig::Fivem(c) => game::fivem::check(c, timeout).await,
        MonitorConfig::ExternalStatus(c) => external_status::check_external_status(c, timeout).await,
        MonitorConfig::Heartbeat(_) => {
            SingleCheckOutcome::down(0.0, "heartbeat monitors are passive and evaluated server-side")
        }
    }
}

pub fn probe_capabilities() -> Vec<String> {
    vec![
        "http",
        "http_keyword",
        "http_json",
        "http_synthetic",
        "tcp",
        "udp",
        "icmp",
        "grpc",
        "dns",
        "tls",
        "rdap",
        "minecraft_java",
        "minecraft_bedrock",
        "source_a2s",
        "fivem",
        "external_status",
    ]
    .into_iter()
    .map(String::from)
    .collect()
}
