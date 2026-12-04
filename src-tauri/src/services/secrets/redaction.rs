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

/// The forms a service may echo a secret in besides the value itself: URL
/// encoded (either hex case), JSON escaped, and Base64 (standard and URL
/// safe, padded or not). Base64 is found only where the secret starts an
/// encoded run, e.g. a whole echoed header value; a secret in the middle of
/// other encoded data is not. Hiding is a best effort, never a boundary.
fn encodings(secret: &str) -> Vec<String> {
    use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
    use base64::Engine;
    let mut forms = Vec::new();
    let encoded: String = url::form_urlencoded::byte_serialize(secret.as_bytes()).collect();
    forms.push(encoded.to_ascii_lowercase());
    forms.push(encoded);
    if let Ok(quoted) = serde_json::to_string(secret) {
        forms.push(quoted[1..quoted.len() - 1].to_string());
    }
    // padded first, as the longer form; unpadded where the text goes on
    for engine in [&STANDARD, &URL_SAFE] {
        forms.push(engine.encode(secret));
    }
    for engine in [&STANDARD_NO_PAD, &URL_SAFE_NO_PAD] {
        forms.push(engine.encode(secret));
    }
    forms.retain(|form| form != secret && form.len() >= MIN_REDACTED_LEN);
    forms.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    forms.dedup();
    forms
}

/// Hides every occurrence of the secrets, also as a URL, a JSON string or
/// Base64 would encode them, see `encodings`.
pub fn redact(text: &str, secrets: &[&str]) -> String {
    let mut text = text.to_string();
    for secret in searched(secrets) {
        text = text.replace(secret, REDACTED);
        for form in encodings(secret) {
            text = text.replace(&form, REDACTED);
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

    #[test]
    fn hides_a_secret_as_base64_and_lowercase_url_encoding() {
        let secret = "user:pa ss/word?";
        let base64 = "dXNlcjpwYSBzcy93b3JkPw==";
        let url_safe = "dXNlcjpwYSBzcy93b3JkPw";
        let text = format!("Basic {base64} | {url_safe}x | user%3apa+ss%2fword%3f");
        assert_eq!(
            redact(&text, &[secret]),
            "Basic [REDACTED] | [REDACTED]x | [REDACTED]"
        );
    }
}
