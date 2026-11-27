use crate::AppState;
use crate::auth::{AuthContext, OrgRole};
use crate::engine::ingest_check_results;
use crate::error::{ApiError, ApiResult};
use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckResultPayload, CheckStatus, MonitorConfig};
use rand::Rng;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct MonitorDto {
    pub id: Uuid,
    pub org_id: String,
    pub name: String,
    pub monitor_type: String,
    pub config: serde_json::Value,
    pub interval_secs: i32,
    pub timeout_ms: i32,
    pub retries: i16,
    pub quorum_min_regions: i16,
    pub confirm_failures: i16,
    pub assigned_regions: Vec<String>,
    pub tags: Vec<String>,
    pub status: String,
    pub paused: bool,
    pub revision: i64,
    pub heartbeat_token: Option<String>,
    pub last_heartbeat_at: Option<DateTime<Utc>>,
    pub last_checked_at: Option<DateTime<Utc>>,
    pub status_since: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct MonitorListItem {
    #[serde(flatten)]
    pub monitor: MonitorDto,
    pub uptime_24h: Option<f64>,
    pub avg_latency_24h: Option<f64>,
    pub heartbeat_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateMonitorRequest {
    pub name: String,
    pub config: MonitorConfig,
    #[serde(default = "default_interval")]
    pub interval_secs: i32,
    #[serde(default = "default_timeout")]
    pub timeout_ms: i32,
    #[serde(default = "default_retries")]
    pub retries: i16,
    #[serde(default = "default_quorum")]
    pub quorum_min_regions: i16,
    #[serde(default = "default_confirm")]
    pub confirm_failures: i16,
    #[serde(default)]
    pub assigned_regions: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub channel_ids: Vec<Uuid>,
}

fn default_interval() -> i32 {
    60
}
fn default_timeout() -> i32 {
    10_000
}
fn default_retries() -> i16 {
    1
}
fn default_quorum() -> i16 {
    1
}
fn default_confirm() -> i16 {
    2
}

#[derive(Debug, Deserialize)]
pub struct UpdateMonitorRequest {
    pub name: Option<String>,
    pub config: Option<MonitorConfig>,
    pub interval_secs: Option<i32>,
    pub timeout_ms: Option<i32>,
    pub retries: Option<i16>,
    pub quorum_min_regions: Option<i16>,
    pub confirm_failures: Option<i16>,
    pub assigned_regions: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    pub paused: Option<bool>,
    pub channel_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, Serialize)]
pub struct OverviewResponse {
    pub total_monitors: i64,
    pub up_monitors: i64,
    pub degraded_monitors: i64,
    pub down_monitors: i64,
    pub paused_monitors: i64,
    pub open_incidents: i64,
    pub online_workers: i64,
    pub total_workers: i64,
    pub overall_uptime_24h: Option<f64>,
    pub avg_latency_24h: Option<f64>,
}

pub async fn get_overview(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<OverviewResponse>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let (total_monitors, up_monitors, degraded_monitors, down_monitors, paused_monitors): (
        i64,
        i64,
        i64,
        i64,
        i64,
    ) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*)::bigint,
            COUNT(*) FILTER (WHERE status = 'up' AND NOT paused)::bigint,
            COUNT(*) FILTER (WHERE status = 'degraded' AND NOT paused)::bigint,
            COUNT(*) FILTER (WHERE status = 'down' AND NOT paused)::bigint,
            COUNT(*) FILTER (WHERE paused)::bigint
        FROM monitors
        WHERE org_id = $1
        "#,
    )
    .bind(&org_id)
    .fetch_one(&state.pool)
    .await?;

    let open_incidents: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM incidents WHERE org_id = $1 AND resolved_at IS NULL",
    )
    .bind(&org_id)
    .fetch_one(&state.pool)
    .await?;

    let (online_workers, total_workers): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE online)::bigint,
            COUNT(*)::bigint
        FROM workers
        WHERE org_id IS NULL OR org_id = $1
        "#,
    )
    .bind(&org_id)
    .fetch_one(&state.pool)
    .await?;

    let (overall_uptime_24h, avg_latency_24h): (Option<f64>, Option<f64>) = sqlx::query_as(
        r#"
        SELECT
            CASE WHEN COUNT(*) = 0 THEN NULL
                 ELSE (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / COUNT(*)::double precision) * 100.0
            END,
            AVG(latency_ms)::double precision
        FROM check_results
        WHERE org_id = $1 AND checked_at >= NOW() - INTERVAL '24 hours'
        "#,
    )
    .bind(&org_id)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(OverviewResponse {
        total_monitors,
        up_monitors,
        degraded_monitors,
        down_monitors,
        paused_monitors,
        open_incidents,
        online_workers,
        total_workers,
        overall_uptime_24h,
        avg_latency_24h,
    }))
}

