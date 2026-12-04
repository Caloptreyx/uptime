//! Public email / webhook subscriptions to a status page.
//!
//! Email subscriptions are double opt-in: a new address only receives a confirmation link
//! (`/status/{slug}/confirm/{token}`, a page whose form POSTs back) until it is confirmed.
//! Webhook subscribers can only target public hosts and are delivered through the guarded
//! outbound client.

use super::public::{check_page_unlocked, load_published_page_by_slug};
use super::*;
use crate::services::notify::{send_subscription_confirmation, subscriber_smtp, unsubscribe_url};
use crate::services::outbound::check_target_url;
use crate::services::rate_limit::{RateLimiter, client_key};
use std::net::IpAddr;
use std::sync::LazyLock;
use std::time::Duration;

const MAX_EMAIL_LEN: usize = 254;
const MAX_WEBHOOK_URL_LEN: usize = 2048;
const MAX_WEBHOOK_SECRET_LEN: usize = 256;
/// Webhook subscribers are anonymous and unconfirmed, so a page takes only a few of them.
const MAX_WEBHOOKS_PER_PAGE: i64 = 100;
/// Unconfirmed addresses per page; each one cost a confirmation email.
const MAX_PENDING_EMAILS_PER_PAGE: i64 = 500;
const MAX_SUBSCRIBERS_PER_PAGE: i64 = 50_000;
/// Unconfirmed email subscriptions expire after this many days.
const CONFIRM_WINDOW_DAYS: i32 = 7;

/// Subscribe attempts per client address (IPv6: per /64) and hour, across all pages.
static SUBSCRIBE_LIMITER: LazyLock<RateLimiter<IpAddr>> =
    LazyLock::new(|| RateLimiter::new(10, Duration::from_secs(3600)));

pub async fn subscribe_status_page(
    State(state): State<AppState>,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(req): Json<SubscribeRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    if !SUBSCRIBE_LIMITER.check(client_key(client_ip)) {
        return Err(ApiError::TooManyRequests(
            "too many subscription attempts; try again later".into(),
        ));
    }
    let page = load_published_page_by_slug(&state, &slug).await?;
    if !check_page_unlocked(&state, &headers, &page) {
        return Err(ApiError::Unauthorized(
            "status page is password-protected".into(),
        ));
    }

    let sub_type = req
        .subscriber_type
        .as_deref()
        .map(str::to_lowercase)
        .unwrap_or_else(|| {
            if req
                .webhook_url
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
            {
                "webhook".into()
            } else {
                "email".into()
            }
        });

    match sub_type.as_str() {
        "webhook" => {
            let url = validate_webhook_url(req.webhook_url.as_deref().unwrap_or(""))
                .map_err(ApiError::BadRequest)?;
            let secret = req
                .webhook_secret
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if secret.is_some_and(|s| s.len() > MAX_WEBHOOK_SECRET_LEN) {
                return Err(ApiError::BadRequest(format!(
                    "Webhook secret must be at most {MAX_WEBHOOK_SECRET_LEN} characters"
                )));
            }
            let counts = subscriber_counts(&state, page.id).await?;
            if let Some(msg) = capacity_error(true, counts) {
                return Err(ApiError::Conflict(msg.into()));
            }

            sqlx::query(
                r#"
                INSERT INTO status_page_subscribers
                    (status_page_id, subscriber_type, webhook_url, webhook_secret, unsubscribe_token, verified)
                VALUES ($1, 'webhook', $2, $3, $4, TRUE)
                ON CONFLICT DO NOTHING
                "#,
            )
            .bind(page.id)
            .bind(url)
            .bind(secret)
            .bind(generate_token("pgsub"))
            .execute(&state.pool)
            .await?;

            Ok(Json(serde_json::json!({
                "subscribed": true,
                "subscriber_type": "webhook",
            })))
        }
        "email" => {
            let email = normalize_email(req.email.as_deref().unwrap_or(""))
                .map_err(|m| ApiError::BadRequest(m.into()))?;
            let Some(smtp) = subscriber_smtp(&state, &page.org_id).await else {
                return Err(ApiError::BadRequest(
                    "This status page cannot send email updates. Subscribe with a webhook instead."
                        .into(),
                ));
            };
            let counts = subscriber_counts(&state, page.id).await?;
            if let Some(msg) = capacity_error(false, counts) {
                return Err(ApiError::Conflict(msg.into()));
            }

            let inserted: Option<String> = sqlx::query_scalar(
                r#"
                INSERT INTO status_page_subscribers
                    (status_page_id, subscriber_type, email, unsubscribe_token, verified)
                VALUES ($1, 'email', $2, $3, FALSE)
                ON CONFLICT DO NOTHING
                RETURNING unsubscribe_token
                "#,
            )
            .bind(page.id)
            .bind(&email)
            .bind(generate_token("pgsub"))
            .fetch_optional(&state.pool)
            .await?;
            // Already on the list: an unconfirmed address gets the link again (and a fresh
            // expiry); a confirmed one gets nothing, and the answer is the same either way.
            let pending_token = match inserted {
                Some(token) => Some(token),
                None => {
                    sqlx::query_scalar(
                        r#"
                        UPDATE status_page_subscribers
                        SET created_at = NOW()
                        WHERE status_page_id = $1
                          AND subscriber_type = 'email'
                          AND LOWER(email) = $2
                          AND verified = FALSE
                        RETURNING unsubscribe_token
                        "#,
                    )
                    .bind(page.id)
                    .bind(&email)
                    .fetch_optional(&state.pool)
                    .await?
                }
            };
            if let Some(token) = pending_token {
                let public_url = &state.config.public_url;
                send_subscription_confirmation(
                    smtp,
                    email,
                    &page.title,
                    &confirm_url(public_url, &page.slug, &token),
                    unsubscribe_url(public_url, &page.slug, &token),
                );
            }

            Ok(Json(serde_json::json!({
                "subscribed": true,
                "subscriber_type": "email",
                "verification_required": true,
            })))
        }
        _ => Err(ApiError::BadRequest(
            "subscriber_type must be 'email' or 'webhook'".into(),
        )),
    }
}

