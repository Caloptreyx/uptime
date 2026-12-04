//! Egress policy for monitor targets.
//!
//! Monitors of organizations that may not reach private networks through a shared probe arrive
//! with `restrict_private_targets`. Their checks refuse loopback, private, link-local and other
//! internal destinations (`pulsegrid_shared::net::is_public_ip`) and connect only to addresses
//! that passed the check, so DNS rebinding and redirects cannot reach them either. Unrestricted
//! checks resolve and connect exactly as before.

use pulsegrid_shared::net::{is_internal_hostname, is_public_ip};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy;
use reqwest::{ClientBuilder, Url};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::lookup_host;

pub const BLOCKED: &str = "target resolves to a private address (blocked on shared probes)";

/// Same limit as `Policy::limited(10)`, which unrestricted checks use.
const MAX_REDIRECTS: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Egress {
    restrict: bool,
}

impl Egress {
    pub fn new(restrict_private_targets: bool) -> Self {
        Self {
            restrict: restrict_private_targets,
        }
    }

    pub fn is_restricted(self) -> bool {
        self.restrict
    }

    /// Checks an address that is used without a lookup (a DNS nameserver).
    pub fn check_ip(self, ip: IpAddr) -> Result<(), String> {
        if self.restrict {
            ip_allowed(ip)
        } else {
            Ok(())
        }
    }

    /// Checks a URL's host before sending. Needed for IP literals, which reqwest connects to
    /// without asking the resolver.
    pub fn check_url(self, url: &Url) -> Result<(), String> {
        if self.restrict {
            url_allowed(url)
        } else {
            Ok(())
        }
    }

    /// Resolves `host:port` within `timeout`. Restricted lookups return only public
    /// addresses and fail with [`BLOCKED`] when none are left; callers connect to the
    /// returned addresses, never to the name again.
    pub async fn resolve(
        self,
        host: &str,
        port: u16,
        timeout: Duration,
    ) -> Result<Vec<SocketAddr>, String> {
        match tokio::time::timeout(timeout, self.lookup(host, port)).await {
            Ok(res) => res,
            Err(_) => Err("DNS lookup timed out".into()),
        }
    }

    /// [`Egress::resolve`] for checks that use a single address.
    pub async fn resolve_one(
        self,
        host: &str,
        port: u16,
        timeout: Duration,
    ) -> Result<SocketAddr, String> {
        self.resolve(host, port, timeout)
            .await?
            .first()
            .copied()
            .ok_or_else(|| "DNS returned no addresses".to_string())
    }

    async fn lookup(self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        let host = strip_brackets(host);
        if self.restrict {
            host_allowed(host)?;
        }
        let addrs: Vec<SocketAddr> = lookup_host((host, port))
            .await
            .map_err(|e| format!("DNS resolution failed: {e}"))?
            .collect();
        if addrs.is_empty() {
            return Err("DNS returned no addresses".into());
        }
        self.filter(addrs)
    }

    fn filter(self, addrs: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, String> {
        if !self.restrict {
            return Ok(addrs);
        }
        let public: Vec<SocketAddr> = addrs.into_iter().filter(|a| is_public_ip(a.ip())).collect();
        if public.is_empty() {
            Err(BLOCKED.into())
        } else {
            Ok(public)
        }
    }

    /// Applies the policy to an HTTP client. Restricted clients resolve through a filtering
    /// resolver and re-check every redirect hop.
    pub fn http_client(self, builder: ClientBuilder, follow_redirects: bool) -> ClientBuilder {
        let builder = builder.redirect(redirect_policy(self.restrict, follow_redirects));
        if self.restrict {
            builder.dns_resolver(Arc::new(PublicOnlyResolver))
        } else {
            builder
        }
    }
}

/// reqwest resolver that keeps only public addresses.
struct PublicOnlyResolver;

impl Resolve for PublicOnlyResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addrs = Egress::new(true).lookup(name.as_str(), 0).await?;
            Ok::<Addrs, Box<dyn std::error::Error + Send + Sync>>(Box::new(addrs.into_iter()))
        })
    }
}

fn redirect_policy(restrict: bool, follow: bool) -> Policy {
    if !follow {
        return Policy::none();
    }
    if !restrict {
        return Policy::limited(MAX_REDIRECTS);
    }
    Policy::custom(
        |attempt| match redirect_decision(attempt.previous().len(), attempt.url()) {
            Ok(()) => attempt.follow(),
            Err(e) => attempt.error(e),
        },
    )
}

