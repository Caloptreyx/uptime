//! Registry of connected probe workers and their monitor assignments.

use pulsegrid_shared::{MonitorAssignment, MonitorConfig, ServerToProbe};
use sqlx::PgPool;
use tokio::sync::{RwLock, mpsc};
use uuid::Uuid;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Clone)]
pub struct ConnectedWorker {
    pub worker_id: Uuid,
    pub org_id: Option<String>,
    pub name: String,
    pub region: String,
    pub tx: mpsc::Sender<ServerToProbe>,
}

#[derive(Default, Clone)]
pub struct ProbeHub {
    connections: Arc<RwLock<HashMap<Uuid, ConnectedWorker>>>,
}

impl ProbeHub {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn register(&self, conn: ConnectedWorker) {
        self.connections.write().await.insert(conn.worker_id, conn);
    }

    pub async fn unregister(&self, worker_id: Uuid) {
        self.connections.write().await.remove(&worker_id);
    }

    pub async fn connected_count(&self) -> usize {
        self.connections.read().await.len()
    }

    /// Immediately pushes fresh monitor assignments to every connected worker.
    pub async fn sync_all_workers(&self, pool: &PgPool) {
        let workers: Vec<ConnectedWorker> =
            self.connections.read().await.values().cloned().collect();
        for w in workers {
            if let Ok(assignments) = load_assignments_for_worker(pool, w.org_id.as_deref(), &w.region).await {
                let _ = w.tx.send(ServerToProbe::SyncAssignments { assignments }).await;
            }
        }
    }

    /// Triggers an immediate on-demand check on all connected workers assigned to this monitor.
    pub async fn trigger_now(&self, monitor_id: Uuid) {
        let workers: Vec<ConnectedWorker> =
            self.connections.read().await.values().cloned().collect();
        for w in workers {
            let _ = w.tx.send(ServerToProbe::TriggerNow { monitor_id }).await;
        }
    }
}

#[derive(sqlx::FromRow)]
struct AssignmentRow {
    id: Uuid,
    name: String,
    config: serde_json::Value,
    interval_secs: i32,
    timeout_ms: i32,
    retries: i16,
    revision: i64,
}

pub async fn load_assignments_for_worker(
    pool: &PgPool,
    worker_org_id: Option<&str>,
    worker_region: &str,
) -> anyhow::Result<Vec<MonitorAssignment>> {
    // Global workers (org_id IS NULL) run active monitors for ALL orgs matching their region (or unassigned region).
    // Org-scoped workers run active monitors for their own organization matching their region.
    let rows: Vec<AssignmentRow> = if let Some(org_id) = worker_org_id {
        sqlx::query_as(
            r#"
            SELECT id, name, config, interval_secs, timeout_ms, retries, revision
            FROM monitors
            WHERE paused = FALSE
              AND monitor_type <> 'heartbeat'
              AND org_id = $1
              AND (cardinality(assigned_regions) = 0 OR $2 = ANY(assigned_regions))
            "#,
        )
        .bind(org_id)
        .bind(worker_region)
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query_as(
            r#"
            SELECT id, name, config, interval_secs, timeout_ms, retries, revision
            FROM monitors
            WHERE paused = FALSE
              AND monitor_type <> 'heartbeat'
              AND (cardinality(assigned_regions) = 0 OR $1 = ANY(assigned_regions))
            "#,
        )
        .bind(worker_region)
        .fetch_all(pool)
        .await?
    };

    let mut assignments = Vec::with_capacity(rows.len());
    for row in rows {
        if let Ok(config) = serde_json::from_value::<MonitorConfig>(row.config) {
            assignments.push(MonitorAssignment {
                monitor_id: row.id,
                name: row.name,
                config,
                interval_secs: row.interval_secs.max(5) as u64,
                timeout_ms: row.timeout_ms.max(500) as u64,
                retries: row.retries.clamp(0, 5) as u8,
                revision: row.revision,
                // Set per organization by the private target policy (PRIVATE_TARGETS).
                restrict_private_targets: false,
            });
        }
    }
    Ok(assignments)
}
