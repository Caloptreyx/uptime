//! Alert delivery to notification channels and to status page subscribers.
//!
//! Every destination here is user supplied, so requests go through `state.outbound`: the
//! guarded client for organizations that may not reach private networks and always for
//! anonymous subscriber webhooks. `state.http` is never used here.

use crate::config::SmtpConfig;
use crate::services::outbound::{check_target_url, org_may_reach_private};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use futures_util::{StreamExt, stream};
use hmac::{Hmac, Mac};
use lettre::message::Mailbox;
use lettre::message::header::{ContentType, HeaderName, HeaderValue};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use pulsegrid_shared::net::{is_internal_hostname, is_public_ip};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use sqlx::PgPool;
use std::net::IpAddr;
use std::time::Duration;
use tracing::{error, info, warn};
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

/// Channel types the server can deliver to.
pub const CHANNEL_TYPES: [&str; 8] = [
    "discord",
    "slack",
    "telegram",
    "webhook",
    "ntfy",
    "smtp",
    "apprise",
    "google_chat",
];

/// Pauses before each retry of a channel delivery that failed temporarily.
const CHANNEL_RETRY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(5),
    Duration::from_secs(30),
];
/// Subscriber webhooks are anonymous third-party endpoints: a short timeout, fewer retries and
/// bounded parallelism so slow or dead targets cannot hold up everyone else.
const SUBSCRIBER_WEBHOOK_TIMEOUT: Duration = Duration::from_secs(5);
const SUBSCRIBER_RETRY_DELAYS: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(10)];
const SUBSCRIBER_WEBHOOK_CONCURRENCY: usize = 16;
const SUBSCRIBER_EMAIL_CONCURRENCY: usize = 4;
const SMTP_TIMEOUT: Duration = Duration::from_secs(20);

/// Provider limits (in characters); longer values make the provider reject the whole message.
const DISCORD_TITLE_MAX: usize = 256;
const DISCORD_DESCRIPTION_MAX: usize = 4096;
const DISCORD_FIELD_MAX: usize = 1024;
const TELEGRAM_TITLE_MAX: usize = 256;
const TELEGRAM_MESSAGE_MAX: usize = 3000;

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

/// Why a delivery failed. The variants decide whether to retry and what the channel test
/// endpoint may tell the caller; the `Display` text (logs only) has the full detail.
#[derive(Debug, thiserror::Error)]
pub enum DeliveryError {
    /// Incomplete or invalid channel configuration.
    #[error("{0}")]
    Config(String),
    /// A private or internal destination the organization may not reach.
    #[error("destination not allowed: {0}")]
    Blocked(String),
    /// The provider answered with a non-success HTTP status.
    #[error("HTTP {0}")]
    Status(StatusCode),
    /// A provider with a fixed public endpoint (Telegram) explained why it refused the message.
    #[error("{0}")]
    Rejected(String),
    /// The SMTP server refused the message permanently.
    #[error("SMTP server rejected the message: {0}")]
    SmtpRejected(String),
    /// DNS, connection, TLS or timeout failure, or a temporary SMTP error.
    #[error("{0}")]
    Transport(String),
}

impl DeliveryError {
    fn retryable(&self) -> bool {
        match self {
            Self::Status(s) => s.is_server_error() || *s == StatusCode::TOO_MANY_REQUESTS,
            Self::Transport(_) => true,
            Self::Config(_) | Self::Blocked(_) | Self::Rejected(_) | Self::SmtpRejected(_) => false,
        }
    }

    /// What a caller may learn about a failed delivery: no response bodies, server replies or
    /// resolver output, which would turn the channel test into a probe of internal networks.
    pub fn public_summary(&self) -> String {
        match self {
            Self::Config(m) | Self::Rejected(m) => m.clone(),
            Self::Blocked(_) => "destination not allowed".into(),
            Self::Status(s) => format!("HTTP {}xx", s.as_u16() / 100),
            Self::SmtpRejected(_) => "SMTP server rejected the message".into(),
            Self::Transport(_) => "connection failed".into(),
        }
    }
}

impl From<reqwest::Error> for DeliveryError {
    fn from(e: reqwest::Error) -> Self {
        // reqwest puts the request URL into its message; channel URLs carry credentials.
        Self::Transport(error_chain(&e.without_url()))
    }
}

impl From<lettre::transport::smtp::Error> for DeliveryError {
    fn from(e: lettre::transport::smtp::Error) -> Self {
        if e.is_permanent() {
            Self::SmtpRejected(e.to_string())
        } else {
            Self::Transport(e.to_string())
        }
    }
}