/// Whether a restricted client may follow a redirect to `next` after `hops` requests.
/// Host names are checked again by the resolver; IP literals only here.
fn redirect_decision(hops: usize, next: &Url) -> Result<(), String> {
    if hops > MAX_REDIRECTS {
        return Err("too many redirects".into());
    }
    url_allowed(next)
}

fn url_allowed(url: &Url) -> Result<(), String> {
    match url.host() {
        Some(url::Host::Domain(host)) => host_allowed(host),
        Some(url::Host::Ipv4(ip)) => ip_allowed(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => ip_allowed(IpAddr::V6(ip)),
        None => Err("URL has no host".into()),
    }
}

/// Rejects IP literals outside the public address space and internal host names before any
/// lookup. Names that resolve to internal addresses are caught after resolution.
fn host_allowed(host: &str) -> Result<(), String> {
    let host = strip_brackets(host);
    match host.parse::<IpAddr>() {
        Ok(ip) => ip_allowed(ip),
        Err(_) if is_internal_hostname(host) => Err(BLOCKED.into()),
        Err(_) => Ok(()),
    }
}

fn ip_allowed(ip: IpAddr) -> Result<(), String> {
    if is_public_ip(ip) {
        Ok(())
    } else {
        Err(BLOCKED.into())
    }
}

fn strip_brackets(host: &str) -> &str {
    host.trim_start_matches('[').trim_end_matches(']')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn restricted_urls_reject_internal_literals_and_names() {
        let restricted = Egress::new(true);
        let open = Egress::new(false);
        for u in [
            "http://127.0.0.1/",
            "http://2130706433/",
            "http://0x7f.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5:6379/",
            "http://[::1]:4101/",
            "http://[::ffff:192.168.1.1]/",
            "http://localhost:4100/",
            "http://timescaledb:5432/",
            "http://metadata.google.internal/",
        ] {
            assert_eq!(
                restricted.check_url(&url(u)),
                Err(BLOCKED.to_string()),
                "{u}"
            );
            assert!(open.check_url(&url(u)).is_ok(), "{u} unrestricted");
        }
        assert!(
            restricted
                .check_url(&url("https://example.com/health"))
                .is_ok()
        );
        assert!(restricted.check_url(&url("https://1.1.1.1/")).is_ok());
    }

    #[test]
    fn restricted_redirects_are_rechecked() {
        assert!(redirect_decision(1, &url("https://example.org/next")).is_ok());
        assert_eq!(
            redirect_decision(1, &url("http://169.254.169.254/latest/api/token")),
            Err(BLOCKED.to_string())
        );
        assert_eq!(
            redirect_decision(2, &url("http://[fd00::1]/")),
            Err(BLOCKED.to_string())
        );
        assert!(redirect_decision(MAX_REDIRECTS + 1, &url("https://example.org/")).is_err());
    }

    #[test]
    fn resolved_addresses_are_filtered_only_when_restricted() {
        let mixed: Vec<SocketAddr> = vec![
            "10.0.0.1:80".parse().unwrap(),
            "93.184.216.34:80".parse().unwrap(),
        ];
        assert_eq!(
            Egress::new(true).filter(mixed.clone()),
            Ok(vec!["93.184.216.34:80".parse().unwrap()])
        );
        assert_eq!(Egress::new(false).filter(mixed.clone()), Ok(mixed));

        let internal: Vec<SocketAddr> = vec![
            "127.0.0.1:6379".parse().unwrap(),
            "[fe80::1]:6379".parse().unwrap(),
        ];
        assert_eq!(Egress::new(true).filter(internal), Err(BLOCKED.to_string()));
    }

    #[tokio::test]
    async fn restricted_lookup_refuses_literals_and_internal_names_without_dns() {
        let restricted = Egress::new(true);
        let t = Duration::from_secs(1);
        for host in ["127.0.0.1", "[::1]", "192.168.0.10", "localhost", "redis"] {
            assert_eq!(
                restricted.resolve(host, 6379, t).await,
                Err(BLOCKED.to_string()),
                "{host}"
            );
        }
        assert_eq!(
            restricted.resolve_one("1.1.1.1", 53, t).await,
            Ok("1.1.1.1:53".parse().unwrap())
        );
        assert_eq!(
            Egress::new(false).resolve_one("127.0.0.1", 6379, t).await,
            Ok("127.0.0.1:6379".parse().unwrap())
        );
        assert!(restricted.check_ip("10.1.1.1".parse().unwrap()).is_err());
        assert!(
            Egress::new(false)
                .check_ip("10.1.1.1".parse().unwrap())
                .is_ok()
        );
    }
}
