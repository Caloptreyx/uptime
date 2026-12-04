mod checks;
mod scheduler;
mod spool;

use clap::Parser;
use futures_util::{SinkExt, StreamExt};
use pulsegrid_shared::{CheckResultPayload, ProbeToServer, ServerToProbe};
use scheduler::MonitorScheduler;
use spool::{ACK_TIMEOUT, Batch, DiskSpool, InFlight};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{Mutex, mpsc};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tracing::{error, info, warn};
use uuid::Uuid;

/// The probe pings the server this often; servers also send `Ping` messages.
const PING_INTERVAL: Duration = Duration::from_secs(15);
/// A connection that delivers no frame for this long is considered dead.
const READ_TIMEOUT: Duration = Duration::from_secs(45);

type WsSlot = Arc<Mutex<Option<mpsc::Sender<ProbeToServer>>>>;
type SharedInFlight = Arc<Mutex<InFlight>>;

#[derive(Debug, Parser)]
#[command(name = "uptime-probe", about = "Uptime distributed monitoring probe")]
struct Args {
    /// WebSocket URL of Uptime server (e.g. ws://localhost:4100/ws/probe)
    #[arg(long, env = "UPTIME_SERVER_URL")]
    server_url: Option<String>,

    /// Worker authentication token
    #[arg(long, env = "UPTIME_WORKER_TOKEN")]
    token: Option<String>,

    /// Probe region identifier (e.g. us-east, eu-central, local)
    #[arg(long, env = "UPTIME_REGION")]
    region: Option<String>,

    /// Path to durable disk spool for results captured while disconnected
    #[arg(long, env = "UPTIME_SPOOL_PATH")]
    spool_path: Option<PathBuf>,

    /// Maximum concurrent checks
    #[arg(long, env = "UPTIME_MAX_CONCURRENCY")]
    max_concurrency: Option<usize>,
}

struct ResolvedArgs {
    server_url: String,
    token: String,
    region: String,
    spool_path: PathBuf,
    max_concurrency: usize,
}

impl Args {
    fn resolve(self) -> anyhow::Result<ResolvedArgs> {
        let env_opt = |k: &str| std::env::var(k).ok().filter(|s| !s.trim().is_empty());
        let server_url = self
            .server_url
            .or_else(|| env_opt("PULSEGRID_SERVER_URL"))
            .unwrap_or_else(|| "ws://127.0.0.1:4100/ws/probe".into());
        let token = self
            .token
            .or_else(|| env_opt("PULSEGRID_WORKER_TOKEN"))
            .ok_or_else(|| {
                anyhow::anyhow!(
                    "worker token is required (--token, UPTIME_WORKER_TOKEN, or PULSEGRID_WORKER_TOKEN)"
                )
            })?;
        let region = self
            .region
            .or_else(|| env_opt("PULSEGRID_REGION"))
            .unwrap_or_else(|| "local".into());
        let spool_path = self
            .spool_path
            .or_else(|| env_opt("PULSEGRID_SPOOL_PATH").map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("./probe.spool.jsonl"));
        let max_concurrency = self
            .max_concurrency
            .or_else(|| env_opt("PULSEGRID_MAX_CONCURRENCY").and_then(|v| v.parse::<usize>().ok()))
            .unwrap_or(64);

        Ok(ResolvedArgs {
            server_url,
            token,
            region,
            spool_path,
            max_concurrency,
        })
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "pulsegrid_probe=info".into()),
        )
        .init();

    let args = Args::parse().resolve()?;
    info!(
        server = %args.server_url,
        region = %args.region,
        "starting uptime-probe"
    );

    let spool = Arc::new(DiskSpool::open(&args.spool_path).await);
    let (result_tx, mut result_rx) = mpsc::channel::<CheckResultPayload>(1024);
    let scheduler = Arc::new(MonitorScheduler::new(result_tx, args.max_concurrency));

    // Channel from collector task into active WS sender (None when disconnected -> spool to disk)
    let ws_tx_slot: WsSlot = Arc::new(Mutex::new(None));
    let inflight: SharedInFlight = Arc::new(Mutex::new(InFlight::default()));

    // Result batching & spooling task
    {
        let spool = spool.clone();
        let ws_tx_slot = ws_tx_slot.clone();
        let inflight = inflight.clone();
        tokio::spawn(async move {
            let mut buffer: Vec<CheckResultPayload> = Vec::new();
            let mut flush_tick = tokio::time::interval(Duration::from_secs(2));
            loop {
                tokio::select! {
                    Some(res) = result_rx.recv() => {
                        buffer.push(res);
                        if buffer.len() >= 25 {
                            flush_buffer(&mut buffer, &spool, &ws_tx_slot, &inflight).await;
                        }
                    }
                    _ = flush_tick.tick() => {
                        if !buffer.is_empty() {
                            flush_buffer(&mut buffer, &spool, &ws_tx_slot, &inflight).await;
                        }
                        // Also drain any disk-spooled batches when online
                        drain_spool_once(&spool, &ws_tx_slot, &inflight).await;
                    }
                }
            }
        });
    }

    let hostname = std::env::var("HOSTNAME")
        .or_else(|_| std::fs::read_to_string("/etc/hostname").map(|s| s.trim().to_string()))
        .unwrap_or_else(|_| "probe".to_string());

    let mut backoff = Duration::from_secs(1);
    loop {
        let session =
            run_ws_session(&args, &hostname, &scheduler, &spool, &ws_tx_slot, &inflight).await;
        // Nothing sent on this connection will be acknowledged any more: stop routing results
        // to it and put its unacknowledged live batches back into the spool.
        *ws_tx_slot.lock().await = None;
        let unacked = inflight.lock().await.take_all();
        spool::requeue(&spool, unacked).await;

        match session {
            Ok(()) => {
                warn!("WebSocket session closed cleanly; reconnecting...");
                backoff = Duration::from_secs(1);
            }
            Err(e) => {
                error!(error = %e, retry_secs = backoff.as_secs(), "WebSocket session error");
                tokio::time::sleep(backoff).await;
                backoff = (backoff * 2).min(Duration::from_secs(30));
            }
        }
    }
}

