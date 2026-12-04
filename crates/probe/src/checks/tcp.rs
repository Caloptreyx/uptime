use crate::checks::SingleCheckOutcome;
use crate::checks::egress::Egress;
use pulsegrid_shared::{TcpConfig, TimingBreakdown};
use rustls::pki_types::ServerName;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

pub async fn check_tcp(cfg: &TcpConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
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
        let mut tls_stream =
            match tokio::time::timeout(timeout, connector.connect(server_name, stream)).await {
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
        tokio::time::timeout(timeout, stream.write_all(&unescape_payload(send)))
            .await
            .map_err(|_| "TCP write timed out".to_string())?
            .map_err(|e| format!("TCP write failed: {e}"))?;
    }
    if let Some(expect) = &cfg.expect
        && !expect.is_empty()
    {
        // Servers often answer in several segments (a greeting banner, then the reply to the
        // payload), so keep reading until the text shows up, the peer closes, or time runs out.
        let deadline = tokio::time::Instant::now() + timeout;
        let mut received: Vec<u8> = Vec::new();
        let mut chunk = [0u8; 2048];
        while received.len() < MAX_RESPONSE_BYTES {
            let n = match tokio::time::timeout_at(deadline, stream.read(&mut chunk)).await {
                Ok(Ok(n)) => n,
                Ok(Err(e)) => return Err(format!("TCP read failed: {e}")),
                Err(_) if received.is_empty() => {
                    return Err("TCP read timed out waiting for a response".to_string());
                }
                Err(_) => break,
            };
            if n == 0 {
                break;
            }
            received.extend_from_slice(&chunk[..n]);
            if String::from_utf8_lossy(&received).contains(expect.as_str()) {
                return Ok(());
            }
        }
        return Err(format!("TCP response did not contain expected '{expect}'"));
    }
    Ok(())
}

const MAX_RESPONSE_BYTES: usize = 16 * 1024;

/// Turns the `\r`, `\n`, `\t`, `\0` and `\\` escapes a user can type into a single-line field
/// into the bytes most text protocols need (`PING\r\n`). Other backslashes are sent as typed.
fn unescape_payload(raw: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            let replacement = match chars.peek() {
                Some('r') => Some(b'\r'),
                Some('n') => Some(b'\n'),
                Some('t') => Some(b'\t'),
                Some('0') => Some(0),
                Some('\\') => Some(b'\\'),
                _ => None,
            };
            if let Some(b) = replacement {
                chars.next();
                out.push(b);
                continue;
            }
        }
        let mut buf = [0u8; 4];
        out.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::unescape_payload;

    #[test]
    fn unescapes_common_control_sequences() {
        assert_eq!(unescape_payload("PING\\r\\n"), b"PING\r\n");
        assert_eq!(unescape_payload("a\\\\b\\x"), b"a\\b\\x");
        assert_eq!(unescape_payload("plain"), b"plain");
    }
}
