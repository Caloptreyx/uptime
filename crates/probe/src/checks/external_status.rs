use crate::checks::egress::Egress;
use crate::checks::{SingleCheckOutcome, read_json_capped};
use pulsegrid_shared::{CheckStatus, ExternalStatusConfig, TimingBreakdown};
use std::time::{Duration, Instant};

#[derive(Debug, PartialEq, Eq)]
struct ParsedFeedStatus {
    provider: &'static str,
    status: CheckStatus,
    summary: String,
    component: Option<String>,
}

/// Evaluates an external status page feed (Atlassian Statuspage.io, Instatus, or PulseGrid).
pub async fn check_external_status(
    cfg: &ExternalStatusConfig,
    timeout: Duration,
    egress: Egress,
) -> SingleCheckOutcome {
    let start = Instant::now();
    let url = match reqwest::Url::parse(&cfg.url) {
        Ok(u) => u,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("invalid feed URL: {e}")),
    };
    if let Err(e) = egress.check_url(&url) {
        return SingleCheckOutcome::down(0.0, e);
    }
    let client = match egress
        .http_client(reqwest::Client::builder(), true)
        .timeout(timeout)
        .user_agent("Uptime-Probe/1.0")
        .build()
    {
        Ok(c) => c,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("http client build failed: {e}")),
    };

    let resp = match client.get(url).send().await {
        Ok(r) => r,
        Err(e) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("feed fetch failed: {}", crate::checks::error_chain(&e)),
            );
        }
    };

    let status_code = resp.status().as_u16() as i32;
    if !resp.status().is_success() {
        let elapsed = start.elapsed().as_secs_f32() * 1000.0;
        let mut out = SingleCheckOutcome::down(
            elapsed,
            format!("external status feed returned HTTP {status_code}"),
        );
        out.status_code = Some(status_code);
        return out;
    }

    let body = match read_json_capped(resp).await {
        Ok(v) => v,
        Err(e) => {
            let elapsed = start.elapsed().as_secs_f32() * 1000.0;
            let mut out = SingleCheckOutcome::down(elapsed, format!("status feed: {e}"));
            out.status_code = Some(status_code);
            return out;
        }
    };

    let elapsed = start.elapsed().as_secs_f32() * 1000.0;
    let parsed = match parse_external_feed(&body, &cfg.provider, cfg.component_name.as_deref()) {
        Ok(p) => p,
        Err(err) => {
            let mut out = SingleCheckOutcome::down(elapsed, err);
            out.status_code = Some(status_code);
            return out;
        }
    };

    let error = match parsed.status {
        CheckStatus::Up => None,
        CheckStatus::Degraded
        | CheckStatus::Down
        | CheckStatus::Maintenance
        | CheckStatus::Pending => Some(parsed.summary.clone()),
    };

    SingleCheckOutcome {
        status: parsed.status,
        latency_ms: elapsed,
        timings: TimingBreakdown {
            total_ms: Some(elapsed),
            ..Default::default()
        },
        status_code: Some(status_code),
        error,
        metadata: serde_json::json!({
            "provider": parsed.provider,
            "summary": parsed.summary,
            "component": parsed.component,
        }),
    }
}

