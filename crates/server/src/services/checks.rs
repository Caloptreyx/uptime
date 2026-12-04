//! Check result ingest: per-region state, multi-region quorum, incidents and alerts.

use crate::services::maintenance::window_covers_monitor_sql;
use crate::services::notify::{
    AlertEvent, SubscriberNotice, dispatch_monitor_alert, notify_status_page_subscribers,
};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckResultPayload, CheckStatus, DashboardEvent};
use tracing::error;
use uuid::Uuid;

/// Longest stored `error` text of one result, in bytes.
const MAX_ERROR_BYTES: usize = 2 * 1024;
/// Largest stored `metadata` document of one result (serialized JSON), in bytes.
const MAX_METADATA_BYTES: usize = 16 * 1024;
/// `check_results` retention (`add_retention_policy` in `0001_initial.sql`): older results
/// would only land in chunks that are about to be dropped.
const RETENTION_DAYS: i64 = 90;

#[derive(sqlx::FromRow)]
struct MonitorMetaRow {
    id: Uuid,
    org_id: String,
    name: String,
    monitor_type: String,
    status: String,
    interval_secs: i32,
    timeout_ms: i32,
    retries: i16,
    quorum_min_regions: i16,
    confirm_failures: i16,
    ssl_last_alert_threshold: Option<i32>,
    in_maintenance: bool,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct RegionStateRow {
    pub(crate) region: String,
    pub(crate) status: String,
    pub(crate) consecutive_failures: i32,
    pub(crate) last_checked_at: DateTime<Utc>,
}

/// Certificate telemetry a result carries.
#[derive(Debug, Clone, PartialEq)]
struct CertTelemetry {
    expires_at: Option<DateTime<Utc>>,
    issuer: Option<String>,
    days_remaining: i32,
}

/// Extracts certificate telemetry (`issuer`, `not_after`, `days_remaining`): top level for a
/// `tls` monitor, nested under `metadata.tls` for HTTPS checks. A heartbeat push body never
/// counts, so it cannot pose as a certificate.
fn extract_ssl_metadata(monitor_type: &str, metadata: &serde_json::Value) -> Option<CertTelemetry> {
    let source = match monitor_type {
        "tls" => metadata,
        "heartbeat" => return None,
        _ => metadata.get("tls")?,
    };
    let days_remaining = i32::try_from(source.get("days_remaining")?.as_i64()?).ok()?;
    let issuer = source
        .get("issuer")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let expires_at = source
        .get("not_after")
        .and_then(|v| v.as_str())
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc));
    Some(CertTelemetry {
        expires_at,
        issuer,
        days_remaining,
    })
}

/// Maps remaining certificate days to the lowest crossed staged alert threshold (30, 14, 7, 1, or 0 for expired).
pub fn ssl_alert_threshold(days_remaining: i32) -> Option<i32> {
    if days_remaining <= 0 {
        Some(0)
    } else if days_remaining <= 1 {
        Some(1)
    } else if days_remaining <= 7 {
        Some(7)
    } else if days_remaining <= 14 {
        Some(14)
    } else if days_remaining <= 30 {
        Some(30)
    } else {
        None
    }
}

/// Given the stored alert threshold and the fewest days left any fresh region sees, returns the
/// threshold to store and the one to alert for. Each threshold alerts once on the way down; the
/// state resets only when every fresh region sees more than 30 days, so regions that see
/// different certificates (a partial CDN renewal) do not re-alert on every check. In maintenance
/// nothing alerts and the stored threshold stays, so the alert follows once maintenance ends.
fn ssl_alert_step(
    previous: Option<i32>,
    worst_days_remaining: i32,
    in_maintenance: bool,
) -> (Option<i32>, Option<i32>) {
    match (ssl_alert_threshold(worst_days_remaining), previous) {
        (None, _) => (None, None),
        (Some(_), previous) if in_maintenance => (previous, None),
        (Some(t), None) => (Some(t), Some(t)),
        (Some(t), Some(p)) if t < p => (Some(t), Some(t)),
        (Some(_), Some(p)) => (Some(p), None),
    }
}

/// Computes the reporting freshness window (seconds) for a region before a dead/offline worker
/// stops masking outages from live regions.
/// Formula: `interval + (retries + 1) * ceil(timeout_ms / 1000) + retries * 10 + 30s` grace.
pub(crate) fn region_freshness_window_secs(
    interval_secs: i32,
    timeout_ms: i32,
    retries: i16,
) -> i64 {
    let interval = interval_secs.max(5) as i64;
    let timeout_s = ((timeout_ms.max(500) + 999) / 1000) as i64;
    let retries_i = retries.max(0) as i64;
    interval + (retries_i + 1) * timeout_s + retries_i * 10 + 30
}

