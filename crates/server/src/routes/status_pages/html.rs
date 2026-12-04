//! Server-rendered metadata for public status pages (crawlers and link unfurlers do not
//! run JavaScript, so title, description and og tags must be in index.html).

use super::public::{
    extract_request_host, load_published_page_by_host, load_published_page_by_slug,
};
use super::*;

/// Background color of each status page theme, used for `<meta name="theme-color">`.
fn theme_color(theme: &str) -> &'static str {
    match theme {
        "dark" => "#0b0e10",
        "slate" => "#0d1520",
        "terminal" => "#0e0d0a",
        "light" => "#f6f8f5",
        "minimal-light" => "#ffffff",
        _ => "#0f1f10",
    }
}

struct PageMeta<'a> {
    title: &'a str,
    description: &'a str,
    url: &'a str,
    theme_color: &'a str,
    favicon_url: Option<&'a str>,
    image_url: Option<&'a str>,
    feed_url: Option<&'a str>,
}

/// Removes every tag whose markup contains `marker` (from its `<` to its `>`).
fn remove_tags_containing(html: &mut String, marker: &str) {
    while let Some(pos) = html.find(marker) {
        let Some(start) = html[..pos].rfind('<') else {
            break;
        };
        let Some(len) = html[pos..].find('>') else {
            break;
        };
        html.replace_range(start..pos + len + 1, "");
    }
}

/// Replaces the SPA's generic title, description, theme color and social tags (and the
/// favicon when the page has one) with the status page's own, all HTML-escaped.
fn inject_page_meta(index: &str, meta: &PageMeta) -> String {
    let mut html = index.to_string();
    for marker in [
        "name=\"description\"",
        "name=\"theme-color\"",
        "property=\"og:",
        "name=\"twitter:",
    ] {
        remove_tags_containing(&mut html, marker);
    }
    if meta.favicon_url.is_some() {
        remove_tags_containing(&mut html, "rel=\"icon\"");
    }
    if let (Some(open), Some(close)) = (html.find("<title>"), html.find("</title>")) {
        if open < close {
            html.replace_range(open..close + "</title>".len(), "");
        }
    }

    let title = xml_escape(meta.title);
    let description = xml_escape(meta.description);
    let url = xml_escape(meta.url);
    let mut tags = format!(
        "<title>{title}</title>\n\
    <meta name=\"description\" content=\"{description}\" />\n\
    <meta name=\"theme-color\" content=\"{}\" />\n\
    <link rel=\"canonical\" href=\"{url}\" />\n\
    <meta property=\"og:type\" content=\"website\" />\n\
    <meta property=\"og:title\" content=\"{title}\" />\n\
    <meta property=\"og:description\" content=\"{description}\" />\n\
    <meta property=\"og:url\" content=\"{url}\" />\n\
    <meta name=\"twitter:card\" content=\"summary\" />\n",
        xml_escape(meta.theme_color)
    );
    if let Some(image) = meta.image_url {
        tags.push_str(&format!(
            "    <meta property=\"og:image\" content=\"{}\" />\n",
            xml_escape(image)
        ));
    }
    if let Some(favicon) = meta.favicon_url {
        tags.push_str(&format!(
            "    <link rel=\"icon\" href=\"{}\" />\n",
            xml_escape(favicon)
        ));
    }
    if let Some(feed) = meta.feed_url {
        tags.push_str(&format!(
            "    <link rel=\"alternate\" type=\"application/rss+xml\" title=\"{title}\" href=\"{}\" />\n",
            xml_escape(feed)
        ));
    }
    match html.find("</head>") {
        Some(head_end) => {
            html.insert_str(head_end, &tags);
            html
        }
        None => index.to_string(),
    }
}

