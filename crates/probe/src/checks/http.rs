use crate::checks::{SingleCheckOutcome, tls};
use pulsegrid_shared::{
    CheckStatus, HttpConfig, HttpJsonConfig, HttpKeywordConfig, JsonAssertion, JsonAssertionOp,
    TimingBreakdown, TlsConfig,
};
use regex::Regex;
use reqwest::Method;
use std::str::FromStr;
use std::time::{Duration, Instant};
use tokio::net::{TcpStream, lookup_host};
use url::Url;

pub async fn check_http(cfg: &HttpConfig, timeout: Duration) -> SingleCheckOutcome {
    match execute_http_raw(cfg, timeout).await {
        Ok(res) => evaluate_base_http(cfg, res),
        Err((latency_ms, err)) => SingleCheckOutcome::down(latency_ms, err),
    }
}

pub async fn check_http_keyword(cfg: &HttpKeywordConfig, timeout: Duration) -> SingleCheckOutcome {
    let raw = match execute_http_raw(&cfg.http, timeout).await {
        Ok(r) => r,
        Err((latency_ms, err)) => return SingleCheckOutcome::down(latency_ms, err),
    };

    let mut outcome = evaluate_base_http(&cfg.http, raw.clone());
    if outcome.status == CheckStatus::Down {
        return outcome;
    }

    let matched = if cfg.is_regex {
        let pattern = if cfg.case_sensitive {
            cfg.keyword.clone()
        } else {
            format!("(?i){}", cfg.keyword)
        };
        match Regex::new(&pattern) {
            Ok(re) => re.is_match(&raw.body),
            Err(e) => {
                outcome.status = CheckStatus::Down;
                outcome.error = Some(format!("invalid regex: {e}"));
                return outcome;
            }
        }
    } else if cfg.case_sensitive {
        raw.body.contains(&cfg.keyword)
    } else {
        raw.body
            .to_lowercase()
            .contains(&cfg.keyword.to_lowercase())
    };

    let ok = if cfg.invert { !matched } else { matched };
    if !ok {
        outcome.status = CheckStatus::Down;
        outcome.error = Some(if cfg.invert {
            format!("forbidden keyword '{}' was found in response", cfg.keyword)
        } else {
            format!("keyword '{}' not found in response", cfg.keyword)
        });
    }
    outcome
}

pub async fn check_http_json(cfg: &HttpJsonConfig, timeout: Duration) -> SingleCheckOutcome {
    let raw = match execute_http_raw(&cfg.http, timeout).await {
        Ok(r) => r,
        Err((latency_ms, err)) => return SingleCheckOutcome::down(latency_ms, err),
    };

    let mut outcome = evaluate_base_http(&cfg.http, raw.clone());
    if outcome.status == CheckStatus::Down {
        return outcome;
    }

    let json: serde_json::Value = match serde_json::from_str(&raw.body) {
        Ok(v) => v,
        Err(e) => {
            outcome.status = CheckStatus::Down;
            outcome.error = Some(format!("response is not valid JSON: {e}"));
            return outcome;
        }
    };

    for assertion in &cfg.assertions {
        if let Err(msg) = evaluate_json_assertion(&json, assertion) {
            outcome.status = CheckStatus::Down;
            outcome.error = Some(msg);
            return outcome;
        }
    }
    outcome
}

#[derive(Clone)]
pub struct RawHttpResult {
    pub status_code: u16,
    pub body: String,
    pub timings: TimingBreakdown,
    pub latency_ms: f32,
    pub tls_meta: Option<serde_json::Value>,
    pub tls_days_remaining: Option<i64>,
}

