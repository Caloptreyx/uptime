//! Declarative monitor specs (`config/export`, `config/apply`) and importers for
//! Uptime Kuma, UptimeKit and native Uptime JSON files.

use chrono::{DateTime, Utc};
use pulsegrid_shared::{
    DnsConfig, GrpcConfig, HeartbeatConfig, HttpConfig, HttpJsonConfig, HttpKeywordConfig,
    IcmpConfig, JsonAssertion, JsonAssertionOp, MAX_INTERVAL_SECS, MAX_RETRIES, MAX_TIMEOUT_MS,
    MIN_INTERVAL_SECS, MIN_TIMEOUT_MS, MinecraftJavaConfig, MonitorConfig, SourceA2sConfig,
    TcpConfig, TlsConfig, default_confirm_failures, default_interval_secs,
    default_quorum_min_regions, default_retries, default_timeout_ms,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeclarativeMonitorSpec {
    pub name: String,
    pub config: MonitorConfig,
    #[serde(default = "default_interval_secs")]
    pub interval_secs: i32,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: i32,
    #[serde(default = "default_retries")]
    pub retries: i16,
    #[serde(default = "default_quorum_min_regions")]
    pub quorum_min_regions: i16,
    #[serde(default = "default_confirm_failures")]
    pub confirm_failures: i16,
    #[serde(default)]
    pub assigned_regions: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub paused: bool,
}

/// The case-insensitive key monitors are matched by in `config/apply` and import.
pub fn name_key(name: &str) -> String {
    name.trim().to_lowercase()
}

/// Name keys that occur more than once, sorted. `config/apply` matches monitors by name, so it
/// cannot tell such monitors apart.
pub fn duplicate_names<'a>(names: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut dupes: Vec<String> = names
        .into_iter()
        .map(name_key)
        .filter(|k| !seen.insert(k.clone()))
        .collect();
    dupes.sort();
    dupes.dedup();
    dupes
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DeclarativeConfigDocument {
    pub version: u32,
    pub exported_at: Option<DateTime<Utc>>,
    pub monitors: Vec<DeclarativeMonitorSpec>,
}

#[derive(Debug, Serialize)]
pub struct ImportSkippedItem {
    pub name: String,
    pub reason: String,
}

pub fn parse_imported_monitors(
    requested_format: &str,
    payload: &serde_json::Value,
) -> Result<(String, Vec<DeclarativeMonitorSpec>, Vec<ImportSkippedItem>), String> {
    let format = match requested_format.trim().to_lowercase().as_str() {
        "uptime_kuma" | "kuma" => "uptime_kuma".to_string(),
        "uptimekit" => "uptimekit".to_string(),
        "uptime" | "pulsegrid" => "uptime".to_string(),
        _ => detect_import_format(payload)?,
    };

    let mut valid = Vec::new();
    let mut skipped = Vec::new();

    match format.as_str() {
        "uptime" | "pulsegrid" => {
            let list = payload
                .get("monitors")
                .and_then(|v| v.as_array())
                .or_else(|| payload.as_array())
                .ok_or_else(|| {
                    "expected an Uptime JSON object with 'monitors' array".to_string()
                })?;

            for (idx, item) in list.iter().enumerate() {
                match serde_json::from_value::<DeclarativeMonitorSpec>(item.clone()) {
                    Ok(spec) => match spec.config.validate() {
                        Ok(()) => valid.push(spec),
                        Err(e) => skipped.push(ImportSkippedItem {
                            name: spec.name,
                            reason: e.to_string(),
                        }),
                    },
                    Err(e) => skipped.push(ImportSkippedItem {
                        name: item
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(String::from)
                            .unwrap_or_else(|| format!("Monitor #{}", idx + 1)),
                        reason: format!("invalid Uptime monitor schema: {e}"),
                    }),
                }
            }
        }
        "uptime_kuma" => {
            let list = payload
                .get("monitorList")
                .and_then(|v| v.as_array())
                .or_else(|| payload.as_array())
                .ok_or_else(|| "expected Uptime Kuma JSON with 'monitorList' array".to_string())?;

            for (idx, item) in list.iter().enumerate() {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| format!("Kuma Monitor #{}", idx + 1));

                match convert_uptime_kuma_item(&name, item) {
                    Ok(spec) => match spec.config.validate() {
                        Ok(()) => valid.push(spec),
                        Err(e) => skipped.push(ImportSkippedItem {
                            name,
                            reason: e.to_string(),
                        }),
                    },
                    Err(reason) => skipped.push(ImportSkippedItem { name, reason }),
                }
            }
        }
        "uptimekit" => {
            let list = payload
                .get("monitors")
                .and_then(|v| v.as_array())
                .or_else(|| payload.as_array())
                .ok_or_else(|| "expected UptimeKit JSON with 'monitors' array".to_string())?;

            for (idx, item) in list.iter().enumerate() {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| format!("UptimeKit Monitor #{}", idx + 1));

                match convert_uptimekit_item(&name, item) {
                    Ok(spec) => match spec.config.validate() {
                        Ok(()) => valid.push(spec),
                        Err(e) => skipped.push(ImportSkippedItem {
                            name,
                            reason: e.to_string(),
                        }),
                    },
                    Err(reason) => skipped.push(ImportSkippedItem { name, reason }),
                }
            }
        }
        other => return Err(format!("unsupported import format '{other}'")),
    }

    Ok((format, valid, skipped))
}

