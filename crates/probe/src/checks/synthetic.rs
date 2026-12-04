use crate::checks::egress::Egress;
use crate::checks::http::{evaluate_json_assertion, lookup_json_path};
use crate::checks::{MAX_BODY_BYTES, SingleCheckOutcome, error_chain, read_body_capped};
use pulsegrid_shared::{CheckStatus, HttpSyntheticConfig, TimingBreakdown};
use regex::Regex;
use reqwest::{Method, Url};
use std::collections::HashMap;
use std::str::FromStr;
use std::time::{Duration, Instant};

/// Executes a chained multi-step HTTP workflow with variable interpolation (`{{var}}`)
/// and extraction from JSON paths, response headers, or regex captures.
///
/// Errors never contain response content or interpolated URLs: extracted values would
/// otherwise be readable through the monitor's error message.
pub async fn check_synthetic(
    cfg: &HttpSyntheticConfig,
    timeout: Duration,
    egress: Egress,
) -> SingleCheckOutcome {
    let total_start = Instant::now();
    let client = match egress
        .http_client(reqwest::Client::builder(), cfg.follow_redirects)
        .timeout(timeout)
        .danger_accept_invalid_certs(!cfg.verify_tls)
        .user_agent("Uptime-Probe-Synthetic/1.0")
        .build()
    {
        Ok(c) => c,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("http client error: {e}")),
    };

    let mut vars: HashMap<String, String> = HashMap::new();
    let mut step_reports: Vec<serde_json::Value> = Vec::with_capacity(cfg.steps.len());
    let mut last_status_code = None;

    for (idx, step) in cfg.steps.iter().enumerate() {
        let step_start = Instant::now();
        let url = match Url::parse(&interpolate(&step.url, &vars)) {
            Ok(u) => u,
            Err(e) => {
                return fail_synthetic(
                    total_start,
                    step_reports,
                    format!("step {} ('{}'): invalid URL: {e}", idx + 1, step.name),
                );
            }
        };
        if let Err(e) = egress.check_url(&url) {
            return fail_synthetic(
                total_start,
                step_reports,
                format!("step {} ('{}'): {e}", idx + 1, step.name),
            );
        }
        let method = match Method::from_str(&step.method.to_uppercase()) {
            Ok(m) => m,
            Err(e) => {
                return fail_synthetic(
                    total_start,
                    step_reports,
                    format!("step {} ('{}'): invalid method: {e}", idx + 1, step.name),
                );
            }
        };

        let mut req = client.request(method, url);
        for (k, v) in &step.headers {
            req = req.header(k, interpolate(v, &vars));
        }
        if let Some(body) = &step.body {
            req = req.body(interpolate(body, &vars));
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                let step_ms = step_start.elapsed().as_secs_f32() * 1000.0;
                let reason = error_chain(&e.without_url());
                step_reports.push(serde_json::json!({
                    "step": idx + 1,
                    "name": step.name,
                    "ok": false,
                    "latency_ms": step_ms,
                    "error": reason,
                }));
                return fail_synthetic(
                    total_start,
                    step_reports,
                    format!(
                        "step {} ('{}') request failed: {reason}",
                        idx + 1,
                        step.name
                    ),
                );
            }
        };

        let status = resp.status().as_u16();
        last_status_code = Some(status as i32);
        let headers: HashMap<String, String> = resp
            .headers()
            .iter()
            .map(|(k, v)| {
                (
                    k.as_str().to_lowercase(),
                    v.to_str().unwrap_or("").to_string(),
                )
            })
            .collect();

        let body = match read_body_capped(resp).await {
            Ok(b) => b,
            Err(e) => {
                return fail_synthetic(
                    total_start,
                    step_reports,
                    format!(
                        "step {} ('{}') body read failed: {}",
                        idx + 1,
                        step.name,
                        error_chain(&e.without_url())
                    ),
                );
            }
        };
        let body_truncated = body.truncated;
        let body = String::from_utf8_lossy(&body.bytes).into_owned();
        let step_ms = step_start.elapsed().as_secs_f32() * 1000.0;

        if !step.expected_status_codes.is_empty() && !step.expected_status_codes.contains(&status) {
            step_reports.push(serde_json::json!({
                "step": idx + 1,
                "name": step.name,
                "ok": false,
                "status_code": status,
                "latency_ms": step_ms,
            }));
            return fail_synthetic(
                total_start,
                step_reports,
                format!(
                    "step {} ('{}') returned HTTP {} (expected {:?})",
                    idx + 1,
                    step.name,
                    status,
                    step.expected_status_codes
                ),
            );
        }

        if let Some(kw) = &step.keyword
            && !kw.is_empty()
            && !body.contains(kw)
        {
            step_reports.push(serde_json::json!({
                "step": idx + 1,
                "name": step.name,
                "ok": false,
                "status_code": status,
                "latency_ms": step_ms,
            }));
            return fail_synthetic(
                total_start,
                step_reports,
                format!(
                    "step {} ('{}') missing keyword '{}'",
                    idx + 1,
                    step.name,
                    kw
                ),
            );
        }

        let parsed_json: Option<serde_json::Value> = if body_truncated {
            None
        } else {
            serde_json::from_str(&body).ok()
        };

        for assertion in &step.assertions {
            let Some(json) = &parsed_json else {
                let reason = if body_truncated {
                    format!("response body exceeds {} KiB", MAX_BODY_BYTES / 1024)
                } else {
                    "response is not valid JSON".to_string()
                };
                return fail_synthetic(
                    total_start,
                    step_reports,
                    format!("step {} ('{}') {reason}", idx + 1, step.name),
                );
            };
            if let Err(msg) = evaluate_json_assertion(json, assertion) {
                return fail_synthetic(
                    total_start,
                    step_reports,
                    format!("step {} ('{}') {msg}", idx + 1, step.name),
                );
            }
        }

        for ext in &step.extract {
            let extracted = match ext.source.as_str() {
                "json" => parsed_json
                    .as_ref()
                    .and_then(|j| lookup_json_path(j, &ext.selector))
                    .map(|v| match v {
                        serde_json::Value::String(s) => s.clone(),
                        other => other.to_string(),
                    }),
                "header" => headers.get(&ext.selector.to_lowercase()).cloned(),
                "regex" => Regex::new(&ext.selector)
                    .ok()
                    .and_then(|re| re.captures(&body))
                    .and_then(|caps| caps.get(1).or_else(|| caps.get(0)))
                    .map(|m| m.as_str().to_string()),
                _ => None,
            };

            match extracted {
                Some(val) => {
                    vars.insert(ext.name.clone(), val);
                }
                None => {
                    return fail_synthetic(
                        total_start,
                        step_reports,
                        format!(
                            "step {} ('{}') failed to extract variable '{}' ({}:{})",
                            idx + 1,
                            step.name,
                            ext.name,
                            ext.source,
                            ext.selector
                        ),
                    );
                }
            }
        }

        step_reports.push(serde_json::json!({
            "step": idx + 1,
            "name": step.name,
            "ok": true,
            "status_code": status,
            "latency_ms": step_ms,
        }));
    }

    let total_ms = total_start.elapsed().as_secs_f32() * 1000.0;
    SingleCheckOutcome {
        status: CheckStatus::Up,
        latency_ms: total_ms,
        timings: TimingBreakdown {
            total_ms: Some(total_ms),
            ..Default::default()
        },
        status_code: last_status_code,
        error: None,
        metadata: serde_json::json!({
            "steps_passed": step_reports.len(),
            "steps": step_reports,
        }),
    }
}

fn interpolate(template: &str, vars: &HashMap<String, String>) -> String {
    let mut out = template.to_string();
    for (k, v) in vars {
        out = out.replace(&format!("{{{{{k}}}}}"), v);
    }
    out
}

fn fail_synthetic(
    start: Instant,
    steps: Vec<serde_json::Value>,
    error: String,
) -> SingleCheckOutcome {
    let total_ms = start.elapsed().as_secs_f32() * 1000.0;
    SingleCheckOutcome {
        status: CheckStatus::Down,
        latency_ms: total_ms,
        timings: TimingBreakdown {
            total_ms: Some(total_ms),
            ..Default::default()
        },
        status_code: None,
        error: Some(error),
        metadata: serde_json::json!({ "steps": steps }),
    }
}
