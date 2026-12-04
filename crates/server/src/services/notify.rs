use crate::config::SmtpConfig;
use hmac::{Hmac, Mac};
use lettre::message::header::ContentType;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use sqlx::PgPool;
use tracing::{error, info, warn};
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

#[derive(Debug, Clone)]
pub struct SubscriberNotice {
    pub org_id: String,
    pub status_page_id: Option<Uuid>,
    pub monitor_id: Option<Uuid>,
    pub event_type: String,
    pub incident_id: Option<Uuid>,
    pub subject: String,
    pub body: String,
}

#[derive(sqlx::FromRow)]
struct ChannelRow {
    id: Uuid,
    name: String,
    channel_type: String,
    config: serde_json::Value,
}

#[derive(sqlx::FromRow)]
struct SubscriberTargetRow {
    slug: String,
    page_title: String,
    custom_domain: Option<String>,
    subscriber_type: String,
    email: Option<String>,
    webhook_url: Option<String>,
    webhook_secret: Option<String>,
    unsubscribe_token: String,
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

/// Resolves an SMTP mailer from instance config or falls back to the organization's first enabled SMTP channel.
async fn resolve_smtp_config(
    pool: &PgPool,
    org_id: &str,
    global_smtp: Option<&SmtpConfig>,
) -> Option<SmtpConfig> {
    if let Some(cfg) = global_smtp {
        return Some(cfg.clone());
    }
    let row: Option<(serde_json::Value,)> = sqlx::query_as(
        r#"
        SELECT config
        FROM notification_channels
        WHERE org_id = $1 AND channel_type = 'smtp' AND enabled = TRUE
        ORDER BY created_at ASC
        LIMIT 1
        "#,
    )
    .bind(org_id)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    let (cfg,) = row?;
    let host = cfg.get("host")?.as_str()?.trim().to_string();
    let from = cfg.get("from")?.as_str()?.trim().to_string();
    if host.is_empty() || from.is_empty() {
        return None;
    }
    let port = cfg.get("port").and_then(|v| v.as_u64()).unwrap_or(587) as u16;
    let username = cfg
        .get("username")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let password = cfg
        .get("password")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from);
    Some(SmtpConfig {
        host,
        port,
        from,
        username,
        password,
    })
}

