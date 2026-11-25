use hmac::{Hmac, Mac};
use lettre::message::header::ContentType;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use sqlx::PgPool;
use tracing::{error, info};
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlertEvent {
    pub monitor_id: Option<Uuid>,
    pub monitor_name: String,
    pub org_id: String,
    pub status: String, // "down" | "degraded" | "up" | "test"
    pub title: String,
    pub message: String,
    pub region: Option<String>,
    pub incident_id: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct ChannelRow {
    id: Uuid,
    name: String,
    channel_type: String,
    config: serde_json::Value,
}

/// Dispatches an alert to all enabled channels attached to a monitor (or all org channels if none explicitly attached).
pub async fn dispatch_monitor_alert(pool: &PgPool, http: &Client, event: AlertEvent) {
    let channels: Vec<ChannelRow> = if let Some(mid) = event.monitor_id {
        let attached = sqlx::query_as::<_, ChannelRow>(
            r#"
            SELECT c.id, c.name, c.channel_type, c.config
            FROM notification_channels c
            JOIN monitor_channels mc ON mc.channel_id = c.id
            WHERE mc.monitor_id = $1 AND c.enabled = TRUE
            "#,
        )
        .bind(mid)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        if attached.is_empty() {
            // Fall back to all enabled org channels if monitor has no explicit subset bound
            sqlx::query_as::<_, ChannelRow>(
                r#"
                SELECT id, name, channel_type, config
                FROM notification_channels
                WHERE org_id = $1 AND enabled = TRUE
                "#,
            )
            .bind(&event.org_id)
            .fetch_all(pool)
            .await
            .unwrap_or_default()
        } else {
            attached
        }
    } else {
        sqlx::query_as::<_, ChannelRow>(
            "SELECT id, name, channel_type, config FROM notification_channels WHERE org_id = $1 AND enabled = TRUE",
        )
        .bind(&event.org_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default()
    };

    for ch in channels {
        let http = http.clone();
        let ev = event.clone();
        tokio::spawn(async move {
            if let Err(e) = send_single(&http, &ch.channel_type, &ch.config, &ev).await {
                error!(channel_id = %ch.id, channel_name = %ch.name, error = %e, "notification delivery failed");
            } else {
                info!(channel_id = %ch.id, channel_name = %ch.name, status = %ev.status, "notification delivered");
            }
        });
    }
}

pub async fn send_single(
    http: &Client,
    channel_type: &str,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    match channel_type {
        "discord" => send_discord(http, config, event).await,
        "slack" => send_slack(http, config, event).await,
        "telegram" => send_telegram(http, config, event).await,
        "webhook" => send_webhook(http, config, event).await,
        "ntfy" => send_ntfy(http, config, event).await,
        "smtp" => send_smtp(config, event).await,
        other => anyhow::bail!("unsupported channel type '{other}'"),
    }
}

async fn send_discord(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    let url = config
        .get("webhook_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing discord webhook_url"))?;
    let color = match event.status.as_str() {
        "down" => 0xEF4444u32,
        "degraded" => 0xF59E0Bu32,
        "up" => 0x10B981u32,
        _ => 0x6366F1u32,
    };
    let payload = serde_json::json!({
        "username": "PulseGrid",
        "embeds": [{
            "title": event.title,
            "description": event.message,
            "color": color,
            "fields": [
                { "name": "Monitor", "value": event.monitor_name, "inline": true },
                { "name": "Status", "value": event.status.to_uppercase(), "inline": true },
                { "name": "Region", "value": event.region.clone().unwrap_or_else(|| "global".into()), "inline": true }
            ],
            "timestamp": chrono::Utc::now().to_rfc3339()
        }]
    });
    let resp = http.post(url).json(&payload).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Discord returned HTTP {}", resp.status());
    }
    Ok(())
}

