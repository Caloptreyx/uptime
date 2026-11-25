use crate::checks::SingleCheckOutcome;
use pulsegrid_shared::{CheckStatus, IcmpConfig, TimingBreakdown};
use regex::Regex;
use std::time::{Duration, Instant};
use tokio::process::Command;

pub async fn check_icmp(cfg: &IcmpConfig, timeout: Duration) -> SingleCheckOutcome {
    let start = Instant::now();
    let count = cfg.count.clamp(1, 10);
    let wait_secs = timeout.as_secs().clamp(1, 30);

    let output = match tokio::time::timeout(
        timeout + Duration::from_secs(2),
        Command::new("ping")
            .arg("-c")
            .arg(count.to_string())
            .arg("-W")
            .arg(wait_secs.to_string())
            .arg("-n")
            .arg(&cfg.host)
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

    let loss_pct = Regex::new(r"([0-9]+(?:\.[0-9]+)?)%\s+packet loss")
        .ok()
        .and_then(|re| re.captures(&stdout))
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<f32>().ok())
        .unwrap_or(if output.status.success() { 0.0 } else { 100.0 });

    let avg_ms = Regex::new(r"min/avg/max(?:/[a-z]+)?\s*=\s*[0-9.]+/([0-9.]+)/")
        .ok()
        .and_then(|re| re.captures(&stdout))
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
