//! Public email / webhook subscriptions to a status page.

use super::*;
use super::public::{check_page_unlocked, load_published_page_by_slug};

pub async fn subscribe_status_page(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(req): Json<SubscribeRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let page = load_published_page_by_slug(&state, &slug).await?;
    if !check_page_unlocked(&state, &headers, &page) {
        return Err(ApiError::Unauthorized("status page is password-protected".into()));
    }

    let sub_type = req
        .subscriber_type
        .as_deref()
        .map(str::to_lowercase)
        .unwrap_or_else(|| {
            if req.webhook_url.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
                "webhook".into()
            } else {
                "email".into()
            }
        });

    let token = generate_token("pgsub");

    match sub_type.as_str() {
        "webhook" => {
            let url = req
                .webhook_url
                .as_deref()
                .map(str::trim)
                .unwrap_or("");
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return Err(ApiError::BadRequest(
                    "Webhook URL must start with http:// or https://".into(),
                ));
            }
            if !is_public_webhook_target(url) {
                return Err(ApiError::BadRequest(
                    "Webhook URL must point to a public host, not localhost or a private network address".into(),
                ));
            }
            let secret = req
                .webhook_secret
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());

            sqlx::query(
                r#"
                INSERT INTO status_page_subscribers
                    (status_page_id, subscriber_type, webhook_url, webhook_secret, unsubscribe_token)
                VALUES ($1, 'webhook', $2, $3, $4)
                ON CONFLICT DO NOTHING
                "#,
            )
            .bind(page.id)
            .bind(url)
            .bind(secret)
            .bind(&token)
            .execute(&state.pool)
            .await?;

            Ok(Json(serde_json::json!({
                "subscribed": true,
                "subscriber_type": "webhook",
            })))
        }
        "email" => {
            let email = req
                .email
                .as_deref()
                .map(|s| s.trim().to_lowercase())
                .unwrap_or_default();
            if !email.contains('@') || email.len() < 5 {
                return Err(ApiError::BadRequest("Enter a valid email address".into()));
            }
            sqlx::query(
                r#"
                INSERT INTO status_page_subscribers
                    (status_page_id, subscriber_type, email, unsubscribe_token)
                VALUES ($1, 'email', $2, $3)
                ON CONFLICT DO NOTHING
                "#,
            )
            .bind(page.id)
            .bind(&email)
            .bind(&token)
            .execute(&state.pool)
            .await?;

            Ok(Json(serde_json::json!({
                "subscribed": true,
                "subscriber_type": "email",
            })))
        }
        _ => Err(ApiError::BadRequest(
            "subscriber_type must be 'email' or 'webhook'".into(),
        )),
    }
}

pub async fn unsubscribe_status_page(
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
    .unwrap_or(false);

    let (heading, body) = if deleted {
        (
            "Unsubscribed from status updates",
            "Your subscription has been removed and will no longer receive incident or maintenance notifications for this status page.",
        )
    } else {
        (
            "Subscription not found",
            "This unsubscribe link has already been used or is no longer valid.",
        )
    };

    Html(format!(
        r##"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{heading}</title>
  <style>
    body {{ margin:0; font-family:system-ui,-apple-system,sans-serif; background:#0f1f10; color:#ffffff; display:grid; place-items:center; min-height:100vh; padding:24px; }}
    main {{ max-width:440px; background:#162a17; border:1px solid rgba(255,255,255,0.16); border-radius:8px; padding:28px; }}
    h1 {{ margin:0 0 12px; font-size:22px; font-weight:500; }}
    p {{ margin:0 0 20px; color:#9aa39a; font-size:15px; line-height:1.5; }}
    a {{ display:inline-block; background:#c6f19d; color:#0f1f10; text-decoration:none; padding:10px 16px; border-radius:6px; font-weight:500; font-size:14px; }}
  </style>
</head>
<body>
  <main>
    <h1>{heading}</h1>
    <p>{body}</p>
    <a href="/status/{slug}">Return to status page</a>
  </main>
</body>
</html>"##,
        slug = xml_escape(&slug)
    ))
}

/// Rejects webhook targets on loopback, private, link-local or otherwise internal addresses.
/// Subscriptions are anonymous, so without this any visitor could make the server POST to
/// internal services. Hostnames are not resolved here, so DNS can still point inward.
fn is_public_webhook_target(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return false;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            let [a, b, ..] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_documentation()
                || a == 0
                || (a == 100 && (b & 0xc0) == 64))
        }
        Ok(IpAddr::V6(ip)) => {
            let first = ip.segments()[0];
            let mapped_internal = ip
                .to_ipv4_mapped()
                .is_some_and(|v4| v4.is_private() || v4.is_loopback() || v4.is_link_local());
            !(ip.is_loopback()
                || ip.is_unspecified()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || mapped_internal)
        }
        Err(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webhook_targets_must_be_public() {
        assert!(is_public_webhook_target("https://hooks.example.com/uptime"));
        assert!(is_public_webhook_target("http://203.0.114.10/hook"));
        assert!(!is_public_webhook_target("http://localhost:8080/hook"));
        assert!(!is_public_webhook_target("http://127.0.0.1/hook"));
        assert!(!is_public_webhook_target("http://10.1.2.3/hook"));
        assert!(!is_public_webhook_target("http://192.168.1.5/hook"));
        assert!(!is_public_webhook_target("http://169.254.169.254/latest/meta-data"));
        assert!(!is_public_webhook_target("http://100.64.0.1/hook"));
        assert!(!is_public_webhook_target("http://[::1]/hook"));
        assert!(!is_public_webhook_target("http://[fd00::1]/hook"));
        assert!(!is_public_webhook_target("http://[::ffff:10.0.0.1]/hook"));
        assert!(!is_public_webhook_target("http://db.internal/hook"));
        assert!(!is_public_webhook_target("not a url"));
    }
}