/// Subscriber counts of a page after dropping its expired unconfirmed addresses.
async fn subscriber_counts(state: &AppState, page_id: Uuid) -> ApiResult<SubscriberCounts> {
    sqlx::query(
        r#"
        DELETE FROM status_page_subscribers
        WHERE status_page_id = $1
          AND verified = FALSE
          AND created_at < NOW() - make_interval(days => $2)
        "#,
    )
    .bind(page_id)
    .bind(CONFIRM_WINDOW_DAYS)
    .execute(&state.pool)
    .await?;

    let (total, webhooks, pending): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE subscriber_type = 'webhook'),
               COUNT(*) FILTER (WHERE subscriber_type = 'email' AND NOT verified)
        FROM status_page_subscribers
        WHERE status_page_id = $1
        "#,
    )
    .bind(page_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(SubscriberCounts {
        total,
        webhooks,
        pending,
    })
}

#[derive(Debug, Clone, Copy)]
struct SubscriberCounts {
    total: i64,
    webhooks: i64,
    pending: i64,
}

/// Why a page takes no more subscribers of this kind, if it does not.
fn capacity_error(webhook: bool, counts: SubscriberCounts) -> Option<&'static str> {
    if counts.total >= MAX_SUBSCRIBERS_PER_PAGE {
        Some("This status page has reached its subscriber limit.")
    } else if webhook && counts.webhooks >= MAX_WEBHOOKS_PER_PAGE {
        Some("This status page accepts no more webhook subscribers.")
    } else if !webhook && counts.pending >= MAX_PENDING_EMAILS_PER_PAGE {
        Some(
            "Too many subscriptions on this status page are waiting for confirmation. Try again later.",
        )
    } else {
        None
    }
}

/// Trimmed, lowercased address, at most 254 characters (RFC 5321) and syntactically valid.
fn normalize_email(raw: &str) -> Result<String, &'static str> {
    let email = raw.trim().to_lowercase();
    if email.len() > MAX_EMAIL_LEN {
        return Err("Email address must be at most 254 characters");
    }
    if email.parse::<lettre::Address>().is_err() {
        return Err("Enter a valid email address");
    }
    Ok(email)
}

/// Anonymous webhook targets must be public hosts. Names are resolved and checked again by the
/// guarded client at delivery time.
fn validate_webhook_url(raw: &str) -> Result<&str, String> {
    let url = raw.trim();
    if url.len() > MAX_WEBHOOK_URL_LEN {
        return Err(format!(
            "Webhook URL must be at most {MAX_WEBHOOK_URL_LEN} characters"
        ));
    }
    check_target_url(url, false).map_err(|e| format!("Webhook URL is not valid: {e}"))?;
    check_target_url(url, true).map_err(|_| {
        "Webhook URL must point to a public host, not localhost or a private network address"
            .to_string()
    })?;
    Ok(url)
}

fn confirm_url(public_url: &str, slug: &str, token: &str) -> String {
    format!(
        "{}/status/{slug}/confirm/{token}",
        public_url.trim_end_matches('/')
    )
}

