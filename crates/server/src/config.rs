use rand::Rng;
use crate::client_ip::TrustedProxies;
use std::env;

#[derive(Debug, Clone)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub from: String,
    pub username: Option<String>,
    pub password: Option<String>,
}

/// Which organizations may point monitors on shared probes and notification channels at
/// loopback, private or link-local addresses (`PRIVATE_TARGETS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrivateTargets {
    /// Organizations with a server admin among their members (the operator's own); default.
    AdminOrgs,
    /// Every organization (single-tenant installs that trust all users).
    All,
    /// No organization.
    None,
}

impl PrivateTargets {
    fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "admin-orgs" | "admin_orgs" | "admins" => Some(Self::AdminOrgs),
            "all" | "allow" | "true" => Some(Self::All),
            "none" | "deny" | "false" => Some(Self::None),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub database_url: String,
    pub auth_service_url: String,
    pub server_bind: String,
    pub public_url: String,
    pub web_dist_dir: Option<String>,
    pub cors_origins: Vec<String>,
    pub bootstrap_worker_name: Option<String>,
    pub bootstrap_worker_region: Option<String>,
    pub bootstrap_worker_token: Option<String>,
    pub metrics_token: Option<String>,
    pub status_page_access_secret: String,
    pub smtp: Option<SmtpConfig>,
    /// Proxies whose `X-Forwarded-For` / `X-Real-IP` are believed (`TRUSTED_PROXIES`).
    pub trusted_proxies: TrustedProxies,
    /// Who may reach private network targets through shared probes and notifications.
    pub private_targets: PrivateTargets,
}

fn normalize_origin(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    reqwest::Url::parse(&with_scheme)
        .ok()
        .map(|u| u.origin().ascii_serialization())
        .filter(|o| o != "null")
}

impl AppConfig {
    pub fn from_env() -> Self {
        let database_url = env::var("DATABASE_URL")
            .unwrap_or_else(|_| "postgres://pulsegrid:pulsegrid_dev@127.0.0.1:5439/pulsegrid".into());
        let raw_auth_url =
            env::var("AUTH_SERVICE_URL").unwrap_or_else(|_| "http://127.0.0.1:4101".into());
        let auth_service_url = {
            let t = raw_auth_url.trim().trim_end_matches('/');
            if t.starts_with("http://") || t.starts_with("https://") {
                t.to_string()
            } else {
                format!("http://{t}")
            }
        };
        let server_bind = env::var("SERVER_BIND")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let port = env::var("PORT")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "4100".into());
                format!("0.0.0.0:{port}")
            });

        let raw_public_urls = env::var("PUBLIC_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                env::var("SERVICE_URL_SERVER")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .or_else(|| {
                env::var("SERVICE_FQDN_SERVER")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .or_else(|| {
                env::var("BETTER_AUTH_URL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .or_else(|| {
                env::var("RENDER_EXTERNAL_URL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .or_else(|| {
                env::var("RAILWAY_PUBLIC_DOMAIN")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .map(|d| format!("https://{}", d.trim().trim_end_matches('/')))
            })
            .unwrap_or_else(|| "http://localhost:4100".into());

        let parsed_public_urls: Vec<String> = raw_public_urls
            .split(',')
            .map(|s| s.trim().trim_end_matches('/'))
            .filter(|s| !s.is_empty())
            .map(|t| {
                if t.starts_with("http://") || t.starts_with("https://") {
                    t.to_string()
                } else {
                    format!("https://{t}")
                }
            })
            .collect();

        let public_url = parsed_public_urls
            .first()
            .cloned()
            .unwrap_or_else(|| "http://localhost:4100".into());

        let web_dist_dir = env::var("WEB_DIST_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty());

        let mut cors_origins: Vec<String> = env::var("CORS_ORIGINS")
            .unwrap_or_else(|_| "http://localhost:5173,http://localhost:4100".into())
            .split(',')
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .collect();

        for u in &parsed_public_urls {
            if let Some(origin) = normalize_origin(u)
                && !cors_origins.iter().any(|o| o.eq_ignore_ascii_case(&origin))
            {
                cors_origins.push(origin);
            }
        }

        let bootstrap_worker_token = env::var("BOOTSTRAP_WORKER_TOKEN")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let bootstrap_worker_name = env::var("BOOTSTRAP_WORKER_NAME")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| bootstrap_worker_token.as_ref().map(|_| "local-probe".into()));
        let bootstrap_worker_region = env::var("BOOTSTRAP_WORKER_REGION")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| bootstrap_worker_token.as_ref().map(|_| "local".into()));

        // No trusted proxies by default: the TCP peer is the client, so a forged header cannot
        // move a request to another address.
        let (trusted_proxies, invalid_proxies) =
            TrustedProxies::parse(&env::var("TRUSTED_PROXIES").unwrap_or_default());
        if !invalid_proxies.is_empty() {
            tracing::warn!(entries = ?invalid_proxies, "ignoring invalid TRUSTED_PROXIES entries");
        }
        if trusted_proxies.is_empty() {
            tracing::info!(
                "TRUSTED_PROXIES is empty: client IPs come from the TCP peer; set it (e.g. `private`) \
                 when running behind a reverse proxy such as Traefik"
            );
        }

        let raw_private_targets = env::var("PRIVATE_TARGETS").unwrap_or_default();
        let private_targets = PrivateTargets::parse(&raw_private_targets).unwrap_or_else(|| {
            tracing::warn!(
                value = %raw_private_targets,
                "unknown PRIVATE_TARGETS value (expected admin-orgs, all or none); using admin-orgs"
            );
            PrivateTargets::AdminOrgs
        });

        let metrics_token = env::var("METRICS_TOKEN")
            .ok()
            .filter(|s| !s.trim().is_empty());

        let status_page_access_secret = env::var("STATUS_PAGE_ACCESS_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                env::var("BETTER_AUTH_SECRET")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or_else(|| {
                // A secret derived from public values would let anyone forge unlock cookies for
                // password-protected status pages.
                tracing::warn!(
                    "neither STATUS_PAGE_ACCESS_SECRET nor BETTER_AUTH_SECRET is set; using a random \
                     per-process secret, so unlocked status pages ask for their password again after a restart"
                );
                let mut bytes = [0u8; 32];
                rand::rng().fill(&mut bytes);
                hex::encode(bytes)
            });

        let smtp = match (
            env::var("SMTP_HOST").ok().filter(|s| !s.trim().is_empty()),
            env::var("SMTP_FROM").ok().filter(|s| !s.trim().is_empty()),
        ) {
            (Some(host), Some(from)) => {
                let port = env::var("SMTP_PORT")
                    .ok()
                    .and_then(|v| v.parse::<u16>().ok())
                    .unwrap_or(587);
                let username = env::var("SMTP_USERNAME")
                    .ok()
                    .filter(|s| !s.trim().is_empty());
                let password = env::var("SMTP_PASSWORD")
                    .ok()
                    .filter(|s| !s.trim().is_empty());
                Some(SmtpConfig {
                    host,
                    port,
                    from,
                    username,
                    password,
                })
            }
            _ => None,
        };

        Self {
            database_url,
            auth_service_url: auth_service_url.trim_end_matches('/').to_string(),
            server_bind,
            public_url,
            web_dist_dir,
            cors_origins,
            bootstrap_worker_name,
            bootstrap_worker_region,
            bootstrap_worker_token,
            metrics_token,
            status_page_access_secret,
            smtp,
            trusted_proxies,
            private_targets,
        }
    }
}
