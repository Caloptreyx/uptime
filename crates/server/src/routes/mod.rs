//! HTTP routes. Handlers stay thin: they authenticate, validate and call into `services`.

pub mod admin;
pub mod alertmanager;
pub mod channels;
pub mod config_sync;
pub mod groups;
pub mod health;
pub mod heartbeat;
pub mod incidents;
pub mod metrics;
pub mod monitor_history;
pub mod monitors;
pub mod probe_ws;
pub mod session;
pub mod status_pages;
pub mod tokens;
pub mod workers;

use crate::auth::proxy::proxy_better_auth;
use crate::state::AppState;
use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, COOKIE};
use axum::http::{HeaderName, HeaderValue, Method};
use axum::routing::{any, delete, get, patch, post, put};
use tower_http::compression::CompressionLayer;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;
use tracing::info;

/// The whole HTTP application: API routes, CORS, compression, tracing and, when
/// `WEB_DIST_DIR` is set, the dashboard SPA.
pub fn app(state: AppState) -> Router {
    let config = state.config.clone();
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

    let mut router = api_router(state.clone());
    if config.web_dist_dir.is_some() {
        // `/` and `/status/{slug}` get the status page's title, description and og tags
        // injected into index.html, since crawlers and link unfurlers do not run JavaScript.
        router = router.merge(status_pages::html::spa_html_routes(state));
    }
    let mut app = router
        .layer(cors)
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http());

    if let Some(dist_dir) = &config.web_dist_dir {
        let index_path = format!("{dist_dir}/index.html");
        info!(dir = %dist_dir, "serving static frontend SPA");
        app = app.fallback_service(ServeDir::new(dist_dir).fallback(ServeFile::new(index_path)));
    }

    app
}

