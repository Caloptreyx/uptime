mod api;
mod auth;
mod client_ip;
mod config;
mod engine;
mod error;
mod hub;
mod notify;

use axum::http::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, COOKIE};
use axum::http::{HeaderName, HeaderValue, Method};
use config::AppConfig;
use hub::{ProbeHub, hash_worker_token};
use pulsegrid_shared::DashboardEvent;
use reqwest::Client;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use std::time::Duration;
use tokio::sync::broadcast;
use tower_http::compression::CompressionLayer;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;
use tracing::info;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub http: Client,
    pub config: AppConfig,
    pub hub: ProbeHub,
    pub events_tx: broadcast::Sender<DashboardEvent>,
}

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
        let token_hash = hash_worker_token(token);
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

    // Spawn background Heartbeat / Cron dead-man's switch & Maintenance window evaluators
    engine::spawn_heartbeat_watcher(
        pool.clone(),
        http.clone(),
        config.clone(),
        events_tx.clone(),
    );
    engine::spawn_maintenance_watcher(
        pool.clone(),
        http.clone(),
        config.clone(),
        events_tx.clone(),
    );

    let state = AppState {
        pool,
        http,
        config: config.clone(),
        hub: ProbeHub::new(),
        events_tx,
    };

    let allowed_origins: Vec<HeaderValue> = config
        .cors_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            AUTHORIZATION,
            CONTENT_TYPE,
            ACCEPT,
            COOKIE,
            HeaderName::from_static("x-organization-id"),
        ]);

    let mut router = api::build_router(state.clone());
    if config.web_dist_dir.is_some() {
        // `/` and `/status/{slug}` get the status page's title, description and og tags
        // injected into index.html, since crawlers and link unfurlers do not run JavaScript.
        router = router.merge(api::status_pages::spa_html_routes(state));
    }
    let mut app = router
        .layer(cors)
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http());

    if let Some(dist_dir) = &config.web_dist_dir {
        let index_path = format!("{dist_dir}/index.html");
        info!(dir = %dist_dir, "serving static frontend SPA");
        app = app.fallback_service(
            ServeDir::new(dist_dir).fallback(ServeFile::new(index_path)),
        );
    }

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
