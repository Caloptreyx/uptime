use crate::checks::egress::Egress;
use crate::checks::{SingleCheckOutcome, days_until, read_json_capped};
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckStatus, RdapConfig, TimingBreakdown};
use std::time::{Duration, Instant};

/// Queries RDAP (`rdap.org` redirector) to inspect domain expiration date, registrar, and status.
pub async fn check_rdap(cfg: &RdapConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
    let start = Instant::now();
    let domain = cfg.domain.trim().to_lowercase();
    let url = format!("https://rdap.org/domain/{domain}");

    // rdap.org redirects to the registry's RDAP server; restricted probes re-check each hop.
    let client = match egress
        .http_client(reqwest::Client::builder(), true)
        .timeout(timeout)
        .user_agent("Uptime-Probe-RDAP/1.0")
        .build()
    {
        Ok(c) => c,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("http client error: {e}")),
    };

    let resp = match client
        .get(&url)
        .header("Accept", "application/rdap+json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("RDAP query failed: {}", crate::checks::error_chain(&e)),
            );
        }
    };

    let status_code = resp.status().as_u16();
    if !resp.status().is_success() {
        return SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("RDAP returned HTTP {status_code}"),
        );
    }

    let json = match read_json_capped(resp).await {
        Ok(v) => v,
        Err(e) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("RDAP response error: {e}"),
            );
        }
    };

    let total_ms = start.elapsed().as_secs_f32() * 1000.0;

    let expiration_str = json
        .get("events")
        .and_then(|e| e.as_array())
        .and_then(|arr| {
            arr.iter().find(|ev| {
                ev.get("eventAction")
                    .and_then(|a| a.as_str())
                    .map(|s| s.eq_ignore_ascii_case("expiration"))
                    .unwrap_or(false)
            })
        })
        .and_then(|ev| ev.get("eventDate"))
        .and_then(|d| d.as_str());

    let Some(exp_raw) = expiration_str else {
        return SingleCheckOutcome::down(
            total_ms,
            format!("RDAP response for {domain} did not include expiration date"),
        );
    };

    let expires_at: DateTime<Utc> = match DateTime::parse_from_rfc3339(exp_raw) {
        Ok(dt) => dt.with_timezone(&Utc),
        Err(e) => {
            return SingleCheckOutcome::down(
                total_ms,
                format!("invalid RDAP expiration timestamp '{exp_raw}': {e}"),
            );
        }
    };

    let days_remaining = days_until(expires_at.timestamp(), Utc::now().timestamp());
    let statuses: Vec<String> = json
        .get("status")
        .and_then(|s| s.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let meta = serde_json::json!({
        "domain": domain,
        "expires_at": expires_at,
        "days_remaining": days_remaining,
        "rdap_status": statuses,
    });

    let (status, error) = if days_remaining <= 0 {
        (
            CheckStatus::Down,
            Some(format!("domain {domain} has expired")),
        )
    } else if days_remaining <= cfg.critical_days as i64 {
        (
            CheckStatus::Down,
            Some(format!(
                "domain {domain} expires in {days_remaining}d (critical threshold {}d)",
                cfg.critical_days
            )),
        )
    } else if days_remaining <= cfg.warn_days as i64 {
        (
            CheckStatus::Degraded,
            Some(format!(
                "domain {domain} expires in {days_remaining}d (warn threshold {}d)",
                cfg.warn_days
            )),
        )
    } else {
        (CheckStatus::Up, None)
    };

    SingleCheckOutcome {
        status,
        latency_ms: total_ms,
        timings: TimingBreakdown {
            total_ms: Some(total_ms),
            ..Default::default()
        },
        status_code: Some(status_code as i32),
        error,
        metadata: meta,
    }
}
