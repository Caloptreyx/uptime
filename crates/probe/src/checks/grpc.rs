use crate::checks::SingleCheckOutcome;
use pulsegrid_shared::{GrpcConfig, TimingBreakdown};
use std::time::{Duration, Instant};
use tonic::transport::{ClientTlsConfig, Endpoint};
use tonic_health::pb::HealthCheckRequest;
use tonic_health::pb::health_check_response::ServingStatus;
use tonic_health::pb::health_client::HealthClient;

pub async fn check_grpc(cfg: &GrpcConfig, timeout: Duration) -> SingleCheckOutcome {
    let start = Instant::now();
    let mut endpoint = match Endpoint::from_shared(cfg.endpoint.clone()) {
        Ok(ep) => ep.connect_timeout(timeout).timeout(timeout),
        Err(e) => return SingleCheckOutcome::down(0.0, format!("invalid gRPC endpoint: {e}")),
    };

    if cfg.endpoint.starts_with("https://") {
        let tls = ClientTlsConfig::new().with_webpki_roots();
        endpoint = match endpoint.tls_config(tls) {
            Ok(ep) => ep,
            Err(e) => {
                return SingleCheckOutcome::down(
                    start.elapsed().as_secs_f32() * 1000.0,
                    format!("gRPC TLS config error: {e}"),
                );
            }
        };
    }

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