/// Hands a batch to the connection without waiting: a stalled connection must not block the
/// collector (and with it every monitor loop). Results that cannot be sent go to the spool.
async fn flush_buffer(
    buffer: &mut Vec<CheckResultPayload>,
    spool: &Arc<DiskSpool>,
    ws_tx_slot: &WsSlot,
    inflight: &SharedInFlight,
) {
    let batch = std::mem::take(buffer);
    let maybe_tx = ws_tx_slot.lock().await.clone();
    let Some(tx) = maybe_tx else {
        if let Err(e) = spool.append(&batch).await {
            error!(error = %e, "failed to spool check results to disk");
        }
        return;
    };
    let batch_id = Uuid::new_v4();
    inflight
        .lock()
        .await
        .insert(batch_id, Batch::Live(batch.clone()), Instant::now());
    if let Err(e) = tx.try_send(ProbeToServer::Results {
        batch_id,
        results: batch,
    }) {
        if matches!(e, TrySendError::Full(_)) {
            warn!("connection is not keeping up; spooling results");
        }
        let unsent = inflight.lock().await.ack(batch_id);
        spool::requeue(spool, unsent.into_iter().collect()).await;
    }
}

async fn drain_spool_once(spool: &Arc<DiskSpool>, ws_tx_slot: &WsSlot, inflight: &SharedInFlight) {
    // Batches the server did not acknowledge in time are sent again: live ones through the
    // spool, spooled ones by the drain below.
    let expired = inflight
        .lock()
        .await
        .take_expired(Instant::now(), ACK_TIMEOUT);
    if !expired.is_empty() {
        warn!(
            batches = expired.len(),
            "result batches were not acknowledged; resending"
        );
        spool::requeue(spool, expired).await;
    }

    // One spool batch at a time, so a batch is never sent twice concurrently.
    if inflight.lock().await.has_spooled() {
        return;
    }
    let maybe_tx = ws_tx_slot.lock().await.clone();
    let Some(tx) = maybe_tx else { return };
    let spooled = spool.peek_batch(50).await;
    if spooled.is_empty() {
        return;
    }
    let batch_id = Uuid::new_v4();
    let ids = spooled.iter().map(|r| r.id).collect();
    inflight
        .lock()
        .await
        .insert(batch_id, Batch::Spooled(ids), Instant::now());
    if tx
        .try_send(ProbeToServer::Results {
            batch_id,
            results: spooled,
        })
        .is_err()
    {
        inflight.lock().await.ack(batch_id);
    }
}

