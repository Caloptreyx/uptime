use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigValidationError {
    #[error("invalid monitor configuration: {0}")]
    Invalid(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MonitorType {
    Http,
    HttpKeyword,
    HttpJson,
    HttpSynthetic,
    Tcp,
    Udp,
    Icmp,
    Grpc,
    Dns,
    Heartbeat,
    Tls,
    Rdap,
    MinecraftJava,
    MinecraftBedrock,
    SourceA2s,
    Fivem,
    ExternalStatus,
}

impl MonitorType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::HttpKeyword => "http_keyword",
            Self::HttpJson => "http_json",
            Self::HttpSynthetic => "http_synthetic",
            Self::Tcp => "tcp",
            Self::Udp => "udp",
            Self::Icmp => "icmp",
            Self::Grpc => "grpc",
            Self::Dns => "dns",
            Self::Heartbeat => "heartbeat",
            Self::Tls => "tls",
            Self::Rdap => "rdap",
            Self::MinecraftJava => "minecraft_java",
            Self::MinecraftBedrock => "minecraft_bedrock",
            Self::SourceA2s => "source_a2s",
            Self::Fivem => "fivem",
            Self::ExternalStatus => "external_status",
        }
    }

    pub fn is_passive(&self) -> bool {
        matches!(self, Self::Heartbeat)
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s {
            "http" => Some(Self::Http),
            "http_keyword" => Some(Self::HttpKeyword),
            "http_json" => Some(Self::HttpJson),
            "http_synthetic" => Some(Self::HttpSynthetic),
            "tcp" => Some(Self::Tcp),
            "udp" => Some(Self::Udp),
            "icmp" => Some(Self::Icmp),
            "grpc" => Some(Self::Grpc),
            "dns" => Some(Self::Dns),
            "heartbeat" => Some(Self::Heartbeat),
            "tls" => Some(Self::Tls),
            "rdap" => Some(Self::Rdap),
            "minecraft_java" => Some(Self::MinecraftJava),
            "minecraft_bedrock" => Some(Self::MinecraftBedrock),
            "source_a2s" => Some(Self::SourceA2s),
            "fivem" => Some(Self::Fivem),
            "external_status" => Some(Self::ExternalStatus),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Up,
    Degraded,
    Down,
    Pending,
    Maintenance,
}

impl CheckStatus {
    pub fn as_smallint(&self) -> i16 {
        match self {
            Self::Down => 0,
            Self::Up => 1,
            Self::Degraded => 2,
            Self::Pending => 3,
            Self::Maintenance => 4,
        }
    }

    pub fn from_smallint(v: i16) -> Self {
        match v {
            0 => Self::Down,
            1 => Self::Up,
            2 => Self::Degraded,
            4 => Self::Maintenance,
            _ => Self::Pending,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Degraded => "degraded",
            Self::Down => "down",
            Self::Pending => "pending",
            Self::Maintenance => "maintenance",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "up" => Self::Up,
            "degraded" => Self::Degraded,
            "down" => Self::Down,
            "maintenance" => Self::Maintenance,
            _ => Self::Pending,
        }
    }
}

fn default_http_method() -> String {
    "GET".to_string()
}

fn default_true() -> bool {
    true
}

fn default_expected_statuses() -> Vec<u16> {
    vec![200, 201, 202, 204, 301, 302]
}

fn default_expiry_warn_days() -> u32 {
    14
}

fn default_expiry_crit_days() -> u32 {
    3
}

fn default_icmp_count() -> u8 {
    3
}

fn default_mc_java_port() -> u16 {
    25565
}

fn default_mc_bedrock_port() -> u16 {
    19132
}

fn default_source_port() -> u16 {
    27015
}

fn default_fivem_port() -> u16 {
    30120
}

fn default_tls_port() -> u16 {
    443
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpConfig {
    pub url: String,
    #[serde(default = "default_http_method")]
    pub method: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default = "default_expected_statuses")]
    pub expected_status_codes: Vec<u16>,
    #[serde(default = "default_true")]
    pub follow_redirects: bool,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
    #[serde(default)]
    pub degraded_latency_ms: Option<u64>,
    #[serde(default)]
    pub check_tls_expiry_days: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpKeywordConfig {
    #[serde(flatten)]
    pub http: HttpConfig,
    pub keyword: String,
    #[serde(default)]
    pub invert: bool,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub is_regex: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JsonAssertionOp {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    Exists,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonAssertion {
    /// Dot/bracket path like `data.status` or `items.0.healthy`
    pub path: String,
    pub op: JsonAssertionOp,
    #[serde(default)]
    pub expected: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpJsonConfig {
    #[serde(flatten)]
    pub http: HttpConfig,
    pub assertions: Vec<JsonAssertion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VariableExtraction {
    /// Variable name referenced in later steps via `{{name}}`
    pub name: String,
    /// Source: "json" (dot path), "header" (header name), or "regex" (first capture group)
    pub source: String,
    pub selector: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyntheticStep {
    pub name: String,
    pub url: String,
    #[serde(default = "default_http_method")]
    pub method: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default = "default_expected_statuses")]
    pub expected_status_codes: Vec<u16>,
    #[serde(default)]
    pub assertions: Vec<JsonAssertion>,
    #[serde(default)]
    pub keyword: Option<String>,
    #[serde(default)]
    pub extract: Vec<VariableExtraction>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpSyntheticConfig {
    pub steps: Vec<SyntheticStep>,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
    #[serde(default = "default_true")]
    pub follow_redirects: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TcpConfig {
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub use_tls: bool,
    #[serde(default)]
    pub send: Option<String>,
    #[serde(default)]
    pub expect: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UdpConfig {
    pub host: String,
    pub port: u16,
    /// UTF-8 string or `hex:deadbeef` payload
    #[serde(default)]
    pub payload: Option<String>,
    /// Optional substring (or `hex:...`) expected in UDP reply
    #[serde(default)]
    pub expect: Option<String>,
    /// If true, receiving any datagram counts as healthy
    #[serde(default = "default_true")]
    pub require_response: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IcmpConfig {
    pub host: String,
    #[serde(default = "default_icmp_count")]
    pub count: u8,
    #[serde(default)]
    pub max_packet_loss_pct: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrpcConfig {
    /// e.g. `https://api.example.com:443` or `http://10.0.0.5:50051`
    pub endpoint: String,
    /// Service name passed to `grpc.health.v1.Health/Check` (empty string for overall server health)
    #[serde(default)]
    pub service: String,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsConfig {
    pub hostname: String,
    /// A, AAAA, CNAME, MX, TXT, NS, SRV, CAA
    #[serde(default = "default_dns_record_type")]
    pub record_type: String,
    /// Optional custom resolver IP:port e.g. `1.1.1.1:53`
    #[serde(default)]
    pub nameserver: Option<String>,
    /// Optional substring expected in at least one returned record
    #[serde(default)]
    pub expected_value: Option<String>,
}

fn default_dns_record_type() -> String {
    "A".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeartbeatConfig {
    /// Expected interval between pushes in seconds
    pub expected_interval_secs: u64,
    /// Additional grace period before declaring Down
    #[serde(default = "default_grace_secs")]
    pub grace_secs: u64,
    #[serde(default)]
    pub description: Option<String>,
}

fn default_grace_secs() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TlsConfig {
    pub host: String,
    #[serde(default = "default_tls_port")]
    pub port: u16,
    #[serde(default)]
    pub sni: Option<String>,
    #[serde(default = "default_expiry_warn_days")]
    pub warn_days: u32,
    #[serde(default = "default_expiry_crit_days")]
    pub critical_days: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RdapConfig {
    pub domain: String,
    #[serde(default = "default_expiry_warn_days")]
    pub warn_days: u32,
    #[serde(default = "default_expiry_crit_days")]
    pub critical_days: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MinecraftJavaConfig {
    pub host: String,
    #[serde(default = "default_mc_java_port")]
    pub port: u16,
    #[serde(default)]
    pub expected_motd: Option<String>,
    #[serde(default)]
    pub min_players: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MinecraftBedrockConfig {
    pub host: String,
    #[serde(default = "default_mc_bedrock_port")]
    pub port: u16,
    #[serde(default)]
    pub expected_motd: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceA2sConfig {
    pub host: String,
    #[serde(default = "default_source_port")]
    pub port: u16,
    #[serde(default)]
    pub expected_map: Option<String>,
    #[serde(default)]
    pub expected_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FivemConfig {
    pub host: String,
    #[serde(default = "default_fivem_port")]
    pub port: u16,
    #[serde(default)]
    pub use_https: bool,
    #[serde(default)]
    pub expected_hostname: Option<String>,
}

fn default_external_provider() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalStatusConfig {
    /// JSON status feed URL (Statuspage.io /api/v2/status.json, Instatus /summary.json, or PulseGrid /summary.json)
    pub url: String,
    /// Provider format: "auto", "statuspage", "instatus", or "pulsegrid"
    #[serde(default = "default_external_provider")]
    pub provider: String,
    /// Optional specific component name to monitor instead of overall page status
    #[serde(default)]
    pub component_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum MonitorConfig {
    Http(HttpConfig),
    HttpKeyword(HttpKeywordConfig),
    HttpJson(HttpJsonConfig),
    HttpSynthetic(HttpSyntheticConfig),
    Tcp(TcpConfig),
    Udp(UdpConfig),
    Icmp(IcmpConfig),
    Grpc(GrpcConfig),
    Dns(DnsConfig),
    Heartbeat(HeartbeatConfig),
    Tls(TlsConfig),
    Rdap(RdapConfig),
    MinecraftJava(MinecraftJavaConfig),
    MinecraftBedrock(MinecraftBedrockConfig),
    SourceA2s(SourceA2sConfig),
    Fivem(FivemConfig),
    ExternalStatus(ExternalStatusConfig),
}

impl MonitorConfig {
    pub fn monitor_type(&self) -> MonitorType {
        match self {
            Self::Http(_) => MonitorType::Http,
            Self::HttpKeyword(_) => MonitorType::HttpKeyword,
            Self::HttpJson(_) => MonitorType::HttpJson,
            Self::HttpSynthetic(_) => MonitorType::HttpSynthetic,
            Self::Tcp(_) => MonitorType::Tcp,
            Self::Udp(_) => MonitorType::Udp,
            Self::Icmp(_) => MonitorType::Icmp,
            Self::Grpc(_) => MonitorType::Grpc,
            Self::Dns(_) => MonitorType::Dns,
            Self::Heartbeat(_) => MonitorType::Heartbeat,
            Self::Tls(_) => MonitorType::Tls,
            Self::Rdap(_) => MonitorType::Rdap,
            Self::MinecraftJava(_) => MonitorType::MinecraftJava,
            Self::MinecraftBedrock(_) => MonitorType::MinecraftBedrock,
            Self::SourceA2s(_) => MonitorType::SourceA2s,
            Self::Fivem(_) => MonitorType::Fivem,
            Self::ExternalStatus(_) => MonitorType::ExternalStatus,
        }
    }

    pub fn validate(&self) -> Result<(), ConfigValidationError> {
        match self {
            Self::Http(c) => validate_http(c),
            Self::HttpKeyword(c) => {
                validate_http(&c.http)?;
                if c.keyword.trim().is_empty() {
                    return Err(ConfigValidationError::Invalid(
                        "keyword must not be empty".into(),
                    ));
                }
                Ok(())
            }
            Self::HttpJson(c) => {
                validate_http(&c.http)?;
                if c.assertions.is_empty() {
                    return Err(ConfigValidationError::Invalid(
                        "at least one JSON assertion is required".into(),
                    ));
                }
                if c.assertions.iter().any(|a| a.path.trim().is_empty()) {
                    return Err(ConfigValidationError::Invalid(
                        "every JSON assertion needs a path".into(),
                    ));
                }
                Ok(())
            }
            Self::HttpSynthetic(c) => {
                if c.steps.is_empty() {
                    return Err(ConfigValidationError::Invalid(
                        "synthetic monitor requires at least 1 step".into(),
                    ));
                }
                if c.steps.len() > 20 {
                    return Err(ConfigValidationError::Invalid(
                        "synthetic monitor supports at most 20 steps".into(),
                    ));
                }
                for (i, step) in c.steps.iter().enumerate() {
                    if step.url.trim().is_empty() {
                        return Err(ConfigValidationError::Invalid(format!(
                            "step {} url must not be empty",
                            i + 1
                        )));
                    }
                }
                Ok(())
            }
            Self::Tcp(c) => validate_host_port(&c.host, c.port),
            Self::Udp(c) => validate_host_port(&c.host, c.port),
            Self::Icmp(c) => {
                if c.host.trim().is_empty() {
                    return Err(ConfigValidationError::Invalid("host is required".into()));
                }
                if c.count == 0 || c.count > 10 {
                    return Err(ConfigValidationError::Invalid(
                        "icmp count must be between 1 and 10".into(),
                    ));
                }
                Ok(())
            }
            Self::Grpc(c) => {
                if !c.endpoint.starts_with("http://") && !c.endpoint.starts_with("https://") {
                    return Err(ConfigValidationError::Invalid(
                        "gRPC endpoint must start with http:// or https://".into(),
                    ));
                }
                Ok(())
            }
            Self::Dns(c) => {
                if c.hostname.trim().is_empty() {
                    return Err(ConfigValidationError::Invalid(
                        "hostname is required".into(),
                    ));
                }
                Ok(())
            }
            Self::Heartbeat(c) => {
                if c.expected_interval_secs < 10 {
                    return Err(ConfigValidationError::Invalid(
                        "expected_interval_secs must be >= 10".into(),
                    ));
                }
                Ok(())
            }
            Self::Tls(c) => {
                validate_host_port(&c.host, c.port)?;
                validate_expiry_days(c.warn_days, c.critical_days)
            }
            Self::Rdap(c) => {
                if !c.domain.contains('.') || c.domain.trim().len() < 4 {
                    return Err(ConfigValidationError::Invalid(
                        "valid domain name is required".into(),
                    ));
                }
                validate_expiry_days(c.warn_days, c.critical_days)
            }
            Self::MinecraftJava(c) => validate_host_port(&c.host, c.port),
            Self::MinecraftBedrock(c) => validate_host_port(&c.host, c.port),
            Self::SourceA2s(c) => validate_host_port(&c.host, c.port),
            Self::Fivem(c) => validate_host_port(&c.host, c.port),
            Self::ExternalStatus(c) => {
                if !c.url.starts_with("http://") && !c.url.starts_with("https://") {
                    return Err(ConfigValidationError::Invalid(
                        "external status feed url must start with http:// or https://".into(),
                    ));
                }
                let p = c.provider.trim().to_lowercase();
                if !["auto", "statuspage", "instatus", "uptime", "pulsegrid"].contains(&p.as_str()) {
                    return Err(ConfigValidationError::Invalid(
                        "provider must be one of: auto, statuspage, instatus, uptime".into(),
                    ));
                }
                Ok(())
            }
        }
    }
}

fn validate_http(c: &HttpConfig) -> Result<(), ConfigValidationError> {
    if !c.url.starts_with("http://") && !c.url.starts_with("https://") {
        return Err(ConfigValidationError::Invalid(
            "url must start with http:// or https://".into(),
        ));
    }
    if let Some(ms) = c.degraded_latency_ms
        && !(1..=120_000).contains(&ms)
    {
        return Err(ConfigValidationError::Invalid(
            "degraded_latency_ms must be between 1 and 120000".into(),
        ));
    }
    Ok(())
}

fn validate_host_port(host: &str, port: u16) -> Result<(), ConfigValidationError> {
    if host.trim().is_empty() {
        return Err(ConfigValidationError::Invalid("host is required".into()));
    }
    if port == 0 {
        return Err(ConfigValidationError::Invalid("port must be > 0".into()));
    }
    Ok(())
}

fn validate_expiry_days(warn_days: u32, critical_days: u32) -> Result<(), ConfigValidationError> {
    if critical_days > warn_days {
        return Err(ConfigValidationError::Invalid(
            "critical_days must not be greater than warn_days".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_monitor_configs() {
        let mc = MonitorConfig::MinecraftJava(MinecraftJavaConfig {
            host: "play.example.com".into(),
            port: 25565,
            expected_motd: None,
            min_players: None,
        });
        assert_eq!(mc.monitor_type(), MonitorType::MinecraftJava);
        assert!(mc.validate().is_ok());

        let bad_http = MonitorConfig::Http(HttpConfig {
            url: "ftp://bad.local".into(),
            method: "GET".into(),
            headers: BTreeMap::new(),
            body: None,
            expected_status_codes: vec![200],
            follow_redirects: true,
            verify_tls: true,
            degraded_latency_ms: None,
            check_tls_expiry_days: None,
        });
        assert!(bad_http.validate().is_err());

        let inverted_expiry = MonitorConfig::Tls(TlsConfig {
            host: "example.com".into(),
            port: 443,
            sni: None,
            warn_days: 3,
            critical_days: 14,
        });
        assert!(inverted_expiry.validate().is_err());

        let http = |degraded_latency_ms| {
            MonitorConfig::Http(HttpConfig {
                url: "https://example.com".into(),
                method: "GET".into(),
                headers: BTreeMap::new(),
                body: None,
                expected_status_codes: vec![200],
                follow_redirects: true,
                verify_tls: true,
                degraded_latency_ms,
                check_tls_expiry_days: None,
            })
        };
        assert!(http(None).validate().is_ok());
        assert!(http(Some(800)).validate().is_ok());
        assert!(http(Some(0)).validate().is_err());
        assert!(http(Some(120_001)).validate().is_err());
    }
}