fn detect_import_format(payload: &serde_json::Value) -> Result<String, String> {
    if payload
        .get("monitorList")
        .and_then(|v| v.as_array())
        .is_some()
    {
        return Ok("uptime_kuma".into());
    }
    if let Some(arr) = payload.get("monitors").and_then(|v| v.as_array()) {
        if let Some(first) = arr.first() {
            if first.get("config").and_then(|c| c.get("type")).is_some() {
                return Ok("uptime".into());
            }
        }
        if payload.get("version").and_then(|v| v.as_u64()).is_some() {
            return Ok("uptime".into());
        }
        return Ok("uptimekit".into());
    }
    if let Some(arr) = payload.as_array() {
        if let Some(first) = arr.first() {
            if first.get("config").and_then(|c| c.get("type")).is_some() {
                return Ok("uptime".into());
            }
            if first.get("maxretries").is_some() || first.get("accepted_statuscodes").is_some() {
                return Ok("uptime_kuma".into());
            }
            return Ok("uptimekit".into());
        }
        return Ok("uptime".into());
    }
    Err("could not detect import format; expected Uptime Kuma, UptimeKit, or Uptime JSON".into())
}

fn parse_status_codes(val: Option<&serde_json::Value>) -> Vec<u16> {
    let mut codes = Vec::new();
    if let Some(arr) = val.and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(n) = item.as_u64() {
                codes.push(n as u16);
            } else if let Some(s) = item.as_str() {
                if let Some((start, end)) = s.split_once('-') {
                    if let (Ok(a), Ok(b)) = (start.parse::<u16>(), end.parse::<u16>()) {
                        if a == 200 && b == 299 {
                            codes.extend([200, 201, 202, 204]);
                        } else if a <= b && (b - a) <= 20 {
                            codes.extend(a..=b);
                        } else {
                            codes.push(a);
                        }
                    }
                } else if let Ok(code) = s.parse::<u16>() {
                    codes.push(code);
                }
            }
        }
    }
    if codes.is_empty() {
        vec![200, 201, 202, 204, 301, 302]
    } else {
        codes.sort_unstable();
        codes.dedup();
        codes
    }
}

fn parse_headers_map(val: Option<&serde_json::Value>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Some(v) = val else { return map };
    if let Some(obj) = v.as_object() {
        for (k, hv) in obj {
            if let Some(s) = hv.as_str() {
                map.insert(k.clone(), s.to_string());
            }
        }
    } else if let Some(s) = v.as_str() {
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(s) {
            return parse_headers_map(Some(&parsed));
        }
    }
    map
}

fn extract_tags(val: Option<&serde_json::Value>) -> Vec<String> {
    let Some(arr) = val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|t| {
            t.as_str()
                .map(String::from)
                .or_else(|| t.get("name").and_then(|n| n.as_str()).map(String::from))
        })
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Kuma keeps HTTP basic auth in dedicated fields rather than in `headers`; carry it over as an
/// `Authorization` header so imported checks keep authenticating.
fn kuma_headers(item: &serde_json::Value) -> BTreeMap<String, String> {
    use base64::Engine as _;

    let mut headers = parse_headers_map(item.get("headers"));
    let basic_user = item
        .get("basic_auth_user")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
    let is_basic = item.get("authMethod").and_then(|v| v.as_str()) == Some("basic");
    let has_auth_header = headers
        .keys()
        .any(|k| k.eq_ignore_ascii_case("authorization"));
    if let (true, Some(user), false) = (is_basic, basic_user, has_auth_header) {
        let pass = item
            .get("basic_auth_pass")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let encoded = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
        headers.insert("Authorization".into(), format!("Basic {encoded}"));
    }
    headers
}

