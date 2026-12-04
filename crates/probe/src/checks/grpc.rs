use crate::checks::SingleCheckOutcome;
use crate::checks::egress::Egress;
use pulsegrid_shared::{GrpcConfig, TimingBreakdown};
use std::time::{Duration, Instant};
use tonic::transport::{ClientTlsConfig, Endpoint};
use tonic_health::pb::HealthCheckRequest;
use tonic_health::pb::health_check_response::ServingStatus;
use tonic_health::pb::health_client::HealthClient;

pub async fn check_grpc(cfg: &GrpcConfig, timeout: Duration, egress: Egress) -> SingleCheckOutcome {
    let start = Instant::now();
    let endpoint = match build_endpoint(cfg, timeout, egress).await {
        Ok(ep) => ep,
        Err(e) => return SingleCheckOutcome::down(start.elapsed().as_secs_f32() * 1000.0, e),
    };

    let channel = match endpoint.connect().await {
        Ok(ch) => ch,
        Err(e) => {
            return SingleCheckOutcome::down(
                start.elapsed().as_secs_f32() * 1000.0,
                format!("gRPC connect failed: {}", crate::checks::error_chain(&e)),
            );
        }
    };

    let mut client = HealthClient::new(channel);
    let req = HealthCheckRequest {
        service: cfg.service.clone(),
    };

    match client.check(req).await {
        Ok(resp) => {
            let total_ms = start.elapsed().as_secs_f32() * 1000.0;
            let status_i32 = resp.into_inner().status;
            let serving = ServingStatus::try_from(status_i32).unwrap_or(ServingStatus::Unknown);
            if serving == ServingStatus::Serving {
                SingleCheckOutcome::up(
                    total_ms,
                    TimingBreakdown {
                        total_ms: Some(total_ms),
                        ..Default::default()
                    },
                    serde_json::json!({
                        "service": cfg.service,
                        "serving_status": "SERVING",
                    }),
                )
            } else {
                SingleCheckOutcome::down(
                    total_ms,
                    format!("gRPC health status is {serving:?} (expected SERVING)"),
                )
            }
        }
        Err(e) => SingleCheckOutcome::down(
            start.elapsed().as_secs_f32() * 1000.0,
            format!("gRPC health check failed ({}): {}", e.code(), e.message()),
        ),
    }
}

/// Builds the channel endpoint. Restricted probes resolve the host first and connect to the
/// checked address, keeping the original authority and TLS name.
async fn build_endpoint(
    cfg: &GrpcConfig,
    timeout: Duration,
    egress: Egress,
) -> Result<Endpoint, String> {
    let https = cfg.endpoint.starts_with("https://");
    let mut endpoint = Endpoint::from_shared(cfg.endpoint.clone())
        .map_err(|e| format!("invalid gRPC endpoint: {e}"))?;
    let mut tls = ClientTlsConfig::new().with_webpki_roots();

    if egress.is_restricted() {
        let uri = endpoint.uri().clone();
        let host = uri
            .host()
            .ok_or_else(|| "gRPC endpoint has no host".to_string())?
            .trim_start_matches('[')
            .trim_end_matches(']');
        let port = uri.port_u16().unwrap_or(if https { 443 } else { 80 });
        let addr = egress.resolve_one(host, port, timeout).await?;
        let scheme = if https { "https" } else { "http" };
        tls = tls.domain_name(host);
        endpoint = Endpoint::from_shared(format!("{scheme}://{addr}"))
            .map_err(|e| format!("invalid gRPC endpoint: {e}"))?
            .origin(uri);
    }

    endpoint = endpoint.connect_timeout(timeout).timeout(timeout);
    if https {
        endpoint = endpoint
            .tls_config(tls)
            .map_err(|e| format!("gRPC TLS config error: {e}"))?;
    }
    Ok(endpoint)
}
