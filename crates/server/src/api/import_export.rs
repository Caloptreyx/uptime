use crate::AppState;
use crate::api::monitors::generate_token;
use crate::auth::{AuthContext, OrgRole, hash_api_token};
use crate::error::{ApiError, ApiResult};
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use pulsegrid_shared::{
    DnsConfig, GrpcConfig, HeartbeatConfig, HttpConfig, HttpJsonConfig, HttpKeywordConfig,
    IcmpConfig, JsonAssertion, JsonAssertionOp, MinecraftJavaConfig, MonitorConfig,
    SourceA2sConfig, TcpConfig, TlsConfig,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Organization API Tokens (for CLI, CI/CD, and Terraform declarative sync)
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ApiTokenDto {
    pub id: Uuid,
    pub name: String,
    pub token_prefix: String,
    pub role: String,
    pub last_used_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateApiTokenRequest {
    pub name: String,
    #[serde(default = "default_token_role")]
    pub role: String,
    pub expires_in_days: Option<i64>,
}

fn default_token_role() -> String {
    "admin".into()
}

#[derive(Debug, Serialize)]
pub struct CreateApiTokenResponse {
    pub token: ApiTokenDto,
    pub raw_token: String,
}

pub async fn list_api_tokens(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<ApiTokenDto>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    let rows: Vec<ApiTokenDto> = sqlx::query_as(
        r#"
        SELECT id, name, token_prefix, role, last_used_at, expires_at, created_at
        FROM api_tokens
        WHERE org_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn create_api_token(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateApiTokenRequest>,
) -> ApiResult<Json<CreateApiTokenResponse>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;
    // Tokens act as their creator's membership (see `authenticate_api_token`), so a server admin
    // must join the organization before issuing one for it.
    let Some(creator_role) = auth.org_role(&org_id) else {
        return Err(ApiError::BadRequest(
            "join this organization before creating an API token for it".into(),
        ));
    };

    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::BadRequest("token name is required".into()));
    }
    let role = match req.role.trim().to_lowercase().as_str() {
        "member" | "read" => OrgRole::Member,
        "admin" => OrgRole::Admin,
        "owner" => OrgRole::Owner,
        other => {
            return Err(ApiError::BadRequest(format!(
                "unknown token role '{other}'; use member, admin or owner"
            )));
        }
    };
    if role > creator_role {
        return Err(ApiError::Forbidden(format!(
            "you cannot create a token with a higher role than your own ({})",
            creator_role.as_str()
        )));
    }
    let role = role.as_str();

    let expires_at = match req.expires_in_days {
        None => None,
        Some(days @ 1..=3650) => Some(Utc::now() + chrono::Duration::days(days)),
        Some(_) => {
            return Err(ApiError::BadRequest(
                "expires_in_days must be between 1 and 3650, or omitted for a token that never expires"
                    .into(),
            ));
        }
    };

    let raw_token = generate_token("pgk");
    let token_hash = hash_api_token(&raw_token);
    let token_prefix: String = raw_token.chars().take(12).collect();

    let token: ApiTokenDto = sqlx::query_as(
        r#"
        INSERT INTO api_tokens (org_id, user_id, name, token_hash, token_prefix, role, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, token_prefix, role, last_used_at, expires_at, created_at
        "#,
    )
    .bind(&org_id)
    .bind(&auth.user.id)
    .bind(name)
    .bind(&token_hash)
    .bind(&token_prefix)
    .bind(role)
    .bind(expires_at)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(CreateApiTokenResponse { token, raw_token }))
}

pub async fn delete_api_token(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String = sqlx::query_scalar("SELECT org_id FROM api_tokens WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    sqlx::query("DELETE FROM api_tokens WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

// ---------------------------------------------------------------------------
// Declarative Config Export & Apply (GitOps / Terraform / CLI Sync)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeclarativeMonitorSpec {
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
    pub paused: bool,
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

#[derive(Debug, Serialize, Deserialize)]
pub struct DeclarativeConfigDocument {
    pub version: u32,
    pub exported_at: Option<DateTime<Utc>>,
    pub monitors: Vec<DeclarativeMonitorSpec>,
}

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

// ---------------------------------------------------------------------------
// Uptime Kuma, UptimeKit & native Uptime JSON Importer
// ---------------------------------------------------------------------------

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
pub struct ImportSkippedItem {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct ImportMonitorsResponse {
    pub format_detected: String,
    pub dry_run: bool,
    pub imported_count: usize,
    pub monitors: Vec<DeclarativeMonitorSpec>,
    pub skipped: Vec<ImportSkippedItem>,
}

pub fn parse_imported_monitors(
    requested_format: &str,
    payload: &serde_json::Value,
) -> Result<(String, Vec<DeclarativeMonitorSpec>, Vec<ImportSkippedItem>), String> {
    let format = match requested_format.trim().to_lowercase().as_str() {
        "uptime_kuma" | "kuma" => "uptime_kuma".to_string(),
        "uptimekit" => "uptimekit".to_string(),
        "uptime" | "pulsegrid" => "uptime".to_string(),
        _ => detect_import_format(payload)?,
    };

    let mut valid = Vec::new();
    let mut skipped = Vec::new();

    match format.as_str() {
        "uptime" | "pulsegrid" => {
            let list = payload
                .get("monitors")
                .and_then(|v| v.as_array())
                .or_else(|| payload.as_array())
                .ok_or_else(|| "expected an Uptime JSON object with 'monitors' array".to_string())?;

            for (idx, item) in list.iter().enumerate() {
                match serde_json::from_value::<DeclarativeMonitorSpec>(item.clone()) {
                    Ok(spec) => match spec.config.validate() {
                        Ok(()) => valid.push(spec),
                        Err(e) => skipped.push(ImportSkippedItem {
                            name: spec.name,
                            reason: e.to_string(),
                        }),
                    },
                    Err(e) => skipped.push(ImportSkippedItem {
                        name: item
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(String::from)
                            .unwrap_or_else(|| format!("Monitor #{}", idx + 1)),
                        reason: format!("invalid Uptime monitor schema: {e}"),
                    }),
                }
            }
        }
        "uptime_kuma" => {
            let list = payload
                .get("monitorList")
                .and_then(|v| v.as_array())
                .or_else(|| payload.as_array())
                .ok_or_else(|| "expected Uptime Kuma JSON with 'monitorList' array".to_string())?;

            for (idx, item) in list.iter().enumerate() {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| format!("Kuma Monitor #{}", idx + 1));

                match convert_uptime_kuma_item(&name, item) {
                    Ok(spec) => match spec.config.validate() {
                        Ok(()) => valid.push(spec),
                        Err(e) => skipped.push(ImportSkippedItem {
                            name,
                            reason: e.to_string(),
                        }),
                    },
                    Err(reason) => skipped.push(ImportSkippedItem { name, reason }),
                }
            }
        }
        "uptimekit" => {
            let list = payload
                .get("monitors")
                .and_then(|v| v.as_array())
                .or_else(|| payload.as_array())
                .ok_or_else(|| "expected UptimeKit JSON with 'monitors' array".to_string())?;

            for (idx, item) in list.iter().enumerate() {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| format!("UptimeKit Monitor #{}", idx + 1));

                match convert_uptimekit_item(&name, item) {
                    Ok(spec) => match spec.config.validate() {
                        Ok(()) => valid.push(spec),
                        Err(e) => skipped.push(ImportSkippedItem {
                            name,
                            reason: e.to_string(),
                        }),
                    },
                    Err(reason) => skipped.push(ImportSkippedItem { name, reason }),
                }
            }
        }
        other => return Err(format!("unsupported import format '{other}'")),
    }

    Ok((format, valid, skipped))
}

fn detect_import_format(payload: &serde_json::Value) -> Result<String, String> {
    if payload.get("monitorList").and_then(|v| v.as_array()).is_some() {
        return Ok("uptime_kuma".into());
    }
    if let Some(arr) = payload.get("monitors").and_then(|v| v.as_array()) {
        if let Some(first) = arr.first() {
            if first.get("config").and_then(|c| c.get("type")).is_some() {
                return Ok("uptime".into());
            }
        }
        if payload.get("version").and_then(|v| v.as_u64()).is_some() {
            return Ok("uptime".into());
        }
        return Ok("uptimekit".into());
    }
    if let Some(arr) = payload.as_array() {
        if let Some(first) = arr.first() {
            if first.get("config").and_then(|c| c.get("type")).is_some() {
                return Ok("uptime".into());
            }
            if first.get("maxretries").is_some() || first.get("accepted_statuscodes").is_some() {
                return Ok("uptime_kuma".into());
            }
            return Ok("uptimekit".into());
        }
        return Ok("uptime".into());
    }
    Err("could not detect import format; expected Uptime Kuma, UptimeKit, or Uptime JSON".into())
}

fn parse_status_codes(val: Option<&serde_json::Value>) -> Vec<u16> {
    let mut codes = Vec::new();
    if let Some(arr) = val.and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(n) = item.as_u64() {
                codes.push(n as u16);
            } else if let Some(s) = item.as_str() {
                if let Some((start, end)) = s.split_once('-') {
                    if let (Ok(a), Ok(b)) = (start.parse::<u16>(), end.parse::<u16>()) {
                        if a == 200 && b == 299 {
                            codes.extend([200, 201, 202, 204]);
                        } else if a <= b && (b - a) <= 20 {
                            codes.extend(a..=b);
                        } else {
                            codes.push(a);
                        }
                    }
                } else if let Ok(code) = s.parse::<u16>() {
                    codes.push(code);
                }
            }
        }
    }
    if codes.is_empty() {
        vec![200, 201, 202, 204, 301, 302]
    } else {
        codes.sort_unstable();
        codes.dedup();
        codes
    }
}

