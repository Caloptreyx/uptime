//! Declarative config export/apply and the monitor importer endpoint.
//!
//! Roles: export needs Member (the same data the monitor list shows); apply (including the
//! CLI's `diff`, a dry-run apply) and import need Admin because they can create and delete
//! monitors in bulk.

use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::routes::monitors::{
    MonitorFields, MonitorPatch, delete_monitor_row, insert_monitor, update_monitor_row,
};
use crate::services::declarative::{
    DeclarativeConfigDocument, DeclarativeMonitorSpec, ImportSkippedItem, duplicate_names,
    name_key, parse_imported_monitors, skip_duplicate_names,
};
use crate::state::AppState;
use axum::Json;
use axum::extract::State;
use chrono::Utc;
use pulsegrid_shared::MonitorConfig;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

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
    let org_id = auth.active_org(OrgRole::Member)?;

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
    let org_id = auth.active_org(OrgRole::Admin)?;

    // Validate and normalize every desired monitor up front so apply is atomic against
    // invalid inputs and compares exactly what would be stored.
    let mut seen_names = HashSet::new();
    let mut desired = Vec::with_capacity(req.monitors.len());
    for spec in &req.monitors {
        let trimmed = spec.name.trim();
        if trimmed.is_empty() {
            return Err(ApiError::BadRequest(
                "every monitor must have a non-empty name".into(),
            ));
        }
        if !seen_names.insert(name_key(trimmed)) {
            return Err(ApiError::BadRequest(format!(
                "duplicate monitor name in config: '{trimmed}'"
            )));
        }
        let fields = MonitorFields::new(&spec.config, &spec.assigned_regions, &spec.tags)
            .map_err(|e| ApiError::BadRequest(format!("{trimmed}: {e}")))?
            .schedule(
                spec.interval_secs,
                spec.timeout_ms,
                spec.retries,
                spec.quorum_min_regions,
                spec.confirm_failures,
            );
        desired.push((trimmed.to_string(), spec.paused, fields));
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

    // Monitors are matched by name; existing monitors sharing a name cannot be told apart, so
    // refuse instead of silently updating or pruning only one of them.
    let ambiguous: Vec<String> = duplicate_names(existing_rows.iter().map(|r| r.name.as_str()))
        .into_iter()
        .filter(|k| req.prune || seen_names.contains(k))
        .collect();
    if !ambiguous.is_empty() {
        return Err(ApiError::Conflict(format!(
            "several existing monitors share the name(s) {}; rename them so each name is unique before applying",
            ambiguous.join(", ")
        )));
    }

    let mut existing_by_name: HashMap<String, ExistingMonitorRow> = existing_rows
        .into_iter()
        .map(|r| (name_key(&r.name), r))
        .collect();

    let mut created = Vec::new();
    let mut updated = Vec::new();
    let mut unchanged = Vec::new();
    let mut deleted = Vec::new();

    // A dry run never commits, so the transaction is simply rolled back when dropped.
    let mut tx = state.pool.begin().await?;
    for (name, paused, fields) in desired {
        if let Some(prev) = existing_by_name.remove(&name_key(&name)) {
            let changed = prev.monitor_type != fields.monitor_type.as_str()
                || prev.config != fields.config
                || prev.interval_secs != fields.interval_secs
                || prev.timeout_ms != fields.timeout_ms
                || prev.retries != fields.retries
                || prev.quorum_min_regions != fields.quorum_min_regions
                || prev.confirm_failures != fields.confirm_failures
                || prev.assigned_regions != fields.assigned_regions
                || prev.tags != fields.tags
                || prev.paused != paused;

            if changed {
                if !req.dry_run {
                    let patch = MonitorPatch {
                        name: None,
                        monitor_type: fields.monitor_type.as_str(),
                        config: &fields.config,
                        interval_secs: Some(fields.interval_secs),
                        timeout_ms: Some(fields.timeout_ms),
                        retries: Some(fields.retries),
                        quorum_min_regions: Some(fields.quorum_min_regions),
                        confirm_failures: Some(fields.confirm_failures),
                        assigned_regions: Some(fields.assigned_regions),
                        tags: Some(fields.tags),
                        group_id: None,
                        paused: Some(paused),
                    };
                    update_monitor_row(&mut tx, prev.id, &patch).await?;
                }
                updated.push(name);
            } else {
                unchanged.push(name);
            }
        } else {
            if !req.dry_run {
                insert_monitor(&mut tx, &org_id, &name, None, paused, &fields).await?;
            }
            created.push(name);
        }
    }

    if req.prune {
        for (_, leftover) in existing_by_name {
            if !req.dry_run {
                delete_monitor_row(&mut tx, leftover.id).await?;
            }
            deleted.push(leftover.name);
        }
        deleted.sort();
    }

    if !req.dry_run {
        tx.commit().await?;
        if !created.is_empty() || !updated.is_empty() || !deleted.is_empty() {
            state.hub.sync_org_workers(&state, &org_id).await;
        }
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
    let org_id = auth.active_org(OrgRole::Admin)?;

    let (format_detected, parsed, mut skipped) =
        parse_imported_monitors(&req.format, &req.payload).map_err(ApiError::BadRequest)?;

    let existing_names: HashSet<String> =
        sqlx::query_scalar::<_, String>("SELECT name FROM monitors WHERE org_id = $1")
            .bind(&org_id)
            .fetch_all(&state.pool)
            .await?
            .iter()
            .map(|n| name_key(n))
            .collect();

    // Validate with the same rules as create, so a dry run previews exactly what is imported.
    let mut monitors = Vec::new();
    let mut to_insert = Vec::new();
    for spec in skip_duplicate_names(parsed, &existing_names, &mut skipped) {
        match MonitorFields::new(&spec.config, &spec.assigned_regions, &spec.tags) {
            Ok(fields) => {
                to_insert.push(fields.schedule(
                    spec.interval_secs,
                    spec.timeout_ms,
                    spec.retries,
                    spec.quorum_min_regions,
                    spec.confirm_failures,
                ));
                monitors.push(spec);
            }
            Err(reason) => skipped.push(ImportSkippedItem {
                name: spec.name,
                reason,
            }),
        }
    }

    let mut imported_count = 0usize;
    if !req.dry_run && !monitors.is_empty() {
        let mut tx = state.pool.begin().await?;
        for (spec, fields) in monitors.iter().zip(&to_insert) {
            insert_monitor(
                &mut tx,
                &org_id,
                spec.name.trim(),
                None,
                spec.paused,
                fields,
            )
            .await?;
            imported_count += 1;
        }
        tx.commit().await?;
        state.hub.sync_org_workers(&state, &org_id).await;
    }

    Ok(Json(ImportMonitorsResponse {
        format_detected,
        dry_run: req.dry_run,
        imported_count,
        monitors,
        skipped,
    }))
}