/// Sends email & webhook updates to all verified subscribers of affected published status pages.
pub async fn notify_status_page_subscribers(
    pool: &PgPool,
    http: &Client,
    public_url: &str,
    global_smtp: Option<&SmtpConfig>,
    notice: SubscriberNotice,
) {
    let targets: Vec<SubscriberTargetRow> = if let Some(page_id) = notice.status_page_id {
        sqlx::query_as(
            r#"
            SELECT sp.slug, sp.title AS page_title, sp.custom_domain,
                   s.subscriber_type, s.email, s.webhook_url, s.webhook_secret, s.unsubscribe_token
            FROM status_page_subscribers s
            JOIN status_pages sp ON sp.id = s.status_page_id
            WHERE sp.id = $1 AND sp.published = TRUE AND s.verified = TRUE
            "#,
        )
        .bind(page_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default()
    } else if let Some(monitor_id) = notice.monitor_id {
        sqlx::query_as(
            r#"
            SELECT DISTINCT sp.slug, sp.title AS page_title, sp.custom_domain,
                   s.subscriber_type, s.email, s.webhook_url, s.webhook_secret, s.unsubscribe_token
            FROM status_page_subscribers s
            JOIN status_pages sp ON sp.id = s.status_page_id
            JOIN status_page_monitors spm ON spm.status_page_id = sp.id
            WHERE sp.org_id = $1
              AND sp.published = TRUE
              AND spm.monitor_id = $2
              AND s.verified = TRUE
            "#,
        )
        .bind(&notice.org_id)
        .bind(monitor_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default()
    } else {
        sqlx::query_as(
            r#"
            SELECT sp.slug, sp.title AS page_title, sp.custom_domain,
                   s.subscriber_type, s.email, s.webhook_url, s.webhook_secret, s.unsubscribe_token
            FROM status_page_subscribers s
            JOIN status_pages sp ON sp.id = s.status_page_id
            WHERE sp.org_id = $1 AND sp.published = TRUE AND s.verified = TRUE
            "#,
        )
        .bind(&notice.org_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default()
    };

    if targets.is_empty() {
        return;
    }

    let (webhook_targets, email_targets): (Vec<_>, Vec<_>) = targets
        .into_iter()
        .partition(|t| t.subscriber_type == "webhook");

    let public_base = public_url.trim_end_matches('/').to_string();

    // 1. Dispatch subscriber webhooks (no SMTP dependency)
    if !webhook_targets.is_empty() {
        let http = http.clone();
        let notice_clone = notice.clone();
        let public_base_w = public_base.clone();
        tokio::spawn(async move {
            for target in webhook_targets {
                let Some(url) = target.webhook_url.as_deref().filter(|u| !u.trim().is_empty())
                else {
                    continue;
                };
                let status_link = target
                    .custom_domain
                    .as_deref()
                    .filter(|d| !d.trim().is_empty())
                    .map(|d| format!("https://{d}"))
                    .unwrap_or_else(|| format!("{public_base_w}/status/{}", target.slug));

                let payload = serde_json::json!({
                    "event": notice_clone.event_type,
                    "page": {
                        "slug": target.slug,
                        "title": target.page_title,
                        "url": status_link,
                    },
                    "incident_id": notice_clone.incident_id,
                    "monitor_id": notice_clone.monitor_id,
                    "subject": notice_clone.subject,
                    "message": notice_clone.body,
                    "timestamp": chrono::Utc::now().to_rfc3339(),
                });
                let Ok(body) = serde_json::to_vec(&payload) else {
                    continue;
                };
                let mut req = http
                    .post(url)
                    .header("Content-Type", "application/json")
                    .header("User-Agent", "Uptime-StatusWebhook/1.0");
                if let Some(secret) = target.webhook_secret.as_deref().filter(|s| !s.is_empty())
                    && let Ok(mut mac) = HmacSha256::new_from_slice(secret.as_bytes())
                {
                    mac.update(&body);
                    let sig = hex::encode(mac.finalize().into_bytes());
                    req = req.header("X-Uptime-Signature", format!("sha256={sig}"));
                }
                match req.body(body).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        info!(url = %url, page = %target.slug, "subscriber webhook delivered");
                    }
                    Ok(resp) => {
                        warn!(url = %url, status = %resp.status(), "subscriber webhook returned non-2xx");
                    }
                    Err(e) => {
                        error!(url = %url, error = %e, "subscriber webhook failed");
                    }
                }
            }
        });
    }

    // 2. Dispatch subscriber emails via SMTP
    if email_targets.is_empty() {
        return;
    }

    let Some(smtp) = resolve_smtp_config(pool, &notice.org_id, global_smtp).await else {
        warn!(
            org_id = %notice.org_id,
            subscribers = email_targets.len(),
            "skipping status page subscriber email fan-out: no SMTP config or org SMTP channel configured"
        );
        return;
    };

    tokio::spawn(async move {
        let mut builder = match smtp_builder(&smtp.host, smtp.port) {
            Ok(b) => b,
            Err(e) => {
                error!(error = %e, "invalid SMTP relay for subscriber notification");
                return;
            }
        };
        if let (Some(u), Some(p)) = (&smtp.username, &smtp.password) {
            builder = builder.credentials(Credentials::new(u.clone(), p.clone()));
        }
        let mailer = builder.build();

        for target in email_targets {
            let Some(email) = target.email.as_deref() else {
                continue;
            };
            let status_link = target
                .custom_domain
                .as_deref()
                .filter(|d| !d.trim().is_empty())
                .map(|d| format!("https://{d}"))
                .unwrap_or_else(|| format!("{public_base}/status/{}", target.slug));
            let unsub_link = format!(
                "{public_base}/status/{}/unsubscribe/{}",
                target.slug, target.unsubscribe_token
            );

            let body = format!(
                "{}\n\nStatus page: {}\nUnsubscribe: {}\n",
                notice.body, status_link, unsub_link
            );

            let Ok(from_addr) = smtp.from.parse() else {
                error!(from = %smtp.from, "invalid SMTP from address");
                return;
            };
            let Ok(to_addr) = email.parse() else {
                continue;
            };

            match Message::builder()
                .from(from_addr)
                .to(to_addr)
                .subject(format!("[{}] {}", target.page_title, notice.subject))
                .header(ContentType::TEXT_PLAIN)
                .body(body)
            {
                Ok(msg) => {
                    if let Err(e) = mailer.send(msg).await {
                        error!(email = %email, error = %e, "subscriber email failed");
                    } else {
                        info!(email = %email, page = %target.slug, "subscriber email sent");
                    }
                }
                Err(e) => {
                    error!(email = %email, error = %e, "failed to construct subscriber email");
                }
            }
        }
    });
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
        "apprise" => send_apprise(http, config, event).await,
        "google_chat" => send_google_chat(http, config, event).await,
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
        "down" => 0xF2726Fu32,
        "degraded" => 0xF3C969u32,
        "up" => 0xC6F19Du32,
        _ => 0x7EC8E3u32,
    };
    let payload = serde_json::json!({
        "username": "Uptime",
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
    // HTML parse mode: monitor names and probe errors (`<html>` bodies, `a & b`) must be escaped
    // or Telegram rejects the whole message with "can't parse entities".
    let text = format!(
        "<b>{}</b>\nMonitor: {}\nStatus: {}\n{}",
        escape_html(&event.title),
        escape_html(&event.monitor_name),
        event.status.to_uppercase(),
        escape_html(&event.message)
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
        let status = resp.status();
        let description = resp
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v.get("description").and_then(|d| d.as_str()).map(String::from));
        match description {
            Some(d) => anyhow::bail!("Telegram returned HTTP {status}: {d}"),
            None => anyhow::bail!("Telegram returned HTTP {status}"),
        }
    }
    Ok(())
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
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
        .header("User-Agent", "Uptime-Webhook/1.0");

    if let Some(secret) = config.get("secret").and_then(|v| v.as_str())
        && !secret.is_empty()
    {
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes())?;
        mac.update(&body);
        let sig = hex::encode(mac.finalize().into_bytes());
        req = req.header("X-Uptime-Signature", format!("sha256={sig}"));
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
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("https://ntfy.sh")
        .trim_end_matches('/');
    let topic = config
        .get("topic")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing ntfy topic"))?;
    let priority = match event.status.as_str() {
        "down" => 4,
        "degraded" => 3,
        _ => 2,
    };
    // JSON publishing to the server root keeps UTF-8 titles intact; the `Title` header
    // form sends raw non-ASCII bytes that clients render as mojibake.
    let mut req = http.post(server).json(&serde_json::json!({
        "topic": topic,
        "title": event.title,
        "message": event.message,
        "priority": priority,
    }));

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
        .subject(format!("[Uptime] {}", event.title))
        .header(ContentType::TEXT_PLAIN)
        .body(format!(
            "Monitor: {}\nStatus: {}\nRegion: {}\n\n{}",
            event.monitor_name,
            event.status.to_uppercase(),
            event.region.as_deref().unwrap_or("global"),
            event.message
        ))?;

    let mut builder = smtp_builder(host, port)?;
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

/// Port 465 is implicit TLS (SMTPS); every other port upgrades the connection with STARTTLS.
fn smtp_builder(
    host: &str,
    port: u16,
) -> Result<lettre::transport::smtp::AsyncSmtpTransportBuilder, lettre::transport::smtp::Error> {
    let builder = if port == 465 {
        AsyncSmtpTransport::<Tokio1Executor>::relay(host)?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)?
    };
    Ok(builder.port(port))
}

async fn send_apprise(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    // `server_url` is the documented key; channels saved by older dashboards used `apprise_url`.
    let server_url = config
        .get("server_url")
        .or_else(|| config.get("apprise_url"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing apprise server_url"))?
        .trim_end_matches('/');
    let urls = config
        .get("urls")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let tag = config
        .get("tag")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let notify_type = match event.status.as_str() {
        "down" => "failure",
        "degraded" => "warning",
        "up" => "success",
        _ => "info",
    };

    let endpoint = if server_url.ends_with("/notify") || server_url.contains("/notify/") {
        server_url.to_string()
    } else {
        format!("{server_url}/notify")
    };

    let mut payload = serde_json::json!({
        "title": format!("[Uptime] {}", event.title),
        "body": format!(
            "{}\nMonitor: {} ({})",
            event.message,
            event.monitor_name,
            event.region.as_deref().unwrap_or("global")
        ),
        "type": notify_type,
    });
    if !urls.is_empty() {
        payload["urls"] = serde_json::Value::String(urls.to_string());
    }
    if let Some(t) = tag {
        payload["tag"] = serde_json::Value::String(t.to_string());
    }

    let resp = http.post(&endpoint).json(&payload).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Apprise returned HTTP {}", resp.status());
    }
    Ok(())
}

async fn send_google_chat(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> anyhow::Result<()> {
    let url = config
        .get("webhook_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("missing google_chat webhook_url"))?;
    let badge = match event.status.as_str() {
        "down" => "[DOWN]",
        "degraded" => "[DEGRADED]",
        "up" => "[RECOVERED]",
        _ => "[INFO]",
    };
    let payload = serde_json::json!({
        "text": format!(
            "{badge} *{}*\nMonitor: {} | Region: {}\n{}",
            event.title,
            event.monitor_name,
            event.region.as_deref().unwrap_or("global"),
            event.message
        )
    });
    let resp = http.post(url).json(&payload).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Google Chat returned HTTP {}", resp.status());
    }
    Ok(())
}
