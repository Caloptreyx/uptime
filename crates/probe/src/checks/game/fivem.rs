use crate::checks::egress::Egress;
use crate::checks::{SingleCheckOutcome, read_json_capped};
use pulsegrid_shared::{FivemConfig, TimingBreakdown};
use std::time::{Duration, Instant};

/// Probes a FiveM server via `/dynamic.json` and `/info.json`.
pub async fn check(cfg: &FivemConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
    let start = Instant::now();
    let scheme = if cfg.use_https { "https" } else { "http" };
    let url = format!("{scheme}://{}:{}/dynamic.json", cfg.host, cfg.port);
    let url = match reqwest::Url::parse(&url) {
        Ok(u) => u,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("invalid FiveM host: {e}")),
    };
    if let Err(e) = egress.check_url(&url) {
        return SingleCheckOutcome::down(0.0, e);
    }

    // reqwest follows up to 10 redirects by default; keep that, re-checked when restricted.
    let client = match egress
        .http_client(reqwest::Client::builder(), true)
        .timeout(timeout)
        .user_agent("Uptime-Probe-FiveM/1.0")
        .build()
    {
        Ok(c) => c,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("http client error: {e}")),
    };

    let dyn_resp = match client.get(url).send().await {
        Ok(r) => r,
        Err(e) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!(
                    "FiveM dynamic.json request failed: {}",
                    crate::checks::error_chain(&e)
                ),
            );
        }
    };

    let status_code = dyn_resp.status().as_u16();
    if !dyn_resp.status().is_success() {
        return SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("FiveM dynamic.json returned HTTP {status_code}"),
        );
    }

    let dynamic = match read_json_capped(dyn_resp).await {
        Ok(v) => v,
        Err(e) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("FiveM dynamic.json: {e}"),
            );
        }
    };

    let total_ms = start.elapsed().as_secs_f32() * 1000.0;
    let hostname = dynamic
        .get("hostname")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let players_online = dynamic.get("clients").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let players_max = dynamic
        .get("sv_maxclients")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        })
        .unwrap_or(0) as u32;
    let gametype = dynamic
        .get("gametype")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mapname = dynamic
        .get("mapname")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if let Some(expected) = &cfg.expected_hostname
        && !expected.is_empty()
        && !hostname.contains(expected)
    {
        return SingleCheckOutcome::down(
            total_ms,
            format!("FiveM hostname '{hostname}' did not contain '{expected}'"),
        );
    }

    SingleCheckOutcome::up(
        total_ms,
        TimingBreakdown {
            total_ms: Some(total_ms),
            ..Default::default()
        },
        serde_json::json!({
            "game": "fivem",
            "hostname": hostname,
            "players_online": players_online,
            "players_max": players_max,
            "gametype": gametype,
            "mapname": mapname,
        }),
    )
}