/// Filters `monitor_region_state` rows to only fresh reporting regions (always keeping
/// `latest_region`). Falls back to all rows if none qualify so last known state is preserved.
pub(crate) fn filter_fresh_regions<'a>(
    regions: &'a [RegionStateRow],
    latest_region: &str,
    now: DateTime<Utc>,
    max_age_secs: i64,
) -> Vec<&'a RegionStateRow> {
    let cutoff = now - chrono::Duration::seconds(max_age_secs.max(30));
    let fresh: Vec<&RegionStateRow> = regions
        .iter()
        .filter(|r| r.region == latest_region || r.last_checked_at >= cutoff)
        .collect();
    if fresh.is_empty() {
        regions.iter().collect()
    } else {
        fresh
    }
}

/// Bounds what one result can store and how far it can move time: the error text and metadata
/// are capped, and a `checked_at` in the future (a probe clock running ahead, or a forged result)
/// is clamped to `now` so it cannot outrank later results and freeze its region's state.
fn sanitize_result(mut res: CheckResultPayload, now: DateTime<Utc>) -> CheckResultPayload {
    res.checked_at = res.checked_at.min(now);
    if let Some(error) = res.error.as_mut() {
        truncate_utf8(error, MAX_ERROR_BYTES);
    }
    res.metadata = cap_metadata(res.metadata);
    res
}

/// Truncates `s` to at most `max_bytes`, on a character boundary.
fn truncate_utf8(s: &mut String, max_bytes: usize) {
    if s.len() <= max_bytes {
        return;
    }
    let mut end = max_bytes;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s.truncate(end);
}

/// Serialized size of a JSON value, without building the string.
fn json_len(value: &serde_json::Value) -> usize {
    struct Counter(usize);
    impl std::io::Write for Counter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0 += buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter(0);
    // Serializing a `Value` into a writer that never fails cannot fail.
    let _ = serde_json::to_writer(&mut counter, value);
    counter.0
}

/// Replaces metadata over [`MAX_METADATA_BYTES`] with a marker, keeping a small `tls` section so
/// certificate tracking still works.
fn cap_metadata(metadata: serde_json::Value) -> serde_json::Value {
    let size = json_len(&metadata);
    if size <= MAX_METADATA_BYTES {
        return metadata;
    }
    let mut kept = serde_json::Map::new();
    kept.insert("truncated".into(), serde_json::Value::Bool(true));
    kept.insert("original_bytes".into(), size.into());
    if let Some(tls) = metadata
        .get("tls")
        .filter(|tls| json_len(tls) <= MAX_METADATA_BYTES / 4)
    {
        kept.insert("tls".into(), tls.clone());
    }
    serde_json::Value::Object(kept)
}

/// Processes a batch of check results from a probe worker, a heartbeat push or the heartbeat
/// watcher:
/// 1. Bounds each result and stores it in TimescaleDB `check_results`
/// 2. Acquires a per-monitor Postgres advisory lock for multi-replica HA safety
/// 3. Updates per-region state in `monitor_region_state` + automatic HTTPS SSL tracking
/// 4. Evaluates multi-region quorum (excluding stale offline regions) + maintenance suppression
/// 5. Opens/updates/resolves auto-incidents without timeline spam & dispatches alerts/subscribers
/// 6. Emits real-time SSE events
///
/// Returns how many results are stored. Results for paused or deleted monitors are dropped on
/// purpose. A database error while storing is returned instead, so the caller can have the batch
/// sent again (a probe's batch stays unacknowledged); results already stored by an earlier
/// delivery are recognised by id and neither stored nor evaluated twice.
pub async fn ingest_check_results(
    state: &AppState,
    worker_id: Option<Uuid>,
    region: &str,
    results: Vec<CheckResultPayload>,
) -> Result<usize, sqlx::Error> {
    let pool = &state.pool;
    let now = Utc::now();
    let mut accepted = 0usize;

    for res in results {
        let res = sanitize_result(res, now);
        if res.checked_at < now - chrono::Duration::days(RETENTION_DAYS) {
            continue;
        }

        // 1. Results for paused or deleted monitors (in-flight checks, spooled batches) are dropped.
        let monitor_org: Option<String> =
            sqlx::query_scalar("SELECT org_id FROM monitors WHERE id = $1 AND paused = FALSE")
                .bind(res.monitor_id)
                .fetch_optional(pool)
                .await?;
        let Some(org_id) = monitor_org else {
            continue;
        };

        // The window covers a resent result whose `checked_at` was clamped to a later `now`.
        let stored = sqlx::query(
            r#"
            INSERT INTO check_results (
                checked_at, id, monitor_id, org_id, worker_id, region,
                status, latency_ms, dns_ms, tcp_ms, tls_ms, ttfb_ms,
                status_code, error, metadata
            )
            SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
            WHERE NOT EXISTS (
                SELECT 1 FROM check_results
                WHERE monitor_id = $3
                  AND checked_at > $1 - INTERVAL '15 minutes'
                  AND checked_at <= $1
                  AND id = $2
            )
            "#,
        )
        .bind(res.checked_at)
        .bind(res.id)
        .bind(res.monitor_id)
        .bind(&org_id)
        .bind(worker_id)
        .bind(region)
        .bind(res.status.as_smallint())
        .bind(res.latency_ms)
        .bind(res.timings.dns_ms)
        .bind(res.timings.tcp_ms)
        .bind(res.timings.tls_ms)
        .bind(res.timings.ttfb_ms)
        .bind(res.status_code)
        .bind(&res.error)
        .bind(&res.metadata)
        .execute(pool)
        .await?
        .rows_affected()
            > 0;
        accepted += 1;
        if !stored {
            // A resend of a result already stored and evaluated.
            continue;
        }

        let _ = state.events_tx.send(DashboardEvent::CheckRecorded {
            org_id,
            monitor_id: res.monitor_id,
            region: region.to_string(),
            status: res.status,
            latency_ms: res.latency_ms,
            checked_at: res.checked_at,
            metadata: res.metadata.clone(),
        });

        match evaluate_and_commit(state, worker_id, region, &res).await {
            Ok(Some(evaluation)) => publish(state, res.checked_at, evaluation).await,
            Ok(None) => {}
            // The result is stored; the monitor's next result evaluates its state again.
            Err(e) => {
                error!(monitor_id = %res.monitor_id, error = %e, "failed to evaluate check result")
            }
        }
    }

    Ok(accepted)
}

