//! Declarative config export/apply and the monitor importer endpoint.

use crate::auth::{AuthContext, OrgRole};
use crate::crypto::generate_token;
use crate::error::{ApiError, ApiResult};
use crate::services::declarative::{
    DeclarativeConfigDocument,
    DeclarativeMonitorSpec,
    ImportSkippedItem,
    parse_imported_monitors,
    skip_duplicate_names,
};
use crate::state::AppState;
use axum::Json;
use axum::extract::State;
use chrono::Utc;
use pulsegrid_shared::MonitorConfig;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Deserialize)]
pub struct ApplyConfigRequest {
    pub monitors: Vec<DeclarativeMonitorSpec>,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default)]
    pub prune: bool,
}

#[derive(Debug, Serialize)]
pub struct ApplyConfigReport {
    pub dry_run: bool,
    pub created: Vec<String>,
    pub updated: Vec<String>,
    pub unchanged: Vec<String>,
    pub deleted: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct ExistingMonitorRow {
    id: Uuid,
    name: String,
    monitor_type: String,
    config: serde_json::Value,
    interval_secs: i32,
    timeout_ms: i32,
    retries: i16,
    quorum_min_regions: i16,
    confirm_failures: i16,
    assigned_regions: Vec<String>,
    tags: Vec<String>,
    paused: bool,
}

pub async fn export_config(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<DeclarativeConfigDocument>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let rows: Vec<ExistingMonitorRow> = sqlx::query_as(
        r#"
        SELECT id, name, monitor_type, config, interval_secs, timeout_ms, retries,
               quorum_min_regions, confirm_failures, assigned_regions, tags, paused
        FROM monitors
        WHERE org_id = $1
        ORDER BY name ASC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    let mut monitors = Vec::with_capacity(rows.len());
    for row in rows {
        if let Ok(cfg) = serde_json::from_value::<MonitorConfig>(row.config) {
            monitors.push(DeclarativeMonitorSpec {
                name: row.name,
                config: cfg,
                interval_secs: row.interval_secs,
                timeout_ms: row.timeout_ms,
                retries: row.retries,
                quorum_min_regions: row.quorum_min_regions,
                confirm_failures: row.confirm_failures,
                assigned_regions: row.assigned_regions,
                tags: row.tags,
                paused: row.paused,
            });
        }
    }

    Ok(Json(DeclarativeConfigDocument {
        version: 1,
        exported_at: Some(Utc::now()),
        monitors,
    }))
}

pub async fn apply_config(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<ApplyConfigRequest>,
) -> ApiResult<Json<ApplyConfigReport>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    // Validate every desired monitor up front so apply is atomic against invalid inputs
    let mut seen_names = HashSet::new();
    for spec in &req.monitors {
        let trimmed = spec.name.trim();
        if trimmed.is_empty() {
            return Err(ApiError::BadRequest("every monitor must have a non-empty name".into()));
        }
        if !seen_names.insert(trimmed.to_lowercase()) {
            return Err(ApiError::BadRequest(format!(
                "duplicate monitor name in config: '{trimmed}'"
            )));
        }
        spec.config
            .validate()
            .map_err(|e| ApiError::BadRequest(format!("{trimmed}: {e}")))?;
    }

    let existing_rows: Vec<ExistingMonitorRow> = sqlx::query_as(
        r#"
        SELECT id, name, monitor_type, config, interval_secs, timeout_ms, retries,
               quorum_min_regions, confirm_failures, assigned_regions, tags, paused
        FROM monitors
        WHERE org_id = $1
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    let mut existing_by_name: HashMap<String, ExistingMonitorRow> = existing_rows
        .into_iter()
        .map(|r| (r.name.to_lowercase(), r))
        .collect();

    let mut created = Vec::new();
    let mut updated = Vec::new();
    let mut unchanged = Vec::new();
    let mut deleted = Vec::new();

    for spec in req.monitors {
        let name = spec.name.trim().to_string();
        let key = name.to_lowercase();
        let mtype = spec.config.monitor_type();
        let config_json = serde_json::to_value(&spec.config)
            .map_err(|e| ApiError::BadRequest(e.to_string()))?;
        let interval = spec.interval_secs.clamp(10, 86_400);
        let timeout = spec.timeout_ms.clamp(500, 60_000);
        let retries = spec.retries.clamp(0, 5);
        let quorum = spec.quorum_min_regions.clamp(1, 20);
        let confirm = spec.confirm_failures.clamp(1, 10);
        let regions: Vec<String> = spec
            .assigned_regions
            .iter()
            .map(|r| r.trim().to_lowercase())
            .filter(|r| !r.is_empty())
            .collect();

        if let Some(prev) = existing_by_name.remove(&key) {
            let changed = prev.monitor_type != mtype.as_str()
                || prev.config != config_json
                || prev.interval_secs != interval
                || prev.timeout_ms != timeout
                || prev.retries != retries
                || prev.quorum_min_regions != quorum
                || prev.confirm_failures != confirm
                || prev.assigned_regions != regions
                || prev.tags != spec.tags
                || prev.paused != spec.paused;

            if changed {
                if !req.dry_run {
                    sqlx::query(
                        r#"
                        UPDATE monitors
                        SET monitor_type = $2, config = $3, interval_secs = $4, timeout_ms = $5,
                            retries = $6, quorum_min_regions = $7, confirm_failures = $8,
                            assigned_regions = $9, tags = $10, paused = $11,
                            revision = revision + 1, updated_at = NOW()
                        WHERE id = $1
                        "#,
                    )
                    .bind(prev.id)
                    .bind(mtype.as_str())
                    .bind(&config_json)
                    .bind(interval)
                    .bind(timeout)
                    .bind(retries)
                    .bind(quorum)
                    .bind(confirm)
                    .bind(&regions)
                    .bind(&spec.tags)
                    .bind(spec.paused)
                    .execute(&state.pool)
                    .await?;
                }
                updated.push(name);
            } else {
                unchanged.push(name);
            }
        } else {
            if !req.dry_run {
                let heartbeat_token = if mtype.is_passive() {
                    Some(generate_token("pghb"))
                } else {
                    None
                };
                sqlx::query(
                    r#"
                    INSERT INTO monitors (
                        org_id, name, monitor_type, config, interval_secs, timeout_ms,
                        retries, quorum_min_regions, confirm_failures, assigned_regions,
                        tags, paused, heartbeat_token
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                    "#,
                )
                .bind(&org_id)
                .bind(&name)
                .bind(mtype.as_str())
                .bind(&config_json)
                .bind(interval)
                .bind(timeout)
                .bind(retries)
                .bind(quorum)
                .bind(confirm)
                .bind(&regions)
                .bind(&spec.tags)
                .bind(spec.paused)
                .bind(&heartbeat_token)
                .execute(&state.pool)
                .await?;
            }
            created.push(name);
        }
    }

    if req.prune {
        for (_, leftover) in existing_by_name {
            if !req.dry_run {
                sqlx::query("DELETE FROM monitors WHERE id = $1")
                    .bind(leftover.id)
                    .execute(&state.pool)
                    .await?;
            }
            deleted.push(leftover.name);
        }
        deleted.sort();
    }

    if !req.dry_run && (!created.is_empty() || !updated.is_empty() || !deleted.is_empty()) {
        state.hub.sync_all_workers(&state.pool).await;
    }

    Ok(Json(ApplyConfigReport {
        dry_run: req.dry_run,
        created,
        updated,
        unchanged,
        deleted,
    }))
}

#[derive(Debug, Deserialize)]
pub struct ImportMonitorsRequest {
    #[serde(default = "default_import_format")]
    pub format: String, // "auto" | "uptime_kuma" | "uptimekit" | "uptime"
    pub payload: serde_json::Value,
    #[serde(default)]
    pub dry_run: bool,
}

fn default_import_format() -> String {
    "auto".into()
}

#[derive(Debug, Serialize)]
pub struct ImportMonitorsResponse {
    pub format_detected: String,
    pub dry_run: bool,
    pub imported_count: usize,
    pub monitors: Vec<DeclarativeMonitorSpec>,
    pub skipped: Vec<ImportSkippedItem>,
}

pub async fn import_monitors(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<ImportMonitorsRequest>,
) -> ApiResult<Json<ImportMonitorsResponse>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    let (format_detected, parsed, mut skipped) =
        parse_imported_monitors(&req.format, &req.payload).map_err(ApiError::BadRequest)?;

    let existing_names: HashSet<String> =
        sqlx::query_scalar::<_, String>("SELECT name FROM monitors WHERE org_id = $1")
            .bind(&org_id)
            .fetch_all(&state.pool)
            .await?
            .into_iter()
            .map(|n| n.trim().to_lowercase())
            .collect();
    let valid = skip_duplicate_names(parsed, &existing_names, &mut skipped);

    let mut imported_count = 0usize;
    if !req.dry_run {
        for spec in &valid {
            let mtype = spec.config.monitor_type();
            let config_json = serde_json::to_value(&spec.config)
                .map_err(|e| ApiError::BadRequest(e.to_string()))?;
            let heartbeat_token = if mtype.is_passive() {
                Some(generate_token("pghb"))
            } else {
                None
            };
            sqlx::query(
                r#"
                INSERT INTO monitors (
                    org_id, name, monitor_type, config, interval_secs, timeout_ms,
                    retries, quorum_min_regions, confirm_failures, assigned_regions,
                    tags, paused, heartbeat_token
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                "#,
            )
            .bind(&org_id)
            .bind(spec.name.trim())
            .bind(mtype.as_str())
            .bind(&config_json)
            .bind(spec.interval_secs.clamp(10, 86_400))
            .bind(spec.timeout_ms.clamp(500, 60_000))
            .bind(spec.retries.clamp(0, 5))
            .bind(spec.quorum_min_regions.clamp(1, 20))
            .bind(spec.confirm_failures.clamp(1, 10))
            .bind(&spec.assigned_regions)
            .bind(&spec.tags)
            .bind(spec.paused)
            .bind(&heartbeat_token)
            .execute(&state.pool)
            .await?;
            imported_count += 1;
        }
        if imported_count > 0 {
            state.hub.sync_all_workers(&state.pool).await;
        }
    }

    Ok(Json(ImportMonitorsResponse {
        format_detected,
        dry_run: req.dry_run,
        imported_count,
        monitors: valid,
        skipped,
    }))
}
