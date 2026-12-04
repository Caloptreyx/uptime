use crate::auth::{AuthContext, OrgRole};
use crate::crypto::{generate_token, sha256_hex};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct WorkerDto {
    pub id: Uuid,
    pub org_id: Option<String>,
    pub name: String,
    pub region: String,
    pub token_prefix: String,
    pub version: Option<String>,
    pub hostname: Option<String>,
    pub capabilities: serde_json::Value,
    pub online: bool,
    pub active_monitors: i32,
    pub spooled_results: i32,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateWorkerRequest {
    pub name: String,
    pub region: String,
    /// Only Server Admins can set `global: true` to share a probe across all organizations.
    #[serde(default)]
    pub global: bool,
}

#[derive(Debug, Serialize)]
pub struct CreateWorkerResponse {
    pub worker: WorkerDto,
    pub token: String,
    pub docker_command: String,
    pub cli_command: String,
}

pub async fn list_workers(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<WorkerDto>>> {
    let org_id = auth.active_org(OrgRole::Member)?;

    let workers: Vec<WorkerDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, name, region, token_prefix, version, hostname, capabilities,
               online, active_monitors, spooled_results, last_seen_at, created_at
        FROM workers
        WHERE org_id IS NULL OR org_id = $1
        ORDER BY (org_id IS NOT NULL) ASC, region ASC, name ASC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(workers))
}

pub async fn create_worker(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateWorkerRequest>,
) -> ApiResult<Json<CreateWorkerResponse>> {
    if req.name.trim().is_empty() || req.region.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "worker name and region are required".into(),
        ));
    }
    // The region is matched exactly against monitors' assigned regions and is interpolated
    // into the generated `docker run --name` and shell commands, so keep it to a slug.
    let region = req.region.trim();
    let region_ok = region.len() <= 48
        && region
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.');
    if !region_ok {
        return Err(ApiError::BadRequest(
            "region may only use letters, digits, '-', '_' and '.' (for example eu-central)".into(),
        ));
    }
    // Heartbeat pushes are recorded under the region name `heartbeat`; a worker using it could
    // report into that state.
    if region.eq_ignore_ascii_case("heartbeat") {
        return Err(ApiError::BadRequest(
            "the region name `heartbeat` is reserved for heartbeat pushes".into(),
        ));
    }

    let target_org = if req.global {
        auth.require_server_admin()?;
        None
    } else {
        let org_id = auth.active_org(OrgRole::Admin)?;
        Some(org_id)
    };

    let raw_token = generate_token("pgw");
    let token_hash = sha256_hex(&raw_token);
    let token_prefix = raw_token.chars().take(12).collect::<String>();

    let worker: WorkerDto = sqlx::query_as(
        r#"
        INSERT INTO workers (org_id, name, region, token_hash, token_prefix)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, org_id, name, region, token_prefix, version, hostname, capabilities,
                  online, active_monitors, spooled_results, last_seen_at, created_at
        "#,
    )
    .bind(&target_org)
    .bind(req.name.trim())
    .bind(req.region.trim().to_lowercase())
    .bind(token_hash)
    .bind(token_prefix)
    .fetch_one(&state.pool)
    .await?;

    let ws_url = state
        .config
        .public_url
        .replace("https://", "wss://")
        .replace("http://", "ws://")
        + "/ws/probe";

    // The image keeps its result spool at /data; a named volume keeps results captured while
    // the server was unreachable across container recreation.
    let docker_command = format!(
        "docker run -d --restart unless-stopped --name uptime-probe-{region} \\\n  -v uptime-probe-{region}:/data \\\n  -e UPTIME_SERVER_URL=\"{ws_url}\" \\\n  -e UPTIME_WORKER_TOKEN=\"{raw_token}\" \\\n  -e UPTIME_REGION=\"{region}\" \\\n  ghcr.io/caloptreyx/uptime-probe:latest",
        region = worker.region,
    );
    let cli_command = format!(
        "uptime-probe --server-url \"{}\" --token \"{}\" --region \"{}\"",
        ws_url, raw_token, worker.region
    );

    Ok(Json(CreateWorkerResponse {
        worker,
        token: raw_token,
        docker_command,
        cli_command,
    }))
}

pub async fn delete_worker(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: Option<String> = sqlx::query_scalar("SELECT org_id FROM workers WHERE id = $1")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;

    match org_id {
        None => auth.require_server_admin()?,
        Some(oid) => auth.require_org_role(&oid, OrgRole::Admin)?,
    }

    sqlx::query("DELETE FROM workers WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    // A connected session would keep receiving assignments until it next reports.
    state.hub.disconnect(id).await;

    Ok(Json(serde_json::json!({ "deleted": true })))
}