fn status_page_html(index: &str, state: &AppState, page: &StatusPageRow) -> String {
    let url = public_page_url(
        &state.config.public_url,
        &page.slug,
        verified_domain(
            page.custom_domain.as_deref(),
            page.custom_domain_verified_at,
        ),
    );
    let description = page.description.clone().unwrap_or_else(|| {
        format!(
            "Live status, uptime history and incidents for {}.",
            page.title
        )
    });
    let feed_url = page
        .password_hash
        .is_none()
        .then(|| format!("/status/{}/rss.xml", page.slug));
    let image_url = page
        .logo_url
        .as_deref()
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"));
    inject_page_meta(
        index,
        &PageMeta {
            title: &page.title,
            description: &description,
            url: &url,
            theme_color: theme_color(&page.theme),
            favicon_url: page.favicon_url.as_deref(),
            image_url,
            feed_url: feed_url.as_deref(),
        },
    )
}

async fn read_spa_index(state: &AppState) -> Option<String> {
    let dir = state.config.web_dist_dir.as_deref()?;
    tokio::fs::read_to_string(format!("{dir}/index.html"))
        .await
        .ok()
}

fn spa_html(status: StatusCode, body: String) -> Response {
    (
        status,
        [
            (CONTENT_TYPE, "text/html; charset=utf-8"),
            (CACHE_CONTROL, "no-cache"),
        ],
        body,
    )
        .into_response()
}

/// `GET /status/{slug}`: the SPA shell with the page's metadata; 404 status for unknown pages.
pub async fn public_status_page_html(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    let Some(index) = read_spa_index(&state).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match load_published_page_by_slug(&state, &slug).await {
        Ok(page) => spa_html(StatusCode::OK, status_page_html(&index, &state, &page)),
        Err(ApiError::NotFound(_)) => spa_html(StatusCode::NOT_FOUND, index),
        Err(_) => spa_html(StatusCode::OK, index),
    }
}

/// `GET /`: the SPA shell, with status page metadata when the Host is a page's custom domain.
pub async fn spa_root_html(
    State(state): State<AppState>,
    headers: HeaderMap,
    extensions: Extensions,
) -> Response {
    let Some(index) = read_spa_index(&state).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let page = match extract_request_host(&state, &headers, &extensions, None) {
        Some(host) => load_published_page_by_host(&state, &host).await.ok(),
        None => None,
    };
    let body = match page {
        Some(page) => status_page_html(&index, &state, &page),
        None => index,
    };
    spa_html(StatusCode::OK, body)
}

/// HTML routes that need status page metadata; mounted only when the server serves the SPA.
pub fn spa_html_routes(state: AppState) -> Router {
    Router::new()
        .route("/", get(spa_root_html))
        .route("/status/{slug}", get(public_status_page_html))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_meta_replaces_generic_tags_and_escapes() {
        let index = r##"<html><head>
    <title>Uptime: generic</title>
    <meta
      name="description"
      content="Generic app description"
    />
    <meta name="theme-color" content="#0f1f10" />
    <meta property="og:title" content="Uptime" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  </head><body><div id="root"></div></body></html>"##;
        let html = inject_page_meta(
            index,
            &PageMeta {
                title: "Acme <status> \"live\"",
                description: "Tom & Jerry's services",
                url: "https://status.acme.test/",
                theme_color: "#ffffff",
                favicon_url: Some("https://cdn.acme.test/f.png?a=1&b=2"),
                image_url: None,
                feed_url: Some("/status/acme/rss.xml"),
            },
        );
        assert!(!html.contains("Generic app description"));
        assert!(!html.contains("Uptime: generic"));
        assert!(!html.contains("/favicon.svg"));
        assert!(!html.contains("content=\"Uptime\""));
        assert_eq!(html.matches("<title>").count(), 1);
        assert!(html.contains("<title>Acme &lt;status&gt; &quot;live&quot;</title>"));
        assert!(html.contains("content=\"Tom &amp; Jerry&#39;s services\""));
        assert!(html.contains("<meta name=\"theme-color\" content=\"#ffffff\" />"));
        assert!(html.contains("href=\"https://cdn.acme.test/f.png?a=1&amp;b=2\""));
        assert!(html.contains("<link rel=\"canonical\" href=\"https://status.acme.test/\" />"));
        assert!(html.contains("application/rss+xml"));
        assert!(html.contains("<div id=\"root\"></div>"));
        assert!(html.find("og:title").unwrap() < html.find("</head>").unwrap());
    }
}
