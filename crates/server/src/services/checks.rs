//! Check result ingest: per-reporter region state, multi-region quorum, incidents and alerts.

use crate::services::maintenance::window_covers_monitor_sql;
use crate::services::notify::{
    AlertEvent, SubscriberNotice, dispatch_monitor_alert, notify_status_page_subscribers,
};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use pulsegrid_shared::{CheckResultPayload, CheckStatus, DashboardEvent};
use std::collections::HashMap;
use std::collections::btree_map::{BTreeMap, Entry};
use tracing::{debug, error};
use uuid::Uuid;

/// Longest stored `error` text of one result, in bytes.
const MAX_ERROR_BYTES: usize = 2 * 1024;
/// Largest stored `metadata` document of one result (serialized JSON), in bytes.
const MAX_METADATA_BYTES: usize = 16 * 1024;
/// `check_results` retention (`add_retention_policy` in `0001_initial.sql`): older results
/// would only land in chunks that are about to be dropped. This is also the oldest `checked_at`
/// a probe may deliver: its spool is capped by count (10 000 results), not by age, so a probe
/// that was offline for long can legitimately replay results of any age up to retention.
const RETENTION_DAYS: i64 = 90;

/// Per-worker ingest limit for one monitor (audit M20): a probe result is dropped, and still
/// acknowledged, when its worker already has [`INGEST_LIMIT_RESULTS`] results of that monitor
/// within this many seconds either side of its `checked_at`.
///
/// Why a count and not a minimum spacing: a check that ran into its timeout is followed by the
/// next tick at once, so two genuine results of one worker can be milliseconds apart. What a
/// probe can produce per minute is bounded instead: one scheduled check per 5 s minimum interval
/// (plus two at the window edges, 14), one on-demand check per 10 s trigger cooldown per server
/// replica (7), plus a respawned schedule per monitor edit. A spool replay resends those same
/// results with their original timestamps, and results already in the batch or stored are
/// counted once, so a replay never meets the limit; the headroom also covers a probe clock
/// stepping back and two probes sharing one worker token. A flood (a looping probe, a forged
/// batch) needs a timestamp for every result, so it stores at most about 60 per 30 s per
/// monitor and worker, and no further back than retention.
const INGEST_LIMIT_WINDOW_SECS: i64 = 30;
/// See [`INGEST_LIMIT_WINDOW_SECS`].
const INGEST_LIMIT_RESULTS: i64 = 60;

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

/// Reporter id of the server itself: heartbeat pushes and the heartbeat watcher, which ingest
/// without a worker. Matches the `reporter` column `0009_per_worker_region_state.sql` derives
/// from a NULL `worker_id`.
pub(crate) const SERVER_REPORTER: Uuid = Uuid::nil();

/// One reporter's latest state for a monitor: a probe worker in its region, or the server
/// ([`SERVER_REPORTER`]) for heartbeat monitors. Workers in one region each keep their own row,
/// so one of them cannot overwrite or mix into another's consecutive failures.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct RegionStateRow {
    pub(crate) region: String,
    pub(crate) reporter: Uuid,
    pub(crate) status: String,
    pub(crate) consecutive_failures: i32,
    pub(crate) last_checked_at: DateTime<Utc>,
}

impl AsRef<RegionStateRow> for RegionStateRow {
    fn as_ref(&self) -> &RegionStateRow {
        self
    }
}

/// One region as quorum and the dashboard see it, aggregated from the reporters passed to
/// [`region_views`].
pub(crate) struct RegionView<'a, T> {
    /// The reporter whose state the region takes.
    pub(crate) lead: &'a T,
    /// The region's consecutive failures ([`combine_failures`] over its reporters).
    pub(crate) consecutive_failures: i32,
    /// Latest check among the region's reporters.
    pub(crate) last_checked_at: DateTime<Utc>,
}

