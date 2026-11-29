//! Hiding the values of secrets in text that leaves the proxy: a service may
//! echo what it was sent.

/// A secret shorter than this is not searched for: replacing it would
/// garble the text rather than hide anything.
pub const MIN_REDACTED_LEN: usize = 4;
pub const REDACTED: &str = "[REDACTED]";

/// The secrets a text is searched for, longest first, so that a secret
/// holding another is hidden whole.
pub fn searched<'a>(secrets: &[&'a str]) -> Vec<&'a str> {
    let mut items: Vec<&str> = secrets
        .iter()
        .copied()
        .filter(|secret| secret.len() >= MIN_REDACTED_LEN)
        .collect();
    items.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
    items.dedup();
    items
}

/// Hides every exact occurrence of the secrets, also as a URL or a JSON string
/// would encode them.
pub fn redact(text: &str, secrets: &[&str]) -> String {
    let mut text = text.to_string();
    for secret in searched(secrets) {
        text = text.replace(secret, REDACTED);
        let encoded: String = url::form_urlencoded::byte_serialize(secret.as_bytes()).collect();
        if encoded != secret {
            text = text.replace(&encoded, REDACTED);
        }
        if let Ok(quoted) = serde_json::to_string(secret) {
            let escaped = &quoted[1..quoted.len() - 1];
            if escaped != secret {
                text = text.replace(escaped, REDACTED);
            }
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_a_secret_as_it_is_url_encoded_and_json_escaped() {
        let secret = "a\"b c/d";
        let text = format!(
            "{secret} | a%22b+c%2Fd | {}",
            serde_json::to_string(secret).unwrap()
        );
        assert_eq!(
            redact(&text, &[secret, "abc"]),
            "[REDACTED] | [REDACTED] | \"[REDACTED]\""
        );
    }
}