pub async fn execute_http_raw(
    cfg: &HttpConfig,
    timeout: Duration,
) -> Result<RawHttpResult, (f32, String)> {
    let start = Instant::now();
    let parsed = Url::parse(&cfg.url).map_err(|e| (0.0, format!("invalid url: {e}")))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| (0.0, "url missing host".to_string()))?
        .to_string();
    let port = parsed.port_or_known_default().unwrap_or(80);

    // Measure DNS + TCP phase timings cleanly for rich breakdowns
    let dns_start = Instant::now();
    let addr = tokio::time::timeout(timeout, lookup_host((host.as_str(), port)))
        .await
        .map_err(|_| (start.elapsed().as_secs_f32() * 1000.0, "DNS lookup timed out".to_string()))?
        .map_err(|e| (start.elapsed().as_secs_f32() * 1000.0, format!("DNS resolution failed: {e}")))?
        .next()
        .ok_or_else(|| (start.elapsed().as_secs_f32() * 1000.0, "DNS returned no addresses".to_string()))?;
    let dns_ms = dns_start.elapsed().as_secs_f32() * 1000.0;

    let tcp_start = Instant::now();
    let _probe_tcp = tokio::time::timeout(timeout, TcpStream::connect(addr))
        .await
        .map_err(|_| (start.elapsed().as_secs_f32() * 1000.0, "TCP connect timed out".to_string()))?
        .map_err(|e| (start.elapsed().as_secs_f32() * 1000.0, format!("TCP connect failed: {e}")))?;
    let tcp_ms = tcp_start.elapsed().as_secs_f32() * 1000.0;
    drop(_probe_tcp);

    // Automatic TLS timing & X.509 certificate inspection for all HTTPS monitors
    let mut tls_ms = None;
    let mut tls_meta = None;
    let mut tls_days_remaining = None;
    if parsed.scheme() == "https" && cfg.verify_tls {
        let tls_outcome = tls::check_tls(
            &TlsConfig {
                host: host.clone(),
                port,
                sni: Some(host.clone()),
                warn_days: cfg.check_tls_expiry_days.unwrap_or(14),
                critical_days: 3,
            },
            timeout.min(Duration::from_secs(6)),
        )
        .await;
        tls_ms = tls_outcome.timings.tls_ms;
        tls_days_remaining = tls_outcome
            .metadata
            .get("days_remaining")
            .and_then(|v| v.as_i64());
        if tls_days_remaining.is_some() {
            tls_meta = Some(tls_outcome.metadata);
        }
    }

    let redirect_policy = if cfg.follow_redirects {
        reqwest::redirect::Policy::limited(10)
    } else {
        reqwest::redirect::Policy::none()
    };

    let client = reqwest::Client::builder()
        .timeout(timeout)
        .redirect(redirect_policy)
        .danger_accept_invalid_certs(!cfg.verify_tls)
        .user_agent("Uptime-Probe/1.0")
        .build()
        .map_err(|e| (start.elapsed().as_secs_f32() * 1000.0, format!("http client error: {e}")))?;

    let method = Method::from_str(&cfg.method.to_uppercase())
        .map_err(|e| (0.0, format!("invalid HTTP method: {e}")))?;
    let mut req = client.request(method, &cfg.url);
    for (k, v) in &cfg.headers {
        req = req.header(k, v);
    }
    if let Some(body) = &cfg.body {
        req = req.body(body.clone());
    }

    let req_start = Instant::now();
    let resp = req
        .send()
        .await
        .map_err(|e| {
            (
                start.elapsed().as_secs_f32() * 1000.0,
                format!("HTTP request failed: {}", crate::checks::error_chain(&e)),
            )
        })?;
    let ttfb_ms = req_start.elapsed().as_secs_f32() * 1000.0;
    let status_code = resp.status().as_u16();

    let body = resp
        .text()
        .await
        .map_err(|e| (start.elapsed().as_secs_f32() * 1000.0, format!("failed reading HTTP body: {e}")))?;
    let total_ms = dns_ms + tcp_ms + ttfb_ms;

    Ok(RawHttpResult {
        status_code,
        body,
        timings: TimingBreakdown {
            dns_ms: Some(dns_ms),
            tcp_ms: Some(tcp_ms),
            tls_ms,
            ttfb_ms: Some(ttfb_ms),
            total_ms: Some(total_ms),
        },
        latency_ms: total_ms,
        tls_meta,
        tls_days_remaining,
    })
}