fn error_chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut source = e.source();
    while let Some(s) = source {
        out.push_str(": ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
}

#[derive(sqlx::FromRow)]
struct ChannelRow {
    id: Uuid,
    name: String,
    channel_type: String,
    config: serde_json::Value,
    enabled: bool,
}

#[derive(sqlx::FromRow)]
struct SubscriberTargetRow {
    slug: String,
    page_title: String,
    /// Only a verified custom domain (the queries below return NULL otherwise): an unverified
    /// one does not serve the page.
    custom_domain: Option<String>,
    subscriber_type: String,
    email: Option<String>,
    webhook_url: Option<String>,
    webhook_secret: Option<String>,
    unsubscribe_token: String,
}

/// Dispatches an alert to the channels attached to its monitor, or to every enabled channel of
/// the organization when the monitor has none attached.
pub async fn dispatch_monitor_alert(state: &AppState, event: AlertEvent) {
    let channels = match load_alert_channels(&state.pool, &event).await {
        Ok(channels) => channels,
        Err(e) => {
            error!(org_id = %event.org_id, monitor_id = ?event.monitor_id, error = %e, "could not load notification channels; alert not delivered");
            return;
        }
    };
    if channels.is_empty() {
        return;
    }
    let restrict = !org_may_reach_private(state, &event.org_id).await;
    let http = state.outbound.client(restrict).clone();

    for ch in channels {
        let http = http.clone();
        let event = event.clone();
        tokio::spawn(async move {
            // One id for all attempts so receivers can drop duplicate retries.
            let delivery_id = Uuid::new_v4();
            let (http, kind, config, ev) = (&http, ch.channel_type.as_str(), &ch.config, &event);
            let result = with_retries(&CHANNEL_RETRY_DELAYS, move || {
                send_single(http, restrict, kind, config, ev, delivery_id)
            })
            .await;
            match result {
                Ok(()) => {
                    info!(channel_id = %ch.id, channel_name = %ch.name, status = %event.status, "notification delivered");
                }
                Err(e) => {
                    error!(channel_id = %ch.id, channel_name = %ch.name, error = %e, "notification delivery failed");
                }
            }
        });
    }
}

async fn load_alert_channels(
    pool: &PgPool,
    event: &AlertEvent,
) -> Result<Vec<ChannelRow>, sqlx::Error> {
    let attached = match event.monitor_id {
        Some(monitor_id) => {
            sqlx::query_as::<_, ChannelRow>(
                r#"
                SELECT c.id, c.name, c.channel_type, c.config, c.enabled
                FROM notification_channels c
                JOIN monitor_channels mc ON mc.channel_id = c.id
                WHERE mc.monitor_id = $1 AND c.org_id = $2
                "#,
            )
            .bind(monitor_id)
            .bind(&event.org_id)
            .fetch_all(pool)
            .await?
        }
        None => Vec::new(),
    };
    match routed_channels(attached) {
        Some(channels) => Ok(channels),
        None => {
            sqlx::query_as::<_, ChannelRow>(
                r#"
                SELECT id, name, channel_type, config, enabled
                FROM notification_channels
                WHERE org_id = $1 AND enabled = TRUE
                "#,
            )
            .bind(&event.org_id)
            .fetch_all(pool)
            .await
        }
    }
}

/// Channel routing for a monitor: attached channels win even when all of them are disabled
/// (muted), so `Some` of the enabled ones. Only a monitor with no attachment at all (`None`)
/// falls back to every enabled channel of the organization.
fn routed_channels(attached: Vec<ChannelRow>) -> Option<Vec<ChannelRow>> {
    if attached.is_empty() {
        None
    } else {
        Some(attached.into_iter().filter(|c| c.enabled).collect())
    }
}

/// Runs `attempt` until it succeeds, fails permanently or `delays` run out, sleeping each
/// delay before the next try.
async fn with_retries<F, Fut>(delays: &[Duration], mut attempt: F) -> Result<(), DeliveryError>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<(), DeliveryError>>,
{
    let mut delays = delays.iter();
    loop {
        match attempt().await {
            Err(e) if e.retryable() => {
                let Some(delay) = delays.next() else {
                    return Err(e);
                };
                warn!(error = %e, retry_in_secs = delay.as_secs(), "delivery failed; retrying");
                tokio::time::sleep(*delay).await;
            }
            result => return result,
        }
    }
}

/// Reads an SMTP channel's relay settings: `host`, `port` (default 587), `from` and optional
/// `username` / `password`.
fn parse_smtp_config(config: &serde_json::Value) -> Result<SmtpConfig, DeliveryError> {
    let text = |key: &str| {
        config
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let host = text("host").ok_or_else(|| DeliveryError::Config("missing smtp host".into()))?;
    let from = text("from").ok_or_else(|| DeliveryError::Config("missing smtp from".into()))?;
    let port = config
        .get("port")
        .and_then(|v| v.as_u64())
        .and_then(|p| u16::try_from(p).ok())
        .unwrap_or(587);
    let password = config
        .get("password")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from);
    Ok(SmtpConfig {
        host: host.to_string(),
        port,
        from: from.to_string(),
        username: text("username").map(String::from),
        password,
    })
}

/// Relay for status page subscriber mail, with the destination policy it is held to.
pub struct SubscriberSmtp {
    config: SmtpConfig,
    restrict: bool,
}

/// The instance's SMTP settings, else the organization's oldest enabled SMTP channel (held to
/// the organization's private destination policy). `None` when neither exists.
pub async fn subscriber_smtp(state: &AppState, org_id: &str) -> Option<SubscriberSmtp> {
    if let Some(config) = &state.config.smtp {
        return Some(SubscriberSmtp {
            config: config.clone(),
            restrict: false,
        });
    }
    let row: Option<serde_json::Value> = match sqlx::query_scalar(
        r#"
        SELECT config
        FROM notification_channels
        WHERE org_id = $1 AND channel_type = 'smtp' AND enabled = TRUE
        ORDER BY created_at ASC
        LIMIT 1
        "#,
    )
    .bind(org_id)
    .fetch_optional(&state.pool)
    .await
    {
        Ok(row) => row,
        Err(e) => {
            error!(org_id = %org_id, error = %e, "could not load the organization's SMTP channel");
            return None;
        }
    };
    let config = parse_smtp_config(&row?).ok()?;
    Some(SubscriberSmtp {
        config,
        restrict: !org_may_reach_private(state, org_id).await,
    })
}

/// Link that removes a subscription (after a confirmation page or a one-click POST).
pub fn unsubscribe_url(public_url: &str, slug: &str, token: &str) -> String {
    format!(
        "{}/status/{slug}/unsubscribe/{token}",
        public_url.trim_end_matches('/')
    )
}

fn status_page_link(public_base: &str, slug: &str, custom_domain: Option<&str>) -> String {
    custom_domain
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .map(|d| format!("https://{d}"))
        .unwrap_or_else(|| format!("{public_base}/status/{slug}"))
}

/// Sends the double opt-in email for a new email subscription in the background.
pub fn send_subscription_confirmation(
    smtp: SubscriberSmtp,
    to: String,
    page_title: &str,
    confirm_link: &str,
    unsubscribe_link: String,
) {
    let mail = SubscriberMail {
        to,
        subject: format!("[{page_title}] Confirm your subscription"),
        body: format!(
            "Someone, hopefully you, asked to receive incident and maintenance updates for {page_title} at this address.\n\n\
             Confirm your subscription: {confirm_link}\n\n\
             If this was not you, ignore this email and you will not be subscribed.\n"
        ),
        unsubscribe_link,
    };
    tokio::spawn(send_subscriber_mails(smtp, vec![mail]));
}

/// Sends email & webhook updates to all verified subscribers of affected published status pages.
pub async fn notify_status_page_subscribers(state: &AppState, notice: SubscriberNotice) {
    let targets = match load_subscriber_targets(&state.pool, &notice).await {
        Ok(targets) => targets,
        Err(e) => {
            error!(org_id = %notice.org_id, error = %e, "could not load status page subscribers; notice not delivered");
            return;
        }
    };
    if targets.is_empty() {
        return;
    }

    let public_base = state.config.public_url.trim_end_matches('/');
    let (webhook_targets, email_targets): (Vec<_>, Vec<_>) = targets
        .into_iter()
        .partition(|t| t.subscriber_type == "webhook");

    if !webhook_targets.is_empty() {
        let timestamp = Utc::now().to_rfc3339();
        let deliveries: Vec<WebhookDelivery> = webhook_targets
            .into_iter()
            .filter_map(|t| {
                let url = t.webhook_url.filter(|u| !u.trim().is_empty())?;
                let payload = serde_json::json!({
                    "event": notice.event_type,
                    "page": {
                        "slug": t.slug,
                        "title": t.page_title,
                        "url": status_page_link(public_base, &t.slug, t.custom_domain.as_deref()),
                    },
                    "incident_id": notice.incident_id,
                    "monitor_id": notice.monitor_id,
                    "subject": notice.subject,
                    "message": notice.body,
                    "timestamp": timestamp,
                    "delivery_id": Uuid::new_v4(),
                });
                Some(WebhookDelivery {
                    url,
                    secret: t.webhook_secret.filter(|s| !s.is_empty()),
                    body: serde_json::to_vec(&payload).ok()?,
                    slug: t.slug,
                })
            })
            .collect();
        // Anonymous subscribers never reach private networks, whatever the organization may do.
        let http = state.outbound.client(true).clone();
        tokio::spawn(deliver_subscriber_webhooks(http, deliveries));
    }

    if email_targets.is_empty() {
        return;
    }
    let Some(smtp) = subscriber_smtp(state, &notice.org_id).await else {
        warn!(
            org_id = %notice.org_id,
            subscribers = email_targets.len(),
            "skipping status page subscriber email fan-out: no SMTP config or org SMTP channel configured"
        );
        return;
    };
    let mails = email_targets
        .into_iter()
        .filter_map(|t| {
            let to = t.email?;
            let unsubscribe_link = unsubscribe_url(public_base, &t.slug, &t.unsubscribe_token);
            let body = format!(
                "{}\n\nStatus page: {}\nUnsubscribe: {}\n",
                notice.body,
                status_page_link(public_base, &t.slug, t.custom_domain.as_deref()),
                unsubscribe_link
            );
            Some(SubscriberMail {
                to,
                subject: format!("[{}] {}", t.page_title, notice.subject),
                body,
                unsubscribe_link,
            })
        })
        .collect();
    tokio::spawn(send_subscriber_mails(smtp, mails));
}

async fn load_subscriber_targets(
    pool: &PgPool,
    notice: &SubscriberNotice,
) -> Result<Vec<SubscriberTargetRow>, sqlx::Error> {
    if let Some(page_id) = notice.status_page_id {
        sqlx::query_as(
            r#"
            SELECT sp.slug, sp.title AS page_title,
                   CASE WHEN sp.custom_domain_verified_at IS NOT NULL THEN sp.custom_domain END AS custom_domain,
                   s.subscriber_type, s.email, s.webhook_url, s.webhook_secret, s.unsubscribe_token
            FROM status_page_subscribers s
            JOIN status_pages sp ON sp.id = s.status_page_id
            WHERE sp.id = $1 AND sp.published = TRUE AND s.verified = TRUE
            "#,
        )
        .bind(page_id)
        .fetch_all(pool)
        .await
    } else if let Some(monitor_id) = notice.monitor_id {
        sqlx::query_as(
            r#"
            SELECT DISTINCT sp.slug, sp.title AS page_title,
                   CASE WHEN sp.custom_domain_verified_at IS NOT NULL THEN sp.custom_domain END AS custom_domain,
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
    } else {
        sqlx::query_as(
            r#"
            SELECT sp.slug, sp.title AS page_title,
                   CASE WHEN sp.custom_domain_verified_at IS NOT NULL THEN sp.custom_domain END AS custom_domain,
                   s.subscriber_type, s.email, s.webhook_url, s.webhook_secret, s.unsubscribe_token
            FROM status_page_subscribers s
            JOIN status_pages sp ON sp.id = s.status_page_id
            WHERE sp.org_id = $1 AND sp.published = TRUE AND s.verified = TRUE
            "#,
        )
        .bind(&notice.org_id)
        .fetch_all(pool)
        .await
    }
}

struct WebhookDelivery {
    url: String,
    secret: Option<String>,
    body: Vec<u8>,
    slug: String,
}

async fn deliver_subscriber_webhooks(http: Client, deliveries: Vec<WebhookDelivery>) {
    let http = &http;
    stream::iter(deliveries)
        .for_each_concurrent(SUBSCRIBER_WEBHOOK_CONCURRENCY, |d| async move {
            let target = &d;
            let result = with_retries(&SUBSCRIBER_RETRY_DELAYS, move || {
                post_subscriber_webhook(http, target)
            })
            .await;
            match result {
                Ok(()) => info!(page = %d.slug, "subscriber webhook delivered"),
                Err(e) => warn!(page = %d.slug, error = %e, "subscriber webhook failed"),
            }
        })
        .await;
}

async fn post_subscriber_webhook(http: &Client, d: &WebhookDelivery) -> Result<(), DeliveryError> {
    preflight(&d.url, true).await?;
    let mut req = http
        .post(&d.url)
        .timeout(SUBSCRIBER_WEBHOOK_TIMEOUT)
        .header("Content-Type", "application/json")
        .header("User-Agent", "Uptime-StatusWebhook/1.0");
    if let Some(secret) = &d.secret {
        req = req.header("X-Uptime-Signature", sign_body(secret, &d.body));
    }
    ensure_success(req.body(d.body.clone()).send().await?)
}

struct SubscriberMail {
    to: String,
    subject: String,
    body: String,
    unsubscribe_link: String,
}

async fn send_subscriber_mails(smtp: SubscriberSmtp, mails: Vec<SubscriberMail>) {
    let from: Mailbox = match smtp.config.from.parse() {
        Ok(from) => from,
        Err(_) => {
            error!(from = %smtp.config.from, "invalid SMTP from address for subscriber mail");
            return;
        }
    };
    let mailer = match smtp_mailer(&smtp.config, smtp.restrict).await {
        Ok(mailer) => mailer,
        Err(e) => {
            error!(error = %e, "SMTP relay for subscriber mail unavailable");
            return;
        }
    };
    let (from, mailer) = (&from, &mailer);
    stream::iter(mails)
        .for_each_concurrent(SUBSCRIBER_EMAIL_CONCURRENCY, |mail| async move {
            let Ok(to) = mail.to.parse::<Mailbox>() else {
                warn!("skipping subscriber with an invalid email address");
                return;
            };
            // RFC 8058 one-click unsubscribe: mail clients POST to the link.
            let built = Message::builder()
                .from(from.clone())
                .to(to)
                .subject(mail.subject)
                .raw_header(HeaderValue::new(
                    HeaderName::new_from_ascii_str("List-Unsubscribe"),
                    format!("<{}>", mail.unsubscribe_link),
                ))
                .raw_header(HeaderValue::new(
                    HeaderName::new_from_ascii_str("List-Unsubscribe-Post"),
                    "List-Unsubscribe=One-Click".into(),
                ))
                .header(ContentType::TEXT_PLAIN)
                .body(mail.body);
            let message = match built {
                Ok(message) => message,
                Err(e) => {
                    error!(error = %e, "failed to construct subscriber email");
                    return;
                }
            };
            let message = &message;
            let result = with_retries(&SUBSCRIBER_RETRY_DELAYS, move || {
                let message = message.clone();
                async move {
                    mailer
                        .send(message)
                        .await
                        .map(|_| ())
                        .map_err(DeliveryError::from)
                }
            })
            .await;
            match result {
                Ok(()) => info!("subscriber email sent"),
                Err(e) => error!(error = %e, "subscriber email failed"),
            }
        })
        .await;
}

/// Checks a user-supplied URL before sending. With `restrict`, a host name is also resolved
/// here so one pointing only at internal addresses is reported as blocked rather than as a
/// connection failure; the guarded client checks again when it connects (DNS rebinding).
async fn preflight(url: &str, restrict: bool) -> Result<(), DeliveryError> {
    check_target_url(url, restrict).map_err(DeliveryError::Blocked)?;
    if !restrict {
        return Ok(());
    }
    let parsed =
        reqwest::Url::parse(url).map_err(|_| DeliveryError::Config("invalid URL".into()))?;
    let host = parsed.host_str().unwrap_or_default();
    let port = parsed.port_or_known_default().unwrap_or(443);
    public_address(host, port).await.map(|_| ())
}

/// A public address of `host` to connect to. A host that is, or resolves only to, a private or
/// internal address is `Blocked`; a name that does not resolve is a `Transport` failure.
async fn public_address(host: &str, port: u16) -> Result<IpAddr, DeliveryError> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<IpAddr>() {
        return if is_public_ip(ip) {
            Ok(ip)
        } else {
            Err(DeliveryError::Blocked(format!(
                "{host} is a private or internal address"
            )))
        };
    }
    if is_internal_hostname(host) {
        return Err(DeliveryError::Blocked(format!(
            "{host} is an internal host name"
        )));
    }
    let mut addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| DeliveryError::Transport(format!("could not resolve {host}: {e}")))?;
    addrs
        .find(|a| is_public_ip(a.ip()))
        .map(|a| a.ip())
        .ok_or_else(|| {
            DeliveryError::Blocked(format!(
                "{host} resolves only to private or internal addresses"
            ))
        })
}

