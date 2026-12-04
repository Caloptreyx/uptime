use crate::checks;
use pulsegrid_shared::{CheckResultPayload, MonitorAssignment};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::{Mutex, Semaphore, mpsc};
use tokio::task::JoinHandle;
use tracing::{debug, info};
use uuid::Uuid;

struct RunningMonitor {
    assignment: MonitorAssignment,
    /// Set while a check of this monitor is queued or running (scheduled or triggered).
    busy: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

/// Marks a monitor busy until dropped, also when the task holding it is aborted.
struct BusyGuard(Arc<AtomicBool>);

impl BusyGuard {
    /// `None` when a check of the monitor is already queued or running.
    fn acquire(flag: &Arc<AtomicBool>) -> Option<Self> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self(flag.clone()))
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub struct MonitorScheduler {
    tasks: Mutex<HashMap<Uuid, RunningMonitor>>,
    result_tx: mpsc::Sender<CheckResultPayload>,
    concurrency: Arc<Semaphore>,
}

impl MonitorScheduler {
    pub fn new(result_tx: mpsc::Sender<CheckResultPayload>, max_concurrency: usize) -> Self {
        Self {
            tasks: Mutex::new(HashMap::new()),
            result_tx,
            concurrency: Arc::new(Semaphore::new(max_concurrency.max(4))),
        }
    }

    pub async fn active_count(&self) -> usize {
        self.tasks.lock().await.len()
    }

    /// Reconciles active tasks immediately upon receiving a `SyncAssignments` push from the server.
    pub async fn sync(&self, assignments: Vec<MonitorAssignment>) {
        let mut tasks = self.tasks.lock().await;
        let incoming: HashMap<Uuid, MonitorAssignment> =
            assignments.into_iter().map(|a| (a.monitor_id, a)).collect();

        // Cancel removed monitors
        let to_remove: Vec<Uuid> = tasks
            .keys()
            .filter(|id| !incoming.contains_key(id))
            .copied()
            .collect();
        for id in to_remove {
            if let Some(running) = tasks.remove(&id) {
                running.handle.abort();
                debug!(monitor_id = %id, "stopped removed monitor");
            }
        }

        // Spawn new or updated monitors
        for (id, assignment) in incoming {
            let needs_spawn = match tasks.get(&id) {
                Some(existing)
                    if existing.assignment.revision == assignment.revision
                        && existing.assignment.restrict_private_targets
                            == assignment.restrict_private_targets =>
                {
                    false
                }
                Some(_) => {
                    if let Some(old) = tasks.remove(&id) {
                        old.handle.abort();
                    }
                    true
                }
                None => true,
            };

            if needs_spawn {
                let busy = Arc::new(AtomicBool::new(false));
                let handle = self.spawn_monitor_loop(assignment.clone(), busy.clone());
                info!(
                    monitor_id = %id,
                    name = %assignment.name,
                    interval_secs = assignment.interval_secs,
                    "scheduled monitor"
                );
                tasks.insert(
                    id,
                    RunningMonitor {
                        assignment,
                        busy,
                        handle,
                    },
                );
            }
        }
    }

    /// Immediately runs an on-demand check for a specific monitor. Dropped while a check of
    /// that monitor is already queued or running.
    pub async fn trigger_now(&self, monitor_id: Uuid) {
        let (assignment, guard) = {
            let tasks = self.tasks.lock().await;
            let Some(running) = tasks.get(&monitor_id) else {
                return;
            };
            let Some(guard) = BusyGuard::acquire(&running.busy) else {
                debug!(%monitor_id, "check already running; TriggerNow dropped");
                return;
            };
            (running.assignment.clone(), guard)
        };
        let tx = self.result_tx.clone();
        let sem = self.concurrency.clone();
        tokio::spawn(async move {
            let _guard = guard;
            let Ok(_permit) = sem.acquire_owned().await else {
                return;
            };
            let res = checks::execute_with_retries(&assignment).await;
            let _ = tx.send(res).await;
        });
    }

    fn spawn_monitor_loop(
        &self,
        assignment: MonitorAssignment,
        busy: Arc<AtomicBool>,
    ) -> JoinHandle<()> {
        let tx = self.result_tx.clone();
        let sem = self.concurrency.clone();
        let interval = Duration::from_secs(assignment.interval_secs.max(5));

        tokio::spawn(async move {
            // Small jitter (0..1500ms) so reconnects don't thundering-herd targets
            let jitter_ms = (assignment.monitor_id.as_u128() % 1500) as u64;
            tokio::time::sleep(Duration::from_millis(jitter_ms)).await;

            let mut ticker = tokio::time::interval(interval);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

            loop {
                ticker.tick().await;
                // A triggered check of this monitor is in progress; its result covers this tick.
                let Some(guard) = BusyGuard::acquire(&busy) else {
                    continue;
                };
                let permit = match sem.clone().acquire_owned().await {
                    Ok(p) => p,
                    Err(_) => break,
                };
                let result = checks::execute_with_retries(&assignment).await;
                drop(permit);
                drop(guard);
                if tx.send(result).await.is_err() {
                    break;
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy_guard_admits_one_check_at_a_time() {
        let flag = Arc::new(AtomicBool::new(false));
        let first = BusyGuard::acquire(&flag).expect("idle monitor");
        assert!(
            BusyGuard::acquire(&flag).is_none(),
            "second check must be dropped"
        );
        drop(first);
        assert!(
            BusyGuard::acquire(&flag).is_some(),
            "free again after the check"
        );
    }
}
