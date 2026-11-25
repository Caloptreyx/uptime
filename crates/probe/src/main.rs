mod checks;
mod scheduler;
mod spool;

use clap::Parser;
use futures_util::{SinkExt, StreamExt};
use pulsegrid_shared::{CheckResultPayload, ProbeToServer, ServerToProbe};
use scheduler::MonitorScheduler;
use spool::DiskSpool;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, mpsc};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tracing::{error, info, warn};
use uuid::Uuid;

#[derive(Debug, Parser)]
#[command(name = "pulsegrid-probe", about = "PulseGrid distributed monitoring probe")]
struct Args {
    /// WebSocket URL of PulseGrid server (e.g. ws://localhost:4100/ws/probe)
    #[arg(long, env = "PULSEGRID_SERVER_URL", default_value = "ws://127.0.0.1:4100/ws/probe")]
    server_url: String,

    /// Worker authentication token
    #[arg(long, env = "PULSEGRID_WORKER_TOKEN")]
    token: String,

    /// Probe region identifier (e.g. us-east, eu-central, local)
    #[arg(long, env = "PULSEGRID_REGION", default_value = "local")]
    region: String,

    /// Path to durable disk spool for results captured while disconnected
    #[arg(long, env = "PULSEGRID_SPOOL_PATH", default_value = "./probe.spool.jsonl")]
    spool_path: PathBuf,

    /// Maximum concurrent checks
    #[arg(long, env = "PULSEGRID_MAX_CONCURRENCY", default_value_t = 64)]
    max_concurrency: usize,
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

    let args = Args::parse();
    info!(
        server = %args.server_url,
        region = %args.region,
        "starting pulsegrid-probe"
    );

    let spool = Arc::new(DiskSpool::new(&args.spool_path));
    let (result_tx, mut result_rx) = mpsc::channel::<CheckResultPayload>(1024);
    let scheduler = Arc::new(MonitorScheduler::new(result_tx, args.max_concurrency));

    // Channel from collector task into active WS sender (None when disconnected -> spool to disk)
    let ws_tx_slot: Arc<Mutex<Option<mpsc::Sender<ProbeToServer>>>> = Arc::new(Mutex::new(None));
    let inflight_batches: Arc<Mutex<HashMap<Uuid, (usize, bool)>>> =
        Arc::new(Mutex::new(HashMap::new()));

    // Result batching & spooling task
    {
        let spool = spool.clone();
        let ws_tx_slot = ws_tx_slot.clone();
        let inflight = inflight_batches.clone();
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
        match run_ws_session(
            &args,
            &hostname,
            &scheduler,
            &spool,
            &ws_tx_slot,
            &inflight_batches,
        )
        .await
        {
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
        *ws_tx_slot.lock().await = None;
    }
}

async fn flush_buffer(
    buffer: &mut Vec<CheckResultPayload>,
    spool: &Arc<DiskSpool>,
    ws_tx_slot: &Arc<Mutex<Option<mpsc::Sender<ProbeToServer>>>>,
    inflight: &Arc<Mutex<HashMap<Uuid, (usize, bool)>>>,
) {
    let batch = std::mem::take(buffer);
    let maybe_tx = ws_tx_slot.lock().await.clone();
    if let Some(tx) = maybe_tx {
        let batch_id = Uuid::new_v4();
        let len = batch.len();
        inflight.lock().await.insert(batch_id, (len, false));
        if tx
            .send(ProbeToServer::Results {
                batch_id,
                results: batch.clone(),
            })
            .await
            .is_err()
        {
            inflight.lock().await.remove(&batch_id);
            let _ = spool.append(&batch).await;
        }
    } else if let Err(e) = spool.append(&batch).await {
        error!(error = %e, "failed to spool check results to disk");
    }
}

async fn drain_spool_once(
    spool: &Arc<DiskSpool>,
    ws_tx_slot: &Arc<Mutex<Option<mpsc::Sender<ProbeToServer>>>>,
    inflight: &Arc<Mutex<HashMap<Uuid, (usize, bool)>>>,
) {
    // Wait until no prior spool batch is still awaiting Ack
    if inflight.lock().await.values().any(|(_, is_spool)| *is_spool) {
        return;
    }
    let maybe_tx = ws_tx_slot.lock().await.clone();
    let Some(tx) = maybe_tx else { return };
    if let Ok(spooled) = spool.peek_batch(50).await
        && !spooled.is_empty()
    {
        let batch_id = Uuid::new_v4();
        let count = spooled.len();
        inflight.lock().await.insert(batch_id, (count, true));
        if tx
            .send(ProbeToServer::Results {
                batch_id,
                results: spooled,
            })
            .await
            .is_err()
        {
            inflight.lock().await.remove(&batch_id);
        }
    }
}

async fn run_ws_session(
    args: &Args,
    hostname: &str,
    scheduler: &Arc<MonitorScheduler>,
    spool: &Arc<DiskSpool>,
    ws_tx_slot: &Arc<Mutex<Option<mpsc::Sender<ProbeToServer>>>>,
    inflight: &Arc<Mutex<HashMap<Uuid, (usize, bool)>>>,
) -> anyhow::Result<()> {
    let mut req = args.server_url.as_str().into_client_request()?;
    req.headers_mut().insert(
        "Authorization",
        format!("Bearer {}", args.token).parse()?,
    );

    let (ws_stream, _) = connect_async(req).await?;
    info!("connected to PulseGrid server WebSocket");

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

    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            match serde_json::to_string(&msg) {
                Ok(text) => {
                    if sink.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                Err(e) => error!(error = %e, "failed to serialize probe message"),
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

    while let Some(frame) = stream.next().await {
        match frame? {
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
                        info!(count = assignments.len(), "received monitor assignment sync");
                        scheduler.sync(assignments).await;
                    }
                    Ok(ServerToProbe::Ack { batch_id, .. }) => {
                        if let Some((count, is_spool)) = inflight.lock().await.remove(&batch_id)
                            && is_spool
                        {
                            let _ = spool.ack_count(count).await;
                        }
                    }
                    Ok(ServerToProbe::TriggerNow { monitor_id }) => {
                        info!(%monitor_id, "received TriggerNow");
                        scheduler.trigger_now(monitor_id).await;
                    }
                    Ok(ServerToProbe::Ping { ts }) => {
                        let _ = out_tx.send(ProbeToServer::Pong { ts }).await;
                    }
                    Err(e) => warn!(error = %e, "unrecognized server message"),
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    heartbeat_task.abort();
    writer.abort();
    Ok(())
}