async fn run_ws_session(
    args: &ResolvedArgs,
    hostname: &str,
    scheduler: &Arc<MonitorScheduler>,
    spool: &Arc<DiskSpool>,
    ws_tx_slot: &WsSlot,
    inflight: &SharedInFlight,
) -> anyhow::Result<()> {
    let mut req = args.server_url.as_str().into_client_request()?;
    req.headers_mut()
        .insert("Authorization", format!("Bearer {}", args.token).parse()?);

    let (ws_stream, _) = connect_async(req).await?;
    info!("connected to Uptime server WebSocket");

    let (mut sink, mut stream) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::channel::<ProbeToServer>(256);

    // Send Hello immediately
    out_tx
        .send(ProbeToServer::Hello {
            version: env!("CARGO_PKG_VERSION").to_string(),
            region: args.region.clone(),
            hostname: hostname.to_string(),
            capabilities: checks::probe_capabilities(),
        })
        .await?;

    *ws_tx_slot.lock().await = Some(out_tx.clone());

    // The writer also sends WebSocket pings; every server answers them with a pong, so the
    // read timeout below holds even against servers that never send anything on their own.
    let writer = tokio::spawn(async move {
        let mut ping = tokio::time::interval(PING_INTERVAL);
        loop {
            let frame = tokio::select! {
                msg = out_rx.recv() => {
                    let Some(msg) = msg else { break };
                    match serde_json::to_string(&msg) {
                        Ok(text) => Message::Text(text.into()),
                        Err(e) => {
                            error!(error = %e, "failed to serialize probe message");
                            continue;
                        }
                    }
                }
                _ = ping.tick() => Message::Ping(Default::default()),
            };
            if sink.send(frame).await.is_err() {
                break;
            }
        }
    });

    let hb_tx = out_tx.clone();
    let hb_sched = scheduler.clone();
    let hb_spool = spool.clone();
    let heartbeat_task = tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        loop {
            tick.tick().await;
            let msg = ProbeToServer::Heartbeat {
                active_monitors: hb_sched.active_count().await,
                spooled_results: hb_spool.count().await,
            };
            if hb_tx.send(msg).await.is_err() {
                break;
            }
        }
    });

    let result = read_server_messages(&mut stream, &out_tx, scheduler, spool, inflight).await;
    heartbeat_task.abort();
    writer.abort();
    result
}

async fn read_server_messages<S>(
    stream: &mut S,
    out_tx: &mpsc::Sender<ProbeToServer>,
    scheduler: &Arc<MonitorScheduler>,
    spool: &Arc<DiskSpool>,
    inflight: &SharedInFlight,
) -> anyhow::Result<()>
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        let frame = match tokio::time::timeout(READ_TIMEOUT, stream.next()).await {
            Ok(Some(frame)) => frame?,
            Ok(None) => return Ok(()),
            Err(_) => anyhow::bail!(
                "no data from server for {}s; reconnecting",
                READ_TIMEOUT.as_secs()
            ),
        };
        match frame {
            Message::Text(text) => {
                match serde_json::from_str::<ServerToProbe>(&text) {
                    Ok(ServerToProbe::Welcome {
                        worker_id,
                        worker_name,
                        region,
                        ..
                    }) => {
                        info!(%worker_id, %worker_name, %region, "authenticated with server");
                    }
                    Ok(ServerToProbe::SyncAssignments { assignments }) => {
                        info!(
                            count = assignments.len(),
                            "received monitor assignment sync"
                        );
                        scheduler.sync(assignments).await;
                    }
                    Ok(ServerToProbe::Ack { batch_id, .. }) => {
                        // Spooled results leave the spool only now; live ones were never in it.
                        let acked = inflight.lock().await.ack(batch_id);
                        if let Some(Batch::Spooled(ids)) = acked
                            && let Err(e) = spool.remove(&ids).await
                        {
                            warn!(error = %e, "failed to remove acknowledged results from spool");
                        }
                    }
                    Ok(ServerToProbe::TriggerNow { monitor_id }) => {
                        info!(%monitor_id, "received TriggerNow");
                        scheduler.trigger_now(monitor_id).await;
                    }
                    Ok(ServerToProbe::Ping { ts }) => {
                        if out_tx.try_send(ProbeToServer::Pong { ts }).is_err() {
                            warn!("outgoing queue full; Pong dropped");
                        }
                    }
                    Err(e) => warn!(error = %e, "unrecognized server message"),
                }
            }
            Message::Close(_) => return Ok(()),
            _ => {}
        }
    }
}
