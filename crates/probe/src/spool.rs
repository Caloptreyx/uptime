use pulsegrid_shared::CheckResultPayload;
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use tracing::warn;
use uuid::Uuid;

const MAX_SPOOL_ITEMS: usize = 10_000;

/// Durable JSONL spool on disk so check results survive server/network outages.
///
/// The file is read once at startup; afterwards the spool keeps its entries in memory and
/// mirrors them to disk (appends, then atomic rewrites when entries leave). Entries are
/// removed by result id once the server acknowledged the batch that carried them.
pub struct DiskSpool {
    path: PathBuf,
    entries: Mutex<VecDeque<Entry>>,
}

struct Entry {
    id: Uuid,
    line: String,
}

impl DiskSpool {
    /// Loads the spool file. Corrupt lines (e.g. a partial write before a crash) are dropped
    /// and the file is rewritten without them; at most the newest `MAX_SPOOL_ITEMS` are kept.
    pub async fn open(path: impl AsRef<Path>) -> Self {
        let path = path.as_ref().to_path_buf();
        let content = match fs::read_to_string(&path).await {
            Ok(c) => c,
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    warn!(error = %e, path = %path.display(), "could not read spool file; starting empty");
                }
                String::new()
            }
        };
        let (mut entries, corrupt) = parse_lines(&content);
        let overflow = entries.len().saturating_sub(MAX_SPOOL_ITEMS);
        entries.drain(..overflow);
        let spool = Self {
            path,
            entries: Mutex::new(entries),
        };
        if corrupt > 0 || overflow > 0 {
            warn!(corrupt, dropped = overflow, "cleaned up spool file");
            let entries = spool.entries.lock().await;
            if let Err(e) = spool.rewrite(&entries).await {
                warn!(error = %e, "failed to rewrite spool file");
            }
        }
        spool
    }

    /// Adds results to the end of the spool, dropping the oldest beyond `MAX_SPOOL_ITEMS`.
    pub async fn append(&self, results: &[CheckResultPayload]) -> anyhow::Result<()> {
        if results.is_empty() {
            return Ok(());
        }
        let mut lines = Vec::with_capacity(results.len());
        for item in results {
            lines.push(Entry {
                id: item.id,
                line: serde_json::to_string(item)?,
            });
        }

        let mut entries = self.entries.lock().await;
        let overflow = (entries.len() + lines.len()).saturating_sub(MAX_SPOOL_ITEMS);
        if overflow > 0 {
            warn!(dropped = overflow, "spool full; dropping oldest results");
            let from_old = overflow.min(entries.len());
            entries.drain(..from_old);
            lines.drain(..overflow - from_old);
            entries.extend(lines);
            return self.rewrite(&entries).await;
        }

        if let Some(parent) = self.path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent).await.ok();
        }
        let mut body = String::new();
        for entry in &lines {
            body.push_str(&entry.line);
            body.push('\n');
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .await?;
        file.write_all(body.as_bytes()).await?;
        file.flush().await?;
        entries.extend(lines);
        Ok(())
    }

    pub async fn count(&self) -> usize {
        self.entries.lock().await.len()
    }

    /// The oldest `limit` spooled results, left in the spool until [`DiskSpool::remove`].
    pub async fn peek_batch(&self, limit: usize) -> Vec<CheckResultPayload> {
        let entries = self.entries.lock().await;
        entries
            .iter()
            .take(limit)
            .filter_map(|e| serde_json::from_str(&e.line).ok())
            .collect()
    }

    /// Removes the results with these ids after the server acknowledged them.
    pub async fn remove(&self, ids: &[Uuid]) -> anyhow::Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let ids: HashSet<&Uuid> = ids.iter().collect();
        let mut entries = self.entries.lock().await;
        let before = entries.len();
        entries.retain(|e| !ids.contains(&e.id));
        if entries.len() == before {
            return Ok(());
        }
        self.rewrite(&entries).await
    }

    /// Replaces the file with `entries` through a temporary file and a rename, so a crash
    /// leaves either the old or the new spool.
    async fn rewrite(&self, entries: &VecDeque<Entry>) -> anyhow::Result<()> {
        if entries.is_empty() {
            match fs::remove_file(&self.path).await {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(e) => return Err(e.into()),
            }
        }
        if let Some(parent) = self.path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent).await.ok();
        }
        let mut body = String::new();
        for entry in entries {
            body.push_str(&entry.line);
            body.push('\n');
        }
        let tmp = temp_path(&self.path);
        let mut file = fs::File::create(&tmp).await?;
        file.write_all(body.as_bytes()).await?;
        file.sync_all().await?;
        drop(file);
        fs::rename(&tmp, &self.path).await?;
        Ok(())
    }
}