fn parse_external_feed(
    json: &serde_json::Value,
    provider_hint: &str,
    component_name: Option<&str>,
) -> Result<ParsedFeedStatus, String> {
    let hint = provider_hint.trim().to_lowercase();
    let comp_filter = component_name.map(str::trim).filter(|s| !s.is_empty());

    // 1. Uptime /summary.json: { overall_status, components: [{ name, status }] }
    let is_uptime = hint == "uptime"
        || hint == "pulsegrid"
        || (hint == "auto"
            && json
                .get("overall_status")
                .and_then(|v| v.as_str())
                .is_some());
    if is_uptime {
        if let Some(target) = comp_filter {
            if let Some(comps) = json.get("components").and_then(|v| v.as_array()) {
                let matched = comps.iter().find(|c| {
                    c.get("name")
                        .and_then(|v| v.as_str())
                        .map(|n| n.eq_ignore_ascii_case(target))
                        .unwrap_or(false)
                });
                let Some(c) = matched else {
                    return Err(format!("component '{target}' not found in Uptime feed"));
                };
                let raw_status = c
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("pending");
                let status = map_component_status(raw_status);
                return Ok(ParsedFeedStatus {
                    provider: "uptime",
                    status,
                    summary: format!("Component '{}' is {}", target, raw_status),
                    component: Some(target.to_string()),
                });
            }
        }
        let overall = json
            .get("overall_status")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "missing overall_status in Uptime feed".to_string())?;
        let status = map_overall_status(overall);
        return Ok(ParsedFeedStatus {
            provider: "uptime",
            status,
            summary: format!("External status: {overall}"),
            component: None,
        });
    }

    // 2. Atlassian Statuspage.io (/api/v2/status.json or /api/v2/summary.json)
    let is_statuspage = hint == "statuspage"
        || (hint == "auto"
            && json
                .get("status")
                .and_then(|s| s.get("indicator"))
                .and_then(|v| v.as_str())
                .is_some());
    if is_statuspage {
        if let Some(target) = comp_filter {
            if let Some(comps) = json.get("components").and_then(|v| v.as_array()) {
                let matched = comps.iter().find(|c| {
                    c.get("name")
                        .and_then(|v| v.as_str())
                        .map(|n| n.eq_ignore_ascii_case(target))
                        .unwrap_or(false)
                });
                let Some(c) = matched else {
                    return Err(format!(
                        "component '{target}' not found in Statuspage feed (use /api/v2/summary.json for components)"
                    ));
                };
                let raw_status = c
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let status = map_component_status(raw_status);
                return Ok(ParsedFeedStatus {
                    provider: "statuspage",
                    status,
                    summary: format!("Component '{}' is {}", target, raw_status),
                    component: Some(target.to_string()),
                });
            }
            return Err(
                "Statuspage feed does not contain components[] (use /api/v2/summary.json)".into(),
            );
        }

        let indicator = json
            .get("status")
            .and_then(|s| s.get("indicator"))
            .and_then(|v| v.as_str())
            .ok_or_else(|| "missing status.indicator in Statuspage feed".to_string())?;
        let desc = json
            .get("status")
            .and_then(|s| s.get("description"))
            .and_then(|v| v.as_str())
            .unwrap_or(indicator);

        let status = match indicator.to_lowercase().as_str() {
            "none" | "operational" => CheckStatus::Up,
            "minor" | "maintenance" => CheckStatus::Degraded,
            "major" | "critical" => CheckStatus::Down,
            _ => CheckStatus::Degraded,
        };
        return Ok(ParsedFeedStatus {
            provider: "statuspage",
            status,
            summary: desc.to_string(),
            component: None,
        });
    }

    // 3. Instatus (/summary.json: { page: { status: "UP" | "HASISSUES" | "UNDERMAINTENANCE" } })
    let is_instatus = hint == "instatus"
        || (hint == "auto"
            && json
                .get("page")
                .and_then(|p| p.get("status"))
                .and_then(|v| v.as_str())
                .is_some());
    if is_instatus {
        let raw_status = json
            .get("page")
            .and_then(|p| p.get("status"))
            .and_then(|v| v.as_str())
            .ok_or_else(|| "missing page.status in Instatus feed".to_string())?;
        let status = match raw_status.to_uppercase().as_str() {
            "UP" | "OPERATIONAL" => CheckStatus::Up,
            "UNDERMAINTENANCE" => CheckStatus::Degraded,
            "HASISSUES" => {
                // Check activeIncidents impact if present
                let has_major = json
                    .get("activeIncidents")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter().any(|inc| {
                            matches!(
                                inc.get("impact")
                                    .and_then(|v| v.as_str())
                                    .map(str::to_uppercase)
                                    .as_deref(),
                                Some("MAJOROUTAGE") | Some("CRITICAL")
                            )
                        })
                    })
                    .unwrap_or(false);
                if has_major {
                    CheckStatus::Down
                } else {
                    CheckStatus::Degraded
                }
            }
            _ => CheckStatus::Down,
        };
        return Ok(ParsedFeedStatus {
            provider: "instatus",
            status,
            summary: format!("Instatus page status: {raw_status}"),
            component: None,
        });
    }

    Err("unrecognized external status feed JSON format (supported: Statuspage.io, Instatus, PulseGrid)".into())
}

fn map_overall_status(raw: &str) -> CheckStatus {
    match raw.to_lowercase().as_str() {
        "operational" | "up" | "none" => CheckStatus::Up,
        "degraded_performance" | "degraded" | "minor" | "under_maintenance" | "maintenance" => {
            CheckStatus::Degraded
        }
        _ => CheckStatus::Down,
    }
}

fn map_component_status(raw: &str) -> CheckStatus {
    match raw.to_lowercase().as_str() {
        "operational" | "up" => CheckStatus::Up,
        "degraded_performance"
        | "degraded"
        | "partial_outage"
        | "under_maintenance"
        | "maintenance" => CheckStatus::Degraded,
        _ => CheckStatus::Down,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_statuspage_overall_and_component() {
        let json = serde_json::json!({
            "status": { "indicator": "none", "description": "All Systems Operational" },
            "components": [
                { "name": "Git Operations", "status": "operational" },
                { "name": "Actions", "status": "major_outage" }
            ]
        });
        let overall = parse_external_feed(&json, "auto", None).unwrap();
        assert_eq!(overall.provider, "statuspage");
        assert_eq!(overall.status, CheckStatus::Up);

        let actions = parse_external_feed(&json, "auto", Some("Actions")).unwrap();
        assert_eq!(actions.status, CheckStatus::Down);
    }

    #[test]
    fn parses_instatus_feed() {
        let up = serde_json::json!({ "page": { "status": "UP" } });
        assert_eq!(
            parse_external_feed(&up, "auto", None).unwrap().status,
            CheckStatus::Up
        );

        let outage = serde_json::json!({
            "page": { "status": "HASISSUES" },
            "activeIncidents": [{ "impact": "MAJOROUTAGE" }]
        });
        assert_eq!(
            parse_external_feed(&outage, "auto", None).unwrap().status,
            CheckStatus::Down
        );
    }

    #[test]
    fn parses_pulsegrid_summary_feed() {
        let summary = serde_json::json!({
            "overall_status": "degraded_performance",
            "components": [{ "name": "API Gateway", "status": "up" }]
        });
        assert_eq!(
            parse_external_feed(&summary, "auto", None).unwrap().status,
            CheckStatus::Degraded
        );
        assert_eq!(
            parse_external_feed(&summary, "auto", Some("API Gateway"))
                .unwrap()
                .status,
            CheckStatus::Up
        );
    }
}