/// What one evaluation decided, sent out once its transaction has committed.
struct Evaluation {
    monitor: MonitorMetaRow,
    old_status: CheckStatus,
    new_status: CheckStatus,
    actions: TransitionActions,
    ssl_alert: Option<SslAlert>,
}

struct SslAlert {
    threshold: i32,
    cert: CertTelemetry,
    region: String,
}

async fn evaluate_and_commit(
    state: &AppState,
    worker_id: Option<Uuid>,
    region: &str,
    res: &CheckResultPayload,
) -> Result<Option<Evaluation>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    let Some(evaluation) = evaluate_in_tx(&mut tx, worker_id, region, res).await? else {
        return Ok(None);
    };
    tx.commit().await?;
    Ok(Some(evaluation))
}

/// Steps 2-5 for one stored result. `None` when the monitor is gone or the result is older than
/// its region's latest state; the transaction is then dropped without changes.
async fn evaluate_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    worker_id: Option<Uuid>,
    region: &str,
    res: &CheckResultPayload,
) -> Result<Option<Evaluation>, sqlx::Error> {
    // 2. Serialize per-monitor state evaluation across multi-replica server instances
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(res.monitor_id.to_string())
        .execute(&mut **tx)
        .await?;

    let monitor: Option<MonitorMetaRow> = sqlx::query_as(concat!(
        "SELECT m.id, m.org_id, m.name, m.monitor_type, m.status, m.interval_secs, m.timeout_ms, \
                m.retries, m.quorum_min_regions, m.confirm_failures, m.ssl_last_alert_threshold, \
                EXISTS (SELECT 1 FROM maintenance_windows w WHERE ",
        window_covers_monitor_sql!(),
        ") AS in_maintenance \
         FROM monitors m WHERE m.id = $1"
    ))
    .bind(res.monitor_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(monitor) = monitor else {
        return Ok(None);
    };

    // 3. Update per-region state inside the locked transaction
    let is_down = res.status == CheckStatus::Down;
    let region_updated = sqlx::query(
        r#"
        INSERT INTO monitor_region_state (
            monitor_id, region, worker_id, status,
            consecutive_failures, consecutive_successes,
            last_latency_ms, last_error, last_metadata,
            last_checked_at, status_since
        )
        VALUES (
            $1, $2, $3, $4,
            CASE WHEN $5 THEN 1 ELSE 0 END,
            CASE WHEN $5 THEN 0 ELSE 1 END,
            $6, $7, $8, $9, $9
        )
        ON CONFLICT (monitor_id, region) DO UPDATE SET
            worker_id = EXCLUDED.worker_id,
            status = EXCLUDED.status,
            consecutive_failures = CASE WHEN $5 THEN monitor_region_state.consecutive_failures + 1 ELSE 0 END,
            consecutive_successes = CASE WHEN $5 THEN 0 ELSE monitor_region_state.consecutive_successes + 1 END,
            last_latency_ms = EXCLUDED.last_latency_ms,
            last_error = EXCLUDED.last_error,
            last_metadata = EXCLUDED.last_metadata,
            last_checked_at = EXCLUDED.last_checked_at,
            status_since = CASE
                WHEN monitor_region_state.status <> EXCLUDED.status THEN EXCLUDED.last_checked_at
                ELSE monitor_region_state.status_since
            END
        WHERE monitor_region_state.last_checked_at <= EXCLUDED.last_checked_at
        "#,
    )
    .bind(monitor.id)
    .bind(region)
    .bind(worker_id)
    .bind(res.status.as_str())
    .bind(is_down)
    .bind(res.latency_ms)
    .bind(&res.error)
    .bind(&res.metadata)
    .bind(res.checked_at)
    .execute(&mut **tx)
    .await?
    .rows_affected()
        > 0;
    if !region_updated {
        // A late result (drained from a probe's disk spool, or a slow retry) that is older
        // than the region's latest state stays in the history only, so it cannot roll the
        // monitor back to a stale status or reopen a resolved incident.
        return Ok(None);
    }

    let all_regions: Vec<RegionStateRow> = sqlx::query_as(
        "SELECT region, status, consecutive_failures, last_checked_at FROM monitor_region_state WHERE monitor_id = $1",
    )
    .bind(monitor.id)
    .fetch_all(&mut **tx)
    .await?;
    let max_age =
        region_freshness_window_secs(monitor.interval_secs, monitor.timeout_ms, monitor.retries);
    // Freshness follows the server's clock: a probe clock running ahead must not make every
    // other region look stale.
    let fresh_regions = filter_fresh_regions(&all_regions, region, Utc::now(), max_age);

    // 4. Automatic SSL certificate tracking + staged 30/14/7/1d alert detection
    let ssl_alert = match extract_ssl_metadata(&monitor.monitor_type, &res.metadata) {
        Some(cert) => track_certificate(tx, &monitor, region, cert, &fresh_regions).await?,
        None => None,
    };

    // 5. Evaluate quorum using fresh reporting regions (so offline workers never mask outages)
    let confirm_failures = monitor.confirm_failures.max(1) as i32;
    let mut failing_regions: Vec<String> = fresh_regions
        .iter()
        .filter(|r| r.status == "down" && r.consecutive_failures >= confirm_failures)
        .map(|r| r.region.clone())
        .collect();
    failing_regions.sort();
    failing_regions.dedup();

    let new_status = if monitor.in_maintenance {
        CheckStatus::Maintenance
    } else {
        compute_quorum_status_refs(
            &fresh_regions,
            monitor.quorum_min_regions.max(1) as usize,
            confirm_failures,
        )
    };
    let old_status = CheckStatus::from_str_lossy(&monitor.status);
    let alert_degraded =
        should_alert_degraded(old_status, &fresh_regions, region, confirm_failures);

    sqlx::query(
        r#"
        UPDATE monitors
        SET status = $2,
            last_checked_at = $3,
            status_since = CASE WHEN status <> $2 THEN $3 ELSE status_since END,
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(monitor.id)
    .bind(new_status.as_str())
    .bind(res.checked_at)
    .execute(&mut **tx)
    .await?;

    let actions = apply_incident_state_tx(
        tx,
        &monitor,
        old_status,
        new_status,
        region,
        &failing_regions,
        res.error.as_deref(),
        alert_degraded,
    )
    .await?;

    Ok(Some(Evaluation {
        monitor,
        old_status,
        new_status,
        actions,
        ssl_alert,
    }))
}

/// Stores the certificate the monitor's fresh regions see with the fewest days left and decides
/// its staged expiry alert ([`ssl_alert_step`]).
async fn track_certificate(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    monitor: &MonitorMetaRow,
    region: &str,
    cert: CertTelemetry,
    fresh_regions: &[&RegionStateRow],
) -> Result<Option<SslAlert>, sqlx::Error> {
    let mut worst = (cert, region.to_string());
    let other_regions: Vec<String> = fresh_regions
        .iter()
        .filter(|r| r.region != region)
        .map(|r| r.region.clone())
        .collect();
    if !other_regions.is_empty() {
        let others: Vec<(String, serde_json::Value)> = sqlx::query_as(
            "SELECT region, last_metadata FROM monitor_region_state WHERE monitor_id = $1 AND region = ANY($2)",
        )
        .bind(monitor.id)
        .bind(&other_regions)
        .fetch_all(&mut **tx)
        .await?;
        for (other_region, metadata) in others {
            if let Some(other) = extract_ssl_metadata(&monitor.monitor_type, &metadata)
                && other.days_remaining < worst.0.days_remaining
            {
                worst = (other, other_region);
            }
        }
    }
    let (cert, cert_region) = worst;
    let (next_threshold, alert_threshold) = ssl_alert_step(
        monitor.ssl_last_alert_threshold,
        cert.days_remaining,
        monitor.in_maintenance,
    );

    sqlx::query(
        r#"
        UPDATE monitors
        SET ssl_expires_at = $2,
            ssl_issuer = $3,
            ssl_days_remaining = $4,
            ssl_last_alert_threshold = $5
        WHERE id = $1
        "#,
    )
    .bind(monitor.id)
    .bind(cert.expires_at)
    .bind(&cert.issuer)
    .bind(cert.days_remaining)
    .bind(next_threshold)
    .execute(&mut **tx)
    .await?;

    Ok(alert_threshold.map(|threshold| SslAlert {
        threshold,
        cert,
        region: cert_region,
    }))
}

/// Step 6: SSE events and external notifications, after the evaluation committed.
async fn publish(state: &AppState, changed_at: DateTime<Utc>, evaluation: Evaluation) {
    let Evaluation {
        monitor,
        old_status,
        new_status,
        actions,
        ssl_alert,
    } = evaluation;

    if old_status != new_status {
        let _ = state.events_tx.send(DashboardEvent::MonitorStatusChanged {
            org_id: monitor.org_id.clone(),
            monitor_id: monitor.id,
            old_status,
            new_status,
            changed_at,
        });
    }
    for event in actions.events {
        let _ = state.events_tx.send(event);
    }
    for alert in actions.alerts {
        dispatch_monitor_alert(state, alert).await;
    }
    for notice in actions.subscriber_notices {
        notify_status_page_subscribers(state, notice).await;
    }

    if let Some(SslAlert {
        threshold,
        cert,
        region,
    }) = ssl_alert
    {
        let days = cert.days_remaining;
        let issuer_note = cert
            .issuer
            .map(|i| format!(" (Issuer: {i})"))
            .unwrap_or_default();
        let (status, title, message) = if threshold == 0 {
            (
                "down",
                format!("SSL EXPIRED: {}", monitor.name),
                format!("TLS certificate has expired ({days}d){issuer_note}."),
            )
        } else {
            (
                "degraded",
                format!("SSL EXPIRING ({days}d): {}", monitor.name),
                format!(
                    "TLS certificate expires in {days} day(s) (crossed {threshold}-day threshold){issuer_note}."
                ),
            )
        };
        dispatch_monitor_alert(
            state,
            AlertEvent {
                monitor_id: Some(monitor.id),
                monitor_name: monitor.name.clone(),
                org_id: monitor.org_id.clone(),
                status: status.to_string(),
                title,
                message,
                region: Some(region),
                incident_id: None,
            },
        )
        .await;
    }
}

#[derive(Default)]
struct TransitionActions {
    events: Vec<DashboardEvent>,
    alerts: Vec<AlertEvent>,
    subscriber_notices: Vec<SubscriberNotice>,
}

pub(crate) fn compute_quorum_status_refs(
    regions: &[&RegionStateRow],
    quorum_min_regions: usize,
    confirm_failures: i32,
) -> CheckStatus {
    if regions.is_empty() {
        return CheckStatus::Pending;
    }
    let effective_quorum = quorum_min_regions.min(regions.len()).max(1);
    let confirmed_down = regions
        .iter()
        .filter(|r| r.status == "down" && r.consecutive_failures >= confirm_failures)
        .count();
    if confirmed_down >= effective_quorum {
        return CheckStatus::Down;
    }

    let any_degraded_or_flapping = regions
        .iter()
        .any(|r| r.status == "degraded" || r.status == "down");
    if any_degraded_or_flapping {
        CheckStatus::Degraded
    } else {
        CheckStatus::Up
    }
}

#[derive(sqlx::FromRow)]
struct OpenAutoIncidentRow {
    id: Uuid,
    title: String,
    last_failing_regions: Vec<String>,
}

/// Applies incident creation, anti-spam failing-region updates, and auto-resolution inside
/// the per-monitor advisory-locked transaction, returning external notifications to dispatch after commit.
/// Incidents opened by an AlertManager integration (`integration_id` set) belong to that
/// integration and are neither reused nor resolved here.
async fn apply_incident_state_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    monitor: &MonitorMetaRow,
    old_status: CheckStatus,
    new_status: CheckStatus,
    region: &str,
    failing_regions: &[String],
    error_detail: Option<&str>,
    alert_degraded: bool,
) -> Result<TransitionActions, sqlx::Error> {
    let mut actions = TransitionActions::default();

    let effective_regions: Vec<String> = if failing_regions.is_empty() {
        vec![region.to_string()]
    } else {
        failing_regions.to_vec()
    };

    match new_status {
        CheckStatus::Down => {
            let existing: Option<OpenAutoIncidentRow> = sqlx::query_as(
                r#"
                SELECT id, title, last_failing_regions
                FROM incidents
                WHERE monitor_id = $1 AND resolved_at IS NULL AND auto_created = TRUE
                  AND integration_id IS NULL
                ORDER BY started_at DESC
                LIMIT 1
                "#,
            )
            .bind(monitor.id)
            .fetch_optional(&mut **tx)
            .await?;

            let cause = error_detail.unwrap_or("Monitor failed quorum health check");

            if let Some(inc) = existing {
                // Anti-spam guard (UptimeKit PR #209 / #217):
                // Never overwrite user-edited/merged titles, and only append a timeline update
                // when the set of failing regions actually changes.
                if inc.last_failing_regions != effective_regions {
                    let region_list = effective_regions.join(", ");
                    let msg = format!(
                        "Failing regions updated to [{region_list}]. Latest error ({region}): {cause}"
                    );
                    sqlx::query(
                        "UPDATE incidents SET last_failing_regions = $2, updated_at = NOW() WHERE id = $1",
                    )
                    .bind(inc.id)
                    .bind(&effective_regions)
                    .execute(&mut **tx)
                    .await?;

                    sqlx::query(
                        "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'investigating', $2)",
                    )
                    .bind(inc.id)
                    .bind(&msg)
                    .execute(&mut **tx)
                    .await?;

                    actions.events.push(DashboardEvent::IncidentUpdated {
                        org_id: monitor.org_id.clone(),
                        incident_id: inc.id,
                        monitor_id: Some(monitor.id),
                        status: "investigating".into(),
                        title: inc.title.clone(),
                    });
                }

                if should_realert_open_incident(old_status) {
                    actions.alerts.push(AlertEvent {
                        monitor_id: Some(monitor.id),
                        monitor_name: monitor.name.clone(),
                        org_id: monitor.org_id.clone(),
                        status: "down".into(),
                        title: format!("DOWN: {}", monitor.name),
                        message: format!("Error ({region}): {cause}"),
                        region: Some(region.to_string()),
                        incident_id: Some(inc.id),
                    });
                }
            } else {
                let title = format!("{} is down", monitor.name);
                let inc_id: Uuid = sqlx::query_scalar(
                    r#"
                    INSERT INTO incidents (
                        org_id, monitor_id, title, status, severity,
                        auto_created, cause, last_failing_regions
                    )
                    VALUES ($1, $2, $3, 'investigating', 'major', TRUE, $4, $5)
                    RETURNING id
                    "#,
                )
                .bind(&monitor.org_id)
                .bind(monitor.id)
                .bind(&title)
                .bind(cause)
                .bind(&effective_regions)
                .fetch_one(&mut **tx)
                .await?;

                let region_list = effective_regions.join(", ");
                sqlx::query(
                    "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'investigating', $2)",
                )
                .bind(inc_id)
                .bind(format!("Detected outage from [{region_list}]: {cause}"))
                .execute(&mut **tx)
                .await?;

                actions.events.push(DashboardEvent::IncidentUpdated {
                    org_id: monitor.org_id.clone(),
                    incident_id: inc_id,
                    monitor_id: Some(monitor.id),
                    status: "investigating".into(),
                    title: title.clone(),
                });

                actions.alerts.push(AlertEvent {
                    monitor_id: Some(monitor.id),
                    monitor_name: monitor.name.clone(),
                    org_id: monitor.org_id.clone(),
                    status: "down".into(),
                    title: format!("DOWN: {}", monitor.name),
                    message: format!("Error ({region}): {cause}"),
                    region: Some(region.to_string()),
                    incident_id: Some(inc_id),
                });

                actions.subscriber_notices.push(SubscriberNotice {
                    org_id: monitor.org_id.clone(),
                    status_page_id: None,
                    monitor_id: Some(monitor.id),
                    event_type: "incident.created".into(),
                    incident_id: Some(inc_id),
                    subject: format!("Incident opened: {}", title),
                    body: format!(
                        "We detected an outage affecting {}.\n\nRegions: {}\nDetails: {}\nStatus: Investigating",
                        monitor.name, region_list, cause
                    ),
                });
            }
        }
        CheckStatus::Up => {
            // Resolve on every healthy evaluation rather than only on a direct Down -> Up edge:
            // a monitor can also recover through Degraded (one slow response after an outage) or
            // leave a maintenance window as Up, and the open incident must not stay stuck.
            // The partial index on open incidents keeps this a cheap no-op in the common case.
            let resolved_ids: Vec<(Uuid, String)> = sqlx::query_as(
                r#"
                UPDATE incidents
                SET status = 'resolved', resolved_at = NOW(), last_failing_regions = '{}', updated_at = NOW()
                WHERE monitor_id = $1 AND resolved_at IS NULL AND auto_created = TRUE
                  AND integration_id IS NULL
                RETURNING id, title
                "#,
            )
            .bind(monitor.id)
            .fetch_all(&mut **tx)
            .await?;

            if resolved_ids.is_empty() && old_status != CheckStatus::Down {
                return Ok(actions);
            }

            for (inc_id, title) in &resolved_ids {
                sqlx::query(
                    "INSERT INTO incident_updates (incident_id, status, message) VALUES ($1, 'resolved', $2)",
                )
                .bind(inc_id)
                .bind(format!("Service recovered, confirmed from {region}."))
                .execute(&mut **tx)
                .await?;

                actions.events.push(DashboardEvent::IncidentUpdated {
                    org_id: monitor.org_id.clone(),
                    incident_id: *inc_id,
                    monitor_id: Some(monitor.id),
                    status: "resolved".into(),
                    title: title.clone(),
                });
            }

            actions.alerts.push(AlertEvent {
                monitor_id: Some(monitor.id),
                monitor_name: monitor.name.clone(),
                org_id: monitor.org_id.clone(),
                status: "up".into(),
                title: format!("RECOVERED: {}", monitor.name),
                message: format!("{} is back online ({region}).", monitor.name),
                region: Some(region.to_string()),
                incident_id: resolved_ids.first().map(|(id, _)| *id),
            });

            actions.subscriber_notices.push(SubscriberNotice {
                org_id: monitor.org_id.clone(),
                status_page_id: None,
                monitor_id: Some(monitor.id),
                event_type: "incident.resolved".into(),
                incident_id: resolved_ids.first().map(|(id, _)| *id),
                subject: format!("Resolved: {} is operational", monitor.name),
                body: format!(
                    "{} has recovered and is operating normally again (confirmed from region {}).",
                    monitor.name, region
                ),
            });
        }
        CheckStatus::Degraded if alert_degraded => {
            let reason = error_detail.unwrap_or("Monitor entered degraded state");
            actions.alerts.push(AlertEvent {
                monitor_id: Some(monitor.id),
                monitor_name: monitor.name.clone(),
                org_id: monitor.org_id.clone(),
                status: "degraded".into(),
                title: format!("DEGRADED: {}", monitor.name),
                message: format!("Warning ({region}): {reason}"),
                region: Some(region.to_string()),
                incident_id: None,
            });
        }
        _ => {}
    }

    Ok(actions)
}

/// Whether entering `Down` alerts again for an auto-incident that is already open. The outage
/// alerted when its incident opened; a monitor that dips to Degraded and back to Down while that
/// incident is still open stays silent instead of alerting on every flap.
fn should_realert_open_incident(old_status: CheckStatus) -> bool {
    !matches!(old_status, CheckStatus::Down | CheckStatus::Degraded)
}

/// Decides whether a transition into `Degraded` is worth a DEGRADED alert. A single failed
/// check that has not reached `confirm_failures` yet stays silent (that is what the setting is
/// for); a region that reports `degraded` itself (slow response, expiring certificate) or a
/// region that just confirmed its failures without enough regions for a Down quorum does alert.
fn should_alert_degraded(
    old_status: CheckStatus,
    regions: &[&RegionStateRow],
    region: &str,
    confirm_failures: i32,
) -> bool {
    match old_status {
        CheckStatus::Up => regions.iter().any(|r| {
            r.status == "degraded"
                || (r.status == "down" && r.consecutive_failures >= confirm_failures)
        }),
        CheckStatus::Degraded => regions.iter().any(|r| {
            r.region == region && r.status == "down" && r.consecutive_failures == confirm_failures
        }),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quorum_requires_k_confirmed_regions() {
        let now = Utc::now();
        let states = vec![
            RegionStateRow {
                region: "us-east".into(),
                status: "down".into(),
                consecutive_failures: 2,
                last_checked_at: now,
            },
            RegionStateRow {
                region: "eu-central".into(),
                status: "up".into(),
                consecutive_failures: 0,
                last_checked_at: now,
            },
            RegionStateRow {
                region: "ap-south".into(),
                status: "up".into(),
                consecutive_failures: 0,
                last_checked_at: now,
            },
        ];
        let refs: Vec<&RegionStateRow> = states.iter().collect();
        assert_eq!(
            compute_quorum_status_refs(&refs, 2, 2),
            CheckStatus::Degraded
        );
        assert_eq!(compute_quorum_status_refs(&refs, 1, 2), CheckStatus::Down);
        assert_eq!(
            compute_quorum_status_refs(&refs, 1, 3),
            CheckStatus::Degraded
        );
    }

    #[test]
    fn stale_offline_region_does_not_mask_outage() {
        let now = Utc::now();
        let stale = now - chrono::Duration::minutes(15);
        let states = vec![
            RegionStateRow {
                region: "us-east".into(),
                status: "down".into(),
                consecutive_failures: 2,
                last_checked_at: now,
            },
            RegionStateRow {
                region: "eu-dead-vps".into(),
                status: "up".into(),
                consecutive_failures: 0,
                last_checked_at: stale,
            },
        ];
        let max_age = region_freshness_window_secs(60, 10_000, 1);
        let fresh = filter_fresh_regions(&states, "us-east", now, max_age);
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].region, "us-east");
        // Even with quorum_min_regions = 2, effective quorum adapts to the 1 live reporting region
        assert_eq!(compute_quorum_status_refs(&fresh, 2, 2), CheckStatus::Down);
    }

    #[test]
    fn ssl_thresholds_step_down_cleanly() {
        assert_eq!(ssl_alert_threshold(45), None);
        assert_eq!(ssl_alert_threshold(30), Some(30));
        assert_eq!(ssl_alert_threshold(14), Some(14));
        assert_eq!(ssl_alert_threshold(7), Some(7));
        assert_eq!(ssl_alert_threshold(1), Some(1));
        assert_eq!(ssl_alert_threshold(0), Some(0));
    }

    #[test]
    fn ssl_alerts_do_not_repeat_while_regions_disagree() {
        // First crossing alerts once.
        assert_eq!(ssl_alert_step(None, 20, false), (Some(30), Some(30)));
        // One region still sees the old 20-day certificate while another sees a renewed one:
        // the worst fresh region (20 days) keeps the state, so nothing re-alerts.
        assert_eq!(ssl_alert_step(Some(30), 20, false), (Some(30), None));
        // Crossing the next stage alerts again.
        assert_eq!(ssl_alert_step(Some(30), 6, false), (Some(7), Some(7)));
        // Every fresh region renewed: reset.
        assert_eq!(ssl_alert_step(Some(7), 80, false), (None, None));
        // In maintenance nothing alerts and the stage is kept for afterwards.
        assert_eq!(ssl_alert_step(None, 5, true), (None, None));
        assert_eq!(ssl_alert_step(Some(30), 5, true), (Some(30), None));
    }

    #[test]
    fn certificate_telemetry_comes_only_from_tls_data() {
        let tls = serde_json::json!({ "days_remaining": 5, "issuer": "R3" });
        assert_eq!(
            extract_ssl_metadata("tls", &tls).map(|c| c.days_remaining),
            Some(5)
        );
        let https = serde_json::json!({ "status_code": 200, "tls": { "days_remaining": 12 } });
        assert_eq!(
            extract_ssl_metadata("http", &https).map(|c| c.days_remaining),
            Some(12)
        );
        // Domain expiry carries `days_remaining` at the top level but is not a certificate.
        let rdap = serde_json::json!({ "domain": "example.com", "days_remaining": 3 });
        assert_eq!(extract_ssl_metadata("rdap", &rdap), None);
        // A heartbeat push cannot inject certificate data.
        let push = serde_json::json!({ "tls": { "days_remaining": 0 } });
        assert_eq!(extract_ssl_metadata("heartbeat", &push), None);
    }

    #[test]
    fn down_alert_is_not_repeated_on_degraded_down_flapping() {
        // Down -> Degraded -> Down while the outage's incident is still open: silent.
        assert!(!should_realert_open_incident(CheckStatus::Degraded));
        assert!(!should_realert_open_incident(CheckStatus::Down));
        // Healthy (or out of maintenance) in between: the new failure alerts.
        assert!(should_realert_open_incident(CheckStatus::Up));
        assert!(should_realert_open_incident(CheckStatus::Maintenance));
    }

    #[test]
    fn results_are_bounded_and_cannot_come_from_the_future() {
        let now = Utc::now();
        let mut res = CheckResultPayload {
            id: Uuid::new_v4(),
            monitor_id: Uuid::new_v4(),
            checked_at: now + chrono::Duration::minutes(10),
            status: CheckStatus::Down,
            latency_ms: 1.0,
            timings: Default::default(),
            status_code: None,
            error: Some("é".repeat(MAX_ERROR_BYTES)),
            metadata: serde_json::json!({
                "body": "x".repeat(MAX_METADATA_BYTES),
                "tls": { "days_remaining": 9 },
            }),
        };
        res = sanitize_result(res, now);
        assert_eq!(res.checked_at, now);
        let error = res.error.as_deref().unwrap();
        assert!(error.len() <= MAX_ERROR_BYTES);
        assert!(error.len() >= MAX_ERROR_BYTES - 1);
        assert!(error.chars().all(|c| c == 'é'));
        assert_eq!(res.metadata["truncated"], serde_json::json!(true));
        assert!(res.metadata.get("body").is_none());
        assert_eq!(res.metadata["tls"]["days_remaining"], serde_json::json!(9));

        // Past timestamps and small payloads pass through unchanged.
        let earlier = now - chrono::Duration::minutes(3);
        let small = sanitize_result(
            CheckResultPayload {
                checked_at: earlier,
                error: Some("timeout".into()),
                metadata: serde_json::json!({ "status_code": 503 }),
                ..res
            },
            now,
        );
        assert_eq!(small.checked_at, earlier);
        assert_eq!(small.error.as_deref(), Some("timeout"));
        assert_eq!(small.metadata, serde_json::json!({ "status_code": 503 }));
    }

    #[test]
    fn degraded_alert_waits_for_confirmed_failures() {
        let now = Utc::now();
        let row = |region: &str, status: &str, failures: i32| RegionStateRow {
            region: region.into(),
            status: status.into(),
            consecutive_failures: failures,
            last_checked_at: now,
        };
        let first_failure = [row("eu", "down", 1)];
        let refs: Vec<&RegionStateRow> = first_failure.iter().collect();
        assert!(!should_alert_degraded(CheckStatus::Up, &refs, "eu", 2));

        let slow = [row("eu", "degraded", 0)];
        let refs: Vec<&RegionStateRow> = slow.iter().collect();
        assert!(should_alert_degraded(CheckStatus::Up, &refs, "eu", 2));

        // One region confirms its failures but the quorum needs two: alert once, on the crossing.
        let partial = [row("eu", "down", 2), row("us", "up", 0)];
        let refs: Vec<&RegionStateRow> = partial.iter().collect();
        assert!(should_alert_degraded(CheckStatus::Degraded, &refs, "eu", 2));
        let still_partial = [row("eu", "down", 3), row("us", "up", 0)];
        let refs: Vec<&RegionStateRow> = still_partial.iter().collect();
        assert!(!should_alert_degraded(
            CheckStatus::Degraded,
            &refs,
            "eu",
            2
        ));
    }
}
