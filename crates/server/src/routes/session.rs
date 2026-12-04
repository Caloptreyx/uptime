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
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;
use tokio::time::{Instant, Interval, MissedTickBehavior};

/// How often an open event stream re-checks that its session or API token still grants access.
const ACCESS_RECHECK: Duration = Duration::from_secs(60);

/// Sent when this stream fell behind and events were dropped: the dashboard should reload
/// instead of trusting its incremental state. An unnamed SSE message, so `onmessage` sees it.
const RESYNC_DATA: &str = r#"{"event":"resync"}"#;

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

/// What one open `/api/v1/events` connection carries between items.
struct EventStream {
    state: AppState,
    auth: AuthContext,
    active_org: Option<String>,
    rx: broadcast::Receiver<DashboardEvent>,
    recheck: Interval,
}

enum Step {
    Received(Result<DashboardEvent, RecvError>),
    Recheck,
}

impl EventStream {
    /// The next SSE message, or `None` to end the stream (access revoked or the server is
    /// shutting down). The browser's EventSource reconnects on its own and re-authenticates.
    async fn next_event(&mut self) -> Option<Event> {
        loop {
            let step = tokio::select! {
                msg = self.rx.recv() => Step::Received(msg),
                _ = self.recheck.tick() => Step::Recheck,
            };
            match step {
                Step::Received(Ok(ev)) => {
                    if !event_visible(&ev, self.active_org.as_deref(), self.auth.is_server_admin())
                    {
                        continue;
                    }
                    if let Ok(data) = serde_json::to_string(&ev) {
                        return Some(Event::default().data(data));
                    }
                }
                Step::Received(Err(RecvError::Lagged(skipped))) => {
                    tracing::debug!(
                        skipped,
                        "dashboard event stream lagged; asking the client to resync"
                    );
                    return Some(Event::default().data(RESYNC_DATA));
                }
                Step::Received(Err(RecvError::Closed)) => return None,
                Step::Recheck => {
                    match self
                        .auth
                        .still_authorized(&self.state.pool, self.active_org.as_deref())
                        .await
                    {
                        Ok(true) => {}
                        Ok(false) => {
                            tracing::info!(user_id = %self.auth.user.id, "closing event stream: access revoked");
                            return None;
                        }
                        Err(e) => {
                            tracing::warn!(error = %e, "closing event stream: access re-check failed");
                            return None;
                        }
                    }
                }
            }
        }
    }
}

/// Which events a subscriber may see: its active organization's, plus worker presence for
/// shared workers (and every worker for server admins).
fn event_visible(ev: &DashboardEvent, active_org: Option<&str>, is_server_admin: bool) -> bool {
    match ev {
        DashboardEvent::CheckRecorded { org_id, .. }
        | DashboardEvent::MonitorStatusChanged { org_id, .. }
        | DashboardEvent::IncidentUpdated { org_id, .. } => active_org == Some(org_id.as_str()),
        DashboardEvent::WorkerPresenceChanged { org_id, .. } => {
            org_id.is_none() || is_server_admin || active_org == org_id.as_deref()
        }
    }
}

pub async fn sse_events(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let active_org = auth.active_org_id().ok();
    let rx = state.events_tx.subscribe();
    let mut recheck = tokio::time::interval_at(Instant::now() + ACCESS_RECHECK, ACCESS_RECHECK);
    recheck.set_missed_tick_behavior(MissedTickBehavior::Delay);

    let initial = EventStream {
        state,
        auth,
        active_org,
        rx,
        recheck,
    };
    let stream = futures_util::stream::unfold(initial, |mut s| async move {
        let event = s.next_event().await?;
        Some((Ok::<_, Infallible>(event), s))
    });

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}
