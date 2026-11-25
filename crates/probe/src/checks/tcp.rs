use crate::checks::SingleCheckOutcome;
use pulsegrid_shared::{TcpConfig, TimingBreakdown};
use rustls::pki_types::ServerName;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

pub async fn check_tcp(cfg: &TcpConfig, timeout: Duration) -> SingleCheckOutcome {
    let start = Instant::now();
    let target = format!("{}:{}", cfg.host, cfg.port);

    let stream = match tokio::time::timeout(timeout, TcpStream::connect(&target)).await {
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

    if cfg.use_tls {
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let tls_cfg = rustls::ClientConfig::builder()
            .with_root_certificates(root_store)
            .with_no_client_auth();
        let connector = TlsConnector::from(Arc::new(tls_cfg));
        let server_name = match ServerName::try_from(cfg.host.clone()) {
            Ok(s) => s,
            Err(e) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    format!("invalid TLS server name: {e}"),
                );
            }
        };

        let tls_start = Instant::now();
        let mut tls_stream = match tokio::time::timeout(timeout, connector.connect(server_name, stream)).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    format!("TLS handshake failed: {e}"),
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

        if let Err(err) = exchange_banner(&mut tls_stream, cfg, timeout).await {
            return SingleCheckOutcome::down(start.elapsed().as_secs_f32() * 1000.0, err);
        }

        let total_ms = start.elapsed().as_secs_f32() * 1000.0;
        return SingleCheckOutcome::up(
            total_ms,
            TimingBreakdown {
                tcp_ms: Some(tcp_ms),
                tls_ms: Some(tls_ms),
                total_ms: Some(total_ms),
                ..Default::default()
            },
            serde_json::json!({ "host": cfg.host, "port": cfg.port, "tls": true }),
        );
    }

    let mut stream = stream;
    if let Err(err) = exchange_banner(&mut stream, cfg, timeout).await {
        return SingleCheckOutcome::down(start.elapsed().as_secs_f32() * 1000.0, err);
    }

    let total_ms = start.elapsed().as_secs_f32() * 1000.0;
    SingleCheckOutcome::up(
        total_ms,
        TimingBreakdown {
            tcp_ms: Some(tcp_ms),
            total_ms: Some(total_ms),
            ..Default::default()
        },
        serde_json::json!({ "host": cfg.host, "port": cfg.port, "tls": false }),
    )
}

async fn exchange_banner<S: AsyncReadExt + AsyncWriteExt + Unpin>(
    stream: &mut S,
    cfg: &TcpConfig,
    timeout: Duration,
) -> Result<(), String> {
    if let Some(send) = &cfg.send
        && !send.is_empty()
    {
        tokio::time::timeout(timeout, stream.write_all(send.as_bytes()))
            .await
            .map_err(|_| "TCP write timed out".to_string())?
            .map_err(|e| format!("TCP write failed: {e}"))?;
    }
    if let Some(expect) = &cfg.expect
        && !expect.is_empty()
    {
        let mut buf = vec![0u8; 4096];
        let n = tokio::time::timeout(timeout, stream.read(&mut buf))
            .await
            .map_err(|_| "TCP read timed out waiting for banner".to_string())?
            .map_err(|e| format!("TCP read failed: {e}"))?;
        let text = String::from_utf8_lossy(&buf[..n]);
        if !text.contains(expect) {
            return Err(format!("TCP response did not contain expected '{expect}'"));
        }
    }
    Ok(())
}
