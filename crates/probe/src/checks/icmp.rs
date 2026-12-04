use crate::checks::SingleCheckOutcome;
use crate::checks::egress::Egress;
use pulsegrid_shared::{CheckStatus, IcmpConfig, TimingBreakdown};
use regex::Regex;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tokio::process::Command;

static LOSS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"([0-9]+(?:\.[0-9]+)?)%\s+packet loss").expect("valid regex"));
static AVG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"min/avg/max(?:/[a-z]+)?\s*=\s*[0-9.]+/([0-9.]+)/").expect("valid regex")
});

pub async fn check_icmp(cfg: &IcmpConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
    let start = Instant::now();
    let count = cfg.count.clamp(1, 10);
    let wait_secs = timeout.as_secs().clamp(1, 30);

    // Restricted probes ping the address that passed the check, not the name again.
    let target = if egress.is_restricted() {
        match egress.resolve_one(&cfg.host, 0, timeout).await {
            Ok(addr) => addr.ip().to_string(),
            Err(e) => return SingleCheckOutcome::down(start.elapsed().as_secs_f32() * 1000.0, e),
        }
    } else {
        cfg.host.clone()
    };

    let output = match tokio::time::timeout(
        timeout + Duration::from_secs(2),
        Command::new("ping")
            .arg("-c")
            .arg(count.to_string())
            .arg("-W")
            .arg(wait_secs.to_string())
            .arg("-n")
            .arg("--")
            .arg(&target)
            .kill_on_drop(true)
            .output(),
    )
    .await
    {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("failed to invoke ping: {e}"),
            );
        }
        Err(_) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                "ICMP ping timed out",
            );
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    let loss_pct = LOSS_RE
        .captures(&stdout)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<f32>().ok())
        .unwrap_or(if output.status.success() { 0.0 } else { 100.0 });

    let avg_ms = AVG_RE
        .captures(&stdout)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<f32>().ok())
        .unwrap_or_else(|| start.elapsed().as_secs_f32() * 1000.0);

    let meta = serde_json::json!({
        "host": cfg.host,
        "count": count,
        "packet_loss_pct": loss_pct,
        "avg_ms": avg_ms,
    });

    if !output.status.success() || loss_pct >= 100.0 {
        let msg = if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            format!("ICMP 100% packet loss to {}", cfg.host)
        };
        return SingleCheckOutcome {
            status: CheckStatus::Down,
            latency_ms: avg_ms,
            timings: TimingBreakdown {
                total_ms: Some(avg_ms),
                ..Default::default()
            },
            status_code: None,
            error: Some(msg),
            metadata: meta,
        };
    }

    let max_loss = cfg.max_packet_loss_pct.unwrap_or(20.0);
    let (status, error) = if loss_pct > max_loss {
        (
            CheckStatus::Degraded,
            Some(format!(
                "packet loss {loss_pct:.1}% exceeded threshold {max_loss:.1}%"
            )),
        )
    } else {
        (CheckStatus::Up, None)
    };

    SingleCheckOutcome {
        status,
        latency_ms: avg_ms,
        timings: TimingBreakdown {
            total_ms: Some(avg_ms),
            ..Default::default()
        },
        status_code: None,
        error,
        metadata: meta,
    }
}