/// Shows a confirmation form only: mail scanners fetch every link in a message, so a GET must
/// never confirm the subscription on the recipient's behalf.
pub async fn confirm_subscription(
    State(state): State<AppState>,
    Path((slug, token)): Path<(String, String)>,
) -> Html<String> {
    let pending: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS(
            SELECT 1
            FROM status_page_subscribers s
            JOIN status_pages sp ON sp.id = s.status_page_id
            WHERE sp.slug = $1
              AND s.unsubscribe_token = $2
              AND (s.verified OR s.created_at > NOW() - make_interval(days => $3))
        )
        "#,
    )
    .bind(&slug)
    .bind(&token)
    .bind(CONFIRM_WINDOW_DAYS)
    .fetch_one(&state.pool)
    .await
    .unwrap_or_else(|e| {
        tracing::error!(error = %e, "could not look up a status page subscription");
        false
    });

    if pending {
        message_page(
            "Confirm your subscription",
            "Confirm to receive incident and maintenance updates for this status page by email.",
            r#"<form method="post"><button type="submit">Confirm subscription</button></form>"#,
            &slug,
        )
    } else {
        confirm_link_invalid(&slug)
    }
}

/// Confirms an email subscription: the form on the confirmation page POSTs here.
pub async fn confirm_subscription_confirmed(
    State(state): State<AppState>,
    Path((slug, token)): Path<(String, String)>,
) -> Html<String> {
    let confirmed = sqlx::query(
        r#"
        UPDATE status_page_subscribers s
        SET verified = TRUE
        FROM status_pages sp
        WHERE s.status_page_id = sp.id
          AND sp.slug = $1
          AND s.unsubscribe_token = $2
          AND (s.verified OR s.created_at > NOW() - make_interval(days => $3))
        "#,
    )
    .bind(&slug)
    .bind(&token)
    .bind(CONFIRM_WINDOW_DAYS)
    .execute(&state.pool)
    .await
    .map(|r| r.rows_affected() > 0)
    .unwrap_or_else(|e| {
        tracing::error!(error = %e, "could not confirm a status page subscription");
        false
    });

    if confirmed {
        message_page(
            "Subscription confirmed",
            "You will now receive incident and maintenance updates for this status page by email.",
            "",
            &slug,
        )
    } else {
        confirm_link_invalid(&slug)
    }
}

fn confirm_link_invalid(slug: &str) -> Html<String> {
    message_page(
        "Link expired or invalid",
        "This confirmation link is no longer valid. Subscribe again from the status page to get a new one.",
        "",
        slug,
    )
}

/// Shows a confirmation form only: mail scanners fetch every link in a message, so a GET must
/// never remove the subscription.
pub async fn unsubscribe_status_page(
    State(state): State<AppState>,
    Path((slug, token)): Path<(String, String)>,
) -> Html<String> {
    let exists: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS(
            SELECT 1
            FROM status_page_subscribers s
            JOIN status_pages sp ON sp.id = s.status_page_id
            WHERE sp.slug = $1 AND s.unsubscribe_token = $2
        )
        "#,
    )
    .bind(&slug)
    .bind(&token)
    .fetch_one(&state.pool)
    .await
    .unwrap_or_else(|e| {
        tracing::error!(error = %e, "could not look up a status page subscription");
        false
    });

    if exists {
        message_page(
            "Unsubscribe from status updates?",
            "You will no longer receive incident or maintenance notifications for this status page.",
            r#"<form method="post"><button type="submit">Unsubscribe</button></form>"#,
            &slug,
        )
    } else {
        subscription_not_found(&slug)
    }
}

/// Removes the subscription: the form on the confirmation page and RFC 8058 one-click
/// unsubscribe from mail clients (`List-Unsubscribe-Post`) both POST here.
pub async fn unsubscribe_status_page_confirmed(
    State(state): State<AppState>,
    Path((slug, token)): Path<(String, String)>,
) -> Html<String> {
    let deleted = sqlx::query(
        r#"
        DELETE FROM status_page_subscribers s
        USING status_pages sp
        WHERE s.status_page_id = sp.id
          AND sp.slug = $1
          AND s.unsubscribe_token = $2
        "#,
    )
    .bind(&slug)
    .bind(&token)
    .execute(&state.pool)
    .await
    .map(|r| r.rows_affected() > 0)
    .unwrap_or_else(|e| {
        tracing::error!(error = %e, "could not remove a status page subscription");
        false
    });

    if deleted {
        message_page(
            "Unsubscribed from status updates",
            "Your subscription has been removed and will no longer receive incident or maintenance notifications for this status page.",
            "",
            &slug,
        )
    } else {
        subscription_not_found(&slug)
    }
}