fn ensure_success(resp: reqwest::Response) -> Result<(), DeliveryError> {
    let status = resp.status();
    if status.is_success() {
        Ok(())
    } else {
        Err(DeliveryError::Status(status))
    }
}

/// `sha256=<hex HMAC-SHA256 of body>`: the `X-Uptime-Signature` header value.
pub fn sign_body(secret: &str, body: &[u8]) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any length");
    mac.update(body);
    format!("sha256={}", hex::encode(mac.finalize().into_bytes()))
}

/// Cuts `s` to at most `max` characters, ending in `…` when shortened. Never splits a character.
fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let keep: String = s.chars().take(max.saturating_sub(1)).collect();
    format!("{keep}…")
}

/// Sends one alert to one channel. `http` must be `state.outbound.client(restrict)`.
pub async fn send_single(
    http: &Client,
    restrict: bool,
    channel_type: &str,
    config: &serde_json::Value,
    event: &AlertEvent,
    delivery_id: Uuid,
) -> Result<(), DeliveryError> {
    match channel_type {
        "discord" => send_discord(http, restrict, config, event).await,
        "slack" => send_slack(http, restrict, config, event).await,
        "telegram" => send_telegram(http, config, event).await,
        "webhook" => send_webhook(http, restrict, config, event, delivery_id).await,
        "ntfy" => send_ntfy(http, restrict, config, event).await,
        "smtp" => send_smtp(restrict, config, event).await,
        "apprise" => send_apprise(http, restrict, config, event).await,
        "google_chat" => send_google_chat(http, restrict, config, event).await,
        other => Err(DeliveryError::Config(format!(
            "unsupported channel type '{other}'"
        ))),
    }
}