fn temp_path(path: &Path) -> PathBuf {
    let mut name = OsString::from(path.as_os_str());
    name.push(".tmp");
    PathBuf::from(name)
}

/// Valid spool lines in order, plus the number of corrupt lines skipped.
fn parse_lines(content: &str) -> (VecDeque<Entry>, usize) {
    let mut entries = VecDeque::new();
    let mut corrupt = 0;
    for line in content.lines().map(str::trim).filter(|l| !l.is_empty()) {
        match serde_json::from_str::<CheckResultPayload>(line) {
            Ok(item) => entries.push_back(Entry {
                id: item.id,
                line: line.to_string(),
            }),
            Err(_) => corrupt += 1,
        }
    }
    (entries, corrupt)
}

/// How long a sent batch may wait for its Ack. The server does not Ack batches it failed to
/// store; after this the batch is sent again.
pub const ACK_TIMEOUT: Duration = Duration::from_secs(60);

/// What an unacknowledged batch carried.
pub enum Batch {
    /// Fresh results, held only in memory until acknowledged.
    Live(Vec<CheckResultPayload>),
    /// Results still in the spool file, removed by id once acknowledged.
    Spooled(Vec<Uuid>),
}

/// Batches sent to the server that have not been acknowledged yet.
#[derive(Default)]
pub struct InFlight {
    batches: HashMap<Uuid, (Instant, Batch)>,
}

impl InFlight {
    pub fn insert(&mut self, batch_id: Uuid, batch: Batch, now: Instant) {
        self.batches.insert(batch_id, (now, batch));
    }

    pub fn ack(&mut self, batch_id: Uuid) -> Option<Batch> {
        self.batches.remove(&batch_id).map(|(_, b)| b)
    }

    /// Whether a spool batch is still waiting for its Ack (the drain sends one at a time).
    pub fn has_spooled(&self) -> bool {
        self.batches
            .values()
            .any(|(_, b)| matches!(b, Batch::Spooled(_)))
    }

    /// Removes and returns batches sent at least `ttl` before `now`.
    pub fn take_expired(&mut self, now: Instant, ttl: Duration) -> Vec<Batch> {
        let expired: Vec<Uuid> = self
            .batches
            .iter()
            .filter(|(_, (sent, _))| now.saturating_duration_since(*sent) >= ttl)
            .map(|(id, _)| *id)
            .collect();
        expired.into_iter().filter_map(|id| self.ack(id)).collect()
    }

    /// Removes every batch, e.g. when the connection that carried them is gone.
    pub fn take_all(&mut self) -> Vec<Batch> {
        self.batches.drain().map(|(_, (_, b))| b).collect()
    }
}

