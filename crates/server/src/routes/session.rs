//! The signed-in user (`/api/v1/me`) and the dashboard's live event stream (`/api/v1/events`).

use crate::auth::{AuthContext, OrgRole};
use crate::state::AppState;
use axum::Json;
use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::Stream;
use pulsegrid_shared::DashboardEvent;
use std::convert::Infallible;
use std::time::Duration;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;

pub async fn get_me(auth: AuthContext) -> Json<serde_json::Value> {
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

pub async fn sse_events(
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
