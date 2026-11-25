use crate::checks::SingleCheckOutcome;
use pulsegrid_shared::{TimingBreakdown, UdpConfig};
use std::time::{Duration, Instant};
use tokio::net::{UdpSocket, lookup_host};

pub async fn check_udp(cfg: &UdpConfig, timeout: Duration) -> SingleCheckOutcome {
    let start = Instant::now();
    let addr = match tokio::time::timeout(timeout, lookup_host((cfg.host.as_str(), cfg.port))).await
    {
        Ok(Ok(mut addrs)) => match addrs.next() {
            Some(a) => a,
            None => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    "DNS returned no addresses",
                );
            }
        },
        Ok(Err(e)) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("DNS resolution failed: {e}"),
            );
        }
        Err(_) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                "DNS lookup timed out",
            );
        }
    };

    let bind_addr = if addr.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" };
    let socket = match UdpSocket::bind(bind_addr).await {
        Ok(s) => s,
        Err(e) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("UDP bind failed: {e}"),
            );
        }
    };
    if let Err(e) = socket.connect(addr).await {
        return SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("UDP connect failed: {e}"),
        );
    }

    let payload = match &cfg.payload {
        Some(p) if p.starts_with("hex:") => match hex::decode(&p[4..]) {
            Ok(bytes) => bytes,
            Err(e) => return SingleCheckOutcome::down(0.0, format!("invalid hex payload: {e}")),
        },
        Some(p) => p.as_bytes().to_vec(),
        None => b"ping".to_vec(),
    };

    if let Err(e) = socket.send(&payload).await {
        return SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("UDP send failed: {e}"),
        );
    }

    let mut buf = vec![0u8; 4096];
    match tokio::time::timeout(timeout, socket.recv(&mut buf)).await {
        Ok(Ok(n)) => {
            let total_ms = start.elapsed().as_secs_f32() * 1000.0;
            let data = &buf[..n];
            if let Some(expect) = &cfg.expect
                && !expect.is_empty()
            {
                let matched = if let Some(hex_str) = expect.strip_prefix("hex:") {
                    match hex::decode(hex_str) {
                        Ok(needle) => data.windows(needle.len()).any(|w| w == needle.as_slice()),
                        Err(_) => false,
                    }
                } else {
                    String::from_utf8_lossy(data).contains(expect)
                };
                if !matched {
                    return SingleCheckOutcome::down(
                        total_ms,
                        format!("UDP reply ({n} bytes) did not match expected pattern"),
                    );
                }
            }
            SingleCheckOutcome::up(
                total_ms,
                TimingBreakdown {
                    total_ms: Some(total_ms),
                    ..Default::default()
                },
                serde_json::json!({
                    "bytes_received": n,
                    "peer": addr.to_string(),
                }),
            )
        }
        Ok(Err(e)) => SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("UDP recv failed (port unreachable?): {e}"),
        ),
        Err(_) => {
            let total_ms = start.elapsed().as_secs_f32() * 1000.0;
            if !cfg.require_response {
                SingleCheckOutcome::up(
                    total_ms,
                    TimingBreakdown {
                        total_ms: Some(total_ms),
                        ..Default::default()
                    },
                    serde_json::json!({
                        "bytes_received": 0,
                        "note": "open|filtered (no ICMP error)",
                    }),
                )
            } else {
                SingleCheckOutcome::down(total_ms, "UDP probe timed out waiting for response")
            }
        }
    }
}
