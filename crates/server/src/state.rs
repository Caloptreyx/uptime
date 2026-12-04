use crate::config::AppConfig;
use crate::services::probe_hub::ProbeHub;
use pulsegrid_shared::DashboardEvent;
use reqwest::Client;
use sqlx::PgPool;
use tokio::sync::broadcast;

/// Shared handles every handler and background task works with.
#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub http: Client,
    pub config: AppConfig,
    pub hub: ProbeHub,
    pub events_tx: broadcast::Sender<DashboardEvent>,
}
