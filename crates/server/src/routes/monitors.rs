//! Monitor CRUD, overview and on-demand checks.
//!
//! Roles: any org Member may read, create, update and trigger monitors (the dashboard's
//! day-to-day editing); deleting a monitor needs Admin, like every other destructive call.

use crate::auth::{AuthContext, OrgRole};
use crate::crypto::generate_token;
use crate::error::{ApiError, ApiResult};
use crate::repositories::ownership::{Owned, require_owned};
use crate::services::checks::{
    RegionStateRow, freshness_cutoff, region_freshness_window_secs, region_views,
};
use crate::services::probe_hub::TriggerOutcome;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{DateTime, Utc};
use pulsegrid_shared::{
    MonitorConfig, MonitorType, clamp_confirm_failures, clamp_interval_secs,
    clamp_quorum_min_regions, clamp_retries, clamp_timeout_ms, default_confirm_failures,
    default_interval_secs, default_quorum_min_regions, default_retries, default_timeout_ms,
    normalize_regions, normalize_tags,
};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use std::collections::HashSet;
use uuid::Uuid;

/// Column list matching [`MonitorDto`], shared by every query that returns one.
macro_rules! monitor_columns {
    () => {
        "id, org_id, name, monitor_type, config, interval_secs, timeout_ms, retries, \
         quorum_min_regions, confirm_failures, assigned_regions, tags, group_id, status, paused, \
         revision, heartbeat_token, last_heartbeat_at, last_checked_at, status_since, \
         ssl_expires_at, ssl_issuer, ssl_days_remaining, created_at, updated_at"
    };
}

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
    pub group_id: Option<Uuid>,
    pub status: String,
    pub paused: bool,
    pub revision: i64,
    pub heartbeat_token: Option<String>,
    pub last_heartbeat_at: Option<DateTime<Utc>>,
    pub last_checked_at: Option<DateTime<Utc>>,
    pub status_since: DateTime<Utc>,
    pub ssl_expires_at: Option<DateTime<Utc>>,
    pub ssl_issuer: Option<String>,
    pub ssl_days_remaining: Option<i32>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct MonitorListItem {
    #[serde(flatten)]
    pub monitor: MonitorDto,
    pub uptime_24h: Option<f64>,
    pub avg_latency_24h: Option<f64>,
    pub status_page_count: i64,
    pub heartbeat_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateMonitorRequest {
    pub name: String,
    pub config: MonitorConfig,
    #[serde(default = "default_interval_secs")]
    pub interval_secs: i32,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: i32,
    #[serde(default = "default_retries")]
    pub retries: i16,
    #[serde(default = "default_quorum_min_regions")]
    pub quorum_min_regions: i16,
    #[serde(default = "default_confirm_failures")]
    pub confirm_failures: i16,
    #[serde(default)]
    pub assigned_regions: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub group_id: Option<Uuid>,
    #[serde(default)]
    pub channel_ids: Vec<Uuid>,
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
    pub group_id: Option<Uuid>,
    #[serde(default)]
    pub clear_group: bool,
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
    let org_id = auth.active_org(OrgRole::Member)?;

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
    let org_id = auth.active_org(OrgRole::Member)?;

    let monitors: Vec<MonitorDto> = sqlx::query_as(concat!(
        "SELECT ",
        monitor_columns!(),
        " FROM monitors WHERE org_id = $1 ORDER BY created_at DESC"
    ))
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

    let sp_counts: Vec<(Uuid, i64)> = sqlx::query_as(
        r#"
        SELECT spm.monitor_id, COUNT(*)::bigint
        FROM status_page_monitors spm
        JOIN status_pages sp ON sp.id = spm.status_page_id
        WHERE sp.org_id = $1
        GROUP BY spm.monitor_id
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    let stat_map: std::collections::HashMap<Uuid, MonitorStatRow> =
        stats.into_iter().map(|s| (s.monitor_id, s)).collect();
    let sp_map: std::collections::HashMap<Uuid, i64> = sp_counts.into_iter().collect();

    let items = monitors
        .into_iter()
        .map(|m| {
            let st = stat_map.get(&m.id);
            let status_page_count = sp_map.get(&m.id).copied().unwrap_or(0);
            let heartbeat_url = heartbeat_url(&state, m.heartbeat_token.as_deref());
            MonitorListItem {
                uptime_24h: st.and_then(|s| s.uptime_24h),
                avg_latency_24h: st.and_then(|s| s.avg_latency_24h),
                status_page_count,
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
    let org_id = auth.active_org(OrgRole::Member)?;

    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::BadRequest("monitor name is required".into()));
    }
    let fields = MonitorFields::new(&req.config, &req.assigned_regions, &req.tags)
        .map_err(ApiError::BadRequest)?
        .schedule(
            req.interval_secs,
            req.timeout_ms,
            req.retries,
            req.quorum_min_regions,
            req.confirm_failures,
        );
    ensure_org_refs(&state.pool, &org_id, req.group_id, &req.channel_ids).await?;

    let mut tx = state.pool.begin().await?;
    let monitor = insert_monitor(&mut tx, &org_id, name, req.group_id, false, &fields).await?;
    insert_channels(&mut tx, monitor.id, &req.channel_ids).await?;
    tx.commit().await?;

    state.hub.sync_org_workers(&state, &org_id).await;

    let heartbeat_url = heartbeat_url(&state, monitor.heartbeat_token.as_deref());
    Ok(Json(MonitorListItem {
        monitor,
        uptime_24h: None,
        avg_latency_24h: None,
        status_page_count: 0,
        heartbeat_url,
    }))
}

/// One region of a monitor's detail view; see [`region_state_dtos`].
#[derive(Debug, Serialize)]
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

/// One worker's row of `monitor_region_state`, as the detail view reads it.
#[derive(sqlx::FromRow)]
struct ReporterStateRow {
    #[sqlx(flatten)]
    state: RegionStateRow,
    last_latency_ms: Option<f32>,
    last_error: Option<String>,
    last_metadata: serde_json::Value,
    status_since: DateTime<Utc>,
}

impl AsRef<RegionStateRow> for ReporterStateRow {
    fn as_ref(&self) -> &RegionStateRow {
        &self.state
    }
}

/// One row per region, aggregated exactly like quorum does ([`region_views`]): the state of the
/// region's healthiest fresh worker, its consecutive failures (0 while any fresh worker is not
/// failing, else the highest among them) and its latest check. A region whose workers all went
/// stale keeps showing its last known state.
fn region_state_dtos(
    reporters: &[ReporterStateRow],
    max_age_secs: i64,
    now: DateTime<Utc>,
) -> Vec<RegionStateDto> {
    let cutoff = freshness_cutoff(now, max_age_secs);
    let fresh_regions: HashSet<&str> = reporters
        .iter()
        .filter(|r| r.state.last_checked_at >= cutoff)
        .map(|r| r.state.region.as_str())
        .collect();
    let shown = reporters.iter().filter(|r| {
        r.state.last_checked_at >= cutoff || !fresh_regions.contains(r.state.region.as_str())
    });
    region_views(shown)
        .into_iter()
        .map(|view| RegionStateDto {
            region: view.lead.state.region.clone(),
            status: view.lead.state.status.clone(),
            consecutive_failures: view.consecutive_failures,
            last_latency_ms: view.lead.last_latency_ms,
            last_error: view.lead.last_error.clone(),
            last_metadata: view.lead.last_metadata.clone(),
            last_checked_at: view.last_checked_at,
            status_since: view.lead.status_since,
        })
        .collect()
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

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct DailyUptimeBar {
    pub day: DateTime<Utc>,
    pub total_checks: i64,
    pub up_checks: i64,
    pub down_checks: i64,
    pub uptime_pct: f64,
    pub avg_latency_ms: f64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RegionPercentileRow {
    pub region: String,
    pub checks_24h: i64,
    pub uptime_24h: Option<f64>,
    pub avg_ms: Option<f64>,
    pub p50_ms: Option<f64>,
    pub p90_ms: Option<f64>,
    pub p95_ms: Option<f64>,
    pub p99_ms: Option<f64>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LatencyBucketRow {
    pub bucket: DateTime<Utc>,
    pub avg_ms: Option<f64>,
    pub p50_ms: Option<f64>,
    pub p90_ms: Option<f64>,
    pub p99_ms: Option<f64>,
    pub avg_dns_ms: Option<f64>,
    pub avg_tcp_ms: Option<f64>,
    pub avg_tls_ms: Option<f64>,
    pub avg_ttfb_ms: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct MonitorDetailResponse {
    pub monitor: MonitorDto,
    pub heartbeat_url: Option<String>,
    pub regions: Vec<RegionStateDto>,
    pub recent_checks: Vec<CheckResultDto>,
    pub daily_bars: Vec<DailyUptimeBar>,
    pub region_percentiles: Vec<RegionPercentileRow>,
    pub latency_buckets: Vec<LatencyBucketRow>,
    pub channel_ids: Vec<Uuid>,
    pub uptime_24h: Option<f64>,
    pub uptime_30d: Option<f64>,
    pub avg_latency_24h: Option<f64>,
    pub p50_latency_24h: Option<f64>,
    pub p90_latency_24h: Option<f64>,
    pub p95_latency_24h: Option<f64>,
    pub p99_latency_24h: Option<f64>,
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
    require_owned(&state.pool, &auth, Owned::Monitor, id, OrgRole::Member).await?;
    let monitor: MonitorDto = sqlx::query_as(concat!(
        "SELECT ",
        monitor_columns!(),
        " FROM monitors WHERE id = $1"
    ))
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let reporters: Vec<ReporterStateRow> = sqlx::query_as(
        r#"
        SELECT region, reporter, status, consecutive_failures, last_latency_ms, last_error,
               last_metadata, last_checked_at, status_since
        FROM monitor_region_state
        WHERE monitor_id = $1
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    let regions = region_state_dtos(
        &reporters,
        region_freshness_window_secs(monitor.interval_secs, monitor.timeout_ms, monitor.retries),
        Utc::now(),
    );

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

    let (
        uptime_24h,
        avg_latency_24h,
        p50_latency_24h,
        p90_latency_24h,
        p95_latency_24h,
        p99_latency_24h,
    ): (
        Option<f64>,
        Option<f64>,
        Option<f64>,
        Option<f64>,
        Option<f64>,
        Option<f64>,
    ) = sqlx::query_as(
        r#"
        SELECT
            (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0,
            AVG(latency_ms)::double precision,
            percentile_cont(0.50) WITHIN GROUP (ORDER BY latency_ms)::double precision,
            percentile_cont(0.90) WITHIN GROUP (ORDER BY latency_ms)::double precision,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::double precision,
            percentile_cont(0.99) WITHIN GROUP (ORDER BY latency_ms)::double precision
        FROM check_results
        WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '24 hours'
        "#,
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let region_percentiles: Vec<RegionPercentileRow> = sqlx::query_as(
        r#"
        SELECT
            region,
            COUNT(*)::bigint AS checks_24h,
            (COUNT(*) FILTER (WHERE status IN (1, 2))::double precision / NULLIF(COUNT(*), 0)::double precision) * 100.0 AS uptime_24h,
            AVG(latency_ms)::double precision AS avg_ms,
            percentile_cont(0.50) WITHIN GROUP (ORDER BY latency_ms)::double precision AS p50_ms,
            percentile_cont(0.90) WITHIN GROUP (ORDER BY latency_ms)::double precision AS p90_ms,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::double precision AS p95_ms,
            percentile_cont(0.99) WITHIN GROUP (ORDER BY latency_ms)::double precision AS p99_ms
        FROM check_results
        WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '24 hours'
        GROUP BY region
        ORDER BY region ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    let latency_buckets: Vec<LatencyBucketRow> = sqlx::query_as(
        r#"
        SELECT
            time_bucket('15 minutes', checked_at) AS bucket,
            AVG(latency_ms)::double precision AS avg_ms,
            percentile_cont(0.50) WITHIN GROUP (ORDER BY latency_ms)::double precision AS p50_ms,
            percentile_cont(0.90) WITHIN GROUP (ORDER BY latency_ms)::double precision AS p90_ms,
            percentile_cont(0.99) WITHIN GROUP (ORDER BY latency_ms)::double precision AS p99_ms,
            AVG(dns_ms)::double precision AS avg_dns_ms,
            AVG(tcp_ms)::double precision AS avg_tcp_ms,
            AVG(tls_ms)::double precision AS avg_tls_ms,
            AVG(ttfb_ms)::double precision AS avg_ttfb_ms
        FROM check_results
        WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '24 hours'
        GROUP BY bucket
        ORDER BY bucket ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.pool)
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

    let heartbeat_url = heartbeat_url(&state, monitor.heartbeat_token.as_deref());

    Ok(Json(MonitorDetailResponse {
        monitor,
        heartbeat_url,
        regions,
        recent_checks,
        daily_bars,
        region_percentiles,
        latency_buckets,
        channel_ids,
        uptime_24h,
        uptime_30d,
        avg_latency_24h,
        p50_latency_24h,
        p90_latency_24h,
        p95_latency_24h,
        p99_latency_24h,
    }))
}

pub async fn update_monitor(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateMonitorRequest>,
) -> ApiResult<Json<MonitorDto>> {
    let org_id = require_owned(&state.pool, &auth, Owned::Monitor, id, OrgRole::Member).await?;
    let existing: MonitorDto = sqlx::query_as(concat!(
        "SELECT ",
        monitor_columns!(),
        " FROM monitors WHERE id = $1"
    ))
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let name = req.name.as_deref().map(str::trim);
    if name.is_some_and(str::is_empty) {
        return Err(ApiError::BadRequest("monitor name is required".into()));
    }
    let tags = req
        .tags
        .as_deref()
        .map(normalize_tags)
        .transpose()
        .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    ensure_org_refs(
        &state.pool,
        &org_id,
        req.group_id,
        req.channel_ids.as_deref().unwrap_or_default(),
    )
    .await?;

    let (new_type, new_config) = if let Some(cfg) = req.config {
        cfg.validate()
            .map_err(|e| ApiError::BadRequest(e.to_string()))?;
        (
            cfg.monitor_type().as_str().to_string(),
            serde_json::to_value(&cfg).map_err(|e| ApiError::BadRequest(e.to_string()))?,
        )
    } else {
        (existing.monitor_type, existing.config)
    };

    let next_group_id = if req.clear_group {
        None
    } else if req.group_id.is_some() {
        req.group_id
    } else {
        existing.group_id
    };

    let patch = MonitorPatch {
        name,
        monitor_type: &new_type,
        config: &new_config,
        interval_secs: req.interval_secs.map(clamp_interval_secs),
        timeout_ms: req.timeout_ms.map(clamp_timeout_ms),
        retries: req.retries.map(clamp_retries),
        quorum_min_regions: req.quorum_min_regions.map(clamp_quorum_min_regions),
        confirm_failures: req.confirm_failures.map(clamp_confirm_failures),
        assigned_regions: req.assigned_regions.as_deref().map(normalize_regions),
        tags,
        group_id: Some(next_group_id),
        paused: req.paused,
    };

    let mut tx = state.pool.begin().await?;
    let updated = update_monitor_row(&mut tx, id, &patch).await?;
    if let Some(ch_ids) = req.channel_ids {
        sqlx::query("DELETE FROM monitor_channels WHERE monitor_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        insert_channels(&mut tx, id, &ch_ids).await?;
    }
    tx.commit().await?;

    state.hub.sync_org_workers(&state, &org_id).await;
    Ok(Json(updated))
}

pub async fn delete_monitor(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id = require_owned(&state.pool, &auth, Owned::Monitor, id, OrgRole::Admin).await?;

    let mut tx = state.pool.begin().await?;
    delete_monitor_row(&mut tx, id).await?;
    tx.commit().await?;

    state.hub.sync_org_workers(&state, &org_id).await;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn trigger_monitor_now(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    require_owned(&state.pool, &auth, Owned::Monitor, id, OrgRole::Member).await?;
    let (paused, monitor_type): (bool, String) =
        sqlx::query_as("SELECT paused, monitor_type FROM monitors WHERE id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    if paused {
        return Err(ApiError::Conflict(
            "this monitor is paused; resume it to run a check".into(),
        ));
    }
    if monitor_type == "heartbeat" {
        return Err(ApiError::BadRequest(
            "heartbeat monitors are push based and cannot be checked on demand".into(),
        ));
    }
    match state.hub.trigger_now(&state, id).await {
        TriggerOutcome::Sent => Ok(Json(serde_json::json!({ "triggered": true }))),
        TriggerOutcome::NoWorker => Err(ApiError::Conflict(
            "no connected worker is assigned to this monitor's regions".into(),
        )),
        TriggerOutcome::CoolingDown => Err(ApiError::TooManyRequests(
            "a check for this monitor was just requested; try again in a few seconds".into(),
        )),
    }
}

/// The push URL shown for heartbeat monitors.
fn heartbeat_url(state: &AppState, token: Option<&str>) -> Option<String> {
    token.map(|t| format!("{}/api/v1/heartbeat/{t}", state.config.public_url))
}

/// Validated, normalized monitor settings, built the same way by create, config apply and
/// import so every path stores identical values for identical input.
pub(crate) struct MonitorFields {
    pub monitor_type: MonitorType,
    pub config: serde_json::Value,
    pub interval_secs: i32,
    pub timeout_ms: i32,
    pub retries: i16,
    pub quorum_min_regions: i16,
    pub confirm_failures: i16,
    pub assigned_regions: Vec<String>,
    pub tags: Vec<String>,
}

impl MonitorFields {
    /// Validates the config and normalizes regions and tags; the schedule starts at defaults.
    pub(crate) fn new(
        config: &MonitorConfig,
        regions: &[String],
        tags: &[String],
    ) -> Result<Self, String> {
        config.validate().map_err(|e| e.to_string())?;
        Ok(Self {
            monitor_type: config.monitor_type(),
            config: serde_json::to_value(config).map_err(|e| e.to_string())?,
            interval_secs: default_interval_secs(),
            timeout_ms: default_timeout_ms(),
            retries: default_retries(),
            quorum_min_regions: default_quorum_min_regions(),
            confirm_failures: default_confirm_failures(),
            assigned_regions: normalize_regions(regions),
            tags: normalize_tags(tags).map_err(|e| e.to_string())?,
        })
    }

    /// Sets the schedule, clamped to the shared limits.
    pub(crate) fn schedule(
        mut self,
        interval_secs: i32,
        timeout_ms: i32,
        retries: i16,
        quorum_min_regions: i16,
        confirm_failures: i16,
    ) -> Self {
        self.interval_secs = clamp_interval_secs(interval_secs);
        self.timeout_ms = clamp_timeout_ms(timeout_ms);
        self.retries = clamp_retries(retries);
        self.quorum_min_regions = clamp_quorum_min_regions(quorum_min_regions);
        self.confirm_failures = clamp_confirm_failures(confirm_failures);
        self
    }
}

/// Inserts a monitor; heartbeat monitors get their push token here and nowhere else.
pub(crate) async fn insert_monitor(
    conn: &mut PgConnection,
    org_id: &str,
    name: &str,
    group_id: Option<Uuid>,
    paused: bool,
    fields: &MonitorFields,
) -> Result<MonitorDto, sqlx::Error> {
    let heartbeat_token = fields
        .monitor_type
        .is_passive()
        .then(|| generate_token("pghb"));
    sqlx::query_as(concat!(
        "INSERT INTO monitors (org_id, name, monitor_type, config, interval_secs, timeout_ms, \
         retries, quorum_min_regions, confirm_failures, assigned_regions, tags, group_id, \
         paused, heartbeat_token) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING ",
        monitor_columns!()
    ))
    .bind(org_id)
    .bind(name)
    .bind(fields.monitor_type.as_str())
    .bind(&fields.config)
    .bind(fields.interval_secs)
    .bind(fields.timeout_ms)
    .bind(fields.retries)
    .bind(fields.quorum_min_regions)
    .bind(fields.confirm_failures)
    .bind(&fields.assigned_regions)
    .bind(&fields.tags)
    .bind(group_id)
    .bind(paused)
    .bind(heartbeat_token)
    .fetch_one(conn)
    .await
}

/// A monitor update; `None` keeps the stored value. Values must already be clamped/normalized.
pub(crate) struct MonitorPatch<'a> {
    pub name: Option<&'a str>,
    pub monitor_type: &'a str,
    pub config: &'a serde_json::Value,
    pub interval_secs: Option<i32>,
    pub timeout_ms: Option<i32>,
    pub retries: Option<i16>,
    pub quorum_min_regions: Option<i16>,
    pub confirm_failures: Option<i16>,
    pub assigned_regions: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    /// `Some(None)` clears the group.
    pub group_id: Option<Option<Uuid>>,
    pub paused: Option<bool>,
}

/// Updates a monitor and keeps its heartbeat state consistent: a heartbeat monitor always has
/// a push token, and its dead-man's-switch window restarts when it becomes a heartbeat monitor
/// or is resumed, so neither counts as a missed ping.
pub(crate) async fn update_monitor_row(
    conn: &mut PgConnection,
    id: Uuid,
    patch: &MonitorPatch<'_>,
) -> Result<MonitorDto, sqlx::Error> {
    let heartbeat_token =
        (patch.monitor_type == MonitorType::Heartbeat.as_str()).then(|| generate_token("pghb"));
    sqlx::query_as(concat!(
        "UPDATE monitors SET name = COALESCE($2, name), monitor_type = $3, config = $4, \
         interval_secs = COALESCE($5, interval_secs), timeout_ms = COALESCE($6, timeout_ms), \
         retries = COALESCE($7, retries), \
         quorum_min_regions = COALESCE($8, quorum_min_regions), \
         confirm_failures = COALESCE($9, confirm_failures), \
         assigned_regions = COALESCE($10, assigned_regions), tags = COALESCE($11, tags), \
         group_id = CASE WHEN $12 THEN $13 ELSE group_id END, \
         paused = COALESCE($14, paused), \
         heartbeat_token = CASE WHEN $3 = 'heartbeat' THEN COALESCE(heartbeat_token, $15) ELSE NULL END, \
         last_heartbeat_at = CASE \
             WHEN $3 = 'heartbeat' AND (monitor_type <> 'heartbeat' OR (paused AND $14 IS FALSE)) THEN NOW() \
             ELSE last_heartbeat_at END, \
         revision = revision + 1, updated_at = NOW() \
         WHERE id = $1 RETURNING ",
        monitor_columns!()
    ))
    .bind(id)
    .bind(patch.name)
    .bind(patch.monitor_type)
    .bind(patch.config)
    .bind(patch.interval_secs)
    .bind(patch.timeout_ms)
    .bind(patch.retries)
    .bind(patch.quorum_min_regions)
    .bind(patch.confirm_failures)
    .bind(&patch.assigned_regions)
    .bind(&patch.tags)
    .bind(patch.group_id.is_some())
    .bind(patch.group_id.flatten())
    .bind(patch.paused)
    .bind(heartbeat_token)
    .fetch_one(conn)
    .await
}

/// Deletes a monitor. Its open auto incidents only ever resolve through the monitor's own
/// checks and would stay open forever once it is gone (monitor_id becomes NULL), so they are
/// closed first with a timeline note. Incidents opened by inbound integrations are left alone.
pub(crate) async fn delete_monitor_row(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        WITH closed AS (
            UPDATE incidents
            SET status = 'resolved', resolved_at = NOW(), last_failing_regions = '{}', updated_at = NOW()
            WHERE monitor_id = $1 AND resolved_at IS NULL AND auto_created = TRUE
              AND integration_id IS NULL
            RETURNING id
        )
        INSERT INTO incident_updates (incident_id, status, message)
        SELECT id, 'resolved', 'Resolved because the monitor was deleted.' FROM closed
        "#,
    )
    .bind(id)
    .execute(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM monitors WHERE id = $1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Links notification channels to a monitor (ids must already be checked with `ensure_org_refs`).
async fn insert_channels(
    conn: &mut PgConnection,
    monitor_id: Uuid,
    channel_ids: &[Uuid],
) -> Result<(), sqlx::Error> {
    if channel_ids.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO monitor_channels (monitor_id, channel_id) \
         SELECT $1, UNNEST($2::uuid[]) ON CONFLICT DO NOTHING",
    )
    .bind(monitor_id)
    .bind(channel_ids)
    .execute(conn)
    .await?;
    Ok(())
}

/// Rejects group and notification channel ids that belong to another organization (or do not
/// exist), instead of failing later with a foreign-key error or routing alerts cross-org.
async fn ensure_org_refs(
    pool: &sqlx::PgPool,
    org_id: &str,
    group_id: Option<Uuid>,
    channel_ids: &[Uuid],
) -> ApiResult<()> {
    if let Some(gid) = group_id {
        let ok: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM monitor_groups WHERE id = $1 AND org_id = $2)",
        )
        .bind(gid)
        .bind(org_id)
        .fetch_one(pool)
        .await?;
        if !ok {
            return Err(ApiError::BadRequest("unknown monitor group".into()));
        }
    }
    if !channel_ids.is_empty() {
        let found: i64 = sqlx::query_scalar(
            "SELECT COUNT(DISTINCT id)::bigint FROM notification_channels WHERE id = ANY($1) AND org_id = $2",
        )
        .bind(channel_ids)
        .bind(org_id)
        .fetch_one(pool)
        .await?;
        let mut unique = channel_ids.to_vec();
        unique.sort();
        unique.dedup();
        if found != unique.len() as i64 {
            return Err(ApiError::BadRequest("unknown notification channel".into()));
        }
    }
    Ok(())
}
