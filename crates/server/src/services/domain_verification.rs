//! DNS TXT ownership checks for status page custom domains.
//!
//! A custom domain serves its status page only after the owner proves control of the name by
//! publishing `uptime-verify=<token>` in a TXT record at `_uptime-verify.<domain>`. Without the
//! check anyone could put their page on a hostname they do not own.

use hickory_resolver::TokioResolver;
use rand::Rng;
use std::time::Duration;

/// Label in front of the custom domain that holds the TXT record. A macro so the status page
/// column lists can build the same record name in SQL (`concat!` needs a literal).
macro_rules! record_label {
    () => {
        "_uptime-verify"
    };
}
/// Prefix of the TXT value; the page's token follows it. A macro for the same reason.
macro_rules! value_prefix {
    () => {
        "uptime-verify="
    };
}
pub(crate) use record_label;
pub(crate) use value_prefix;

const RECORD_LABEL: &str = record_label!();
const VALUE_PREFIX: &str = value_prefix!();

/// Per-query timeout and tries, and the budget for the whole lookup: the owner waits on the
/// request that runs it.
const QUERY_TIMEOUT: Duration = Duration::from_secs(3);
const QUERY_ATTEMPTS: usize = 2;
const LOOKUP_BUDGET: Duration = Duration::from_secs(8);

/// Found TXT values listed in an error message, so a zone full of records stays readable.
const MAX_LISTED_VALUES: usize = 5;

/// A new random verification token (128 bits, lowercase hex).
pub fn new_token() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill(&mut bytes);
    hex::encode(bytes)
}

/// Name of the TXT record that proves ownership of `domain`.
pub fn record_name(domain: &str) -> String {
    format!(
        "{RECORD_LABEL}.{}",
        domain.trim().trim_end_matches('.').to_ascii_lowercase()
    )
}

/// Value the TXT record must hold for `token`.
pub fn record_value(token: &str) -> String {
    format!("{VALUE_PREFIX}{token}")
}

/// Result of looking up the verification record.
#[derive(Debug)]
pub enum TxtLookup {
    /// One string per TXT record, its character-strings joined.
    Records(Vec<String>),
    /// The name does not exist or holds no TXT records.
    NotFound,
    /// The lookup itself failed (timeout, SERVFAIL, no resolver).
    Failed(String),
}

/// Looks up the TXT records at `name` through the system resolver (`/etc/resolv.conf`).
pub async fn lookup_txt(name: &str) -> TxtLookup {
    // A fresh resolver per check: no answer cached by an earlier attempt, made before the owner
    // published the record, can hide the new one.
    let mut builder = match TokioResolver::builder_tokio() {
        Ok(builder) => builder,
        Err(e) => return TxtLookup::Failed(format!("DNS resolver unavailable: {e}")),
    };
    let opts = builder.options_mut();
    opts.timeout = QUERY_TIMEOUT;
    opts.attempts = QUERY_ATTEMPTS;
    let resolver = builder.build();
    // Absolute name, so resolv.conf search domains are never appended.
    let fqdn = format!("{name}.");
    match tokio::time::timeout(LOOKUP_BUDGET, resolver.txt_lookup(fqdn.as_str())).await {
        Err(_) => TxtLookup::Failed("DNS lookup timed out".into()),
        Ok(Err(e)) if e.is_nx_domain() || e.is_no_records_found() => TxtLookup::NotFound,
        Ok(Err(e)) => TxtLookup::Failed(format!("DNS lookup failed: {e}")),
        Ok(Ok(lookup)) => TxtLookup::Records(
            lookup
                .iter()
                .map(|txt| record_text(txt.txt_data()))
                .collect(),
        ),
    }
}