fn api_router(state: AppState) -> Router {
    Router::new()
        // Health, Prometheus metrics & WebSocket probe control plane
        .route("/health", get(health::health))
        .route("/metrics", get(metrics::get_prometheus_metrics))
        .route("/ws/probe", get(probe_ws::ws_probe_handler))
        // Custom-domain machine-readable summary feed
        .route(
            "/summary.json",
            get(status_pages::public::get_public_status_summary_by_host),
        )
        // Better Auth reverse proxy (same-origin cookies + admin + organization + 2FA + OIDC)
        .route("/api/auth/{*path}", any(proxy_better_auth))
        // Session & real-time dashboard stream
        .route("/api/v1/me", get(session::get_me))
        .route("/api/v1/events", get(session::sse_events))
        // Overview, Monitors, Groups, Colored Tags & JSON Importer
        .route("/api/v1/overview", get(monitors::get_overview))
        .route(
            "/api/v1/monitors",
            get(monitors::list_monitors).post(monitors::create_monitor),
        )
        .route(
            "/api/v1/monitors/import",
            post(config_sync::import_monitors),
        )
        .route(
            "/api/v1/monitors/history",
            get(monitor_history::get_monitor_history),
        )
        .route(
            "/api/v1/monitors/{id}",
            get(monitors::get_monitor_detail)
                .patch(monitors::update_monitor)
                .delete(monitors::delete_monitor),
        )
        .route(
            "/api/v1/monitors/{id}/trigger",
            post(monitors::trigger_monitor_now),
        )
        .route(
            "/api/v1/groups",
            get(groups::list_groups).post(groups::create_group),
        )
        .route(
            "/api/v1/groups/{id}",
            patch(groups::update_group).delete(groups::delete_group),
        )
        .route(
            "/api/v1/tags",
            get(groups::list_tags).post(groups::create_tag),
        )
        .route("/api/v1/tags/{id}", delete(groups::delete_tag))
        // Declarative Config Export/Apply (CLI & Terraform/GitOps) + API Tokens
        .route("/api/v1/config/export", get(config_sync::export_config))
        .route("/api/v1/config/apply", post(config_sync::apply_config))
        .route(
            "/api/v1/tokens",
            get(tokens::list_api_tokens).post(tokens::create_api_token),
        )
        .route("/api/v1/tokens/{id}", delete(tokens::delete_api_token))
        // Public Heartbeat / Cron Push ingest
        .route(
            "/api/v1/heartbeat/{token}",
            get(heartbeat::ingest_heartbeat)
                .post(heartbeat::ingest_heartbeat)
                .layer(DefaultBodyLimit::max(heartbeat::MAX_BODY_BYTES)),
        )
        // Distributed Probe Workers
        .route(
            "/api/v1/workers",
            get(workers::list_workers).post(workers::create_worker),
        )
        .route("/api/v1/workers/{id}", delete(workers::delete_worker))
        // Incidents
        .route(
            "/api/v1/incidents",
            get(incidents::list_incidents).post(incidents::create_incident),
        )
        .route(
            "/api/v1/incidents/{id}",
            get(incidents::get_incident).patch(incidents::update_incident),
        )
        .route(
            "/api/v1/incidents/{id}/updates",
            post(incidents::add_incident_update),
        )
        // Notification Channels & Inbound AlertManager Integrations
        .route(
            "/api/v1/channels",
            get(channels::list_channels).post(channels::create_channel),
        )
        .route(
            "/api/v1/channels/{id}",
            patch(channels::update_channel).delete(channels::delete_channel),
        )
        .route("/api/v1/channels/{id}/test", post(channels::test_channel))
        .route(
            "/api/v1/channels/{id}/monitors",
            get(channels::list_channel_monitors),
        )
        .route(
            "/api/v1/integrations/alertmanager",
            get(alertmanager::list_alertmanager_integrations)
                .post(alertmanager::create_alertmanager_integration),
        )
        .route(
            "/api/v1/integrations/alertmanager/{id}",
            delete(alertmanager::delete_alertmanager_integration),
        )
        .route(
            "/api/v1/integrations/alertmanager/webhook",
            post(alertmanager::ingest_alertmanager_webhook)
                .layer(DefaultBodyLimit::max(alertmanager::MAX_BODY_BYTES)),
        )
        // Scheduled Maintenance Windows
        .route(
            "/api/v1/maintenance",
            get(status_pages::maintenance::list_maintenance)
                .post(status_pages::maintenance::create_org_maintenance),
        )
        .route(
            "/api/v1/maintenance/{id}",
            patch(status_pages::maintenance::update_maintenance)
                .delete(status_pages::maintenance::delete_maintenance),
        )
        // Status Pages (Authenticated management)
        .route(
            "/api/v1/status-pages",
            get(status_pages::manage::list_status_pages)
                .post(status_pages::manage::create_status_page),
        )
        .route(
            "/api/v1/status-pages/{id}",
            patch(status_pages::manage::update_status_page)
                .delete(status_pages::manage::delete_status_page),
        )
        .route(
            "/api/v1/status-pages/preview/{slug}",
            get(status_pages::public::preview_status_page),
        )
        .route(
            "/api/v1/status-pages/{id}/monitors",
            put(status_pages::manage::update_status_page_monitors),
        )
        .route(
            "/api/v1/status-pages/{id}/verify-domain",
            post(status_pages::manage::verify_custom_domain),
        )
        .route(
            "/api/v1/status-pages/{id}/structure",
            get(status_pages::manage::get_status_page_structure)
                .put(status_pages::manage::update_status_page_structure),
        )
        .route(
            "/api/v1/status-pages/{id}/maintenance",
            post(status_pages::maintenance::create_maintenance),
        )
        .route(
            "/api/v1/status-pages/{id}/subscribers",
            get(status_pages::manage::list_subscribers),
        )
        .route(
            "/api/v1/status-pages/{id}/subscribers/{sub_id}",
            delete(status_pages::manage::delete_subscriber),
        )
        // Public Status Page APIs, Unlock Gate, Custom Domain Host Resolver, Badges, RSS & Unsubscribe
        .route(
            "/api/v1/public/status-by-host",
            get(status_pages::public::get_public_status_by_host),
        )
        .route(
            "/api/v1/public/status/{slug}",
            get(status_pages::public::get_public_status),
        )
        .route(
            "/api/v1/public/status/{slug}/unlock",
            post(status_pages::public::unlock_status_page),
        )
        .route(
            "/api/v1/public/status/{slug}/subscribe",
            post(status_pages::subscribers::subscribe_status_page),
        )
        .route(
            "/status/{slug}/confirm/{token}",
            get(status_pages::subscribers::confirm_subscription)
                .post(status_pages::subscribers::confirm_subscription_confirmed),
        )
        .route(
            "/status/{slug}/unsubscribe/{token}",
            get(status_pages::subscribers::unsubscribe_status_page)
                .post(status_pages::subscribers::unsubscribe_status_page_confirmed),
        )
        .route(
            "/status/{slug}/summary.json",
            get(status_pages::public::get_public_status_summary),
        )
        .route(
            "/status/{slug}/badge.svg",
            get(status_pages::feeds::get_status_badge_svg),
        )
        .route(
            "/status/{slug}/rss.xml",
            get(status_pages::feeds::get_status_rss),
        )
        // Server Admin Console
        .route("/api/v1/admin/stats", get(admin::admin_stats))
        .route("/api/v1/admin/users", get(admin::admin_list_users))
        .route(
            "/api/v1/admin/users/{id}/role",
            patch(admin::admin_set_user_role),
        )
        .route(
            "/api/v1/admin/users/{id}/ban",
            patch(admin::admin_set_user_banned),
        )
        .route(
            "/api/v1/admin/organizations",
            get(admin::admin_list_organizations),
        )
        .with_state(state)
}