/// Puts unacknowledged live results back into the spool so the drain resends them.
/// Spooled batches need nothing: their results never left the spool.
pub async fn requeue(spool: &DiskSpool, batches: Vec<Batch>) {
    for batch in batches {
        if let Batch::Live(results) = batch
            && let Err(e) = spool.append(&results).await
        {
            warn!(error = %e, count = results.len(), "failed to spool unacknowledged results");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use pulsegrid_shared::{CheckStatus, TimingBreakdown};

    fn result() -> CheckResultPayload {
        CheckResultPayload {
            id: Uuid::new_v4(),
            monitor_id: Uuid::new_v4(),
            checked_at: Utc::now(),
            status: CheckStatus::Up,
            latency_ms: 12.0,
            timings: TimingBreakdown::default(),
            status_code: Some(200),
            error: None,
            metadata: serde_json::json!({}),
        }
    }

    fn temp_spool_path() -> PathBuf {
        std::env::temp_dir().join(format!("probe-spool-test-{}.jsonl", Uuid::new_v4()))
    }

    fn ids(results: &[CheckResultPayload]) -> Vec<Uuid> {
        results.iter().map(|r| r.id).collect()
    }

    #[tokio::test]
    async fn survives_restart_and_drops_corrupt_lines() {
        let path = temp_spool_path();
        let spool = DiskSpool::open(&path).await;
        let batch = vec![result(), result()];
        spool.append(&batch).await.unwrap();
        // A crash in the middle of an append leaves a partial line behind.
        let mut f = OpenOptions::new().append(true).open(&path).await.unwrap();
        f.write_all(b"{\"id\":\"trunc").await.unwrap();
        drop(f);

        let reopened = DiskSpool::open(&path).await;
        assert_eq!(reopened.count().await, 2);
        assert_eq!(ids(&reopened.peek_batch(10).await), ids(&batch));
        let on_disk = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            on_disk.lines().count(),
            2,
            "corrupt line removed from the file"
        );
        assert!(!temp_path(&path).exists());
        let _ = std::fs::remove_file(&path);
    }

    #[tokio::test]
    async fn acked_ids_are_removed_while_new_results_arrive() {
        let path = temp_spool_path();
        let spool = DiskSpool::open(&path).await;
        let first = vec![result(), result(), result()];
        spool.append(&first).await.unwrap();
        let sent = spool.peek_batch(2).await;
        assert_eq!(ids(&sent), ids(&first[..2]));

        // More results arrive while the batch waits for its Ack.
        let later = vec![result()];
        spool.append(&later).await.unwrap();
        spool.remove(&ids(&sent)).await.unwrap();

        assert_eq!(
            ids(&spool.peek_batch(10).await),
            vec![first[2].id, later[0].id]
        );
        let reopened = DiskSpool::open(&path).await;
        assert_eq!(reopened.count().await, 2);

        reopened.remove(&[first[2].id, later[0].id]).await.unwrap();
        assert_eq!(reopened.count().await, 0);
        assert!(!path.exists(), "empty spool removes its file");
    }

    #[tokio::test]
    async fn append_enforces_the_cap() {
        let path = temp_spool_path();
        let spool = DiskSpool::open(&path).await;
        let old: Vec<_> = (0..MAX_SPOOL_ITEMS - 1).map(|_| result()).collect();
        spool.append(&old).await.unwrap();
        let new = vec![result(), result(), result()];
        spool.append(&new).await.unwrap();

        assert_eq!(spool.count().await, MAX_SPOOL_ITEMS);
        let reopened = DiskSpool::open(&path).await;
        assert_eq!(reopened.count().await, MAX_SPOOL_ITEMS);
        let head = reopened.peek_batch(1).await;
        assert_eq!(head[0].id, old[2].id, "the two oldest were dropped");
        let _ = std::fs::remove_file(&path);
    }

    #[tokio::test]
    async fn unacked_batches_are_resent_after_disconnect_or_timeout() {
        let path = temp_spool_path();
        let spool = DiskSpool::open(&path).await;
        let t0 = Instant::now();
        let mut inflight = InFlight::default();

        let spooled_id = Uuid::new_v4();
        inflight.insert(spooled_id, Batch::Spooled(vec![Uuid::new_v4()]), t0);
        let live = vec![result()];
        inflight.insert(
            Uuid::new_v4(),
            Batch::Live(live.clone()),
            t0 + Duration::from_secs(30),
        );
        assert!(inflight.has_spooled());

        // The spool batch was never acked: after the timeout the drain may resend.
        let expired = inflight.take_expired(t0 + ACK_TIMEOUT, ACK_TIMEOUT);
        assert_eq!(expired.len(), 1);
        assert!(!inflight.has_spooled());
        assert!(inflight.ack(spooled_id).is_none(), "late Ack is ignored");

        // The connection drops: the live batch goes back to the spool.
        requeue(&spool, inflight.take_all()).await;
        assert!(inflight.take_all().is_empty());
        assert_eq!(ids(&spool.peek_batch(10).await), ids(&live));
        let _ = std::fs::remove_file(&path);
    }
}