impl<'a, T: AsRef<RegionStateRow>> RegionView<'a, T> {
    fn lead_state(&self) -> &'a RegionStateRow {
        <T as AsRef<RegionStateRow>>::as_ref(self.lead)
    }

    pub(crate) fn region(&self) -> &'a str {
        &self.lead_state().region
    }

    pub(crate) fn status(&self) -> &'a str {
        &self.lead_state().status
    }

    /// Down on every reporter of the region, and past `confirm_failures` on at least one.
    fn confirmed_down(&self, confirm_failures: i32) -> bool {
        self.status() == "down" && self.consecutive_failures >= confirm_failures
    }
}

/// Health order used to pick a region's lead reporter: higher is healthier.
fn health_rank(status: &str) -> u8 {
    match status {
        "up" => 3,
        "degraded" => 2,
        "down" => 0,
        _ => 1,
    }
}

/// Folds two reporters' consecutive failures into their region's: 0 when either is not failing,
/// otherwise the higher count. Folded over a region, the count is 0 while any fresh reporter is
/// healthy, and the most any reporter has once all of them fail.
fn combine_failures(a: i32, b: i32) -> i32 {
    if a == 0 || b == 0 { 0 } else { a.max(b) }
}

/// Aggregates reporters (already narrowed to the fresh ones) into one view per region, sorted by
/// region. The rule: a region is as healthy as its healthiest reporter (the most recent one among
/// equals). Its consecutive failures are 0 while any of its reporters is not failing, and the
/// highest count among them once every reporter fails ([`combine_failures`]). So one broken
/// worker beside a healthy one neither fails the region nor confirms its failures; once all fresh
/// workers fail, the region is confirmed as soon as one of them reaches `confirm_failures`, and a
/// worker that joins a failing region does not reset it. With one worker per region this is
/// exactly that worker's state.
pub(crate) fn region_views<'a, T: AsRef<RegionStateRow> + 'a>(
    reporters: impl IntoIterator<Item = &'a T>,
) -> Vec<RegionView<'a, T>> {
    let mut by_region: BTreeMap<&'a str, RegionView<'a, T>> = BTreeMap::new();
    for lead in reporters {
        let state = <T as AsRef<RegionStateRow>>::as_ref(lead);
        match by_region.entry(state.region.as_str()) {
            Entry::Vacant(slot) => {
                slot.insert(RegionView {
                    lead,
                    consecutive_failures: state.consecutive_failures,
                    last_checked_at: state.last_checked_at,
                });
            }
            Entry::Occupied(mut slot) => {
                let view = slot.get_mut();
                let current = view.lead_state();
                if (health_rank(&state.status), state.last_checked_at)
                    > (health_rank(&current.status), current.last_checked_at)
                {
                    view.lead = lead;
                }
                view.consecutive_failures =
                    combine_failures(view.consecutive_failures, state.consecutive_failures);
                view.last_checked_at = view.last_checked_at.max(state.last_checked_at);
            }
        }
    }
    by_region.into_values().collect()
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

/// Computes the reporting freshness window (seconds) for a reporter before a dead/offline worker
/// stops masking outages from live ones.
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

/// Oldest `last_checked_at` a fresh reporter may have.
pub(crate) fn freshness_cutoff(now: DateTime<Utc>, max_age_secs: i64) -> DateTime<Utc> {
    now - chrono::Duration::seconds(max_age_secs.max(30))
}