fn parse_headers_map(val: Option<&serde_json::Value>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Some(v) = val else { return map };
    if let Some(obj) = v.as_object() {
        for (k, hv) in obj {
            if let Some(s) = hv.as_str() {
                map.insert(k.clone(), s.to_string());
            }
        }
    } else if let Some(s) = v.as_str() {
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(s) {
            return parse_headers_map(Some(&parsed));
        }
    }
    map
}

fn extract_tags(val: Option<&serde_json::Value>) -> Vec<String> {
    let Some(arr) = val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|t| {
            t.as_str()
                .map(String::from)
                .or_else(|| t.get("name").and_then(|n| n.as_str()).map(String::from))
        })
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Kuma keeps HTTP basic auth in dedicated fields rather than in `headers`; carry it over as an
/// `Authorization` header so imported checks keep authenticating.
fn kuma_headers(item: &serde_json::Value) -> BTreeMap<String, String> {
    use base64::Engine as _;

    let mut headers = parse_headers_map(item.get("headers"));
    let basic_user = item
        .get("basic_auth_user")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
    let is_basic = item.get("authMethod").and_then(|v| v.as_str()) == Some("basic");
    let has_auth_header = headers.keys().any(|k| k.eq_ignore_ascii_case("authorization"));
    if let (true, Some(user), false) = (is_basic, basic_user, has_auth_header) {
        let pass = item
            .get("basic_auth_pass")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let encoded = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
        headers.insert("Authorization".into(), format!("Basic {encoded}"));
    }
    headers
}

