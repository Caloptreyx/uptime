pub mod admin;
pub mod channels;
pub mod import_export;
pub mod incidents;
pub mod metrics;
pub mod monitors;
pub mod status_pages;
pub mod workers;

use crate::AppState;
use crate::auth::{AuthContext, OrgRole, proxy_better_auth};
use crate::hub::ws_probe_handler;
use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::{any, delete, get, patch, post, put};
use axum::{Json, Router};
use futures_util::Stream;
use pulsegrid_shared::DashboardEvent;
use std::convert::Infallible;
use std::time::Duration;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "service": "pulsegrid-server" }))
}

async fn get_me(auth: AuthContext) -> Json<serde_json::Value> {
    let active_org_id = auth.session.active_organization_id.clone();
    let active_org_role = active_org_id
        .as_deref()
        .and_then(|oid| auth.org_role(oid))
        .map(|r| match r {
            OrgRole::Owner => "owner",
            OrgRole::Admin => "admin",
            OrgRole::Member => "member",
        });

    Json(serde_json::json!({
        "user": auth.user,
        "is_server_admin": auth.is_server_admin(),
        "active_organization_id": active_org_id,
        "active_organization_role": active_org_role,
        "memberships": auth.memberships,
    }))
}

async fn sse_events(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let active_org = auth.active_org_id().ok();
    let is_admin = auth.is_server_admin();
    let rx = state.events_tx.subscribe();

    let stream = BroadcastStream::new(rx).filter_map(move |msg| {
        let ev = match msg {
            Ok(e) => e,
            Err(_) => return None,
        };

        let visible = match &ev {
            DashboardEvent::CheckRecorded { org_id, .. }
            | DashboardEvent::MonitorStatusChanged { org_id, .. }
            | DashboardEvent::IncidentUpdated { org_id, .. } => {
                active_org.as_deref() == Some(org_id.as_str())
            }
            DashboardEvent::WorkerPresenceChanged { org_id, .. } => {
                org_id.is_none() || is_admin || active_org.as_deref() == org_id.as_deref()
            }
        };

        if !visible {
            return None;
        }
        serde_json::to_string(&ev)
            .ok()
            .map(|data| Ok(Event::default().data(data)))
    });

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        // Health, Prometheus metrics & WebSocket probe control plane
        .route("/health", get(health))
        .route("/metrics", get(metrics::get_prometheus_metrics))
        .route("/ws/probe", get(ws_probe_handler))
        // Better Auth reverse proxy (same-origin cookies + admin + organization + 2FA + OIDC)
        .route("/api/auth/{*path}", any(proxy_better_auth))
        // Session & real-time dashboard stream
        .route("/api/v1/me", get(get_me))
        .route("/api/v1/events", get(sse_events))
        // Overview, Monitors & JSON Importer
        .route("/api/v1/overview", get(monitors::get_overview))
        .route(
            "/api/v1/monitors",
            get(monitors::list_monitors).post(monitors::create_monitor),
        )
        .route(
            "/api/v1/monitors/import",
            post(import_export::import_monitors),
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
        // Declarative Config Export/Apply (CLI & Terraform/GitOps) + API Tokens
        .route("/api/v1/config/export", get(import_export::export_config))
        .route("/api/v1/config/apply", post(import_export::apply_config))
        .route(
            "/api/v1/tokens",
            get(import_export::list_api_tokens).post(import_export::create_api_token),
        )
        .route(
            "/api/v1/tokens/{id}",
            delete(import_export::delete_api_token),
        )
        // Public Heartbeat / Cron Push ingest
        .route(
            "/api/v1/heartbeat/{token}",
            get(monitors::ingest_heartbeat).post(monitors::ingest_heartbeat),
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
        .route("/api/v1/incidents/{id}", get(incidents::get_incident))
        .route(
            "/api/v1/incidents/{id}/updates",
            post(incidents::add_incident_update),
        )
        // Notification Channels
        .route(
            "/api/v1/channels",
            get(channels::list_channels).post(channels::create_channel),
        )
        .route("/api/v1/channels/{id}", delete(channels::delete_channel))
        .route("/api/v1/channels/{id}/test", post(channels::test_channel))
        // Scheduled Maintenance Windows
        .route(
            "/api/v1/maintenance",
            get(status_pages::list_maintenance).post(status_pages::create_org_maintenance),
        )
        .route(
            "/api/v1/maintenance/{id}",
            delete(status_pages::delete_maintenance),
        )
        // Status Pages (Authenticated management)
        .route(
            "/api/v1/status-pages",
            get(status_pages::list_status_pages).post(status_pages::create_status_page),
        )
        .route(
            "/api/v1/status-pages/{id}",
            patch(status_pages::update_status_page).delete(status_pages::delete_status_page),
        )
        .route(
            "/api/v1/status-pages/{id}/monitors",
            put(status_pages::update_status_page_monitors),
        )
        .route(
            "/api/v1/status-pages/{id}/maintenance",
            post(status_pages::create_maintenance),
        )
        .route(
            "/api/v1/status-pages/{id}/subscribers",
            get(status_pages::list_subscribers),
        )
        .route(
            "/api/v1/status-pages/{id}/subscribers/{sub_id}",
            delete(status_pages::delete_subscriber),
        )
        // Public Status Page APIs, Custom Domain Host Resolver, Badges, RSS & Unsubscribe
        .route(
            "/api/v1/public/status-by-host",
            get(status_pages::get_public_status_by_host),
        )
        .route(
            "/api/v1/public/status/{slug}",
            get(status_pages::get_public_status),
        )
        .route(
            "/api/v1/public/status/{slug}/subscribe",
            post(status_pages::subscribe_status_page),
        )
        .route(
            "/status/{slug}/unsubscribe/{token}",
            get(status_pages::unsubscribe_status_page),
        )
        .route(
            "/status/{slug}/summary.json",
            get(status_pages::get_public_status),
        )
        .route(
            "/status/{slug}/badge.svg",
            get(status_pages::get_status_badge_svg),
        )
        .route(
            "/status/{slug}/rss.xml",
            get(status_pages::get_status_rss),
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