fn config_str<'a>(
    config: &'a serde_json::Value,
    key: &str,
    missing: &str,
) -> Result<&'a str, DeliveryError> {
    config
        .get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| DeliveryError::Config(missing.into()))
}

async fn send_discord(
    http: &Client,
    restrict: bool,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> Result<(), DeliveryError> {
    let url = config_str(config, "webhook_url", "missing discord webhook_url")?;
    preflight(url, restrict).await?;
    let resp = http.post(url).json(&discord_payload(event)).send().await?;
    ensure_success(resp)
}

fn discord_payload(event: &AlertEvent) -> serde_json::Value {
    let color = match event.status.as_str() {
        "down" => 0xF2726Fu32,
        "degraded" => 0xF3C969u32,
        "up" => 0xC6F19Du32,
        _ => 0x7EC8E3u32,
    };
    let region = event.region.as_deref().unwrap_or("global");
    serde_json::json!({
        "username": "Uptime",
        "embeds": [{
            "title": truncate_chars(&event.title, DISCORD_TITLE_MAX),
            "description": truncate_chars(&event.message, DISCORD_DESCRIPTION_MAX),
            "color": color,
            "fields": [
                { "name": "Monitor", "value": truncate_chars(&event.monitor_name, DISCORD_FIELD_MAX), "inline": true },
                { "name": "Status", "value": event.status.to_uppercase(), "inline": true },
                { "name": "Region", "value": truncate_chars(region, DISCORD_FIELD_MAX), "inline": true }
            ],
            "timestamp": Utc::now().to_rfc3339()
        }]
    })
}

async fn send_slack(
    http: &Client,
    restrict: bool,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> Result<(), DeliveryError> {
    let url = config_str(config, "webhook_url", "missing slack webhook_url")?;
    preflight(url, restrict).await?;
    let icon = match event.status.as_str() {
        "down" => "🔴",
        "degraded" => "🟠",
        "up" => "🟢",
        _ => "🔔",
    };
    let payload = serde_json::json!({
        "text": format!("{icon} *{}*\n{}", event.title, event.message),
    });
    ensure_success(http.post(url).json(&payload).send().await?)
}

async fn send_telegram(
    http: &Client,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> Result<(), DeliveryError> {
    let bot_token = config_str(config, "bot_token", "missing telegram bot_token")?;
    let chat_id = config_str(config, "chat_id", "missing telegram chat_id")?;
    // The API host is fixed, so there is no user-chosen destination to check.
    let url = format!("https://api.telegram.org/bot{bot_token}/sendMessage");
    let resp = http
        .post(&url)
        .json(&serde_json::json!({
            "chat_id": chat_id,
            "text": telegram_text(event),
            "parse_mode": "HTML"
        }))
        .send()
        .await?;
    let status = resp.status();
    if status.is_success() {
        return Ok(());
    }
    if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
        return Err(DeliveryError::Status(status));
    }
    let description = resp.json::<serde_json::Value>().await.ok().and_then(|v| {
        v.get("description")
            .and_then(|d| d.as_str())
            .map(String::from)
    });
    Err(DeliveryError::Rejected(match description {
        Some(d) => format!("Telegram returned HTTP {status}: {d}"),
        None => format!("Telegram returned HTTP {status}"),
    }))
}

/// HTML parse mode: monitor names and probe errors (`<html>` bodies, `a & b`) must be escaped or
/// Telegram rejects the whole message with "can't parse entities". Parts are cut before
/// escaping so an entity is never split, and the result stays under the 4096 character limit.
fn telegram_text(event: &AlertEvent) -> String {
    format!(
        "<b>{}</b>\nMonitor: {}\nStatus: {}\n{}",
        escape_html(&truncate_chars(&event.title, TELEGRAM_TITLE_MAX)),
        escape_html(&truncate_chars(&event.monitor_name, TELEGRAM_TITLE_MAX)),
        event.status.to_uppercase(),
        escape_html(&truncate_chars(&event.message, TELEGRAM_MESSAGE_MAX))
    )
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// The signed webhook body: the event's fields plus a send timestamp and a delivery id, so
/// receivers can reject replays and duplicates. Existing verifiers keep working: the event
/// fields stay at the top level and the signature still covers the exact body bytes.
#[derive(Serialize)]
struct SignedAlert<'a> {
    #[serde(flatten)]
    event: &'a AlertEvent,
    timestamp: String,
    delivery_id: Uuid,
}

fn webhook_body(
    event: &AlertEvent,
    timestamp: DateTime<Utc>,
    delivery_id: Uuid,
) -> Result<Vec<u8>, DeliveryError> {
    serde_json::to_vec(&SignedAlert {
        event,
        timestamp: timestamp.to_rfc3339(),
        delivery_id,
    })
    .map_err(|e| DeliveryError::Config(format!("could not encode the alert: {e}")))
}

async fn send_webhook(
    http: &Client,
    restrict: bool,
    config: &serde_json::Value,
    event: &AlertEvent,
    delivery_id: Uuid,
) -> Result<(), DeliveryError> {
    let url = config_str(config, "url", "missing webhook url")?;
    preflight(url, restrict).await?;
    let body = webhook_body(event, Utc::now(), delivery_id)?;
    let mut req = http
        .post(url)
        .header("Content-Type", "application/json")
        .header("User-Agent", "Uptime-Webhook/1.0");
    if let Some(secret) = config.get("secret").and_then(|v| v.as_str())
        && !secret.is_empty()
    {
        req = req.header("X-Uptime-Signature", sign_body(secret, &body));
    }
    ensure_success(req.body(body).send().await?)
}

async fn send_ntfy(
    http: &Client,
    restrict: bool,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> Result<(), DeliveryError> {
    let server = config
        .get("server_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("https://ntfy.sh")
        .trim_end_matches('/');
    let topic = config_str(config, "topic", "missing ntfy topic")?;
    preflight(server, restrict).await?;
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
    ensure_success(req.send().await?)
}

async fn send_smtp(
    restrict: bool,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> Result<(), DeliveryError> {
    let smtp = parse_smtp_config(config)?;
    let to = config_str(config, "to", "missing smtp to")?.trim();
    let from: Mailbox = smtp
        .from
        .parse()
        .map_err(|_| DeliveryError::Config(format!("invalid sender address '{}'", smtp.from)))?;
    let to: Mailbox = to
        .parse()
        .map_err(|_| DeliveryError::Config(format!("invalid recipient address '{to}'")))?;
    let email = Message::builder()
        .from(from)
        .to(to)
        .subject(format!("[Uptime] {}", event.title))
        .header(ContentType::TEXT_PLAIN)
        .body(format!(
            "Monitor: {}\nStatus: {}\nRegion: {}\n\n{}",
            event.monitor_name,
            event.status.to_uppercase(),
            event.region.as_deref().unwrap_or("global"),
            event.message
        ))
        .map_err(|e| DeliveryError::Config(format!("could not build the email: {e}")))?;
    smtp_mailer(&smtp, restrict).await?.send(email).await?;
    Ok(())
}

/// Builds a mailer for `cfg`. Port 465 is implicit TLS (SMTPS); every other port upgrades the
/// connection with STARTTLS. With `restrict` the host is resolved here and the connection goes
/// to a checked public address, while the certificate is still verified against the host name.
async fn smtp_mailer(
    cfg: &SmtpConfig,
    restrict: bool,
) -> Result<AsyncSmtpTransport<Tokio1Executor>, DeliveryError> {
    let tls = TlsParameters::new(cfg.host.clone())
        .map_err(|e| DeliveryError::Config(format!("invalid SMTP host '{}': {e}", cfg.host)))?;
    let tls = if cfg.port == 465 {
        Tls::Wrapper(tls)
    } else {
        Tls::Required(tls)
    };
    let server = if restrict {
        public_address(&cfg.host, cfg.port).await?.to_string()
    } else {
        cfg.host.clone()
    };
    let mut builder = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(server)
        .port(cfg.port)
        .tls(tls)
        .timeout(Some(SMTP_TIMEOUT));
    if let (Some(u), Some(p)) = (&cfg.username, &cfg.password) {
        builder = builder.credentials(Credentials::new(u.clone(), p.clone()));
    }
    Ok(builder.build())
}

async fn send_apprise(
    http: &Client,
    restrict: bool,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> Result<(), DeliveryError> {
    // `server_url` is the documented key; channels saved by older dashboards used `apprise_url`.
    let server_url = config
        .get("server_url")
        .or_else(|| config.get("apprise_url"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| DeliveryError::Config("missing apprise server_url".into()))?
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
    preflight(&endpoint, restrict).await?;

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

    ensure_success(http.post(&endpoint).json(&payload).send().await?)
}

async fn send_google_chat(
    http: &Client,
    restrict: bool,
    config: &serde_json::Value,
    event: &AlertEvent,
) -> Result<(), DeliveryError> {
    let url = config_str(config, "webhook_url", "missing google_chat webhook_url")?;
    preflight(url, restrict).await?;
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
    ensure_success(http.post(url).json(&payload).send().await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn channel(name: &str, enabled: bool) -> ChannelRow {
        ChannelRow {
            id: Uuid::new_v4(),
            name: name.into(),
            channel_type: "slack".into(),
            config: serde_json::json!({}),
            enabled,
        }
    }

    fn event() -> AlertEvent {
        AlertEvent {
            monitor_id: Some(Uuid::new_v4()),
            monitor_name: "checkout".into(),
            org_id: "org_1".into(),
            status: "down".into(),
            title: "DOWN: checkout".into(),
            message: "timeout".into(),
            region: Some("eu".into()),
            incident_id: None,
        }
    }

    #[test]
    fn disabled_attachments_mute_instead_of_falling_back_to_every_channel() {
        assert!(
            routed_channels(Vec::new()).is_none(),
            "no attachment uses the org default"
        );

        let muted = routed_channels(vec![channel("team-a", false)]).expect("attached routing");
        assert!(
            muted.is_empty(),
            "a disabled only channel must not fall back"
        );

        let routed = routed_channels(vec![channel("team-a", false), channel("team-b", true)])
            .expect("attached routing");
        let names: Vec<_> = routed.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["team-b"]);
    }

    #[test]
    fn webhook_signature_covers_timestamp_and_delivery_id() {
        let ev = event();
        let delivery_id = Uuid::new_v4();
        let at = DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
            .unwrap()
            .with_timezone(&Utc);
        let body = webhook_body(&ev, at, delivery_id).unwrap();

        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            json["monitor_name"], "checkout",
            "event fields stay at the top level"
        );
        assert_eq!(json["status"], "down");
        assert_eq!(json["timestamp"], at.to_rfc3339());
        assert_eq!(json["delivery_id"], delivery_id.to_string());

        let signature = sign_body("s3cret", &body);
        let hex_sig = signature.strip_prefix("sha256=").unwrap();
        let mut mac = HmacSha256::new_from_slice(b"s3cret").unwrap();
        mac.update(&body);
        assert!(mac.verify_slice(&hex::decode(hex_sig).unwrap()).is_ok());

        let replayed = webhook_body(&ev, at + chrono::Duration::seconds(1), delivery_id).unwrap();
        assert_ne!(
            sign_body("s3cret", &replayed),
            signature,
            "a new timestamp needs a new signature"
        );
        let other_delivery = webhook_body(&ev, at, Uuid::new_v4()).unwrap();
        assert_ne!(sign_body("s3cret", &other_delivery), signature);
    }

    #[test]
    fn discord_fields_are_cut_on_character_boundaries() {
        let mut ev = event();
        ev.title = "é".repeat(300);
        ev.monitor_name = "🚀".repeat(2000);
        ev.message = "x".repeat(10);
        let payload = discord_payload(&ev);
        let embed = &payload["embeds"][0];

        let title = embed["title"].as_str().unwrap();
        assert_eq!(title.chars().count(), DISCORD_TITLE_MAX);
        assert!(title.ends_with('…'));
        let monitor = embed["fields"][0]["value"].as_str().unwrap();
        assert_eq!(monitor.chars().count(), DISCORD_FIELD_MAX);
        assert_eq!(
            embed["description"],
            "x".repeat(10),
            "short values are untouched"
        );
    }

    #[test]
    fn telegram_text_stays_within_limits_and_escapes() {
        let mut ev = event();
        ev.message = "<&>".repeat(5000);
        let text = telegram_text(&ev);
        assert!(!text.contains("<&>"));
        // Visible length (entities count as one character) stays under Telegram's 4096 limit.
        let visible = text
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("<b>", "")
            .replace("</b>", "");
        assert!(visible.chars().count() <= 4096);
    }

    #[test]
    fn retry_policy_and_public_summaries() {
        assert!(DeliveryError::Status(StatusCode::BAD_GATEWAY).retryable());
        assert!(DeliveryError::Status(StatusCode::TOO_MANY_REQUESTS).retryable());
        assert!(DeliveryError::Transport("reset".into()).retryable());
        assert!(!DeliveryError::Status(StatusCode::NOT_FOUND).retryable());
        assert!(!DeliveryError::Blocked("10.0.0.5".into()).retryable());

        assert_eq!(
            DeliveryError::Status(StatusCode::NOT_FOUND).public_summary(),
            "HTTP 4xx"
        );
        assert_eq!(
            DeliveryError::Blocked("10.0.0.5 is a private or internal address".into())
                .public_summary(),
            "destination not allowed"
        );
        assert_eq!(
            DeliveryError::Transport("error sending request: 10.0.0.5:2375 refused".into())
                .public_summary(),
            "connection failed"
        );
        assert_eq!(
            DeliveryError::SmtpRejected("550 relay denied by mx.internal".into()).public_summary(),
            "SMTP server rejected the message"
        );
    }

    #[tokio::test]
    async fn retries_only_temporary_failures() {
        let delays = [Duration::ZERO; 3];

        let mut calls = 0;
        let result = with_retries(&delays, || {
            calls += 1;
            let r = if calls < 3 {
                Err(DeliveryError::Status(StatusCode::SERVICE_UNAVAILABLE))
            } else {
                Ok(())
            };
            async move { r }
        })
        .await;
        assert!(result.is_ok());
        assert_eq!(calls, 3);

        let mut calls = 0;
        let result = with_retries(&delays, || {
            calls += 1;
            async { Err::<(), _>(DeliveryError::Status(StatusCode::NOT_FOUND)) }
        })
        .await;
        assert!(result.is_err());
        assert_eq!(calls, 1, "4xx is not retried");

        let mut calls = 0;
        let result = with_retries(&delays, || {
            calls += 1;
            async { Err::<(), _>(DeliveryError::Transport("refused".into())) }
        })
        .await;
        assert!(result.is_err());
        assert_eq!(calls, 4, "one attempt plus one per delay");
    }

    #[tokio::test]
    async fn restricted_preflight_blocks_internal_destinations() {
        for url in [
            "http://127.0.0.1:2375/x",
            "http://[fd00::1]/",
            "http://localhost/",
            "http://db.internal/",
        ] {
            assert!(
                matches!(preflight(url, true).await, Err(DeliveryError::Blocked(_))),
                "{url}"
            );
        }
        assert!(preflight("http://127.0.0.1:2375/x", false).await.is_ok());
        assert!(preflight("https://1.1.1.1/hook", true).await.is_ok());
    }

    #[test]
    fn smtp_settings_parse_once() {
        let cfg = parse_smtp_config(&serde_json::json!({
            "host": " smtp.example.com ", "from": "alerts@example.com", "port": 465,
            "username": " bot ", "password": "pw"
        }))
        .unwrap();
        assert_eq!(cfg.host, "smtp.example.com");
        assert_eq!(cfg.port, 465);
        assert_eq!(cfg.username.as_deref(), Some("bot"));
        assert_eq!(cfg.password.as_deref(), Some("pw"));

        let default_port =
            parse_smtp_config(&serde_json::json!({"host": "h", "from": "a@b.c"})).unwrap();
        assert_eq!(default_port.port, 587);
        assert!(parse_smtp_config(&serde_json::json!({"from": "a@b.c"})).is_err());
    }
}
