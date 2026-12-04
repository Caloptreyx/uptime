use crate::checks::SingleCheckOutcome;
use crate::checks::egress::Egress;
use hickory_resolver::TokioResolver;
use hickory_resolver::config::{NameServerConfig, ResolverConfig};
use hickory_resolver::name_server::TokioConnectionProvider;
use hickory_resolver::proto::rr::RecordType;
use hickory_resolver::proto::xfer::Protocol;
use pulsegrid_shared::{DnsConfig, TimingBreakdown};
use std::net::SocketAddr;
use std::str::FromStr;
use std::time::{Duration, Instant};

pub async fn check_dns(cfg: &DnsConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
    let start = Instant::now();
    let record_type = match RecordType::from_str(&cfg.record_type.to_uppercase()) {
        Ok(rt) => rt,
        Err(_) => {
            return SingleCheckOutcome::down(
                0.0,
                format!("unsupported DNS record type '{}'", cfg.record_type),
            );
        }
    };

    let resolver = if let Some(ns) = &cfg.nameserver
        && !ns.trim().is_empty()
    {
        // Accept `1.1.1.1`, `1.1.1.1:5353`, `2606:4700::1111` and `[2606:4700::1111]:53`.
        let ns = ns.trim();
        let parsed = match ns.parse::<std::net::IpAddr>() {
            Ok(ip) => Ok(SocketAddr::new(ip, 53)),
            Err(_) => ns.parse::<SocketAddr>(),
        };
        let addr: SocketAddr = match parsed {
            Ok(a) => a,
            Err(_) => {
                return SingleCheckOutcome::down(
                    0.0,
                    format!("invalid nameserver '{ns}': use an IP address, optionally with :port"),
                );
            }
        };
        if let Err(e) = egress.check_ip(addr.ip()) {
            return SingleCheckOutcome::down(0.0, e);
        }
        let mut rcfg = ResolverConfig::new();
        rcfg.add_name_server(NameServerConfig::new(addr, Protocol::Udp));
        TokioResolver::builder_with_config(rcfg, TokioConnectionProvider::default()).build()
    } else {
        match TokioResolver::builder_tokio() {
            Ok(b) => b.build(),
            Err(e) => {
                return SingleCheckOutcome::down(0.0, format!("DNS resolver init error: {e}"));
            }
        }
    };

    let lookup =
        match tokio::time::timeout(timeout, resolver.lookup(cfg.hostname.as_str(), record_type))
            .await
        {
            Ok(Ok(l)) => l,
            Ok(Err(e)) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    format!("DNS lookup failed: {e}"),
                );
            }
            Err(_) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    "DNS lookup timed out",
                );
            }
        };

    let dns_ms = start.elapsed().as_secs_f32() * 1000.0;
    let records: Vec<String> = lookup.iter().map(|r| r.to_string()).collect();

    if records.is_empty() {
        return SingleCheckOutcome::down(
            dns_ms,
            format!("no {} records found for {}", cfg.record_type, cfg.hostname),
        );
    }

    if let Some(expected) = &cfg.expected_value
        && !expected.is_empty()
        && !records.iter().any(|r| r.contains(expected))
    {
        return SingleCheckOutcome::down(
            dns_ms,
            format!(
                "expected DNS value '{expected}' not found in [{}]",
                records.join(", ")
            ),
        );
    }

    SingleCheckOutcome::up(
        dns_ms,
        TimingBreakdown {
            dns_ms: Some(dns_ms),
            total_ms: Some(dns_ms),
            ..Default::default()
        },
        serde_json::json!({
            "hostname": cfg.hostname,
            "record_type": cfg.record_type,
            "records": records,
        }),
    )
}
