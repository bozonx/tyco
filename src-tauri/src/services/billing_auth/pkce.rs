//! PKCE (RFC 7636) and cryptographic token helpers for OAuth 2.0 public clients.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};

use crate::errors::AppError;

/// PKCE verifier and S256 challenge pair.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
}

/// Generates a 256-bit cryptographically random URL-safe base64 string (43 chars).
pub fn generate_random_token(byte_len: usize) -> Result<String, AppError> {
    let mut bytes = vec![0u8; byte_len];
    getrandom::fill(&mut bytes).map_err(|error| {
        AppError::ServiceUnavailable(format!("Could not generate random token: {error}"))
    })?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Generates a PKCE verifier (32 random bytes, 43 base64url chars) and its S256 challenge.
pub fn generate_pkce() -> Result<PkcePair, AppError> {
    let verifier = generate_random_token(32)?;
    let challenge = s256_challenge(&verifier);
    Ok(PkcePair {
        verifier,
        challenge,
    })
}

/// Computes `BASE64URL(SHA256(ASCII(verifier)))` per RFC 7636 §4.2.
pub fn s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// Constant-time string comparison for OAuth `state` validation.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let a = a.as_bytes();
    let b = b.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s256_challenge_matches_rfc7636_test_vector() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(s256_challenge(verifier), expected);
    }

    #[test]
    fn generate_pkce_produces_valid_lengths_and_matching_challenge() {
        let pair = generate_pkce().unwrap();
        assert!((43..=128).contains(&pair.verifier.len()));
        assert_eq!(pair.challenge, s256_challenge(&pair.verifier));
    }

    #[test]
    fn generate_random_token_is_unique() {
        let first = generate_random_token(32).unwrap();
        let second = generate_random_token(32).unwrap();
        assert_eq!(first.len(), 43);
        assert_ne!(first, second);
    }

    #[test]
    fn constant_time_eq_compares_bytes_accurately() {
        assert!(constant_time_eq("abc123", "abc123"));
        assert!(!constant_time_eq("abc123", "abc124"));
        assert!(!constant_time_eq("abc", "abcd"));
    }
}