fn evaluate_base_http(cfg: &HttpConfig, raw: RawHttpResult) -> SingleCheckOutcome {
    let mut metadata = serde_json::json!({
        "status_code": raw.status_code,
        "body_bytes": raw.body.len(),
    });
    if let Some(t) = raw.tls_meta {
        metadata["tls"] = t;
    }

    let status_ok = cfg.expected_status_codes.is_empty()
        || cfg.expected_status_codes.contains(&raw.status_code);
    if !status_ok {
        return SingleCheckOutcome {
            status: CheckStatus::Down,
            latency_ms: raw.latency_ms,
            timings: raw.timings,
            status_code: Some(raw.status_code as i32),
            error: Some(format!(
                "unexpected status code {} (expected {:?})",
                raw.status_code, cfg.expected_status_codes
            )),
            metadata,
        };
    }

    let mut status = CheckStatus::Up;
    let mut err = None;

    if let Some(degraded_ms) = cfg.degraded_latency_ms
        && raw.latency_ms > degraded_ms as f32
    {
        status = CheckStatus::Degraded;
        err = Some(format!(
            "latency {:.1}ms exceeded degraded threshold {}ms",
            raw.latency_ms, degraded_ms
        ));
    }

    if let (Some(warn_days), Some(days)) = (cfg.check_tls_expiry_days, raw.tls_days_remaining) {
        if days <= 0 {
            status = CheckStatus::Down;
            err = Some("TLS certificate has expired".to_string());
        } else if days <= warn_days as i64 && status == CheckStatus::Up {
            status = CheckStatus::Degraded;
            err = Some(format!("TLS certificate expires in {days} days"));
        }
    }

    SingleCheckOutcome {
        status,
        latency_ms: raw.latency_ms,
        timings: raw.timings,
        status_code: Some(raw.status_code as i32),
        error: err,
        metadata,
    }
}

pub fn lookup_json_path<'a>(
    root: &'a serde_json::Value,
    path: &str,
) -> Option<&'a serde_json::Value> {
    let clean = path.trim_start_matches("$.").trim_start_matches('$');
    if clean.is_empty() {
        return Some(root);
    }
    let mut cur = root;
    for part in clean.split('.') {
        if let Ok(idx) = part.parse::<usize>() {
            cur = cur.get(idx)?;
        } else {
            cur = cur.get(part)?;
        }
    }
    Some(cur)
}

pub fn evaluate_json_assertion(
    root: &serde_json::Value,
    assertion: &JsonAssertion,
) -> Result<(), String> {
    let actual = lookup_json_path(root, &assertion.path);
    match assertion.op {
        JsonAssertionOp::Exists => {
            if actual.is_some() {
                Ok(())
            } else {
                Err(format!("JSON path '{}' does not exist", assertion.path))
            }
        }
        JsonAssertionOp::Eq => {
            if actual == assertion.expected.as_ref() {
                Ok(())
            } else {
                Err(format!(
                    "JSON '{}' expected {:?}, got {:?}",
                    assertion.path, assertion.expected, actual
                ))
            }
        }
        JsonAssertionOp::Ne => {
            if actual != assertion.expected.as_ref() {
                Ok(())
            } else {
                Err(format!(
                    "JSON '{}' unexpectedly equalled {:?}",
                    assertion.path, assertion.expected
                ))
            }
        }
        JsonAssertionOp::Gt
        | JsonAssertionOp::Gte
        | JsonAssertionOp::Lt
        | JsonAssertionOp::Lte => {
            let a = actual
                .and_then(|v| v.as_f64())
                .ok_or_else(|| format!("JSON '{}' is not numeric", assertion.path))?;
            let b = assertion
                .expected
                .as_ref()
                .and_then(|v| v.as_f64())
                .ok_or_else(|| format!("expected value for '{}' is not numeric", assertion.path))?;
            let ok = match assertion.op {
                JsonAssertionOp::Gt => a > b,
                JsonAssertionOp::Gte => a >= b,
                JsonAssertionOp::Lt => a < b,
                JsonAssertionOp::Lte => a <= b,
                _ => false,
            };
            if ok {
                Ok(())
            } else {
                Err(format!(
                    "JSON '{}' numeric check failed: {} vs {}",
                    assertion.path, a, b
                ))
            }
        }
        JsonAssertionOp::Contains => {
            let needle = assertion
                .expected
                .as_ref()
                .and_then(|v| v.as_str())
                .unwrap_or("");
            match actual {
                Some(serde_json::Value::String(s)) if s.contains(needle) => Ok(()),
                Some(serde_json::Value::Array(arr))
                    if arr.iter().any(|x| x == assertion.expected.as_ref().unwrap_or(&serde_json::Value::Null)) =>
                {
                    Ok(())
                }
                _ => Err(format!(
                    "JSON '{}' did not contain {:?}",
                    assertion.path, assertion.expected
                )),
            }
        }
    }
}
