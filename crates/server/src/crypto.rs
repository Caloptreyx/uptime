//! Token generation, hashing and comparison shared by API tokens, worker tokens, heartbeat
//! tokens, AlertManager integrations and status page cookies.

use rand::Rng;
use sha2::{Digest, Sha256};

/// A random bearer secret: `{prefix}_` followed by 48 hex characters (192 bits).
pub fn generate_token(prefix: &str) -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill(&mut bytes);
    format!("{prefix}_{}", hex::encode(bytes))
}

/// Lowercase hex SHA-256; how bearer tokens are stored and looked up.
pub fn sha256_hex(input: &str) -> String {
    hex::encode(Sha256::digest(input.as_bytes()))
}

/// Compares two byte strings without leaking the position of the first difference.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_prefixed_unique_and_hashed_stably() {
        let a = generate_token("pgk");
        let b = generate_token("pgk");
        assert!(a.starts_with("pgk_") && a.len() == 4 + 48);
        assert_ne!(a, b);
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn constant_time_eq_matches_only_identical_input() {
        assert!(constant_time_eq(b"secret", b"secret"));
        assert!(!constant_time_eq(b"secret", b"secreT"));
        assert!(!constant_time_eq(b"secret", b"secret2"));
        assert!(constant_time_eq(b"", b""));
    }
}
