use crate::monitor::{CheckStatus, MonitorConfig};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TimingBreakdown {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dns_ms: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tcp_ms: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_ms: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttfb_ms: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_ms: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckResultPayload {
    pub id: Uuid,
    pub monitor_id: Uuid,
    pub checked_at: DateTime<Utc>,
    pub status: CheckStatus,
    pub latency_ms: f32,
    #[serde(default)]
    pub timings: TimingBreakdown,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorAssignment {
    pub monitor_id: Uuid,
    pub name: String,
    pub config: MonitorConfig,
    pub interval_secs: u64,
    pub timeout_ms: u64,
    pub retries: u8,
    pub revision: i64,
    /// When true the probe must refuse targets that resolve to loopback, private, link-local
    /// or otherwise internal addresses (`pulsegrid_shared::net::is_public_ip`). Set for
    /// monitors of organizations that may not reach private networks through a shared probe.
    /// Absent in messages from older servers, which means unrestricted.
    #[serde(default)]
    pub restrict_private_targets: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ProbeToServer {
    Hello {
        version: String,
        region: String,
        hostname: String,
        capabilities: Vec<String>,
    },
    Results {
        batch_id: Uuid,
        results: Vec<CheckResultPayload>,
    },
    Heartbeat {
        active_monitors: usize,
        spooled_results: usize,
    },
    Pong {
        ts: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ServerToProbe {
    Welcome {
        worker_id: Uuid,
        worker_name: String,
        region: String,
        heartbeat_interval_secs: u64,
    },
    SyncAssignments {
        assignments: Vec<MonitorAssignment>,
    },
    Ack {
        batch_id: Uuid,
        accepted: usize,
    },
    TriggerNow {
        monitor_id: Uuid,
    },
    Ping {
        ts: i64,
    },
}

/// Real-time SSE events sent to browser dashboards
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum DashboardEvent {
    CheckRecorded {
        org_id: String,
        monitor_id: Uuid,
        region: String,
        status: CheckStatus,
        latency_ms: f32,
        checked_at: DateTime<Utc>,
        metadata: serde_json::Value,
    },
    MonitorStatusChanged {
        org_id: String,
        monitor_id: Uuid,
        old_status: CheckStatus,
        new_status: CheckStatus,
        changed_at: DateTime<Utc>,
    },
    IncidentUpdated {
        org_id: String,
        incident_id: Uuid,
        monitor_id: Option<Uuid>,
        status: String,
        title: String,
    },
    WorkerPresenceChanged {
        org_id: Option<String>,
        worker_id: Uuid,
        name: String,
        region: String,
        online: bool,
    },
}