#[derive(sqlx::FromRow)]
struct MonitorStatRow {
    monitor_id: Uuid,
    uptime_24h: Option<f64>,
    avg_latency_24h: Option<f64>,
}

pub async fn list_monitors(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<MonitorListItem>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let monitors: Vec<MonitorDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, name, monitor_type, config, interval_secs, timeout_ms, retries,
               quorum_min_regions, confirm_failures, assigned_regions, tags, status, paused,
               revision, heartbeat_token, last_heartbeat_at, last_checked_at, status_since,
               created_at, updated_at
        FROM monitors
        WHERE org_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    let stats: Vec<MonitorStatRow> = sqlx::query_as(
        r#"
        SELECT
            monitor_id,
            (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0 AS uptime_24h,
            AVG(latency_ms)::double precision AS avg_latency_24h
        FROM check_results
        WHERE org_id = $1 AND checked_at >= NOW() - INTERVAL '24 hours'
        GROUP BY monitor_id
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    let stat_map: std::collections::HashMap<Uuid, MonitorStatRow> =
        stats.into_iter().map(|s| (s.monitor_id, s)).collect();

    let items = monitors
        .into_iter()
        .map(|m| {
            let st = stat_map.get(&m.id);
            let heartbeat_url = m
                .heartbeat_token
                .as_ref()
                .map(|t| format!("{}/api/v1/heartbeat/{}", state.config.public_url, t));
            MonitorListItem {
                uptime_24h: st.and_then(|s| s.uptime_24h),
                avg_latency_24h: st.and_then(|s| s.avg_latency_24h),
                heartbeat_url,
                monitor: m,
            }
        })
        .collect();

    Ok(Json(items))
}

pub async fn create_monitor(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateMonitorRequest>,
) -> ApiResult<Json<MonitorListItem>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    if req.name.trim().is_empty() {
        return Err(ApiError::BadRequest("monitor name is required".into()));
    }
    req.config
        .validate()
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;

    let mtype = req.config.monitor_type();
    let config_json =
        serde_json::to_value(&req.config).map_err(|e| ApiError::BadRequest(e.to_string()))?;

    let heartbeat_token = if mtype.is_passive() {
        Some(generate_token("pghb"))
    } else {
        None
    };

    let monitor: MonitorDto = sqlx::query_as(
        r#"
        INSERT INTO monitors (
            org_id, name, monitor_type, config, interval_secs, timeout_ms, retries,
            quorum_min_regions, confirm_failures, assigned_regions, tags, heartbeat_token
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING id, org_id, name, monitor_type, config, interval_secs, timeout_ms, retries,
                  quorum_min_regions, confirm_failures, assigned_regions, tags, status, paused,
                  revision, heartbeat_token, last_heartbeat_at, last_checked_at, status_since,
                  created_at, updated_at
        "#,
    )
    .bind(&org_id)
    .bind(req.name.trim())
    .bind(mtype.as_str())
    .bind(config_json)
    .bind(req.interval_secs.clamp(5, 86_400))
    .bind(req.timeout_ms.clamp(500, 120_000))
    .bind(req.retries.clamp(0, 5))
    .bind(req.quorum_min_regions.clamp(1, 20))
    .bind(req.confirm_failures.clamp(1, 10))
    .bind(&req.assigned_regions)
    .bind(&req.tags)
    .bind(&heartbeat_token)
    .fetch_one(&state.pool)
    .await?;

    for ch_id in req.channel_ids {
        let _ = sqlx::query(
            "INSERT INTO monitor_channels (monitor_id, channel_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(monitor.id)
        .bind(ch_id)
        .execute(&state.pool)
        .await;
    }

    state.hub.sync_all_workers(&state.pool).await;

    let heartbeat_url = monitor
        .heartbeat_token
        .as_ref()
        .map(|t| format!("{}/api/v1/heartbeat/{}", state.config.public_url, t));

    Ok(Json(MonitorListItem {
        monitor,
        uptime_24h: None,
        avg_latency_24h: None,
        heartbeat_url,
    }))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RegionStateDto {
    pub region: String,
    pub status: String,
    pub consecutive_failures: i32,
    pub last_latency_ms: Option<f32>,
    pub last_error: Option<String>,
    pub last_metadata: serde_json::Value,
    pub last_checked_at: DateTime<Utc>,
    pub status_since: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CheckResultDto {
    pub id: Uuid,
    pub checked_at: DateTime<Utc>,
    pub region: String,
    pub status: i16,
    pub latency_ms: f32,
    pub dns_ms: Option<f32>,
    pub tcp_ms: Option<f32>,
    pub tls_ms: Option<f32>,
    pub ttfb_ms: Option<f32>,
    pub status_code: Option<i32>,
    pub error: Option<String>,
    pub metadata: serde_json::Value,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DailyUptimeBar {
    pub day: DateTime<Utc>,
    pub total_checks: i64,
    pub up_checks: i64,
    pub down_checks: i64,
    pub uptime_pct: f64,
    pub avg_latency_ms: f64,
}

#[derive(Debug, Serialize)]
pub struct MonitorDetailResponse {
    pub monitor: MonitorDto,
    pub heartbeat_url: Option<String>,
    pub regions: Vec<RegionStateDto>,
    pub recent_checks: Vec<CheckResultDto>,
    pub daily_bars: Vec<DailyUptimeBar>,
    pub channel_ids: Vec<Uuid>,
    pub uptime_24h: Option<f64>,
    pub uptime_30d: Option<f64>,
    pub avg_latency_24h: Option<f64>,
    pub p95_latency_24h: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct DetailQuery {
    #[serde(default = "default_limit")]
    pub limit: i64,
}

fn default_limit() -> i64 {
    100
}

pub async fn get_monitor_detail(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Query(q): Query<DetailQuery>,
) -> ApiResult<Json<MonitorDetailResponse>> {
    let monitor: MonitorDto = sqlx::query_as(
        r#"
        SELECT id, org_id, name, monitor_type, config, interval_secs, timeout_ms, retries,
               quorum_min_regions, confirm_failures, assigned_regions, tags, status, paused,
               revision, heartbeat_token, last_heartbeat_at, last_checked_at, status_since,
               created_at, updated_at
        FROM monitors
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    auth.require_org_role(&monitor.org_id, OrgRole::Member)?;

    let regions: Vec<RegionStateDto> = sqlx::query_as(
        r#"
        SELECT region, status, consecutive_failures, last_latency_ms, last_error,
               last_metadata, last_checked_at, status_since
        FROM monitor_region_state
        WHERE monitor_id = $1
        ORDER BY region ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    let recent_checks: Vec<CheckResultDto> = sqlx::query_as(
        r#"
        SELECT id, checked_at, region, status, latency_ms, dns_ms, tcp_ms, tls_ms,
               ttfb_ms, status_code, error, metadata
        FROM check_results
        WHERE monitor_id = $1
        ORDER BY checked_at DESC
        LIMIT $2
        "#,
    )
    .bind(id)
    .bind(q.limit.clamp(10, 500))
    .fetch_all(&state.pool)
    .await?;

    let daily_bars: Vec<DailyUptimeBar> = sqlx::query_as(
        r#"
        SELECT
            time_bucket('1 day', checked_at) AS day,
            COUNT(*)::bigint AS total_checks,
            COUNT(*) FILTER (WHERE status IN (1, 2))::bigint AS up_checks,
            COUNT(*) FILTER (WHERE status = 0)::bigint AS down_checks,
            (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0 AS uptime_pct,
            COALESCE(AVG(latency_ms)::double precision, 0) AS avg_latency_ms
        FROM check_results
        WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '90 days'
        GROUP BY day
        ORDER BY day ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    let (uptime_24h, avg_latency_24h, p95_latency_24h): (Option<f64>, Option<f64>, Option<f64>) =
        sqlx::query_as(
            r#"
            SELECT
                (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0,
                AVG(latency_ms)::double precision,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::double precision
            FROM check_results
            WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '24 hours'
            "#,
        )
        .bind(id)
        .fetch_one(&state.pool)
        .await?;

    let uptime_30d: Option<f64> = sqlx::query_scalar(
        r#"
        SELECT
            (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0
        FROM check_results
        WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '30 days'
        "#,
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let channel_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT channel_id FROM monitor_channels WHERE monitor_id = $1")
            .bind(id)
            .fetch_all(&state.pool)
            .await?;

    let heartbeat_url = monitor
        .heartbeat_token
        .as_ref()
        .map(|t| format!("{}/api/v1/heartbeat/{}", state.config.public_url, t));

    Ok(Json(MonitorDetailResponse {
        monitor,
        heartbeat_url,
        regions,
        recent_checks,
        daily_bars,
        channel_ids,
        uptime_24h,
        uptime_30d,
        avg_latency_24h,
        p95_latency_24h,
    }))
}

pub async fn update_monitor(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateMonitorRequest>,
) -> ApiResult<Json<MonitorDto>> {
    let existing: MonitorDto = sqlx::query_as(
        r#"
        SELECT id, org_id, name, monitor_type, config, interval_secs, timeout_ms, retries,
               quorum_min_regions, confirm_failures, assigned_regions, tags, status, paused,
               revision, heartbeat_token, last_heartbeat_at, last_checked_at, status_since,
               created_at, updated_at
        FROM monitors
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    auth.require_org_role(&existing.org_id, OrgRole::Member)?;

    let (new_type, new_config) = if let Some(cfg) = req.config {
        cfg.validate()
            .map_err(|e| ApiError::BadRequest(e.to_string()))?;
        (
            cfg.monitor_type().as_str().to_string(),
            serde_json::to_value(&cfg).map_err(|e| ApiError::BadRequest(e.to_string()))?,
        )
    } else {
        (existing.monitor_type.clone(), existing.config.clone())
    };

    let updated: MonitorDto = sqlx::query_as(
        r#"
        UPDATE monitors
        SET name = COALESCE($2, name),
            monitor_type = $3,
            config = $4,
            interval_secs = COALESCE($5, interval_secs),
            timeout_ms = COALESCE($6, timeout_ms),
            retries = COALESCE($7, retries),
            quorum_min_regions = COALESCE($8, quorum_min_regions),
            confirm_failures = COALESCE($9, confirm_failures),
            assigned_regions = COALESCE($10, assigned_regions),
            tags = COALESCE($11, tags),
            paused = COALESCE($12, paused),
            revision = revision + 1,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, org_id, name, monitor_type, config, interval_secs, timeout_ms, retries,
                  quorum_min_regions, confirm_failures, assigned_regions, tags, status, paused,
                  revision, heartbeat_token, last_heartbeat_at, last_checked_at, status_since,
                  created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(req.name)
    .bind(new_type)
    .bind(new_config)
    .bind(req.interval_secs.map(|v| v.clamp(5, 86_400)))
    .bind(req.timeout_ms.map(|v| v.clamp(500, 120_000)))
    .bind(req.retries.map(|v| v.clamp(0, 5)))
    .bind(req.quorum_min_regions.map(|v| v.clamp(1, 20)))
    .bind(req.confirm_failures.map(|v| v.clamp(1, 10)))
    .bind(req.assigned_regions)
    .bind(req.tags)
    .bind(req.paused)
    .fetch_one(&state.pool)
    .await?;

    if let Some(ch_ids) = req.channel_ids {
        let _ = sqlx::query("DELETE FROM monitor_channels WHERE monitor_id = $1")
            .bind(id)
            .execute(&state.pool)
            .await;
        for ch_id in ch_ids {
            let _ = sqlx::query(
                "INSERT INTO monitor_channels (monitor_id, channel_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(ch_id)
            .execute(&state.pool)
            .await;
        }
    }

    state.hub.sync_all_workers(&state.pool).await;
    Ok(Json(updated))
}

pub async fn delete_monitor(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM monitors WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;

    auth.require_org_role(&org_id, OrgRole::Admin)?;
    sqlx::query("DELETE FROM monitors WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    state.hub.sync_all_workers(&state.pool).await;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn trigger_monitor_now(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM monitors WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Member)?;
    state.hub.trigger_now(id).await;
    Ok(Json(serde_json::json!({ "triggered": true })))
}

#[derive(Debug, Deserialize, Default)]
pub struct HeartbeatIngestQuery {
    pub status: Option<String>,
    pub msg: Option<String>,
    pub duration_ms: Option<f32>,
}

/// Public Heartbeat / Cron Push ingest endpoint (`GET` or `POST /api/v1/heartbeat/{token}`).
pub async fn ingest_heartbeat(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(q): Query<HeartbeatIngestQuery>,
    body: Option<Json<serde_json::Value>>,
) -> ApiResult<Json<serde_json::Value>> {
    let monitor_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM monitors WHERE heartbeat_token = $1 AND monitor_type = 'heartbeat' AND paused = FALSE",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?;

    let Some(monitor_id) = monitor_id else {
        return Err(ApiError::NotFound("unknown or paused heartbeat token".into()));
    };

    let status = match q.status.as_deref().map(str::to_lowercase).as_deref() {
        Some("down") | Some("fail") | Some("error") => CheckStatus::Down,
        Some("degraded") | Some("warn") => CheckStatus::Degraded,
        _ => CheckStatus::Up,
    };

    let now = Utc::now();
    let payload_meta = body
        .map(|Json(v)| v)
        .unwrap_or_else(|| serde_json::json!({ "msg": q.msg }));

    let _ = sqlx::query(
        "UPDATE monitors SET last_heartbeat_at = $2, last_heartbeat_payload = $3 WHERE id = $1",
    )
    .bind(monitor_id)
    .bind(now)
    .bind(&payload_meta)
    .execute(&state.pool)
    .await;

    let check = CheckResultPayload {
        id: Uuid::new_v4(),
        monitor_id,
        checked_at: now,
        status,
        latency_ms: q.duration_ms.unwrap_or(0.0),
        timings: Default::default(),
        status_code: Some(200),
        error: if status == CheckStatus::Down {
            Some(q.msg.unwrap_or_else(|| "Heartbeat reported failure".into()))
        } else {
            None
        },
        metadata: payload_meta,
    };

    ingest_check_results(
        &state.pool,
        &state.http,
        &state.config,
        &state.events_tx,
        None,
        "heartbeat",
        vec![check],
    )
    .await;

    Ok(Json(serde_json::json!({
        "ok": true,
        "monitor_id": monitor_id,
        "recorded_at": now,
        "status": status.as_str(),
    })))
}

pub fn generate_token(prefix: &str) -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill(&mut bytes);
    format!("{prefix}_{}", hex::encode(bytes))
}
