pub mod dns;
pub mod egress;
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
use egress::Egress;
use futures_util::{Stream, StreamExt};
use pulsegrid_shared::{
    CheckResultPayload, CheckStatus, MonitorAssignment, MonitorConfig, TimingBreakdown,
};
use std::time::{Duration, Instant};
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

/// Extra time an attempt may take beyond its timeout. Checks apply the timeout per phase
/// (DNS, connect, TLS, request), so the whole attempt gets a little more.
const ATTEMPT_GRACE: Duration = Duration::from_secs(5);
/// A retry is only started when at least this much of the retry budget is left.
const MIN_ATTEMPT: Duration = Duration::from_secs(1);
const RETRY_DELAY: Duration = Duration::from_millis(400);

pub async fn execute_with_retries(assignment: &MonitorAssignment) -> CheckResultPayload {
    let timeout = Duration::from_millis(assignment.timeout_ms.clamp(500, 120_000));
    let attempt_limit = max_attempt_duration(&assignment.config, timeout);
    // All attempts together stay within one interval, so a check never holds its
    // concurrency slot for much longer than its schedule.
    let budget = Duration::from_secs(assignment.interval_secs.max(5)).max(attempt_limit);
    let attempts = assignment.retries.saturating_add(1).min(5);
    let egress = Egress::new(assignment.restrict_private_targets);
    let started = Instant::now();
    let mut last_outcome = SingleCheckOutcome::down(0.0, "check did not run");

    for attempt in 0..attempts {
        let Some(limit) = attempt_time_limit(started.elapsed(), attempt_limit, budget) else {
            break;
        };
        let attempt_start = Instant::now();
        let outcome = match tokio::time::timeout(
            limit,
            run_once(&assignment.config, timeout, egress),
        )
        .await
        {
            Ok(outcome) => outcome,
            Err(_) => SingleCheckOutcome::down(
                attempt_start.elapsed().as_secs_f32() * 1000.0,
                format!(
                    "check exceeded its time limit of {:.1}s",
                    limit.as_secs_f32()
                ),
            ),
        };
        if outcome.status == CheckStatus::Up || outcome.status == CheckStatus::Degraded {
            last_outcome = outcome;
            break;
        }
        last_outcome = outcome;
        if attempt + 1 < attempts {
            tokio::time::sleep(RETRY_DELAY).await;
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

/// Longest a single attempt may run: the timeout applies per request, so a synthetic
/// monitor gets one timeout per step.
fn max_attempt_duration(config: &MonitorConfig, timeout: Duration) -> Duration {
    let requests = match config {
        MonitorConfig::HttpSynthetic(c) => c.steps.len().max(1) as u32,
        _ => 1,
    };
    timeout * requests + ATTEMPT_GRACE
}

/// Time limit for the next attempt, or `None` when the retry budget is used up.
fn attempt_time_limit(
    elapsed: Duration,
    attempt_limit: Duration,
    budget: Duration,
) -> Option<Duration> {
    let remaining = budget.saturating_sub(elapsed);
    if remaining < MIN_ATTEMPT {
        None
    } else {
        Some(remaining.min(attempt_limit))
    }
}

async fn run_once(config: &MonitorConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
    match config {
        MonitorConfig::Http(c) => http::check_http(c, timeout, egress).await,
        MonitorConfig::HttpKeyword(c) => http::check_http_keyword(c, timeout, egress).await,
        MonitorConfig::HttpJson(c) => http::check_http_json(c, timeout, egress).await,
        MonitorConfig::HttpSynthetic(c) => synthetic::check_synthetic(c, timeout, egress).await,
        MonitorConfig::Tcp(c) => tcp::check_tcp(c, timeout, egress).await,
        MonitorConfig::Udp(c) => udp::check_udp(c, timeout, egress).await,
        MonitorConfig::Icmp(c) => icmp::check_icmp(c, timeout, egress).await,
        MonitorConfig::Grpc(c) => grpc::check_grpc(c, timeout, egress).await,
        MonitorConfig::Dns(c) => dns::check_dns(c, timeout, egress).await,
        MonitorConfig::Tls(c) => tls::check_tls(c, timeout, egress).await,
        MonitorConfig::Rdap(c) => rdap::check_rdap(c, timeout, egress).await,
        MonitorConfig::MinecraftJava(c) => game::minecraft_java::check(c, timeout, egress).await,
        MonitorConfig::MinecraftBedrock(c) => {
            game::minecraft_bedrock::check(c, timeout, egress).await
        }
        MonitorConfig::SourceA2s(c) => game::source_a2s::check(c, timeout, egress).await,
        MonitorConfig::Fivem(c) => game::fivem::check(c, timeout, egress).await,
        MonitorConfig::ExternalStatus(c) => {
            external_status::check_external_status(c, timeout, egress).await
        }
        MonitorConfig::Heartbeat(_) => SingleCheckOutcome::down(
            0.0,
            "heartbeat monitors are passive and evaluated server-side",
        ),
    }
}

/// Largest response body a check reads. Bigger bodies are cut off, so a target cannot make
/// the probe buffer without bound.
pub const MAX_BODY_BYTES: usize = 1024 * 1024;

pub struct CappedBody {
    pub bytes: Vec<u8>,
    /// The response had more than [`MAX_BODY_BYTES`]; `bytes` holds the first part.
    pub truncated: bool,
}

/// Reads at most [`MAX_BODY_BYTES`] of a response body.
pub async fn read_body_capped(resp: reqwest::Response) -> Result<CappedBody, reqwest::Error> {
    collect_capped(resp.bytes_stream(), MAX_BODY_BYTES).await
}

async fn collect_capped<S, B, E>(stream: S, limit: usize) -> Result<CappedBody, E>
where
    S: Stream<Item = Result<B, E>>,
    B: AsRef<[u8]>,
{
    let mut stream = std::pin::pin!(stream);
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        let chunk = chunk.as_ref();
        let room = limit - bytes.len();
        if chunk.len() > room {
            bytes.extend_from_slice(&chunk[..room]);
            return Ok(CappedBody {
                bytes,
                truncated: true,
            });
        }
        bytes.extend_from_slice(chunk);
    }
    Ok(CappedBody {
        bytes,
        truncated: false,
    })
}

/// Reads a JSON response body, refusing bodies over [`MAX_BODY_BYTES`].
pub async fn read_json_capped(resp: reqwest::Response) -> Result<serde_json::Value, String> {
    let body = read_body_capped(resp)
        .await
        .map_err(|e| format!("failed reading body: {}", error_chain(&e)))?;
    if body.truncated {
        return Err(format!(
            "response body exceeds {} KiB",
            MAX_BODY_BYTES / 1024
        ));
    }
    serde_json::from_slice(&body.bytes).map_err(|e| format!("invalid JSON: {e}"))
}

/// Whole days until `expires_ts`, rounded up, so a certificate or domain with hours left
/// still counts one day. Zero or negative only once `expires_ts <= now_ts` (expired).
pub fn days_until(expires_ts: i64, now_ts: i64) -> i64 {
    let diff = expires_ts - now_ts;
    if diff > 0 {
        (diff + 86_399) / 86_400
    } else {
        diff.div_euclid(86_400)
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
        // Not a check type: this probe honours `MonitorAssignment::restrict_private_targets`.
        "egress_guard",
    ]
    .into_iter()
    .map(String::from)
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::convert::Infallible;

    fn chunks(parts: &[&[u8]]) -> impl Stream<Item = Result<Vec<u8>, Infallible>> {
        futures_util::stream::iter(parts.iter().map(|p| Ok(p.to_vec())).collect::<Vec<_>>())
    }

    #[tokio::test]
    async fn capped_reader_stops_at_limit() {
        let body = collect_capped(chunks(&[b"abcd", b"efgh", b"ijkl"]), 6)
            .await
            .unwrap();
        assert_eq!(body.bytes, b"abcdef");
        assert!(body.truncated);

        let exact = collect_capped(chunks(&[b"abc", b"def"]), 6).await.unwrap();
        assert_eq!(exact.bytes, b"abcdef");
        assert!(!exact.truncated);

        let over_by_one = collect_capped(chunks(&[b"abc", b"def", b"g"]), 6)
            .await
            .unwrap();
        assert_eq!(over_by_one.bytes, b"abcdef");
        assert!(over_by_one.truncated);
    }

    #[test]
    fn days_round_up_and_expire_only_at_not_after() {
        let now = 1_700_000_000;
        assert_eq!(days_until(now + 12 * 3600, now), 1);
        assert_eq!(days_until(now + 1, now), 1);
        assert_eq!(days_until(now + 86_400, now), 1);
        assert_eq!(days_until(now + 86_401, now), 2);
        assert_eq!(days_until(now, now), 0);
        assert_eq!(days_until(now - 1, now), -1);
        assert_eq!(days_until(now - 86_400, now), -1);
        assert_eq!(days_until(now - 86_401, now), -2);
    }

    #[test]
    fn synthetic_attempts_get_one_timeout_per_step() {
        let config = |steps: usize| -> MonitorConfig {
            serde_json::from_value(serde_json::json!({
                "type": "http_synthetic",
                "steps": (0..steps)
                    .map(|i| serde_json::json!({ "name": format!("s{i}"), "url": "https://example.com/" }))
                    .collect::<Vec<_>>(),
            }))
            .expect("synthetic config")
        };
        let timeout = Duration::from_secs(10);
        assert_eq!(
            max_attempt_duration(&config(3), timeout),
            Duration::from_secs(35)
        );
        assert_eq!(
            max_attempt_duration(&config(1), timeout),
            Duration::from_secs(15)
        );
    }

    #[test]
    fn retries_stay_within_budget() {
        let limit = Duration::from_secs(15);
        let budget = Duration::from_secs(60);
        assert_eq!(
            attempt_time_limit(Duration::ZERO, limit, budget),
            Some(limit)
        );
        assert_eq!(
            attempt_time_limit(Duration::from_secs(50), limit, budget),
            Some(Duration::from_secs(10))
        );
        assert_eq!(
            attempt_time_limit(Duration::from_millis(59_500), limit, budget),
            None
        );
        assert_eq!(
            attempt_time_limit(Duration::from_secs(90), limit, budget),
            None
        );
    }
}
