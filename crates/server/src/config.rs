use std::env;

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub database_url: String,
    pub auth_service_url: String,
    pub server_bind: String,
    pub public_url: String,
    pub web_dist_dir: Option<String>,
    pub cors_origins: Vec<String>,
    pub bootstrap_worker_name: Option<String>,
    pub bootstrap_worker_region: Option<String>,
    pub bootstrap_worker_token: Option<String>,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let database_url = env::var("DATABASE_URL")
            .unwrap_or_else(|_| "postgres://pulsegrid:pulsegrid_dev@127.0.0.1:5439/pulsegrid".into());
        let auth_service_url =
            env::var("AUTH_SERVICE_URL").unwrap_or_else(|_| "http://127.0.0.1:4101".into());
        let server_bind = env::var("SERVER_BIND").unwrap_or_else(|_| "0.0.0.0:4100".into());
        let public_url = env::var("PUBLIC_URL").unwrap_or_else(|_| "http://localhost:4100".into());
        let web_dist_dir = env::var("WEB_DIST_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let cors_origins = env::var("CORS_ORIGINS")
            .unwrap_or_else(|_| "http://localhost:5173,http://localhost:4100".into())
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let bootstrap_worker_token = env::var("BOOTSTRAP_WORKER_TOKEN")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let bootstrap_worker_name = env::var("BOOTSTRAP_WORKER_NAME")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| bootstrap_worker_token.as_ref().map(|_| "local-probe".into()));
        let bootstrap_worker_region = env::var("BOOTSTRAP_WORKER_REGION")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| bootstrap_worker_token.as_ref().map(|_| "local".into()));

        Self {
            database_url,
            auth_service_url: auth_service_url.trim_end_matches('/').to_string(),
            server_bind,
            public_url: public_url.trim_end_matches('/').to_string(),
            web_dist_dir,
            cors_origins,
            bootstrap_worker_name,
            bootstrap_worker_region,
            bootstrap_worker_token,
        }
    }
}
