use crate::auth::{AuthContext, OrgRole};
use crate::crypto::{generate_token, sha256_hex};
use crate::error::{ApiError, ApiResult};
use crate::repositories::ownership::{Owned, require_owned};
use crate::services::notify::{SubscriberNotice, notify_status_page_subscribers};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::http::header::AUTHORIZATION;
use chrono::{DateTime, Utc};
use pulsegrid_shared::DashboardEvent;
use serde::{Deserialize, Serialize};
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

pub async fn list_alertmanager_integrations(
    State(state): State<AppState>,
    auth: AuthContext,
) -> ApiResult<Json<Vec<InboundIntegrationWithUrl>>> {
    let org_id = auth.active_org(OrgRole::Member)?;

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

    let webhook_url = format!(
        "{}/api/v1/integrations/alertmanager/webhook",
        state.config.public_url
    );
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
    let org_id = auth.active_org(OrgRole::Admin)?;

    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::BadRequest("integration name is required".into()));
    }
    // The default monitor links incidents to a monitor; it must belong to this organization or
    // its incidents would interfere with another tenant's monitor (auto-resolve, dedupe).
    if let Some(monitor_id) = req.default_monitor_id {
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM monitors WHERE id = $1 AND org_id = $2)",
        )
        .bind(monitor_id)
        .bind(&org_id)
        .fetch_one(&state.pool)
        .await?;
        if !owned {
            return Err(ApiError::BadRequest(
                "default monitor not found in this organization".into(),
            ));
        }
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
    require_owned(
        &state.pool,
        &auth,
        Owned::InboundIntegration,
        id,
        OrgRole::Admin,
    )
    .await?;

    sqlx::query("DELETE FROM inbound_integrations WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({ "deleted": true })))
}

// ---------------------------------------------------------------------------
// Inbound Prometheus AlertManager v4 Webhook Receiver
// ---------------------------------------------------------------------------

/// Request body limit for the webhook route (AlertManager batches stay far below it).
pub const MAX_BODY_BYTES: usize = 1024 * 1024;
/// Alerts accepted in one request; AlertManager's `max_alerts` receiver option caps batches.
const MAX_ALERTS_PER_REQUEST: usize = 1000;
/// New incidents (and public notices) one request may open.
const MAX_NEW_INCIDENTS_PER_REQUEST: usize = 100;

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
        .and_then(|s| {
            s.strip_prefix("Bearer ")
                .or_else(|| s.strip_prefix("bearer "))
        })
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

    if payload.alerts.len() > MAX_ALERTS_PER_REQUEST {
        return Err(ApiError::PayloadTooLarge(format!(
            "at most {MAX_ALERTS_PER_REQUEST} alerts per request; lower max_alerts in the AlertManager receiver"
        )));
    }

    let mut deduplicated = 0u32;
    let mut skipped = 0u32;
    let mut created: Vec<(Uuid, String)> = Vec::new();
    let mut resolved: Vec<(Uuid, String)> = Vec::new();
    let top_status = payload.status.as_deref().unwrap_or("firing");

    for alert in &payload.alerts {
        let alert_status = alert.status.as_deref().unwrap_or(top_status).to_lowercase();
        let fp = compute_fingerprint(alert.fingerprint.as_deref(), &alert.labels);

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
            if integration.auto_resolve
                && let Some((inc_id, inc_title, _)) = existing
            {
                sqlx::query(
                    "UPDATE incidents SET status = 'resolved', resolved_at = NOW(), updated_at = NOW() WHERE id = $1",
                )
                .bind(inc_id)
                .execute(&state.pool)
                .await?;
                add_timeline_entry(
                    &state,
                    inc_id,
                    "resolved",
                    "Alert resolved by Prometheus AlertManager.",
                )
                .await;
                let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
                    org_id: integration.org_id.clone(),
                    incident_id: inc_id,
                    monitor_id: integration.default_monitor_id,
                    status: "resolved".into(),
                    title: inc_title.clone(),
                });
                resolved.push((inc_id, inc_title));
            }
            continue;
        }

        let severity = map_alert_severity(&integration.severity_map, &alert.labels);

        // Firing alert
        if let Some((inc_id, existing_title, prev_sev)) = existing {
            deduplicated += 1;
            if severity_rank(&severity) > severity_rank(&prev_sev) {
                sqlx::query("UPDATE incidents SET severity = $2, updated_at = NOW() WHERE id = $1")
                    .bind(inc_id)
                    .bind(&severity)
                    .execute(&state.pool)
                    .await?;
                add_timeline_entry(
                    &state,
                    inc_id,
                    "investigating",
                    &format!("Alert severity escalated from {prev_sev} to {severity}."),
                )
                .await;
                let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
                    org_id: integration.org_id.clone(),
                    incident_id: inc_id,
                    monitor_id: integration.default_monitor_id,
                    status: "investigating".into(),
                    title: existing_title,
                });
            }
            continue;
        }

        if created.len() >= MAX_NEW_INCIDENTS_PER_REQUEST {
            // AlertManager sends every firing alert of the group again on its next interval.
            skipped += 1;
            continue;
        }
        let title = render_alert_title(
            integration.title_template.as_deref(),
            &alert.labels,
            &alert.annotations,
        );
        let cause = build_alert_cause(
            &alert.annotations,
            &alert.labels,
            alert.generator_url.as_deref(),
        );

        // `auto_created` keeps its default (TRUE) so the public page hides `cause`.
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

        add_timeline_entry(&state, inc_id, "investigating", &cause).await;

        let _ = state.events_tx.send(DashboardEvent::IncidentUpdated {
            org_id: integration.org_id.clone(),
            incident_id: inc_id,
            monitor_id: integration.default_monitor_id,
            status: "investigating".into(),
            title: title.clone(),
        });
        created.push((inc_id, title));
    }

    for notice in subscriber_notices(
        &integration.org_id,
        integration.default_monitor_id,
        &created,
        &resolved,
    ) {
        notify_status_page_subscribers(&state, notice).await;
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "created": created.len(),
        "deduplicated": deduplicated,
        "resolved": resolved.len(),
        "skipped": skipped,
    })))
}

