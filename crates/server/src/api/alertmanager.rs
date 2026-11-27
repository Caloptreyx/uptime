use crate::AppState;
use crate::api::monitors::generate_token;
use crate::auth::{AuthContext, OrgRole};
use crate::error::{ApiError, ApiResult};
use crate::notify::{SubscriberNotice, notify_status_page_subscribers};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::http::header::AUTHORIZATION;
use chrono::{DateTime, Utc};
use pulsegrid_shared::DashboardEvent;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct InboundIntegrationDto {
    pub id: Uuid,
    pub org_id: String,
    pub name: String,
    pub integration_type: String,
    pub token_prefix: String,
    pub auto_resolve: bool,
    pub severity_map: serde_json::Value,
    pub title_template: Option<String>,
    pub default_monitor_id: Option<Uuid>,
    pub enabled: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct InboundIntegrationWithUrl {
    #[serde(flatten)]
    pub integration: InboundIntegrationDto,
    pub webhook_url: String,
}

#[derive(Debug, Serialize)]
pub struct CreateInboundIntegrationResponse {
    pub integration: InboundIntegrationDto,
    pub raw_token: String,
    pub webhook_url: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateAlertManagerIntegrationRequest {
    pub name: String,
    #[serde(default = "default_true")]
    pub auto_resolve: bool,
    pub severity_map: Option<serde_json::Value>,
    pub title_template: Option<String>,
    pub default_monitor_id: Option<Uuid>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

fn default_severity_map() -> serde_json::Value {
    serde_json::json!({
        "critical": "critical",
        "warning": "major",
        "info": "minor"
    })
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub async fn list_alertmanager_integrations(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<InboundIntegrationWithUrl>>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Member)?;

    let rows: Vec<InboundIntegrationDto> = sqlx::query_as(
        r#"
        SELECT id, org_id, name, integration_type, token_prefix, auto_resolve,
               severity_map, title_template, default_monitor_id, enabled, created_at
        FROM inbound_integrations
        WHERE org_id = $1 AND integration_type = 'alertmanager'
        ORDER BY created_at DESC
        "#,
    )
    .bind(&org_id)
    .fetch_all(&state.pool)
    .await?;

    let webhook_url = format!("{}/api/v1/integrations/alertmanager/webhook", state.config.public_url);
    let out = rows
        .into_iter()
        .map(|integration| InboundIntegrationWithUrl {
            integration,
            webhook_url: webhook_url.clone(),
        })
        .collect();

    Ok(Json(out))
}

pub async fn create_alertmanager_integration(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateAlertManagerIntegrationRequest>,
) -> ApiResult<Json<CreateInboundIntegrationResponse>> {
    let org_id = auth.active_org_id()?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::BadRequest("integration name is required".into()));
    }

    let raw_token = generate_token("pgam");
    let token_hash = sha256_hex(&raw_token);
    let token_prefix: String = raw_token.chars().take(12).collect();
    let severity_map = req.severity_map.unwrap_or_else(default_severity_map);
    let title_template = req
        .title_template
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let integration: InboundIntegrationDto = sqlx::query_as(
        r#"
        INSERT INTO inbound_integrations (
            org_id, name, integration_type, token_hash, token_prefix,
            auto_resolve, severity_map, title_template, default_monitor_id, enabled
        )
        VALUES ($1, $2, 'alertmanager', $3, $4, $5, $6, $7, $8, $9)
        RETURNING id, org_id, name, integration_type, token_prefix, auto_resolve,
                  severity_map, title_template, default_monitor_id, enabled, created_at
        "#,
    )
    .bind(&org_id)
    .bind(name)
    .bind(&token_hash)
    .bind(&token_prefix)
    .bind(req.auto_resolve)
    .bind(&severity_map)
    .bind(&title_template)
    .bind(req.default_monitor_id)
    .bind(req.enabled)
    .fetch_one(&state.pool)
    .await?;

    let webhook_url = format!(
        "{}/api/v1/integrations/alertmanager/webhook",
        state.config.public_url
    );

    Ok(Json(CreateInboundIntegrationResponse {
        integration,
        raw_token,
        webhook_url,
    }))
}

pub async fn delete_alertmanager_integration(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<serde_json::Value>> {
    let org_id: String =
        sqlx::query_scalar("SELECT org_id FROM inbound_integrations WHERE id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    auth.require_org_role(&org_id, OrgRole::Admin)?;

    sqlx::query("DELETE FROM inbound_integrations WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

// ---------------------------------------------------------------------------
// Inbound Prometheus AlertManager v4 Webhook Receiver
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct AlertManagerPayload {
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub alerts: Vec<AlertManagerAlert>,
}

#[derive(Debug, Deserialize)]
pub struct AlertManagerAlert {
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
    #[serde(default)]
    pub annotations: BTreeMap<String, String>,
    #[serde(default)]
    pub fingerprint: Option<String>,
    #[serde(default, rename = "generatorURL")]
    pub generator_url: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct IntegrationLookupRow {
    id: Uuid,
    org_id: String,
    auto_resolve: bool,
    severity_map: serde_json::Value,
    title_template: Option<String>,
    default_monitor_id: Option<Uuid>,
}

pub async fn ingest_alertmanager_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<AlertManagerPayload>,
) -> ApiResult<Json<serde_json::Value>> {
    let bearer = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::Unauthorized("missing Authorization: Bearer token".into()))?;

    let token_hash = sha256_hex(bearer);
    let integration: Option<IntegrationLookupRow> = sqlx::query_as(
        r#"
        SELECT id, org_id, auto_resolve, severity_map, title_template, default_monitor_id
        FROM inbound_integrations
        WHERE token_hash = $1 AND integration_type = 'alertmanager' AND enabled = TRUE
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&state.pool)
    .await?;

    let Some(integration) = integration else {
        return Err(ApiError::Unauthorized(
            "invalid or disabled AlertManager token".into(),
        ));
    };

    let mut created = 0u32;
    let mut deduplicated = 0u32;
    let mut resolved = 0u32;
    let top_status = payload.status.as_deref().unwrap_or("firing");

    for alert in &payload.alerts {
        let alert_status = alert
            .status
            .as_deref()
            .unwrap_or(top_status)
            .to_lowercase();
        let fp = compute_fingerprint(alert.fingerprint.as_deref(), &alert.labels);
        let severity = map_alert_severity(&integration.severity_map, &alert.labels);
        let title = render_alert_title(
            integration.title_template.as_deref(),
            &alert.labels,
            &alert.annotations,
        );
        let cause = build_alert_cause(&alert.annotations, &alert.labels, alert.generator_url.as_deref());

        let existing: Option<(Uuid, String, String)> = sqlx::query_as(
            r#"
            SELECT id, title, severity
            FROM incidents
            WHERE org_id = $1 AND fingerprint = $2 AND resolved_at IS NULL
            ORDER BY started_at DESC
            LIMIT 1
            "#,
        )
        .bind(&integration.org_id)
        .bind(&fp)
        .fetch_optional(&state.pool)
        .await?;

        if alert_status == "resolved" {
            if integration.auto_resolve {
                if let Some((inc_id, inc_title, _)) = existing {
                    let _ = sqlx::query(
                        "UPDATE incidents SET status = 'resolved', resolved_at = NOW() WHERE id = $1",
                    )
                    .bind(inc_id)
                    .execute(&state.pool)
                    .await;

                    let _ = sqlx::query(
                        "INSERT INTO incident_updates (incident_id, status, message, author_name) VALUES ($1, 'resolved', $2, 'AlertManager')",
                    )
                    .bind(inc_id)
                    .bind("Alert resolved by Prometheus AlertManager.")
                    .execute(&state.pool)
                    .await;

                    let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
                        org_id: integration.org_id.clone(),
                        incident_id: inc_id,
                        monitor_id: integration.default_monitor_id,
                        status: "resolved".into(),
                        title: inc_title.clone(),
                    });

                    notify_status_page_subscribers(
                        &state.pool,
                        &state.http,
                        &state.config.public_url,
                        state.config.smtp.as_ref(),
                        SubscriberNotice {
                            org_id: integration.org_id.clone(),
                            status_page_id: None,
                            monitor_id: integration.default_monitor_id,
                            event_type: "incident.resolved".into(),
                            incident_id: Some(inc_id),
                            subject: format!("Incident resolved: {inc_title}"),
                            body: "Alert resolved by Prometheus AlertManager.".into(),
                        },
                    )
                    .await;

                    resolved += 1;
                }
            }
            continue;
        }

        // Firing alert
        if let Some((inc_id, existing_title, prev_sev)) = existing {
            deduplicated += 1;
            if severity_rank(&severity) > severity_rank(&prev_sev) {
                let _ = sqlx::query("UPDATE incidents SET severity = $2 WHERE id = $1")
                    .bind(inc_id)
                    .bind(&severity)
                    .execute(&state.pool)
                    .await;
                let _ = sqlx::query(
                    "INSERT INTO incident_updates (incident_id, status, message, author_name) VALUES ($1, 'investigating', $2, 'AlertManager')",
                )
                .bind(inc_id)
                .bind(format!("Alert severity escalated from {prev_sev} to {severity}."))
                .execute(&state.pool)
                .await;
                let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
                    org_id: integration.org_id.clone(),
                    incident_id: inc_id,
                    monitor_id: integration.default_monitor_id,
                    status: "investigating".into(),
                    title: existing_title,
                });
            }
        } else {
            let inc_id: Uuid = sqlx::query_scalar(
                r#"
                INSERT INTO incidents (
                    org_id, monitor_id, title, status, severity, cause,
                    fingerprint, integration_id
                )
                VALUES ($1, $2, $3, 'investigating', $4, $5, $6, $7)
                RETURNING id
                "#,
            )
            .bind(&integration.org_id)
            .bind(integration.default_monitor_id)
            .bind(&title)
            .bind(&severity)
            .bind(&cause)
            .bind(&fp)
            .bind(integration.id)
            .fetch_one(&state.pool)
            .await?;

            let _ = sqlx::query(
                "INSERT INTO incident_updates (incident_id, status, message, author_name) VALUES ($1, 'investigating', $2, 'AlertManager')",
            )
            .bind(inc_id)
            .bind(&cause)
            .execute(&state.pool)
            .await;

            let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
                org_id: integration.org_id.clone(),
                incident_id: inc_id,
                monitor_id: integration.default_monitor_id,
                status: "investigating".into(),
                title: title.clone(),
            });

            notify_status_page_subscribers(
                &state.pool,
                &state.http,
                &state.config.public_url,
                state.config.smtp.as_ref(),
                SubscriberNotice {
                    org_id: integration.org_id.clone(),
                    status_page_id: None,
                    monitor_id: integration.default_monitor_id,
                    event_type: "incident.created".into(),
                    incident_id: Some(inc_id),
                    subject: format!("Incident: {title}"),
                    body: cause,
                },
            )
            .await;

            created += 1;
        }
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "created": created,
        "deduplicated": deduplicated,
        "resolved": resolved,
    })))
}