fn convert_uptime_kuma_item(
    name: &str,
    item: &serde_json::Value,
) -> Result<DeclarativeMonitorSpec, String> {
    let raw_type = item
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("http")
        .to_lowercase();
    let interval_secs = item
        .get("interval")
        .and_then(|v| v.as_i64())
        .unwrap_or(60)
        .clamp(MIN_INTERVAL_SECS.into(), MAX_INTERVAL_SECS.into()) as i32;
    // Kuma stores the timeout in seconds, often as a float (e.g. 48 or 24.0).
    let timeout_ms = item
        .get("timeout")
        .and_then(|v| v.as_f64())
        .filter(|s| *s > 0.0)
        .map(|s| {
            ((s * 1000.0).round() as i64).clamp(MIN_TIMEOUT_MS.into(), MAX_TIMEOUT_MS.into()) as i32
        })
        .unwrap_or(10_000);
    let retries = item
        .get("maxretries")
        .and_then(|v| v.as_i64())
        .unwrap_or(1)
        .clamp(0, MAX_RETRIES.into()) as i16;
    let paused = item
        .get("active")
        .and_then(|v| v.as_bool())
        .map(|a| !a)
        .unwrap_or(false);
    let tags = extract_tags(item.get("tags"));

    let make_http = || -> Result<HttpConfig, String> {
        let url = item
            .get("url")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "missing url".to_string())?;
        Ok(HttpConfig {
            url: url.trim().to_string(),
            method: item
                .get("method")
                .and_then(|v| v.as_str())
                .unwrap_or("GET")
                .to_uppercase(),
            headers: kuma_headers(item),
            body: item
                .get("body")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from),
            expected_status_codes: parse_status_codes(item.get("accepted_statuscodes")),
            follow_redirects: item
                .get("maxredirects")
                .and_then(|v| v.as_i64())
                .unwrap_or(10)
                > 0,
            verify_tls: !item
                .get("ignoreTls")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            degraded_latency_ms: None,
            check_tls_expiry_days: if item
                .get("expiryNotification")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                Some(14)
            } else {
                None
            },
        })
    };

    let config = match raw_type.as_str() {
        "http" => MonitorConfig::Http(make_http()?),
        "keyword" => {
            let http = make_http()?;
            let keyword = item
                .get("keyword")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing keyword".to_string())?
                .to_string();
            MonitorConfig::HttpKeyword(HttpKeywordConfig {
                http,
                keyword,
                invert: item
                    .get("invertKeyword")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                case_sensitive: false,
                is_regex: false,
            })
        }
        "json-query" => {
            let http = make_http()?;
            let path = item
                .get("jsonPath")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim_start_matches("$.")
                .trim_start_matches('$')
                .to_string();
            let expected = item.get("expectedValue").cloned().filter(|v| !v.is_null());
            let op = if expected.is_some() {
                JsonAssertionOp::Eq
            } else {
                JsonAssertionOp::Exists
            };
            MonitorConfig::HttpJson(HttpJsonConfig {
                http,
                assertions: vec![JsonAssertion { path, op, expected }],
            })
        }
        "port" | "tcp" => {
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .trim()
                .to_string();
            let port = item
                .get("port")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "missing port".to_string())? as u16;
            MonitorConfig::Tcp(TcpConfig {
                host,
                port,
                use_tls: false,
                send: None,
                expect: None,
            })
        }
        "ping" => {
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .trim()
                .to_string();
            MonitorConfig::Icmp(IcmpConfig {
                host,
                count: 3,
                max_packet_loss_pct: None,
            })
        }
        "dns" => {
            let hostname = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .trim()
                .to_string();
            let record_type = item
                .get("dns_resolve_type")
                .and_then(|v| v.as_str())
                .unwrap_or("A")
                .to_uppercase();
            let nameserver = item
                .get("dns_resolve_server")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| {
                    if s.contains(':') {
                        s.to_string()
                    } else {
                        format!("{s}:53")
                    }
                });
            MonitorConfig::Dns(DnsConfig {
                hostname,
                record_type,
                nameserver,
                expected_value: None,
            })
        }
        "push" => MonitorConfig::Heartbeat(HeartbeatConfig {
            expected_interval_secs: interval_secs.max(30) as u64,
            grace_secs: 60,
            description: item
                .get("description")
                .and_then(|v| v.as_str())
                .map(String::from),
        }),
        "grpc-keyword" => {
            let endpoint = item
                .get("grpcUrl")
                .or_else(|| item.get("url"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing grpcUrl".to_string())?
                .to_string();
            MonitorConfig::Grpc(GrpcConfig {
                endpoint,
                service: item
                    .get("grpcServiceName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                verify_tls: true,
            })
        }
        "steam" => {
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .to_string();
            let port = item.get("port").and_then(|v| v.as_u64()).unwrap_or(27015) as u16;
            MonitorConfig::SourceA2s(SourceA2sConfig {
                host,
                port,
                expected_map: None,
                expected_name: None,
            })
        }
        "gamedig" => {
            let game = item
                .get("game")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .to_string();
            let port = item.get("port").and_then(|v| v.as_u64());
            if game.contains("minecraft") {
                MonitorConfig::MinecraftJava(MinecraftJavaConfig {
                    host,
                    port: port.unwrap_or(25565) as u16,
                    expected_motd: None,
                    min_players: None,
                })
            } else {
                MonitorConfig::SourceA2s(SourceA2sConfig {
                    host,
                    port: port.unwrap_or(27015) as u16,
                    expected_map: None,
                    expected_name: None,
                })
            }
        }
        "group" => {
            return Err(
                "Uptime Kuma groups are folders, not checks; the monitors inside them import on their own"
                    .into(),
            );
        }
        other => {
            return Err(format!(
                "Uptime Kuma type '{other}' is not supported for import"
            ));
        }
    };

    Ok(DeclarativeMonitorSpec {
        name: name.to_string(),
        config,
        interval_secs,
        timeout_ms,
        retries,
        quorum_min_regions: 1,
        confirm_failures: 2,
        assigned_regions: Vec::new(),
        tags,
        paused,
    })
}

fn convert_uptimekit_item(
    name: &str,
    item: &serde_json::Value,
) -> Result<DeclarativeMonitorSpec, String> {
    let raw_type = item
        .get("type")
        .or_else(|| item.get("monitorType"))
        .and_then(|v| v.as_str())
        .unwrap_or("http")
        .to_lowercase();
    let cfg = item.get("config").unwrap_or(item);
    let interval_secs = item
        .get("interval")
        .or_else(|| item.get("intervalSeconds"))
        .and_then(|v| v.as_i64())
        .unwrap_or(60)
        .clamp(MIN_INTERVAL_SECS.into(), MAX_INTERVAL_SECS.into()) as i32;
    let timeout_ms = item
        .get("timeout")
        .and_then(|v| v.as_i64())
        .map(|v| if v < 200 { v * 1000 } else { v })
        .unwrap_or(10_000)
        .clamp(MIN_TIMEOUT_MS.into(), MAX_TIMEOUT_MS.into()) as i32;
    let paused = item
        .get("paused")
        .and_then(|v| v.as_bool())
        .or_else(|| item.get("active").and_then(|v| v.as_bool()).map(|a| !a))
        .unwrap_or(false);
    let tags = extract_tags(item.get("tags"));

    let make_http = || -> Result<HttpConfig, String> {
        let url = cfg
            .get("url")
            .or_else(|| item.get("url"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "missing url".to_string())?;
        Ok(HttpConfig {
            url: url.trim().to_string(),
            method: cfg
                .get("method")
                .or_else(|| item.get("method"))
                .and_then(|v| v.as_str())
                .unwrap_or("GET")
                .to_uppercase(),
            headers: parse_headers_map(cfg.get("headers").or_else(|| item.get("headers"))),
            body: cfg
                .get("body")
                .or_else(|| item.get("body"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from),
            expected_status_codes: parse_status_codes(
                cfg.get("acceptedStatusCodes")
                    .or_else(|| cfg.get("expectedStatusCodes"))
                    .or_else(|| item.get("acceptedStatusCodes")),
            ),
            follow_redirects: cfg
                .get("followRedirects")
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            verify_tls: cfg
                .get("checkSsl")
                .or_else(|| cfg.get("verifyTls"))
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            degraded_latency_ms: None,
            check_tls_expiry_days: None,
        })
    };

    let config = match raw_type.as_str() {
        "http" | "https" | "http_json" | "json" => {
            if raw_type == "json" || raw_type == "http_json" {
                let http = make_http()?;
                let path = cfg
                    .get("jsonPath")
                    .or_else(|| cfg.get("path"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("status")
                    .trim_start_matches("$.")
                    .to_string();
                let expected = cfg.get("expectedValue").cloned().filter(|v| !v.is_null());
                let op = if expected.is_some() {
                    JsonAssertionOp::Eq
                } else {
                    JsonAssertionOp::Exists
                };
                MonitorConfig::HttpJson(HttpJsonConfig {
                    http,
                    assertions: vec![JsonAssertion { path, op, expected }],
                })
            } else {
                MonitorConfig::Http(make_http()?)
            }
        }
        "keyword" | "http_keyword" => {
            let http = make_http()?;
            let keyword = cfg
                .get("keyword")
                .or_else(|| item.get("keyword"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing keyword".to_string())?
                .to_string();
            MonitorConfig::HttpKeyword(HttpKeywordConfig {
                http,
                keyword,
                invert: cfg.get("invert").and_then(|v| v.as_bool()).unwrap_or(false),
                case_sensitive: false,
                is_regex: false,
            })
        }
        "tcp" | "port" => {
            let host = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .or_else(|| item.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing host".to_string())?
                .to_string();
            let port = cfg
                .get("port")
                .or_else(|| item.get("port"))
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "missing port".to_string())? as u16;
            MonitorConfig::Tcp(TcpConfig {
                host,
                port,
                use_tls: cfg.get("tls").and_then(|v| v.as_bool()).unwrap_or(false),
                send: None,
                expect: None,
            })
        }
        "ping" | "icmp" => {
            let host = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .or_else(|| item.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing host".to_string())?
                .to_string();
            MonitorConfig::Icmp(IcmpConfig {
                host,
                count: 3,
                max_packet_loss_pct: None,
            })
        }
        "dns" => {
            let hostname = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .or_else(|| item.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .to_string();
            let record_type = cfg
                .get("recordType")
                .or_else(|| cfg.get("record_type"))
                .and_then(|v| v.as_str())
                .unwrap_or("A")
                .to_uppercase();
            MonitorConfig::Dns(DnsConfig {
                hostname,
                record_type,
                nameserver: None,
                expected_value: cfg
                    .get("expectedValue")
                    .and_then(|v| v.as_str())
                    .map(String::from),
            })
        }
        "ssl" | "tls" => {
            let host = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing host".to_string())?
                .to_string();
            let port = cfg.get("port").and_then(|v| v.as_u64()).unwrap_or(443) as u16;
            MonitorConfig::Tls(TlsConfig {
                host,
                port,
                sni: None,
                warn_days: 14,
                critical_days: 3,
            })
        }
        "heartbeat" | "push" => MonitorConfig::Heartbeat(HeartbeatConfig {
            expected_interval_secs: interval_secs.max(30) as u64,
            grace_secs: 60,
            description: None,
        }),
        other => {
            return Err(format!(
                "UptimeKit type '{other}' is not supported for import"
            ));
        }
    };

    Ok(DeclarativeMonitorSpec {
        name: name.to_string(),
        config,
        interval_secs,
        timeout_ms,
        retries: 1,
        quorum_min_regions: 1,
        confirm_failures: 2,
        assigned_regions: Vec::new(),
        tags,
        paused,
    })
}

/// Moves specs whose name is blank, already exists in the organization, or repeats an earlier
/// entry of the same file into `skipped`, so importing a backup twice never creates duplicate
/// monitors (which would also break `config/apply`, keyed by name).
pub fn skip_duplicate_names(
    specs: Vec<DeclarativeMonitorSpec>,
    existing_names: &HashSet<String>,
    skipped: &mut Vec<ImportSkippedItem>,
) -> Vec<DeclarativeMonitorSpec> {
    let mut seen = HashSet::new();
    let mut kept = Vec::with_capacity(specs.len());
    for spec in specs {
        let key = name_key(&spec.name);
        let reason = if key.is_empty() {
            Some("monitor name is required")
        } else if existing_names.contains(&key) {
            Some("a monitor with this name already exists in this organization")
        } else if !seen.insert(key) {
            Some("another monitor in this file has the same name")
        } else {
            None
        };
        match reason {
            Some(reason) => skipped.push(ImportSkippedItem {
                name: spec.name,
                reason: reason.into(),
            }),
            None => kept.push(spec),
        }
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_uptime_kuma_backup_json() {
        let kuma = serde_json::json!({
            "version": "1.23.13",
            "monitorList": [
                {
                    "name": "Marketing Site",
                    "type": "http",
                    "url": "https://example.com",
                    "interval": 30,
                    "maxretries": 2,
                    "accepted_statuscodes": ["200-299"],
                    "active": true,
                    "tags": [{ "name": "prod" }]
                },
                {
                    "name": "Postgres Primary",
                    "type": "port",
                    "hostname": "10.0.0.5",
                    "port": 5432,
                    "interval": 60,
                    "active": true
                },
                {
                    "name": "Nightly Cron",
                    "type": "push",
                    "interval": 3600,
                    "active": true
                }
            ]
        });

        let (fmt, valid, skipped) = parse_imported_monitors("auto", &kuma).unwrap();
        assert_eq!(fmt, "uptime_kuma");
        assert!(skipped.is_empty());
        assert_eq!(valid.len(), 3);
        assert_eq!(valid[0].name, "Marketing Site");
        assert_eq!(valid[0].tags, vec!["prod"]);
        assert!(matches!(valid[1].config, MonitorConfig::Tcp(_)));
        assert!(matches!(valid[2].config, MonitorConfig::Heartbeat(_)));
    }

    #[test]
    fn imports_uptimekit_json() {
        let kit = serde_json::json!({
            "monitors": [
                {
                    "name": "API Health",
                    "type": "keyword",
                    "url": "https://api.example.com/health",
                    "keyword": "ok",
                    "interval": 30
                },
                {
                    "name": "Edge DNS",
                    "type": "dns",
                    "config": { "hostname": "example.com", "recordType": "A" },
                    "interval": 120
                }
            ]
        });

        let (fmt, valid, skipped) = parse_imported_monitors("auto", &kit).unwrap();
        assert_eq!(fmt, "uptimekit");
        assert!(skipped.is_empty());
        assert_eq!(valid.len(), 2);
        assert!(matches!(valid[0].config, MonitorConfig::HttpKeyword(_)));
        assert!(matches!(valid[1].config, MonitorConfig::Dns(_)));
    }

    #[test]
    fn kuma_import_keeps_float_timeouts_and_basic_auth() {
        let kuma = serde_json::json!({
            "monitorList": [
                {
                    "name": "Admin panel",
                    "type": "http",
                    "url": "https://admin.example.com",
                    "timeout": 24.5,
                    "maxretries": 0,
                    "authMethod": "basic",
                    "basic_auth_user": "ops",
                    "basic_auth_pass": "s3cret"
                },
                { "name": "Production", "type": "group" }
            ]
        });

        let (_, valid, skipped) = parse_imported_monitors("uptime_kuma", &kuma).unwrap();
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].timeout_ms, 24_500);
        let MonitorConfig::Http(http) = &valid[0].config else {
            panic!("expected an HTTP monitor");
        };
        assert_eq!(
            http.headers.get("Authorization").map(String::as_str),
            Some("Basic b3BzOnMzY3JldA==")
        );
        assert_eq!(skipped.len(), 1);
        assert!(skipped[0].reason.contains("groups are folders"));
    }

    #[test]
    fn import_skips_existing_and_repeated_names() {
        let doc = serde_json::json!({
            "version": 1,
            "monitors": [
                { "name": "Docs", "config": { "type": "tcp", "host": "example.com", "port": 443 } },
                { "name": "API", "config": { "type": "tcp", "host": "example.com", "port": 443 } },
                { "name": "api ", "config": { "type": "tcp", "host": "example.com", "port": 80 } }
            ]
        });
        let (fmt, parsed, mut skipped) = parse_imported_monitors("auto", &doc).unwrap();
        assert_eq!(fmt, "uptime");

        let existing: HashSet<String> = ["docs".to_string()].into_iter().collect();
        let kept = skip_duplicate_names(parsed, &existing, &mut skipped);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].name, "API");
        assert_eq!(skipped.len(), 2);
        assert!(skipped[0].reason.contains("already exists"));
        assert!(skipped[1].reason.contains("same name"));
    }

    #[test]
    fn finds_duplicate_existing_names_case_insensitively() {
        let names = ["API", "Docs", "api ", "Web", "docs", "DOCS"];
        assert_eq!(duplicate_names(names), vec!["api", "docs"]);
        assert!(duplicate_names(["a", "b"]).is_empty());
    }
}