/// Filters `monitor_region_state` rows to the reporters that checked recently (always keeping
/// `latest`, the region and reporter whose result is being evaluated), so a worker that went
/// offline cannot mask an outage the others see. Falls back to all rows if none qualify so the
/// last known state is preserved. Runs per reporter, before [`region_views`] aggregates them.
pub(crate) fn filter_fresh_reporters<'a>(
    reporters: &'a [RegionStateRow],
    latest: Option<(&str, Uuid)>,
    now: DateTime<Utc>,
    max_age_secs: i64,
) -> Vec<&'a RegionStateRow> {
    let cutoff = freshness_cutoff(now, max_age_secs);
    let fresh: Vec<&RegionStateRow> = reporters
        .iter()
        .filter(|r| {
            r.last_checked_at >= cutoff
                || latest
                    .is_some_and(|(region, reporter)| r.region == region && r.reporter == reporter)
        })
        .collect();
    if fresh.is_empty() {
        reporters.iter().collect()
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
/// 3. Updates the reporter's state in `monitor_region_state` + automatic HTTPS SSL tracking
/// 4. Evaluates multi-region quorum over region views (excluding stale offline reporters) +
///    maintenance suppression
/// 5. Opens/updates/resolves auto-incidents without timeline spam & dispatches alerts/subscribers
/// 6. Emits real-time SSE events
///
/// Returns how many results are stored. Results for paused or deleted monitors are dropped on
/// purpose, and so are probe results over the per-worker ingest limit
/// ([`INGEST_LIMIT_WINDOW_SECS`]); neither is an error, so the batch is still acknowledged. A
/// database error while storing is returned instead, so the caller can have the batch sent again
/// (a probe's batch stays unacknowledged); results already stored by an earlier delivery are
/// recognised by id and neither stored nor evaluated twice.
pub async fn ingest_check_results(
    state: &AppState,
    worker_id: Option<Uuid>,
    region: &str,
    results: Vec<CheckResultPayload>,
) -> Result<usize, sqlx::Error> {
    let pool = &state.pool;
    let now = Utc::now();
    let oldest = now - chrono::Duration::days(RETENTION_DAYS);
    let results: Vec<CheckResultPayload> = results
        .into_iter()
        .map(|res| sanitize_result(res, now))
        .filter(|res| res.checked_at >= oldest)
        .collect();
    // Heartbeat results have no worker; the push endpoint has its own one-second dedupe.
    let over_limit = match worker_id {
        Some(worker_id) if !results.is_empty() => {
            over_ingest_limit(&results, &stored_nearby(pool, worker_id, &results).await?)
        }
        _ => Vec::new(),
    };
    let mut accepted = 0usize;
    let mut dropped = 0usize;

    for (index, res) in results.into_iter().enumerate() {
        if over_limit.get(index).copied().unwrap_or(false) {
            dropped += 1;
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

    if dropped > 0 {
        debug!(
            ?worker_id,
            region, dropped, "dropped results over the per-monitor ingest limit"
        );
    }
    Ok(accepted)
}

/// For each result of a probe batch, how many results of its monitor the worker already has
/// stored within [`INGEST_LIMIT_WINDOW_SECS`] of its `checked_at`, capped at
/// [`INGEST_LIMIT_RESULTS`]. The batch's own results are left out (a resend finds them stored);
/// [`over_ingest_limit`] counts them instead. One query per batch, each result a short range on
/// `idx_check_results_monitor_time`; the outer time bounds let TimescaleDB skip chunks the batch
/// cannot touch.
async fn stored_nearby(
    pool: &sqlx::PgPool,
    worker_id: Uuid,
    results: &[CheckResultPayload],
) -> Result<Vec<i64>, sqlx::Error> {
    let window = chrono::Duration::seconds(INGEST_LIMIT_WINDOW_SECS);
    let monitor_ids: Vec<Uuid> = results.iter().map(|r| r.monitor_id).collect();
    let checked_at: Vec<DateTime<Utc>> = results.iter().map(|r| r.checked_at).collect();
    let ids: Vec<Uuid> = results.iter().map(|r| r.id).collect();
    let (Some(&earliest), Some(&latest)) = (checked_at.iter().min(), checked_at.iter().max())
    else {
        return Ok(Vec::new());
    };
    sqlx::query_scalar(
        r#"
        SELECT (
            SELECT COUNT(*) FROM (
                SELECT 1 FROM check_results c
                WHERE c.monitor_id = b.monitor_id
                  AND c.checked_at > b.checked_at - $3
                  AND c.checked_at < b.checked_at + $3
                  AND c.checked_at > $4
                  AND c.checked_at < $5
                  AND c.worker_id = $6
                  AND c.id <> ALL($7)
                LIMIT $8
            ) nearby
        )
        FROM UNNEST($1::uuid[], $2::timestamptz[]) WITH ORDINALITY AS b(monitor_id, checked_at, ord)
        ORDER BY b.ord
        "#,
    )
    .bind(&monitor_ids)
    .bind(&checked_at)
    .bind(window)
    .bind(earliest - window)
    .bind(latest + window)
    .bind(worker_id)
    .bind(&ids)
    .bind(INGEST_LIMIT_RESULTS)
    .fetch_all(pool)
    .await
}

/// Which results of a batch the per-worker ingest limit drops, in batch order: a result is
/// dropped when the stored results near it (`stored_nearby`, same order) plus the results of
/// the same monitor this batch already keeps within [`INGEST_LIMIT_WINDOW_SECS`] reach
/// [`INGEST_LIMIT_RESULTS`].
fn over_ingest_limit(results: &[CheckResultPayload], stored_nearby: &[i64]) -> Vec<bool> {
    let window = chrono::Duration::seconds(INGEST_LIMIT_WINDOW_SECS);
    let mut kept: HashMap<Uuid, Vec<DateTime<Utc>>> = HashMap::new();
    results
        .iter()
        .zip(stored_nearby)
        .map(|(res, &stored)| {
            let lower = res.checked_at - window;
            let upper = res.checked_at + window;
            let monitor_kept = kept.entry(res.monitor_id).or_default();
            let in_batch = monitor_kept
                .iter()
                .filter(|&&at| at > lower && at < upper)
                .count();
            let over = stored.saturating_add(in_batch as i64) >= INGEST_LIMIT_RESULTS;
            if !over {
                monitor_kept.push(res.checked_at);
            }
            over
        })
        .collect()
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
/// its reporter's latest state; the transaction is then dropped without changes.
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

    // 3. Update this reporter's state inside the locked transaction. Each worker keeps its own
    //    row, so workers sharing a region neither overwrite nor mix their failure counts.
    let reporter = worker_id.unwrap_or(SERVER_REPORTER);
    let is_down = res.status == CheckStatus::Down;
    // `xmax = 0` marks a freshly inserted row: the reporter's first result for this monitor.
    let upserted: Option<(i32, bool)> = sqlx::query_as(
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
        ON CONFLICT (monitor_id, region, reporter) DO UPDATE SET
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
        RETURNING consecutive_failures, (xmax = 0) AS inserted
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
    .fetch_optional(&mut **tx)
    .await?;
    let Some((reporter_failures, inserted)) = upserted else {
        // A late result (drained from a probe's disk spool, or a slow retry) that is older
        // than its reporter's latest state stays in the history only, so it cannot roll the
        // monitor back to a stale status or reopen a resolved incident.
        return Ok(None);
    };

    let all_reporters: Vec<RegionStateRow> = sqlx::query_as(
        "SELECT region, reporter, status, consecutive_failures, last_checked_at FROM monitor_region_state WHERE monitor_id = $1",
    )
    .bind(monitor.id)
    .fetch_all(&mut **tx)
    .await?;
    let max_age =
        region_freshness_window_secs(monitor.interval_secs, monitor.timeout_ms, monitor.retries);
    // Freshness follows the server's clock: a probe clock running ahead must not make every
    // other reporter look stale.
    let fresh = filter_fresh_reporters(
        &all_reporters,
        Some((region, reporter)),
        Utc::now(),
        max_age,
    );
    let regions = region_views(fresh.iter().copied());

    // 4. Automatic SSL certificate tracking + staged 30/14/7/1d alert detection
    let ssl_alert = match extract_ssl_metadata(&monitor.monitor_type, &res.metadata) {
        Some(cert) => track_certificate(tx, &monitor, region, reporter, cert, &fresh).await?,
        None => None,
    };

    // 5. Evaluate quorum over fresh region views (so offline workers never mask outages)
    let confirm_failures = monitor.confirm_failures.max(1) as i32;
    // Region views come sorted by region, one per region.
    let failing_regions: Vec<String> = regions
        .iter()
        .filter(|r| r.confirmed_down(confirm_failures))
        .map(|r| r.region().to_string())
        .collect();

    let new_status = if monitor.in_maintenance {
        CheckStatus::Maintenance
    } else {
        compute_quorum_status(
            &regions,
            monitor.quorum_min_regions.max(1) as usize,
            confirm_failures,
        )
    };
    let old_status = CheckStatus::from_str_lossy(&monitor.status);
    // The reporter's count before this result; none for its first one. A down result adds one.
    let previous_failures = (!inserted).then_some((reporter_failures - 1).max(0));
    let confirms_region = result_confirms_region(
        &fresh,
        region,
        reporter,
        reporter_failures,
        previous_failures,
        confirm_failures,
    );
    let alert_degraded =
        should_alert_degraded(old_status, &regions, confirms_region, confirm_failures);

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

/// Stores the certificate the monitor's fresh reporters see with the fewest days left and
/// decides its staged expiry alert ([`ssl_alert_step`]). Every fresh worker counts, not one per
/// region: a worker that still sees an old certificate means some edge still serves it.
async fn track_certificate(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    monitor: &MonitorMetaRow,
    region: &str,
    reporter: Uuid,
    cert: CertTelemetry,
    fresh: &[&RegionStateRow],
) -> Result<Option<SslAlert>, sqlx::Error> {
    let mut worst = (cert, region.to_string());
    let others: Vec<(&str, Uuid)> = fresh
        .iter()
        .filter(|r| !(r.region == region && r.reporter == reporter))
        .map(|r| (r.region.as_str(), r.reporter))
        .collect();
    if !others.is_empty() {
        let other_reporters: Vec<Uuid> = others.iter().map(|&(_, id)| id).collect();
        let rows: Vec<(String, Uuid, serde_json::Value)> = sqlx::query_as(
            "SELECT region, reporter, last_metadata FROM monitor_region_state WHERE monitor_id = $1 AND reporter = ANY($2)",
        )
        .bind(monitor.id)
        .bind(&other_reporters)
        .fetch_all(&mut **tx)
        .await?;
        for (other_region, other_reporter, metadata) in rows {
            let is_fresh_other = others
                .iter()
                .any(|&(r, id)| r == other_region && id == other_reporter);
            if !is_fresh_other {
                continue;
            }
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

/// The monitor's status from its region views ([`region_views`] over the fresh reporters): Down
/// once `quorum_min_regions` regions (at most as many as report) are confirmed down, Degraded
/// while any region is degraded or failing, Up otherwise, Pending with nothing reported.
pub(crate) fn compute_quorum_status(
    regions: &[RegionView<'_, RegionStateRow>],
    quorum_min_regions: usize,
    confirm_failures: i32,
) -> CheckStatus {
    if regions.is_empty() {
        return CheckStatus::Pending;
    }
    let effective_quorum = quorum_min_regions.min(regions.len()).max(1);
    let confirmed_down = regions
        .iter()
        .filter(|r| r.confirmed_down(confirm_failures))
        .count();
    if confirmed_down >= effective_quorum {
        return CheckStatus::Down;
    }

    let any_degraded_or_flapping = regions
        .iter()
        .any(|r| matches!(r.status(), "degraded" | "down"));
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

/// Whether the reporting worker's result is the one that confirmed its region down: the region's
/// count ([`combine_failures`] over its fresh reporters) reaches `confirm_failures` now and did
/// not with that worker's previous count (`None` when this is its first result, so it did not
/// count before; 0 when it was not failing). With several workers the region can confirm on a
/// worker's first failure (its peers already failing past the threshold) and stay confirmed
/// across later results, so the crossing is judged on the region, not on the worker's own count.
fn result_confirms_region(
    fresh: &[&RegionStateRow],
    region: &str,
    reporter: Uuid,
    reporter_failures: i32,
    previous_failures: Option<i32>,
    confirm_failures: i32,
) -> bool {
    let fold =
        |acc: Option<i32>, count: i32| Some(acc.map_or(count, |a| combine_failures(a, count)));
    let mut now: Option<i32> = None;
    let mut before: Option<i32> = None;
    for r in fresh.iter().filter(|r| r.region == region) {
        if r.reporter == reporter {
            now = fold(now, reporter_failures);
            if let Some(previous) = previous_failures {
                before = fold(before, previous);
            }
        } else {
            now = fold(now, r.consecutive_failures);
            before = fold(before, r.consecutive_failures);
        }
    }
    now.is_some_and(|n| n >= confirm_failures) && before.is_none_or(|b| b < confirm_failures)
}

/// Decides whether a transition into `Degraded` is worth a DEGRADED alert. A single failed
/// check that has not reached `confirm_failures` yet stays silent (that is what the setting is
/// for); a region that reports `degraded` itself (slow response, expiring certificate) or a
/// region that just confirmed its failures without enough regions for a Down quorum does alert,
/// once, on the result that confirmed it ([`result_confirms_region`]).
fn should_alert_degraded(
    old_status: CheckStatus,
    regions: &[RegionView<'_, RegionStateRow>],
    confirms_region: bool,
    confirm_failures: i32,
) -> bool {
    match old_status {
        CheckStatus::Up => regions
            .iter()
            .any(|r| r.status() == "degraded" || r.confirmed_down(confirm_failures)),
        CheckStatus::Degraded => confirms_region,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reporter row: worker number `worker` in `region`.
    fn row(
        region: &str,
        worker: u128,
        status: &str,
        failures: i32,
        at: DateTime<Utc>,
    ) -> RegionStateRow {
        RegionStateRow {
            region: region.into(),
            reporter: Uuid::from_u128(worker),
            status: status.into(),
            consecutive_failures: failures,
            last_checked_at: at,
        }
    }

    fn result_at(monitor_id: Uuid, checked_at: DateTime<Utc>) -> CheckResultPayload {
        CheckResultPayload {
            id: Uuid::new_v4(),
            monitor_id,
            checked_at,
            status: CheckStatus::Up,
            latency_ms: 1.0,
            timings: Default::default(),
            status_code: None,
            error: None,
            metadata: serde_json::json!({}),
        }
    }

    #[test]
    fn quorum_requires_k_confirmed_regions() {
        let now = Utc::now();
        let states = vec![
            row("us-east", 1, "down", 2, now),
            row("eu-central", 2, "up", 0, now),
            row("ap-south", 3, "up", 0, now),
        ];
        let views = region_views(&states);
        assert_eq!(compute_quorum_status(&views, 2, 2), CheckStatus::Degraded);
        assert_eq!(compute_quorum_status(&views, 1, 2), CheckStatus::Down);
        assert_eq!(compute_quorum_status(&views, 1, 3), CheckStatus::Degraded);
    }

    #[test]
    fn stale_offline_region_does_not_mask_outage() {
        let now = Utc::now();
        let stale = now - chrono::Duration::minutes(15);
        let states = vec![
            row("us-east", 1, "down", 2, now),
            row("eu-dead-vps", 2, "up", 0, stale),
        ];
        let max_age = region_freshness_window_secs(60, 10_000, 1);
        let fresh =
            filter_fresh_reporters(&states, Some(("us-east", Uuid::from_u128(1))), now, max_age);
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].region, "us-east");
        // Even with quorum_min_regions = 2, effective quorum adapts to the 1 live reporting region
        let views = region_views(fresh.iter().copied());
        assert_eq!(compute_quorum_status(&views, 2, 2), CheckStatus::Down);
    }

    #[test]
    fn one_failing_worker_does_not_fail_its_region() {
        let now = Utc::now();
        // Worker 1 in eu is broken, worker 2 next to it sees the target fine.
        let states = vec![
            row("eu", 1, "down", 5, now),
            row("eu", 2, "up", 0, now),
            row("us", 3, "up", 0, now),
        ];
        let views = region_views(&states);
        assert_eq!(views.len(), 2);
        assert_eq!(views[0].region(), "eu");
        assert_eq!(views[0].status(), "up");
        assert_eq!(views[0].consecutive_failures, 0);
        assert_eq!(compute_quorum_status(&views, 1, 2), CheckStatus::Up);

        // Both eu workers fail, one past the threshold: the region is confirmed.
        let both = vec![row("eu", 1, "down", 5, now), row("eu", 2, "down", 1, now)];
        let views = region_views(&both);
        assert_eq!(views[0].consecutive_failures, 5);
        assert_eq!(compute_quorum_status(&views, 1, 2), CheckStatus::Down);
        // Neither has reached it yet: not confirmed.
        let early = vec![row("eu", 1, "down", 1, now), row("eu", 2, "down", 1, now)];
        assert_eq!(
            compute_quorum_status(&region_views(&early), 1, 2),
            CheckStatus::Degraded
        );
    }

    #[test]
    fn worker_joining_a_failing_region_keeps_it_confirmed() {
        let now = Utc::now();
        // Worker 2 is new in eu and has failed once; worker 1 confirmed the outage long ago.
        let states = vec![row("eu", 1, "down", 7, now), row("eu", 2, "down", 1, now)];
        let views = region_views(&states);
        assert_eq!(views[0].consecutive_failures, 7);
        assert_eq!(compute_quorum_status(&views, 1, 2), CheckStatus::Down);
        // Its first result neither un-confirms the region nor confirms it a second time.
        let refs: Vec<&RegionStateRow> = states.iter().collect();
        let new_worker = Uuid::from_u128(2);
        assert!(!result_confirms_region(&refs, "eu", new_worker, 1, None, 2));
        // Had worker 2 been healthy before, the region was not confirmed: now it is.
        assert!(result_confirms_region(
            &refs,
            "eu",
            new_worker,
            1,
            Some(0),
            2
        ));
    }

    #[test]
    fn offline_worker_does_not_mask_its_region_peer() {
        let now = Utc::now();
        let stale = now - chrono::Duration::minutes(15);
        // Worker 2 went offline while the target was still up; worker 1 now sees it down.
        let states = vec![row("eu", 1, "down", 3, now), row("eu", 2, "up", 0, stale)];
        let max_age = region_freshness_window_secs(60, 10_000, 1);
        let fresh = filter_fresh_reporters(&states, Some(("eu", Uuid::from_u128(1))), now, max_age);
        let views = region_views(fresh.iter().copied());
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].lead.reporter, Uuid::from_u128(1));
        assert_eq!(compute_quorum_status(&views, 1, 2), CheckStatus::Down);
    }

    #[test]
    fn region_view_takes_latest_of_equally_healthy_workers() {
        let now = Utc::now();
        let earlier = now - chrono::Duration::seconds(30);
        let states = vec![
            row("us", 3, "degraded", 0, now),
            row("eu", 1, "up", 0, earlier),
            row("eu", 2, "up", 0, now),
        ];
        let views = region_views(&states);
        let regions: Vec<&str> = views.iter().map(|v| v.region()).collect();
        assert_eq!(regions, ["eu", "us"]);
        assert_eq!(views[0].lead.reporter, Uuid::from_u128(2));
        assert_eq!(views[0].last_checked_at, now);
        assert_eq!(views[1].status(), "degraded");
    }

    #[test]
    fn ingest_limit_keeps_close_genuine_results() {
        let monitor = Uuid::new_v4();
        let now = Utc::now();
        // A check that hit its timeout is followed at once by the next one.
        let batch = [
            result_at(monitor, now),
            result_at(monitor, now + chrono::Duration::milliseconds(5)),
        ];
        assert_eq!(over_ingest_limit(&batch, &[14, 14]), [false, false]);
    }

    #[test]
    fn ingest_limit_caps_a_flood_per_monitor() {
        let monitor = Uuid::new_v4();
        let other = Uuid::new_v4();
        let now = Utc::now();
        let limit = INGEST_LIMIT_RESULTS as usize;
        let flood: Vec<CheckResultPayload> =
            (0..limit + 40).map(|_| result_at(monitor, now)).collect();
        let dropped = over_ingest_limit(&flood, &vec![0; flood.len()]);
        assert_eq!(dropped.iter().filter(|&&d| !d).count(), limit);
        assert!(dropped[limit..].iter().all(|&d| d));

        // Stored neighbours count; other monitors and results outside the window do not.
        let window = chrono::Duration::seconds(INGEST_LIMIT_WINDOW_SECS);
        let batch = [
            result_at(monitor, now),
            result_at(monitor, now),
            result_at(monitor, now + window),
            result_at(other, now),
        ];
        let near_limit = INGEST_LIMIT_RESULTS - 1;
        assert_eq!(
            over_ingest_limit(&batch, &[near_limit; 4]),
            [false, true, false, false]
        );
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

    /// Whether the result that left worker `worker` in `region` with its row in `rows` raises a
    /// DEGRADED alert from `old`.
    fn alerts_degraded(
        old: CheckStatus,
        rows: &[RegionStateRow],
        region: &str,
        worker: u128,
        confirm: i32,
    ) -> bool {
        let reporter = Uuid::from_u128(worker);
        let fresh: Vec<&RegionStateRow> = rows.iter().collect();
        let failures = rows
            .iter()
            .find(|r| r.region == region && r.reporter == reporter)
            .map_or(0, |r| r.consecutive_failures);
        let confirms = result_confirms_region(
            &fresh,
            region,
            reporter,
            failures,
            Some((failures - 1).max(0)),
            confirm,
        );
        should_alert_degraded(old, &region_views(fresh.iter().copied()), confirms, confirm)
    }

    #[test]
    fn degraded_alert_waits_for_confirmed_failures() {
        let now = Utc::now();
        let first_failure = [row("eu", 1, "down", 1, now)];
        assert!(!alerts_degraded(
            CheckStatus::Up,
            &first_failure,
            "eu",
            1,
            2
        ));

        let slow = [row("eu", 1, "degraded", 0, now)];
        assert!(alerts_degraded(CheckStatus::Up, &slow, "eu", 1, 2));

        // One region confirms its failures but the quorum needs two: alert once, on the crossing.
        let partial = [row("eu", 1, "down", 2, now), row("us", 2, "up", 0, now)];
        assert!(alerts_degraded(CheckStatus::Degraded, &partial, "eu", 1, 2));
        let still_partial = [row("eu", 1, "down", 3, now), row("us", 2, "up", 0, now)];
        assert!(!alerts_degraded(
            CheckStatus::Degraded,
            &still_partial,
            "eu",
            1,
            2
        ));
    }

    #[test]
    fn degraded_alert_fires_once_per_multi_worker_region() {
        let now = Utc::now();
        // Worker 1 is past the threshold; the region confirms when worker 2 starts failing too.
        let confirming = [
            row("eu", 1, "down", 3, now),
            row("eu", 2, "down", 1, now),
            row("us", 3, "up", 0, now),
        ];
        assert!(alerts_degraded(
            CheckStatus::Degraded,
            &confirming,
            "eu",
            2,
            2
        ));
        // Either worker reporting again leaves the region confirmed: nothing crossed.
        let again = [
            row("eu", 1, "down", 4, now),
            row("eu", 2, "down", 1, now),
            row("us", 3, "up", 0, now),
        ];
        assert!(!alerts_degraded(CheckStatus::Degraded, &again, "eu", 1, 2));
        let again = [
            row("eu", 1, "down", 4, now),
            row("eu", 2, "down", 2, now),
            row("us", 3, "up", 0, now),
        ];
        assert!(!alerts_degraded(CheckStatus::Degraded, &again, "eu", 2, 2));
        // Worker 1 crossing while worker 2 is still healthy does not confirm the region.
        let split = [row("eu", 1, "down", 2, now), row("eu", 2, "up", 0, now)];
        assert!(!alerts_degraded(CheckStatus::Degraded, &split, "eu", 1, 2));
    }
}