fn severity_rank(s: &str) -> u8 {
    match s {
        "critical" => 3,
        "major" => 2,
        _ => 1,
    }
}

pub fn compute_fingerprint(
    provided: Option<&str>,
    labels: &BTreeMap<String, String>,
) -> String {
    if let Some(fp) = provided.map(str::trim).filter(|s| !s.is_empty()) {
        return fp.to_string();
    }
    let mut canonical = String::new();
    for (k, v) in labels {
        canonical.push_str(k);
        canonical.push('=');
        canonical.push_str(v);
        canonical.push('\n');
    }
    sha256_hex(&canonical)
}

pub fn map_alert_severity(
    severity_map: &serde_json::Value,
    labels: &BTreeMap<String, String>,
) -> String {
    let raw = labels
        .get("severity")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_else(|| "major".into());

    if let Some(mapped) = severity_map.get(&raw).and_then(|v| v.as_str()) {
        return normalize_incident_severity(mapped);
    }
    normalize_incident_severity(&raw)
}

fn normalize_incident_severity(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "critical" | "page" | "sev1" | "p1" => "critical".into(),
        "warning" | "major" | "high" | "sev2" | "p2" => "major".into(),
        _ => "minor".into(),
    }
}

pub fn render_alert_title(
    template: Option<&str>,
    labels: &BTreeMap<String, String>,
    annotations: &BTreeMap<String, String>,
) -> String {
    if let Some(tpl) = template.map(str::trim).filter(|s| !s.is_empty()) {
        let mut rendered = tpl.to_string();
        for (k, v) in labels {
            rendered = rendered.replace(&format!("{{{{{k}}}}}"), v);
        }
        for (k, v) in annotations {
            rendered = rendered.replace(&format!("{{{{{k}}}}}"), v);
        }
        let cleaned = rendered.trim().to_string();
        if !cleaned.is_empty() {
            return cleaned;
        }
    }

    let alertname = labels
        .get("alertname")
        .map(String::as_str)
        .unwrap_or("AlertManager Alert");
    if let Some(instance) = labels.get("instance").or_else(|| labels.get("service")) {
        format!("{alertname} ({instance})")
    } else if let Some(summary) = annotations.get("summary") {
        format!("{alertname}: {summary}")
    } else {
        alertname.to_string()
    }
}

