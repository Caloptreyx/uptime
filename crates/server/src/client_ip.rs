//! Client IP resolution behind reverse proxies.
//!
//! `X-Forwarded-For` and `X-Real-IP` are client-controlled unless a proxy we trust wrote them.
//! They are honoured only when the TCP peer is in `TRUSTED_PROXIES`; otherwise the peer address
//! is the client. With the default (no trusted proxies) nobody can choose their own address by
//! sending a header, which keeps the status page lockout and the auth rate limits meaningful.

use crate::state::AppState;
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::request::Parts;
use axum::http::{Extensions, HeaderMap};
use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

/// Ranges behind the `private` keyword: loopback, RFC 1918, link-local and IPv6 ULA. A server in
/// Docker is reached through these when a reverse proxy (Traefik, Caddy, nginx) sits in front.
const PRIVATE_RANGES: &[&str] = &[
    "127.0.0.0/8",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "::1/128",
    "fc00::/7",
    "fe80::/10",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Cidr {
    net: IpAddr,
    prefix: u8,
}

impl Cidr {
    fn parse(s: &str) -> Option<Self> {
        let (addr, prefix) = match s.split_once('/') {
            Some((a, p)) => (a, Some(p.parse::<u8>().ok()?)),
            None => (s, None),
        };
        let net = normalize(addr.parse::<IpAddr>().ok()?);
        let max = if net.is_ipv4() { 32 } else { 128 };
        let prefix = prefix.unwrap_or(max);
        (prefix <= max).then_some(Self { net, prefix })
    }

    fn contains(&self, ip: IpAddr) -> bool {
        match (self.net, normalize(ip)) {
            (IpAddr::V4(net), IpAddr::V4(ip)) => {
                let mask = u32::MAX
                    .checked_shl(32 - u32::from(self.prefix))
                    .unwrap_or(0);
                u32::from(net) & mask == u32::from(ip) & mask
            }
            (IpAddr::V6(net), IpAddr::V6(ip)) => {
                let mask = u128::MAX
                    .checked_shl(128 - u32::from(self.prefix))
                    .unwrap_or(0);
                u128::from(net) & mask == u128::from(ip) & mask
            }
            _ => false,
        }
    }
}

/// IPv4-mapped IPv6 (`::ffff:1.2.3.4`, what a dual-stack socket reports) compares as IPv4.
fn normalize(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        v4 => v4,
    }
}

/// One `X-Forwarded-For` hop: `1.2.3.4`, `1.2.3.4:5678`, `::1`, `[::1]` or `[::1]:80`.
fn parse_hop(raw: &str) -> Option<IpAddr> {
    let s = raw.trim().trim_matches('"');
    if let Ok(ip) = s.parse::<IpAddr>() {
        return Some(normalize(ip));
    }
    if let Ok(sa) = s.parse::<SocketAddr>() {
        return Some(normalize(sa.ip()));
    }
    s.strip_prefix('[')
        .and_then(|r| r.strip_suffix(']'))
        .and_then(|inner| inner.parse::<IpAddr>().ok())
        .map(normalize)
}

/// The proxies whose forwarding headers are believed (`TRUSTED_PROXIES`).
#[derive(Debug, Clone, Default)]
pub struct TrustedProxies {
    cidrs: Vec<Cidr>,
}

impl TrustedProxies {
    /// Parses a comma or space separated list of IPs and CIDRs; the keyword `private` adds
    /// loopback, RFC 1918, link-local and IPv6 ULA ranges. Returns the entries it could not parse.
    pub fn parse(spec: &str) -> (Self, Vec<String>) {
        let mut cidrs = Vec::new();
        let mut invalid = Vec::new();
        let entries = spec.split(|c: char| c == ',' || c.is_whitespace());
        for entry in entries.map(str::trim).filter(|e| !e.is_empty()) {
            if entry.eq_ignore_ascii_case("private") {
                cidrs.extend(PRIVATE_RANGES.iter().filter_map(|r| Cidr::parse(r)));
            } else if let Some(cidr) = Cidr::parse(entry) {
                cidrs.push(cidr);
            } else {
                invalid.push(entry.to_string());
            }
        }
        (Self { cidrs }, invalid)
    }

    pub fn is_empty(&self) -> bool {
        self.cidrs.is_empty()
    }

    /// Whether `ip` (a TCP peer or a forwarded hop) is one of the trusted proxies.
    pub fn is_trusted(&self, ip: IpAddr) -> bool {
        self.cidrs.iter().any(|c| c.contains(ip))
    }

    /// The client address of a request that arrived from `peer`.
    ///
    /// Forwarding headers count only when `peer` is trusted. `X-Forwarded-For` is walked from the
    /// right, skipping trusted hops, and the first untrusted address wins, so entries a client
    /// prepends are never reached. An unparseable hop stops the walk at the last good address.
    pub fn client_ip(&self, peer: IpAddr, headers: &HeaderMap) -> IpAddr {
        let peer = normalize(peer);
        if !self.is_trusted(peer) {
            return peer;
        }
        let hops: Vec<&str> = headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .filter(|h| !h.is_empty())
            .collect();
        if !hops.is_empty() {
            let mut client = peer;
            for hop in hops.iter().rev() {
                let Some(ip) = parse_hop(hop) else {
                    return client;
                };
                client = ip;
                if !self.is_trusted(ip) {
                    return ip;
                }
            }
            return client;
        }
        headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_hop)
            .unwrap_or(peer)
    }
}

/// The TCP peer of a request; `0.0.0.0` without connection info (a server not started with
/// `into_make_service_with_connect_info`), which is never trusted unless configured.
pub fn peer_ip(extensions: &Extensions) -> IpAddr {
    extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ci| ci.0.ip())
        .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
}

