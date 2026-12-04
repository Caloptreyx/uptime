mod auth;
mod client_ip;
mod config;
mod crypto;
mod error;
mod repositories;
mod routes;
mod services;
mod state;
mod workers;

use config::AppConfig;
use crypto::sha256_hex;
use pulsegrid_shared::DashboardEvent;
use reqwest::Client;
use services::outbound::Outbound;
use services::probe_hub::ProbeHub;
use sqlx::postgres::PgPoolOptions;
use state::AppState;
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::info;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "pulsegrid_server=info,tower_http=info".into()),
        )
        .init();

    let config = AppConfig::from_env();
    info!(bind = %config.server_bind, auth_url = %config.auth_service_url, "starting Uptime server");

    let pool = PgPoolOptions::new()
        .max_connections(25)
        .acquire_timeout(Duration::from_secs(10))
        .connect(&config.database_url)
        .await?;

    info!("running TimescaleDB / PostgreSQL migrations...");
    sqlx::migrate!("./migrations").run(&pool).await?;
    // Optional dev/single-node bootstrap global probe worker
    if let (Some(name), Some(region), Some(token)) = (
        &config.bootstrap_worker_name,
        &config.bootstrap_worker_region,
        &config.bootstrap_worker_token,
    ) {
        let token_hash = sha256_hex(token);
        let token_prefix: String = token.chars().take(12).collect();
        let _ = sqlx::query(
            r#"
            INSERT INTO workers (org_id, name, region, token_hash, token_prefix)
            VALUES (NULL, $1, $2, $3, $4)
            ON CONFLICT (token_hash) DO NOTHING
            "#,
        )
        .bind(name)
        .bind(region.to_lowercase())
        .bind(token_hash)
        .bind(token_prefix)
        .execute(&pool)
        .await;
        info!(%name, %region, "ensured bootstrap global probe worker");
    }

    let http = Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?;
    let (events_tx, _) = broadcast::channel::<DashboardEvent>(2048);

    let state = AppState {
        pool,
        http,
        outbound: Outbound::new()?,
        config: config.clone(),
        hub: ProbeHub::new(),
        events_tx,
    };
    workers::spawn_all(&state);

    let app = routes::app(state);
    let listener = tokio::net::TcpListener::bind(&config.server_bind).await?;
    info!(addr = %config.server_bind, "Uptime server ready");
    // Connection info gives handlers the TCP peer, the fallback client address (client_ip.rs).
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}
