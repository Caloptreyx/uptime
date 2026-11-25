use pulsegrid_shared::CheckResultPayload;
use std::path::{Path, PathBuf};
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

const MAX_SPOOL_ITEMS: usize = 10_000;

/// Durable JSONL spool on disk so check results survive server/network outages.
pub struct DiskSpool {
    path: PathBuf,
    lock: Mutex<()>,
}

impl DiskSpool {
    pub fn new(path: impl AsRef<Path>) -> Self {
        Self {
            path: path.as_ref().to_path_buf(),
            lock: Mutex::new(()),
        }
    }

    pub async fn append(&self, results: &[CheckResultPayload]) -> anyhow::Result<()> {
        if results.is_empty() {
            return Ok(());
        }
        let _guard = self.lock.lock().await;
        if let Some(parent) = self.path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent).await.ok();
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .await?;
        for item in results {
            let mut line = serde_json::to_string(item)?;
            line.push('\n');
            file.write_all(line.as_bytes()).await?;
        }
        file.flush().await?;
        Ok(())
    }

    pub async fn count(&self) -> usize {
        let _guard = self.lock.lock().await;
        match fs::read_to_string(&self.path).await {
            Ok(content) => content.lines().filter(|l| !l.trim().is_empty()).count(),
            Err(_) => 0,
        }
    }

    /// Reads up to `limit` spooled results without deleting them yet.
    pub async fn peek_batch(&self, limit: usize) -> anyhow::Result<Vec<CheckResultPayload>> {
        let _guard = self.lock.lock().await;
        let content = match fs::read_to_string(&self.path).await {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        };
        let mut out = Vec::new();
        for line in content.lines() {
            if out.len() >= limit {
                break;
            }
            if line.trim().is_empty() {
                continue;
            }
            if let Ok(item) = serde_json::from_str::<CheckResultPayload>(line) {
                out.push(item);
            }
        }
        Ok(out)
    }

    /// Removes the first `consumed` valid lines from the spool file after server Ack.
    pub async fn ack_count(&self, consumed: usize) -> anyhow::Result<()> {
        if consumed == 0 {
            return Ok(());
        }
        let _guard = self.lock.lock().await;
        let content = match fs::read_to_string(&self.path).await {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        let mut remaining: Vec<&str> = content
            .lines()
            .filter(|l| !l.trim().is_empty())
            .skip(consumed)
            .collect();
        if remaining.len() > MAX_SPOOL_ITEMS {
            let drain = remaining.len() - MAX_SPOOL_ITEMS;
            remaining.drain(0..drain);
        }
        if remaining.is_empty() {
            let _ = fs::remove_file(&self.path).await;
        } else {
            let mut body = remaining.join("\n");
            body.push('\n');
            fs::write(&self.path, body).await?;
        }
        Ok(())
    }
}
