//! Embeddable badge and RSS feed.

use super::public::{load_published_page_by_slug, public_status};
use super::*;

pub async fn get_status_badge_svg(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let page = match load_published_page_by_slug(&state, &slug).await {
        Ok(p) if p.password_hash.is_none() => p,
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };

    let (label, color) = match public_status(&state, page).await {
        Ok(p) if p.components.is_empty() => ("no components yet", "#9aa39a"),
        Ok(p) => match p.overall_status.as_str() {
            "operational" => ("all systems operational", "#c6f19d"),
            "degraded_performance" => ("degraded performance", "#f3c969"),
            "under_maintenance" => ("maintenance", "#7ec8e3"),
            // Same split as the public page's headline: half or more of the components down is
            // a major outage, fewer is partial.
            _ if p.components.iter().filter(|c| c.status == "down").count() * 2
                >= p.components.len() =>
            {
                ("major outage", "#f2726f")
            }
            _ => ("partial outage", "#f2726f"),
        },
        Err(_) => ("unknown", "#9aa39a"),
    };

    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="210" height="24" role="img" aria-label="status: {label}">
  <rect width="210" height="24" rx="4" fill="#0f1f10" stroke="rgba(255,255,255,0.18)"/>
  <circle cx="14" cy="12" r="4" fill="{color}"/>
  <text x="26" y="16" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="11.5" font-weight="500">{label}</text>
</svg>"##
    );
    (
        [
            (CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
            (CACHE_CONTROL, "public, max-age=30"),
        ],
        svg,
    )
        .into_response()
}

pub async fn get_status_rss(State(state): State<AppState>, Path(slug): Path<String>) -> Response {
    let page = match load_published_page_by_slug(&state, &slug).await {
        Ok(p) if p.password_hash.is_none() => p,
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };
    let Ok(payload) = public_status(&state, page).await else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let link = public_page_url(
        &state.config.public_url,
        &payload.slug,
        payload.custom_domain.as_deref(),
    );

    let mut items = String::new();
    for inc in payload
        .active_incidents
        .iter()
        .chain(payload.recent_incidents.iter())
    {
        let title = if inc.resolved_at.is_some() {
            format!("Resolved: {}", inc.title)
        } else {
            inc.title.clone()
        };
        let status_line = format!("Status: {}", inc.status.replace('_', " "));
        items.push_str(&format!(
            "<item><title>{}</title><link>{}</link><description>{}</description><pubDate>{}</pubDate><guid isPermaLink=\"false\">{}</guid></item>",
            xml_escape(&title),
            xml_escape(&link),
            xml_escape(inc.cause.as_deref().unwrap_or(&status_line)),
            inc.started_at.to_rfc2822(),
            inc.id
        ));
    }
    for mw in &payload.maintenances {
        let window = format!(
            "Scheduled from {} to {} UTC.",
            mw.starts_at.format("%Y-%m-%d %H:%M"),
            mw.ends_at.format("%Y-%m-%d %H:%M")
        );
        let description = match mw.description.as_deref() {
            Some(notes) => format!("{window} {notes}"),
            None => window,
        };
        items.push_str(&format!(
            "<item><title>{}</title><link>{}</link><description>{}</description><pubDate>{}</pubDate><guid isPermaLink=\"false\">{}</guid></item>",
            xml_escape(&format!("Maintenance: {}", mw.title)),
            xml_escape(&link),
            xml_escape(&description),
            mw.created_at.to_rfc2822(),
            mw.id
        ));
    }

    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>{}</title><link>{}</link><description>{}</description><lastBuildDate>{}</lastBuildDate>{}</channel></rss>"#,
        xml_escape(&payload.title),
        xml_escape(&link),
        xml_escape(
            payload
                .description
                .as_deref()
                .unwrap_or("Service status feed")
        ),
        Utc::now().to_rfc2822(),
        items
    );
    (
        [
            (CONTENT_TYPE, "application/rss+xml; charset=utf-8"),
            (CACHE_CONTROL, "public, max-age=60"),
        ],
        xml,
    )
        .into_response()
}