fn build_alert_cause(
    annotations: &BTreeMap<String, String>,
    labels: &BTreeMap<String, String>,
    generator_url: Option<&str>,
) -> String {
    let mut parts = Vec::new();
    if let Some(summary) = annotations.get("summary") {
        parts.push(summary.clone());
    }
    if let Some(desc) = annotations.get("description") {
        if annotations.get("summary") != Some(desc) {
            parts.push(desc.clone());
        }
    }
    if parts.is_empty() {
        let label_summary: Vec<String> = labels
            .iter()
            .take(6)
            .map(|(k, v)| format!("{k}={v}"))
            .collect();
        if !label_summary.is_empty() {
            parts.push(format!("Labels: {}", label_summary.join(", ")));
        }
    }
    if let Some(url) = generator_url.filter(|s| !s.trim().is_empty()) {
        parts.push(format!("Source: {url}"));
    }
    if parts.is_empty() {
        "Triggered via Prometheus AlertManager webhook".into()
    } else {
        parts.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_title_templates_and_maps_severities() {
        let mut labels = BTreeMap::new();
        labels.insert("alertname".into(), "HighErrorRate".into());
        labels.insert("service".into(), "checkout-api".into());
        labels.insert("severity".into(), "warning".into());

        let mut annotations = BTreeMap::new();
        annotations.insert("summary".into(), "5xx rate above 2%".into());

        let title = render_alert_title(
            Some("[{{severity}}] {{alertname}} on {{service}}: {{summary}}"),
            &labels,
            &annotations,
        );
        assert_eq!(title, "[warning] HighErrorRate on checkout-api: 5xx rate above 2%");

        let sev = map_alert_severity(&default_severity_map(), &labels);
        assert_eq!(sev, "major");

        let fp1 = compute_fingerprint(None, &labels);
        let fp2 = compute_fingerprint(None, &labels);
        assert_eq!(fp1, fp2);
        assert_eq!(compute_fingerprint(Some("abc123"), &labels), "abc123");
    }
}