fn subscription_not_found(slug: &str) -> Html<String> {
    message_page(
        "Subscription not found",
        "This unsubscribe link has already been used or is no longer valid.",
        "",
        slug,
    )
}

/// A small standalone page. `heading` and `body` are fixed text; `actions` is fixed markup.
fn message_page(heading: &str, body: &str, actions: &str, slug: &str) -> Html<String> {
    Html(format!(
        r##"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex" />
  <title>{heading}</title>
  <style>
    body {{ margin:0; font-family:system-ui,-apple-system,sans-serif; background:#0f1f10; color:#ffffff; display:grid; place-items:center; min-height:100vh; padding:24px; }}
    main {{ max-width:440px; background:#162a17; border:1px solid rgba(255,255,255,0.16); border-radius:8px; padding:28px; }}
    h1 {{ margin:0 0 12px; font-size:22px; font-weight:500; }}
    p {{ margin:0 0 20px; color:#9aa39a; font-size:15px; line-height:1.5; }}
    form {{ margin:0 0 16px; }}
    a, button {{ display:inline-block; background:#c6f19d; color:#0f1f10; text-decoration:none; padding:10px 16px; border:0; border-radius:6px; font:inherit; font-weight:500; font-size:14px; cursor:pointer; }}
    a.secondary {{ background:transparent; color:#c6f19d; padding:10px 0; }}
  </style>
</head>
<body>
  <main>
    <h1>{heading}</h1>
    <p>{body}</p>
    {actions}
    <a class="{link_class}" href="/status/{slug}">Return to status page</a>
  </main>
</body>
</html>"##,
        link_class = if actions.is_empty() { "" } else { "secondary" },
        slug = xml_escape(slug)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webhook_targets_must_be_public() {
        assert!(validate_webhook_url(" https://hooks.example.com/uptime ").is_ok());
        assert_eq!(
            validate_webhook_url(" https://hooks.example.com/uptime ").unwrap(),
            "https://hooks.example.com/uptime"
        );
        assert!(validate_webhook_url("http://203.0.114.10/hook").is_ok());
        for url in [
            "http://localhost:8080/hook",
            "http://127.0.0.1/hook",
            "http://10.1.2.3/hook",
            "http://192.168.1.5/hook",
            "http://169.254.169.254/latest/meta-data",
            "http://100.64.0.1/hook",
            "http://[::1]/hook",
            "http://[fd00::1]/hook",
            "http://[::ffff:10.0.0.1]/hook",
            "http://[64:ff9b::a00:1]/hook",
            "http://db.internal/hook",
            "ftp://example.com/hook",
            "not a url",
        ] {
            assert!(validate_webhook_url(url).is_err(), "{url}");
        }
        let long = format!("https://example.com/{}", "a".repeat(MAX_WEBHOOK_URL_LEN));
        assert!(validate_webhook_url(&long).is_err());
    }

    #[test]
    fn email_addresses_are_normalized_and_bounded() {
        assert_eq!(
            normalize_email("  Ops@Example.COM ").unwrap(),
            "ops@example.com"
        );
        assert!(normalize_email("no-at-sign").is_err());
        assert!(normalize_email("a b@example.com").is_err());
        assert!(normalize_email("ops@example.com\r\nBcc: x@evil.test").is_err());

        let too_long = format!("{}@{}.com", "a".repeat(10), "b".repeat(MAX_EMAIL_LEN));
        assert_eq!(
            normalize_email(&too_long).unwrap_err(),
            "Email address must be at most 254 characters"
        );
    }

    #[test]
    fn page_capacity_limits_by_kind() {
        let counts = |total, webhooks, pending| SubscriberCounts {
            total,
            webhooks,
            pending,
        };
        assert!(capacity_error(true, counts(10, 5, 5)).is_none());
        assert!(capacity_error(true, counts(200, MAX_WEBHOOKS_PER_PAGE, 0)).is_some());
        assert!(
            capacity_error(false, counts(200, MAX_WEBHOOKS_PER_PAGE, 0)).is_none(),
            "a full webhook list does not block email"
        );
        assert!(capacity_error(false, counts(600, 0, MAX_PENDING_EMAILS_PER_PAGE)).is_some());
        assert!(capacity_error(true, counts(MAX_SUBSCRIBERS_PER_PAGE, 0, 0)).is_some());
    }
}