/// Extractor: the resolved client address (see [`TrustedProxies::client_ip`]) of the request's
/// [`peer_ip`].
#[derive(Debug, Clone, Copy)]
pub struct ClientIp(pub IpAddr);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let peer = peer_ip(&parts.extensions);
        Ok(Self(
            state.config.trusted_proxies.client_ip(peer, &parts.headers),
        ))
    }
}

/// Extractor: the TCP peer itself ([`peer_ip`]), for decisions that depend on whether the
/// request came through a trusted proxy.
#[derive(Debug, Clone, Copy)]
pub struct PeerIp(pub IpAddr);

impl<S: Send + Sync> FromRequestParts<S> for PeerIp {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Self(peer_ip(&parts.extensions)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.append(*k, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn untrusted_peer_ignores_forwarding_headers() {
        let none = TrustedProxies::default();
        let h = headers(&[("x-forwarded-for", "9.9.9.9"), ("x-real-ip", "8.8.8.8")]);
        assert_eq!(none.client_ip(ip("203.0.113.7"), &h), ip("203.0.113.7"));

        let (only_lan, _) = TrustedProxies::parse("10.0.0.0/8");
        assert_eq!(only_lan.client_ip(ip("203.0.113.7"), &h), ip("203.0.113.7"));
    }

    #[test]
    fn trusted_proxy_uses_rightmost_untrusted_hop() {
        let (tp, invalid) = TrustedProxies::parse("private");
        assert!(invalid.is_empty());
        // Client spoofs 1.1.1.1; Traefik appends the real address it saw.
        let h = headers(&[("x-forwarded-for", "1.1.1.1, 198.51.100.4")]);
        assert_eq!(tp.client_ip(ip("10.0.1.5"), &h), ip("198.51.100.4"));
        // Two trusted hops (CDN edge in a private range, then Traefik).
        let h = headers(&[("x-forwarded-for", "198.51.100.4, 172.18.0.3")]);
        assert_eq!(tp.client_ip(ip("10.0.1.5"), &h), ip("198.51.100.4"));
        // Repeated header lines are one list, in order.
        let mut h = headers(&[("x-forwarded-for", "1.1.1.1")]);
        h.append("x-forwarded-for", HeaderValue::from_static("198.51.100.9"));
        assert_eq!(tp.client_ip(ip("10.0.1.5"), &h), ip("198.51.100.9"));
    }

    #[test]
    fn rotating_spoofed_entries_yields_the_same_client() {
        let (tp, _) = TrustedProxies::parse("172.16.0.0/12");
        let a = headers(&[("x-forwarded-for", "1.2.3.4, 198.51.100.4")]);
        let b = headers(&[("x-forwarded-for", "5.6.7.8, 198.51.100.4")]);
        let peer = ip("172.20.0.2");
        assert_eq!(tp.client_ip(peer, &a), tp.client_ip(peer, &b));
    }

    #[test]
    fn all_trusted_hops_fall_back_to_leftmost_and_bad_hops_stop_the_walk() {
        let (tp, _) = TrustedProxies::parse("private");
        let h = headers(&[("x-forwarded-for", "192.168.1.20, 10.0.0.2")]);
        assert_eq!(tp.client_ip(ip("127.0.0.1"), &h), ip("192.168.1.20"));
        let h = headers(&[("x-forwarded-for", "garbage, 10.0.0.2")]);
        assert_eq!(tp.client_ip(ip("127.0.0.1"), &h), ip("10.0.0.2"));
        let h = headers(&[("x-forwarded-for", "unknown")]);
        assert_eq!(tp.client_ip(ip("127.0.0.1"), &h), ip("127.0.0.1"));
    }

    #[test]
    fn real_ip_and_hop_formats() {
        let (tp, _) = TrustedProxies::parse("127.0.0.1");
        let h = headers(&[("x-real-ip", "198.51.100.4")]);
        assert_eq!(tp.client_ip(ip("127.0.0.1"), &h), ip("198.51.100.4"));
        assert_eq!(
            tp.client_ip(ip("127.0.0.1"), &HeaderMap::new()),
            ip("127.0.0.1")
        );
        assert_eq!(parse_hop("198.51.100.4:5678"), Some(ip("198.51.100.4")));
        assert_eq!(parse_hop("[2001:db8::1]:443"), Some(ip("2001:db8::1")));
        assert_eq!(parse_hop("[2001:db8::1]"), Some(ip("2001:db8::1")));
        assert_eq!(parse_hop("\"198.51.100.4\""), Some(ip("198.51.100.4")));
        assert_eq!(parse_hop("unknown"), None);
    }

    #[test]
    fn ipv4_mapped_peers_match_ipv4_ranges() {
        let (tp, _) = TrustedProxies::parse("10.0.0.0/8");
        let h = headers(&[("x-forwarded-for", "198.51.100.4")]);
        assert_eq!(tp.client_ip(ip("::ffff:10.0.0.9"), &h), ip("198.51.100.4"));
    }

    #[test]
    fn parse_reports_invalid_entries_and_edge_prefixes() {
        let (tp, invalid) = TrustedProxies::parse("10.0.0.0/8, nope, 1.2.3.4/33  2001:db8::/32");
        assert_eq!(invalid, vec!["nope".to_string(), "1.2.3.4/33".to_string()]);
        assert!(tp.is_trusted(ip("2001:db8::5")));
        assert!(!tp.is_trusted(ip("2001:db9::5")));
        let (all, _) = TrustedProxies::parse("0.0.0.0/0");
        assert!(all.is_trusted(ip("203.0.113.1")));
        assert!(!all.is_trusted(ip("::2")));
        assert!(TrustedProxies::parse("").0.is_empty());
    }
}
