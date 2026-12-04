//! Outbound HTTP for user-supplied destinations (notification channels, subscriber webhooks)
//! with a guard against server-side request forgery into private networks.
//!
//! The guarded client resolves every host itself and drops loopback, private, link-local and
//! other internal addresses (`pulsegrid_shared::net::is_public_ip`), so DNS names, DNS
//! rebinding and redirects cannot reach them. IP-literal URLs never hit the resolver, so
//! callers also run [`check_target_url`] before sending.

use crate::config::PrivateTargets;
use crate::state::AppState;
use pulsegrid_shared::net::{is_internal_hostname, is_public_ip};
use reqwest::Client;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 5;

/// HTTP clients for user-supplied destinations.
#[derive(Clone)]
pub struct Outbound {
    open: Client,
    guarded: Client,
}

impl Outbound {
    pub fn new() -> anyhow::Result<Self> {
        let open = Client::builder()
            .timeout(TIMEOUT)
            .redirect(Policy::limited(MAX_REDIRECTS))
            .build()?;
        let guarded = Client::builder()
            .timeout(TIMEOUT)
            .dns_resolver(Arc::new(PublicOnlyResolver))
            .redirect(Policy::custom(|attempt| {
                if attempt.previous().len() >= MAX_REDIRECTS {
                    return attempt.error("too many redirects");
                }
                match check_target_url(attempt.url().as_str(), true) {
                    Ok(()) => attempt.follow(),
                    Err(e) => attempt.error(e),
                }
            }))
            .build()?;
        Ok(Self { open, guarded })
    }

    /// The client to use: `restrict` picks the one that refuses internal addresses.
    pub fn client(&self, restrict: bool) -> &Client {
        if restrict { &self.guarded } else { &self.open }
    }
}

/// Resolves with the system resolver and keeps only public addresses.
struct PublicOnlyResolver;

impl Resolve for PublicOnlyResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addrs = resolve_public(name.as_str(), 0).await?;
            Ok::<Addrs, Box<dyn std::error::Error + Send + Sync>>(Box::new(addrs.into_iter()))
        })
    }
}

/// Resolves `host:port` and returns only public addresses; an error when none are left.
pub async fn resolve_public(host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<IpAddr>() {
        return if is_public_ip(ip) {
            Ok(vec![SocketAddr::new(ip, port)])
        } else {
            Err(format!("{host} is a private or internal address"))
        };
    }
    if is_internal_hostname(host) {
        return Err(format!("{host} is an internal host name"));
    }
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("could not resolve {host}: {e}"))?
        .filter(|a| is_public_ip(a.ip()))
        .collect();
    if addrs.is_empty() {
        return Err(format!(
            "{host} resolves only to private or internal addresses"
        ));
    }
    Ok(addrs)
}

/// Checks a destination URL before sending: http(s) only and, when `restrict` is set, no
/// IP literal outside the public address space and no internal host name.
pub fn check_target_url(url: &str, restrict: bool) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "invalid URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("URL must start with http:// or https://".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL has no host".to_string())?;
    if !restrict {
        return Ok(());
    }
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err(format!("{host} is a private or internal address"));
        }
    } else if is_internal_hostname(host) {
        return Err(format!("{host} is an internal host name"));
    }
    Ok(())
}

/// Whether `org_id` may send to private network destinations under `PRIVATE_TARGETS`.
/// `admin-orgs` allows organizations that have a server admin among their members.
pub async fn org_may_reach_private(state: &AppState, org_id: &str) -> bool {
    match state.config.private_targets {
        PrivateTargets::All => true,
        PrivateTargets::None => false,
        PrivateTargets::AdminOrgs => sqlx::query_scalar(
            r#"
            SELECT EXISTS(
                SELECT 1 FROM "member" m
                JOIN "user" u ON u.id = m."userId"
                WHERE m."organizationId" = $1
                  AND 'admin' = ANY(string_to_array(replace(lower(COALESCE(u.role, '')), ' ', ''), ','))
            )
            "#,
        )
        .bind(org_id)
        .fetch_one(&state.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::error!(error = %e, "private target policy lookup failed; denying");
            false
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricted_urls_reject_internal_literals_and_names() {
        for url in [
            "http://127.0.0.1/",
            "http://10.0.0.5:2375/containers",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]:4101/internal/session",
            "http://[::ffff:192.168.1.1]/",
            "http://localhost:4100/",
            "http://auth:4101/",
            "http://printer.local/",
        ] {
            assert!(check_target_url(url, true).is_err(), "{url}");
            assert!(check_target_url(url, false).is_ok(), "{url} unrestricted");
        }
    }

    #[test]
    fn public_and_malformed_urls() {
        assert!(check_target_url("https://hooks.slack.com/services/x", true).is_ok());
        assert!(check_target_url("https://1.1.1.1/", true).is_ok());
        assert!(check_target_url("ftp://example.com/", false).is_err());
        assert!(check_target_url("not a url", false).is_err());
    }

    #[tokio::test]
    async fn resolve_public_refuses_internal_literals() {
        assert!(resolve_public("127.0.0.1", 25).await.is_err());
        assert!(resolve_public("[fd00::1]", 25).await.is_err());
        assert!(resolve_public("localhost", 25).await.is_err());
        assert_eq!(
            resolve_public("1.1.1.1", 25).await.unwrap(),
            vec!["1.1.1.1:25".parse().unwrap()]
        );
    }
}