/// Adds an entry to the incident's timeline. `created_by` stays NULL: the public page shows
/// only entries with an author, and these carry the internal alert details.
async fn add_timeline_entry(state: &AppState, incident_id: Uuid, status: &str, message: &str) {
    if let Err(e) = sqlx::query(
        "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, $2, $3)",
    )
    .bind(incident_id)
    .bind(status)
    .bind(message)
    .execute(&state.pool)
    .await
    {
        tracing::error!(incident_id = %incident_id, error = %e, "could not record AlertManager incident update");
    }
}

const INVESTIGATING_NOTICE: &str =
    "We are investigating an issue. Updates will follow on the status page.";
const RESOLVED_NOTICE: &str = "This issue has been resolved.";

/// Status page notices for one webhook request: one for the incidents it opened and one for
/// those it resolved. Subscribers are anonymous, so they get the titles (already public on the
/// page) and a generic line, never the alert's labels, annotations or Prometheus URLs.
fn subscriber_notices(
    org_id: &str,
    monitor_id: Option<Uuid>,
    created: &[(Uuid, String)],
    resolved: &[(Uuid, String)],
) -> Vec<SubscriberNotice> {
    let notice = |event_type: &str, incident_id, subject: String, body: String| SubscriberNotice {
        org_id: org_id.to_string(),
        status_page_id: None,
        monitor_id,
        event_type: event_type.to_string(),
        incident_id,
        subject,
        body,
    };
    let title_list = |incidents: &[(Uuid, String)]| {
        incidents
            .iter()
            .map(|(_, title)| format!("- {title}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut notices = Vec::new();
    match created {
        [] => {}
        [(id, title)] => notices.push(notice(
            "incident.created",
            Some(*id),
            format!("Incident: {title}"),
            INVESTIGATING_NOTICE.to_string(),
        )),
        many => notices.push(notice(
            "incident.created",
            None,
            format!("{} new incidents", many.len()),
            format!("{INVESTIGATING_NOTICE}\n\n{}", title_list(many)),
        )),
    }
    match resolved {
        [] => {}
        [(id, title)] => notices.push(notice(
            "incident.resolved",
            Some(*id),
            format!("Incident resolved: {title}"),
            RESOLVED_NOTICE.to_string(),
        )),
        many => notices.push(notice(
            "incident.resolved",
            None,
            format!("{} incidents resolved", many.len()),
            format!("{RESOLVED_NOTICE}\n\n{}", title_list(many)),
        )),
    }
    notices
}

fn severity_rank(s: &str) -> u8 {
    match s {
        "critical" => 3,
        "major" => 2,
        _ => 1,
    }
}

pub fn compute_fingerprint(provided: Option<&str>, labels: &BTreeMap<String, String>) -> String {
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

fn lookup_placeholder<'a>(
    raw: &str,
    labels: &'a BTreeMap<String, String>,
    annotations: &'a BTreeMap<String, String>,
) -> Option<&'a String> {
    let key = raw.trim().trim_start_matches('.');
    if let Some(k) = key
        .strip_prefix("Labels.")
        .or_else(|| key.strip_prefix("labels."))
    {
        labels.get(k)
    } else if let Some(k) = key
        .strip_prefix("Annotations.")
        .or_else(|| key.strip_prefix("annotations."))
    {
        annotations.get(k)
    } else {
        labels.get(key).or_else(|| annotations.get(key))
    }
}

/// Renders `{{name}}` placeholders from alert labels (first) and annotations. Accepts the
/// whitespace and Go-template spellings people paste from AlertManager configs, such as
/// `{{ alertname }}` or `{{ .Labels.instance }}`; placeholders with no value render empty.
pub fn render_alert_title(
    template: Option<&str>,
    labels: &BTreeMap<String, String>,
    annotations: &BTreeMap<String, String>,
) -> String {
    if let Some(tpl) = template.map(str::trim).filter(|s| !s.is_empty()) {
        let mut rendered = String::with_capacity(tpl.len());
        let mut rest = tpl;
        while let Some(start) = rest.find("{{") {
            rendered.push_str(&rest[..start]);
            let after = &rest[start + 2..];
            let Some(end) = after.find("}}") else {
                rendered.push_str(&rest[start..]);
                rest = "";
                break;
            };
            if let Some(value) = lookup_placeholder(&after[..end], labels, annotations) {
                rendered.push_str(value);
            }
            rest = &after[end + 2..];
        }
        rendered.push_str(rest);

        let cleaned = rendered.split_whitespace().collect::<Vec<_>>().join(" ");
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
        assert_eq!(
            title,
            "[warning] HighErrorRate on checkout-api: 5xx rate above 2%"
        );

        let sev = map_alert_severity(&default_severity_map(), &labels);
        assert_eq!(sev, "major");

        let fp1 = compute_fingerprint(None, &labels);
        let fp2 = compute_fingerprint(None, &labels);
        assert_eq!(fp1, fp2);
        assert_eq!(compute_fingerprint(Some("abc123"), &labels), "abc123");
    }

    #[test]
    fn title_templates_accept_spacing_go_syntax_and_missing_keys() {
        let mut labels = BTreeMap::new();
        labels.insert("alertname".into(), "DiskFull".into());
        labels.insert("instance".into(), "db-1:9100".into());
        let mut annotations = BTreeMap::new();
        annotations.insert("summary".into(), "95% used".into());

        assert_eq!(
            render_alert_title(
                Some("{{ alertname }} on {{ .Labels.instance }}: {{.Annotations.summary}}"),
                &labels,
                &annotations,
            ),
            "DiskFull on db-1:9100: 95% used"
        );
        assert_eq!(
            render_alert_title(
                Some("{{alertname}} in {{namespace}}"),
                &labels,
                &annotations
            ),
            "DiskFull in"
        );
        assert_eq!(
            render_alert_title(Some("{{namespace}}"), &labels, &annotations),
            "DiskFull (db-1:9100)"
        );
        assert_eq!(
            render_alert_title(Some("Broken {{alertname"), &labels, &annotations),
            "Broken {{alertname"
        );
    }

    #[test]
    fn subscriber_notices_never_carry_alert_internals() {
        let mut labels = BTreeMap::new();
        labels.insert("alertname".into(), "NodeDiskFull".into());
        labels.insert("instance".into(), "10.0.3.4:9100".into());
        labels.insert("job".into(), "node-exporter".into());
        let annotations = BTreeMap::new();
        let generator = "http://prometheus.internal:9090/graph?g0.expr=disk";

        // The internal cause (kept for the dashboard timeline) does hold these details.
        let cause = build_alert_cause(&annotations, &labels, Some(generator));
        assert!(cause.contains("10.0.3.4") && cause.contains("prometheus.internal"));

        let title = render_alert_title(Some("{{alertname}}"), &labels, &annotations);
        let first = (Uuid::new_v4(), title.clone());
        let second = (Uuid::new_v4(), "HighErrorRate".to_string());
        for (created, resolved) in [
            (vec![first.clone()], vec![]),
            (vec![first.clone(), second.clone()], vec![first.clone()]),
            (vec![], vec![first.clone(), second.clone()]),
        ] {
            let notices = subscriber_notices("org_1", None, &created, &resolved);
            assert_eq!(
                notices.len(),
                usize::from(!created.is_empty()) + usize::from(!resolved.is_empty())
            );
            for n in &notices {
                for leaked in [
                    "10.0.3.4",
                    "node-exporter",
                    "prometheus.internal",
                    "instance=",
                    "Source:",
                ] {
                    assert!(
                        !n.body.contains(leaked) && !n.subject.contains(leaked),
                        "{leaked} in {n:?}"
                    );
                }
                assert!(n.body.contains(&title) || n.subject.contains(&title));
            }
        }

        let batched = subscriber_notices("org_1", None, &[first.clone(), second], &[]);
        assert_eq!(batched[0].incident_id, None, "a batch is not one incident");
        let single = subscriber_notices("org_1", None, &[first.clone()], &[]);
        assert_eq!(single[0].incident_id, Some(first.0));
    }
}