/// Text of one TXT record. Long values are split into several character-strings on the wire;
/// they form one value joined without separators.
fn record_text<B: AsRef<[u8]>>(chunks: &[B]) -> String {
    let bytes: Vec<u8> = chunks
        .iter()
        .flat_map(|c| c.as_ref().iter().copied())
        .collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Whether a found TXT value is the expected one. Quotes and whitespace are ignored (DNS panels
/// often store pasted quotes literally, or split a value into quoted pieces); the token is hex,
/// so case does not matter either.
fn record_matches(found: &str, expected: &str) -> bool {
    fn strip(s: &str) -> String {
        s.chars()
            .filter(|c| *c != '"' && !c.is_whitespace())
            .collect()
    }
    strip(found).eq_ignore_ascii_case(&strip(expected))
}

/// `None` when `lookup` holds `expected`, else a message for the owner naming what was found.
pub fn mismatch_message(name: &str, expected: &str, lookup: &TxtLookup) -> Option<String> {
    match lookup {
        TxtLookup::Records(found) if found.iter().any(|f| record_matches(f, expected)) => None,
        TxtLookup::Records(found) if !found.is_empty() => {
            let listed: Vec<String> = found
                .iter()
                .take(MAX_LISTED_VALUES)
                .map(|f| format!("\"{f}\""))
                .collect();
            let more = found.len().saturating_sub(MAX_LISTED_VALUES);
            let more = if more > 0 {
                format!(" and {more} more")
            } else {
                String::new()
            };
            Some(format!(
                "The TXT record at {name} holds {}{more}, not \"{expected}\". Update it and try again.",
                listed.join(", ")
            ))
        }
        TxtLookup::Records(_) | TxtLookup::NotFound => Some(format!(
            "No TXT record found at {name}. Add one with the value \"{expected}\" and try again; new records can take a few minutes to appear."
        )),
        TxtLookup::Failed(e) => Some(format!(
            "Could not look up {name}: {e}. Try again in a minute."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_name_and_value() {
        assert_eq!(
            record_name("Status.Example.COM."),
            "_uptime-verify.status.example.com"
        );
        assert_eq!(record_value("ab12"), "uptime-verify=ab12");
        let token = new_token();
        assert_eq!(token.len(), 32);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(token, new_token());
    }

    #[test]
    fn split_txt_strings_join_into_one_value() {
        let chunks: [&[u8]; 2] = [b"uptime-verify=ab", b"cd"];
        assert_eq!(record_text(&chunks), "uptime-verify=abcd");
    }

    #[test]
    fn txt_values_match_despite_quotes_spaces_and_case() {
        let expected = "uptime-verify=abcd";
        assert!(record_matches("uptime-verify=abcd", expected));
        assert!(record_matches("\"uptime-verify=abcd\"", expected));
        assert!(record_matches("\"uptime-verify=ab\" \"cd\"", expected));
        assert!(record_matches(" UPTIME-VERIFY=ABCD ", expected));
        assert!(!record_matches("uptime-verify=abce", expected));
        assert!(!record_matches("uptime-verify=abcd-extra", expected));
        assert!(!record_matches("v=spf1 -all", expected));
    }

    #[test]
    fn mismatch_messages_name_what_was_found() {
        let name = "_uptime-verify.status.example.com";
        let expected = "uptime-verify=abcd";
        let ok = TxtLookup::Records(vec!["v=spf1 -all".into(), "\"uptime-verify=abcd\"".into()]);
        assert_eq!(mismatch_message(name, expected, &ok), None);

        let wrong = TxtLookup::Records(vec!["uptime-verify=old".into()]);
        let msg = mismatch_message(name, expected, &wrong).unwrap();
        assert!(msg.contains("\"uptime-verify=old\""), "{msg}");
        assert!(msg.contains(expected), "{msg}");

        let many = TxtLookup::Records((0..7).map(|i| format!("v{i}")).collect());
        let msg = mismatch_message(name, expected, &many).unwrap();
        assert!(
            msg.contains("and 2 more") && !msg.contains("\"v5\""),
            "{msg}"
        );

        for empty in [TxtLookup::NotFound, TxtLookup::Records(Vec::new())] {
            let msg = mismatch_message(name, expected, &empty).unwrap();
            assert!(msg.starts_with("No TXT record found at"), "{msg}");
        }

        let failed = TxtLookup::Failed("DNS lookup timed out".into());
        let msg = mismatch_message(name, expected, &failed).unwrap();
        assert!(msg.contains("timed out"), "{msg}");
    }
}