async fn send_slack(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    let url = config
        .get("webhook_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing slack webhook_url"))?;
    let icon = match event.status.as_str() {
        "down" => "🔴",
        "degraded" => "🟠",
        "up" => "🟢",
        _ => "🔔",
    };
    let payload = serde_json::json!({
        "text": format!("{icon} *{}*\n{}", event.title, event.message),
    });
    let resp = http.post(url).json(&payload).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Slack returned HTTP {}", resp.status());
    }
    Ok(())
}

async fn send_telegram(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    let bot_token = config
        .get("bot_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing telegram bot_token"))?;
    let chat_id = config
        .get("chat_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing telegram chat_id"))?;
    let url = format!("https://api.telegram.org/bot{bot_token}/sendMessage");
    let text = format!(
        "<b>{}</b>\nMonitor: {}\nStatus: {}\n{}",
        event.title,
        event.monitor_name,
        event.status.to_uppercase(),
        event.message
    );
    let resp = http
        .post(&url)
        .json(&serde_json::json!({
            "chat_id": chat_id,
            "text": text,
            "parse_mode": "HTML"
        }))
        .send()
        .await?;
    if !resp.status().is_success() {
        anyhow::bail!("Telegram returned HTTP {}", resp.status());
    }
    Ok(())
}

async fn send_webhook(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    let url = config
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing webhook url"))?;
    let body = serde_json::to_vec(event)?;
    let mut req = http
        .post(url)
        .header("Content-Type", "application/json")
        .header("User-Agent", "PulseGrid-Webhook/0.1");

    if let Some(secret) = config.get("secret").and_then(|v| v.as_str())
        && !secret.is_empty()
    {
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes())?;
        mac.update(&body);
        let sig = hex::encode(mac.finalize().into_bytes());
        req = req.header("X-PulseGrid-Signature", format!("sha256={sig}"));
    }

    let resp = req.body(body).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Webhook returned HTTP {}", resp.status());
    }
    Ok(())
}

async fn send_ntfy(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    let server = config
        .get("server_url")
        .and_then(|v| v.as_str())
        .unwrap_or("https://ntfy.sh")
        .trim_end_matches('/');
    let topic = config
        .get("topic")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing ntfy topic"))?;
    let priority = match event.status.as_str() {
        "down" => "high",
        "degraded" => "default",
        _ => "low",
    };
    let mut req = http
        .post(format!("{server}/{topic}"))
        .header("Title", &event.title)
        .header("Priority", priority)
        .body(event.message.clone());

    if let Some(token) = config.get("token").and_then(|v| v.as_str())
        && !token.is_empty()
    {
        req = req.header("Authorization", format!("Bearer {token}"));
    }
    let resp = req.send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("ntfy returned HTTP {}", resp.status());
    }
    Ok(())
}

async fn send_smtp(config: &serde_json::Value, event: &AlertEvent) -> anyhow::Result<()> {
    let host = config
        .get("host")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing smtp host"))?;
    let port = config.get("port").and_then(|v| v.as_u64()).unwrap_or(587) as u16;
    let from = config
        .get("from")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing smtp from"))?;
    let to = config
        .get("to")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing smtp to"))?;

    let email = Message::builder()
        .from(from.parse()?)
        .to(to.parse()?)
        .subject(format!("[PulseGrid] {}", event.title))
        .header(ContentType::TEXT_PLAIN)
        .body(format!(
            "Monitor: {}\nStatus: {}\nRegion: {}\n\n{}",
            event.monitor_name,
            event.status.to_uppercase(),
            event.region.as_deref().unwrap_or("global"),
            event.message
        ))?;

    let mut builder = AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)?.port(port);
    if let (Some(u), Some(p)) = (
        config.get("username").and_then(|v| v.as_str()),
        config.get("password").and_then(|v| v.as_str()),
    ) && !u.is_empty()
    {
        builder = builder.credentials(Credentials::new(u.to_string(), p.to_string()));
    }
    let mailer = builder.build();
    mailer.send(email).await?;
    Ok(())
}