fn convert_uptime_kuma_item(
    name: &str,
    item: &serde_json::Value,
) -> Result<DeclarativeMonitorSpec, String> {
    let raw_type = item
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("http")
        .to_lowercase();
    let interval_secs = item
        .get("interval")
        .and_then(|v| v.as_i64())
        .unwrap_or(60)
        .clamp(10, 86_400) as i32;
    // Kuma stores the timeout in seconds, often as a float (e.g. 48 or 24.0).
    let timeout_ms = item
        .get("timeout")
        .and_then(|v| v.as_f64())
        .filter(|s| *s > 0.0)
        .map(|s| ((s * 1000.0).round() as i64).clamp(1000, 60_000) as i32)
        .unwrap_or(10_000);
    let retries = item
        .get("maxretries")
        .and_then(|v| v.as_i64())
        .unwrap_or(1)
        .clamp(0, 5) as i16;
    let paused = item
        .get("active")
        .and_then(|v| v.as_bool())
        .map(|a| !a)
        .unwrap_or(false);
    let tags = extract_tags(item.get("tags"));

    let make_http = || -> Result<HttpConfig, String> {
        let url = item
            .get("url")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "missing url".to_string())?;
        Ok(HttpConfig {
            url: url.trim().to_string(),
            method: item
                .get("method")
                .and_then(|v| v.as_str())
                .unwrap_or("GET")
                .to_uppercase(),
            headers: kuma_headers(item),
            body: item
                .get("body")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from),
            expected_status_codes: parse_status_codes(item.get("accepted_statuscodes")),
            follow_redirects: item.get("maxredirects").and_then(|v| v.as_i64()).unwrap_or(10) > 0,
            verify_tls: !item.get("ignoreTls").and_then(|v| v.as_bool()).unwrap_or(false),
            degraded_latency_ms: None,
            check_tls_expiry_days: if item
                .get("expiryNotification")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                Some(14)
            } else {
                None
            },
        })
    };

    let config = match raw_type.as_str() {
        "http" => MonitorConfig::Http(make_http()?),
        "keyword" => {
            let http = make_http()?;
            let keyword = item
                .get("keyword")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing keyword".to_string())?
                .to_string();
            MonitorConfig::HttpKeyword(HttpKeywordConfig {
                http,
                keyword,
                invert: item
                    .get("invertKeyword")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                case_sensitive: false,
                is_regex: false,
            })
        }
        "json-query" => {
            let http = make_http()?;
            let path = item
                .get("jsonPath")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim_start_matches("$.")
                .trim_start_matches('$')
                .to_string();
            let expected = item
                .get("expectedValue")
                .cloned()
                .filter(|v| !v.is_null());
            let op = if expected.is_some() {
                JsonAssertionOp::Eq
            } else {
                JsonAssertionOp::Exists
            };
            MonitorConfig::HttpJson(HttpJsonConfig {
                http,
                assertions: vec![JsonAssertion { path, op, expected }],
            })
        }
        "port" | "tcp" => {
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .trim()
                .to_string();
            let port = item
                .get("port")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "missing port".to_string())? as u16;
            MonitorConfig::Tcp(TcpConfig {
                host,
                port,
                use_tls: false,
                send: None,
                expect: None,
            })
        }
        "ping" => {
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .trim()
                .to_string();
            MonitorConfig::Icmp(IcmpConfig {
                host,
                count: 3,
                max_packet_loss_pct: None,
            })
        }
        "dns" => {
            let hostname = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .trim()
                .to_string();
            let record_type = item
                .get("dns_resolve_type")
                .and_then(|v| v.as_str())
                .unwrap_or("A")
                .to_uppercase();
            let nameserver = item
                .get("dns_resolve_server")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| {
                    if s.contains(':') {
                        s.to_string()
                    } else {
                        format!("{s}:53")
                    }
                });
            MonitorConfig::Dns(DnsConfig {
                hostname,
                record_type,
                nameserver,
                expected_value: None,
            })
        }
        "push" => MonitorConfig::Heartbeat(HeartbeatConfig {
            expected_interval_secs: interval_secs.max(30) as u64,
            grace_secs: 60,
            description: item
                .get("description")
                .and_then(|v| v.as_str())
                .map(String::from),
        }),
        "grpc-keyword" => {
            let endpoint = item
                .get("grpcUrl")
                .or_else(|| item.get("url"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing grpcUrl".to_string())?
                .to_string();
            MonitorConfig::Grpc(GrpcConfig {
                endpoint,
                service: item
                    .get("grpcServiceName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                verify_tls: true,
            })
        }
        "steam" => {
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .to_string();
            let port = item.get("port").and_then(|v| v.as_u64()).unwrap_or(27015) as u16;
            MonitorConfig::SourceA2s(SourceA2sConfig {
                host,
                port,
                expected_map: None,
                expected_name: None,
            })
        }
        "gamedig" => {
            let game = item
                .get("game")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let host = item
                .get("hostname")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .to_string();
            let port = item.get("port").and_then(|v| v.as_u64());
            if game.contains("minecraft") {
                MonitorConfig::MinecraftJava(MinecraftJavaConfig {
                    host,
                    port: port.unwrap_or(25565) as u16,
                    expected_motd: None,
                    min_players: None,
                })
            } else {
                MonitorConfig::SourceA2s(SourceA2sConfig {
                    host,
                    port: port.unwrap_or(27015) as u16,
                    expected_map: None,
                    expected_name: None,
                })
            }
        }
        "group" => {
            return Err(
                "Uptime Kuma groups are folders, not checks; the monitors inside them import on their own"
                    .into(),
            );
        }
        other => return Err(format!("Uptime Kuma type '{other}' is not supported for import")),
    };

    Ok(DeclarativeMonitorSpec {
        name: name.to_string(),
        config,
        interval_secs,
        timeout_ms,
        retries,
        quorum_min_regions: 1,
        confirm_failures: 2,
        assigned_regions: Vec::new(),
        tags,
        paused,
    })
}

fn convert_uptimekit_item(
    name: &str,
    item: &serde_json::Value,
) -> Result<DeclarativeMonitorSpec, String> {
    let raw_type = item
        .get("type")
        .or_else(|| item.get("monitorType"))
        .and_then(|v| v.as_str())
        .unwrap_or("http")
        .to_lowercase();
    let cfg = item.get("config").unwrap_or(item);
    let interval_secs = item
        .get("interval")
        .or_else(|| item.get("intervalSeconds"))
        .and_then(|v| v.as_i64())
        .unwrap_or(60)
        .clamp(10, 86_400) as i32;
    let timeout_ms = item
        .get("timeout")
        .and_then(|v| v.as_i64())
        .map(|v| if v < 200 { v * 1000 } else { v })
        .unwrap_or(10_000)
        .clamp(500, 60_000) as i32;
    let paused = item
        .get("paused")
        .and_then(|v| v.as_bool())
        .or_else(|| item.get("active").and_then(|v| v.as_bool()).map(|a| !a))
        .unwrap_or(false);
    let tags = extract_tags(item.get("tags"));

    let make_http = || -> Result<HttpConfig, String> {
        let url = cfg
            .get("url")
            .or_else(|| item.get("url"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "missing url".to_string())?;
        Ok(HttpConfig {
            url: url.trim().to_string(),
            method: cfg
                .get("method")
                .or_else(|| item.get("method"))
                .and_then(|v| v.as_str())
                .unwrap_or("GET")
                .to_uppercase(),
            headers: parse_headers_map(cfg.get("headers").or_else(|| item.get("headers"))),
            body: cfg
                .get("body")
                .or_else(|| item.get("body"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from),
            expected_status_codes: parse_status_codes(
                cfg.get("acceptedStatusCodes")
                    .or_else(|| cfg.get("expectedStatusCodes"))
                    .or_else(|| item.get("acceptedStatusCodes")),
            ),
            follow_redirects: cfg
                .get("followRedirects")
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            verify_tls: cfg
                .get("checkSsl")
                .or_else(|| cfg.get("verifyTls"))
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            degraded_latency_ms: None,
            check_tls_expiry_days: None,
        })
    };

    let config = match raw_type.as_str() {
        "http" | "https" | "http_json" | "json" => {
            if raw_type == "json" || raw_type == "http_json" {
                let http = make_http()?;
                let path = cfg
                    .get("jsonPath")
                    .or_else(|| cfg.get("path"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("status")
                    .trim_start_matches("$.")
                    .to_string();
                let expected = cfg.get("expectedValue").cloned().filter(|v| !v.is_null());
                let op = if expected.is_some() {
                    JsonAssertionOp::Eq
                } else {
                    JsonAssertionOp::Exists
                };
                MonitorConfig::HttpJson(HttpJsonConfig {
                    http,
                    assertions: vec![JsonAssertion { path, op, expected }],
                })
            } else {
                MonitorConfig::Http(make_http()?)
            }
        }
        "keyword" | "http_keyword" => {
            let http = make_http()?;
            let keyword = cfg
                .get("keyword")
                .or_else(|| item.get("keyword"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing keyword".to_string())?
                .to_string();
            MonitorConfig::HttpKeyword(HttpKeywordConfig {
                http,
                keyword,
                invert: cfg.get("invert").and_then(|v| v.as_bool()).unwrap_or(false),
                case_sensitive: false,
                is_regex: false,
            })
        }
        "tcp" | "port" => {
            let host = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .or_else(|| item.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing host".to_string())?
                .to_string();
            let port = cfg
                .get("port")
                .or_else(|| item.get("port"))
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "missing port".to_string())? as u16;
            MonitorConfig::Tcp(TcpConfig {
                host,
                port,
                use_tls: cfg.get("tls").and_then(|v| v.as_bool()).unwrap_or(false),
                send: None,
                expect: None,
            })
        }
        "ping" | "icmp" => {
            let host = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .or_else(|| item.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing host".to_string())?
                .to_string();
            MonitorConfig::Icmp(IcmpConfig {
                host,
                count: 3,
                max_packet_loss_pct: None,
            })
        }
        "dns" => {
            let hostname = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .or_else(|| item.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing hostname".to_string())?
                .to_string();
            let record_type = cfg
                .get("recordType")
                .or_else(|| cfg.get("record_type"))
                .and_then(|v| v.as_str())
                .unwrap_or("A")
                .to_uppercase();
            MonitorConfig::Dns(DnsConfig {
                hostname,
                record_type,
                nameserver: None,
                expected_value: cfg
                    .get("expectedValue")
                    .and_then(|v| v.as_str())
                    .map(String::from),
            })
        }
        "ssl" | "tls" => {
            let host = cfg
                .get("hostname")
                .or_else(|| cfg.get("host"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing host".to_string())?
                .to_string();
            let port = cfg.get("port").and_then(|v| v.as_u64()).unwrap_or(443) as u16;
            MonitorConfig::Tls(TlsConfig {
                host,
                port,
                sni: None,
                warn_days: 14,
                critical_days: 3,
            })
        }
        "heartbeat" | "push" => MonitorConfig::Heartbeat(HeartbeatConfig {
            expected_interval_secs: interval_secs.max(30) as u64,
            grace_secs: 60,
            description: None,
        }),
        other => return Err(format!("UptimeKit type '{other}' is not supported for import")),
    };

    Ok(DeclarativeMonitorSpec {
        name: name.to_string(),
        config,
        interval_secs,
        timeout_ms,
        retries: 1,
        quorum_min_regions: 1,
        confirm_failures: 2,
        assigned_regions: Vec::new(),
        tags,
        paused,
    })
}

/// Moves specs whose name is blank, already exists in the organization, or repeats an earlier
/// entry of the same file into `skipped`, so importing a backup twice never creates duplicate
/// monitors (which would also break `config/apply`, keyed by name).
fn skip_duplicate_names(
    specs: Vec<DeclarativeMonitorSpec>,
    existing_names: &HashSet<String>,
    skipped: &mut Vec<ImportSkippedItem>,
) -> Vec<DeclarativeMonitorSpec> {
    let mut seen = HashSet::new();
    let mut kept = Vec::with_capacity(specs.len());
    for spec in specs {
        let key = spec.name.trim().to_lowercase();
        let reason = if key.is_empty() {
            Some("monitor name is required")
        } else if existing_names.contains(&key) {
            Some("a monitor with this name already exists in this organization")
        } else if !seen.insert(key) {
            Some("another monitor in this file has the same name")
        } else {
            None
        };
        match reason {
            Some(reason) => skipped.push(ImportSkippedItem {
                name: spec.name,
                reason: reason.into(),
            }),
            None => kept.push(spec),
        }
    }
    kept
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_uptime_kuma_backup_json() {
        let kuma = serde_json::json!({
            "version": "1.23.13",
            "monitorList": [
                {
                    "name": "Marketing Site",
                    "type": "http",
                    "url": "https://example.com",
                    "interval": 30,
                    "maxretries": 2,
                    "accepted_statuscodes": ["200-299"],
                    "active": true,
                    "tags": [{ "name": "prod" }]
                },
                {
                    "name": "Postgres Primary",
                    "type": "port",
                    "hostname": "10.0.0.5",
                    "port": 5432,
                    "interval": 60,
                    "active": true
                },
                {
                    "name": "Nightly Cron",
                    "type": "push",
                    "interval": 3600,
                    "active": true
                }
            ]
        });

        let (fmt, valid, skipped) = parse_imported_monitors("auto", &kuma).unwrap();
        assert_eq!(fmt, "uptime_kuma");
        assert!(skipped.is_empty());
        assert_eq!(valid.len(), 3);
        assert_eq!(valid[0].name, "Marketing Site");
        assert_eq!(valid[0].tags, vec!["prod"]);
        assert!(matches!(valid[1].config, MonitorConfig::Tcp(_)));
        assert!(matches!(valid[2].config, MonitorConfig::Heartbeat(_)));
    }

    #[test]
    fn imports_uptimekit_json() {
        let kit = serde_json::json!({
            "monitors": [
                {
                    "name": "API Health",
                    "type": "keyword",
                    "url": "https://api.example.com/health",
                    "keyword": "ok",
                    "interval": 30
                },
                {
                    "name": "Edge DNS",
                    "type": "dns",
                    "config": { "hostname": "example.com", "recordType": "A" },
                    "interval": 120
                }
            ]
        });

        let (fmt, valid, skipped) = parse_imported_monitors("auto", &kit).unwrap();
        assert_eq!(fmt, "uptimekit");
        assert!(skipped.is_empty());
        assert_eq!(valid.len(), 2);
        assert!(matches!(valid[0].config, MonitorConfig::HttpKeyword(_)));
        assert!(matches!(valid[1].config, MonitorConfig::Dns(_)));
    }

    #[test]
    fn kuma_import_keeps_float_timeouts_and_basic_auth() {
        let kuma = serde_json::json!({
            "monitorList": [
                {
                    "name": "Admin panel",
                    "type": "http",
                    "url": "https://admin.example.com",
                    "timeout": 24.5,
                    "maxretries": 0,
                    "authMethod": "basic",
                    "basic_auth_user": "ops",
                    "basic_auth_pass": "s3cret"
                },
                { "name": "Production", "type": "group" }
            ]
        });

        let (_, valid, skipped) = parse_imported_monitors("uptime_kuma", &kuma).unwrap();
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].timeout_ms, 24_500);
        let MonitorConfig::Http(http) = &valid[0].config else {
            panic!("expected an HTTP monitor");
        };
        assert_eq!(
            http.headers.get("Authorization").map(String::as_str),
            Some("Basic b3BzOnMzY3JldA==")
        );
        assert_eq!(skipped.len(), 1);
        assert!(skipped[0].reason.contains("groups are folders"));
    }

    #[test]
    fn import_skips_existing_and_repeated_names() {
        let doc = serde_json::json!({
            "version": 1,
            "monitors": [
                { "name": "Docs", "config": { "type": "tcp", "host": "example.com", "port": 443 } },
                { "name": "API", "config": { "type": "tcp", "host": "example.com", "port": 443 } },
                { "name": "api ", "config": { "type": "tcp", "host": "example.com", "port": 80 } }
            ]
        });
        let (fmt, parsed, mut skipped) = parse_imported_monitors("auto", &doc).unwrap();
        assert_eq!(fmt, "uptime");

        let existing: HashSet<String> = ["docs".to_string()].into_iter().collect();
        let kept = skip_duplicate_names(parsed, &existing, &mut skipped);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].name, "API");
        assert_eq!(skipped.len(), 2);
        assert!(skipped[0].reason.contains("already exists"));
        assert!(skipped[1].reason.contains("same name"));
    }
}
