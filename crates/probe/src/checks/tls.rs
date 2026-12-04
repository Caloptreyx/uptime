use crate::checks::egress::Egress;
use crate::checks::{SingleCheckOutcome, days_until};
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckStatus, TimingBreakdown, TlsConfig};
use rustls::pki_types::ServerName;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use x509_parser::prelude::{FromDer, X509Certificate};

pub async fn check_tls(cfg: &TlsConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
    let start = Instant::now();
    let addrs = match egress.resolve(&cfg.host, cfg.port, timeout).await {
        Ok(a) => a,
        Err(e) => return SingleCheckOutcome::down(start.elapsed().as_secs_f32() * 1000.0, e),
    };

    let stream = match tokio::time::timeout(timeout, TcpStream::connect(&addrs[..])).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("TCP connect failed: {e}"),
            );
        }
        Err(_) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                "TCP connect timed out",
            );
        }
    };
    let tcp_ms = start.elapsed().as_secs_f32() * 1000.0;

    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let tls_cfg = rustls::ClientConfig::builder()
        .with_root_certificates(root_store)
        .with_no_client_auth();
    let connector = TlsConnector::from(Arc::new(tls_cfg));
    let sni_host = cfg.sni.clone().unwrap_or_else(|| cfg.host.clone());
    let server_name = match ServerName::try_from(sni_host.clone()) {
        Ok(s) => s,
        Err(e) => return SingleCheckOutcome::down(0.0, format!("invalid SNI host: {e}")),
    };

    let tls_start = Instant::now();
    let tls_stream =
        match tokio::time::timeout(timeout, connector.connect(server_name, stream)).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    format!("TLS handshake/verification failed: {e}"),
                );
            }
            Err(_) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    "TLS handshake timed out",
                );
            }
        };
    let tls_ms = tls_start.elapsed().as_secs_f32() * 1000.0;
    let total_ms = start.elapsed().as_secs_f32() * 1000.0;

    let (_, conn) = tls_stream.get_ref();
    let Some(certs) = conn.peer_certificates() else {
        return SingleCheckOutcome::down(total_ms, "peer presented no TLS certificate");
    };
    let Some(leaf_der) = certs.first() else {
        return SingleCheckOutcome::down(total_ms, "empty peer certificate chain");
    };

    let (_, cert) = match X509Certificate::from_der(leaf_der.as_ref()) {
        Ok(parsed) => parsed,
        Err(e) => {
            return SingleCheckOutcome::down(total_ms, format!("failed to parse X.509 cert: {e}"));
        }
    };

    let not_after_ts = cert.validity().not_after.timestamp();
    let not_before_ts = cert.validity().not_before.timestamp();
    let not_after = DateTime::<Utc>::from_timestamp(not_after_ts, 0);
    let not_before = DateTime::<Utc>::from_timestamp(not_before_ts, 0);
    let now_ts = Utc::now().timestamp();
    let days_remaining = days_until(not_after_ts, now_ts);

    let subject = cert.subject().to_string();
    let issuer = cert.issuer().to_string();

    let meta = serde_json::json!({
        "sni": sni_host,
        "subject": subject,
        "issuer": issuer,
        "not_before": not_before,
        "not_after": not_after,
        "days_remaining": days_remaining,
        "chain_length": certs.len(),
    });

    let (status, error) = if days_remaining <= 0 {
        (
            CheckStatus::Down,
            Some("TLS certificate is expired".to_string()),
        )
    } else if days_remaining <= cfg.critical_days as i64 {
        (
            CheckStatus::Down,
            Some(format!(
                "TLS certificate expires in {days_remaining}d (critical threshold {}d)",
                cfg.critical_days
            )),
        )
    } else if days_remaining <= cfg.warn_days as i64 {
        (
            CheckStatus::Degraded,
            Some(format!(
                "TLS certificate expires in {days_remaining}d (warn threshold {}d)",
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
            tcp_ms: Some(tcp_ms),
            tls_ms: Some(tls_ms),
            total_ms: Some(total_ms),
            ..Default::default()
        },
        status_code: None,
        error,
        metadata: meta,
    }
}
