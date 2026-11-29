//! Turning a request from the webview into one that may leave the machine.
//!
//! Pure: no I/O, so every rule about where a secret may go is unit-tested.

use crate::errors::AppError;
use url::form_urlencoded::byte_serialize;
use url::Url;

use crate::services::secrets::{
    is_id_char, origin_of, Secrets, SECRET_REF_PREFIX, VARIABLE_SECRET_PREFIX,
};

use super::http::SecretMarker;

/// The shortest marker of a secret: one shorter could be guessed, or stand
/// for a part of the text.
const MIN_SECRET_MARKER_LEN: usize = 24;

/// `tyco-secret:` as `encodeURIComponent` writes it into a query string.
const ENCODED_REF_PREFIX: &str = "tyco-secret%3A";

/// Hop-by-hop and length headers are the HTTP client's business, not the
/// caller's: a stale `content-length` would corrupt the request.
const DROPPED_HEADERS: &[&str] = &[
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "upgrade",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedRequest {
    pub url: Url,
    pub headers: Vec<(String, String)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protocol {
    Http,
    WebSocket,
}

/// The URL as messages may show it: its path and query may hold credentials
/// (webhook URLs often carry a token in the path) or the text being sent, so
/// only the origin stays.
pub(crate) fn redacted_url(url: &Url) -> String {
    let Some(origin) = origin_of(url) else {
        return format!("{}:<redacted>", url.scheme());
    };
    let is_bare = url.path() == "/" && url.query().is_none() && url.fragment().is_none();
    if is_bare {
        origin
    } else {
        format!("{origin}/<redacted>")
    }
}

/// The URL with its origin, when its scheme fits the protocol.
fn parse_url(protocol: Protocol, value: &str) -> Result<(Url, String), AppError> {
    // the value itself may hold credentials, see `redacted_url`
    let url = Url::parse(value)
        .map_err(|error| AppError::InvalidInput(format!("Invalid URL: {error}")))?;
    let allowed_schemes: &[&str] = match protocol {
        Protocol::Http => &["http", "https"],
        Protocol::WebSocket => &["ws", "wss"],
    };
    if !allowed_schemes.contains(&url.scheme()) {
        return Err(AppError::invalid_input(format!(
            "Unsupported URL scheme \"{}\"",
            url.scheme()
        )));
    }
    let origin = origin_of(&url).ok_or_else(|| {
        AppError::InvalidInput(format!("URL \"{}\" has no host", redacted_url(&url)))
    })?;
    Ok((url, origin))
}

pub fn request_origin(protocol: Protocol, value: &str) -> Result<String, AppError> {
    parse_url(protocol, value).map(|(_, origin)| origin)
}

/// Validates the URL and fills secret references in the headers and the
/// query string. References anywhere else are left as they are: the body is
/// the caller's data and never gets a key written into it.
pub fn prepare(
    protocol: Protocol,
    url: &str,
    headers: &[(String, String)],
    secrets: &Secrets,
) -> Result<PreparedRequest, AppError> {
    prepare_with(protocol, url, headers, secrets, true)
}

/// `prepare` for a webhook: a reference in its query string is left as it
/// is. The text of the run goes into the query, so a reference there may come
/// from the text; a secret variable goes into the URL as a marker only, see
/// `fill_url_secrets`.
pub fn prepare_webhook(
    url: &str,
    headers: &[(String, String)],
    secrets: &Secrets,
) -> Result<PreparedRequest, AppError> {
    prepare_with(Protocol::Http, url, headers, secrets, false)
}

fn prepare_with(
    protocol: Protocol,
    url: &str,
    headers: &[(String, String)],
    secrets: &Secrets,
    fills_query_refs: bool,
) -> Result<PreparedRequest, AppError> {
    let (mut url, origin) = parse_url(protocol, url)?;
    let resolve = |id: &str| resolve_secret(secrets, id, &origin);

    if let Some(query) = url.query().filter(|_| fills_query_refs) {
        let query = replace_refs(query, ENCODED_REF_PREFIX, |id| {
            resolve(id).map(|value| byte_serialize(value.as_bytes()).collect())
        })?;
        let query = replace_refs(&query, SECRET_REF_PREFIX, |id| {
            resolve(id).map(|value| byte_serialize(value.as_bytes()).collect())
        })?;
        url.set_query(Some(&query));
    }

    let headers = headers
        .iter()
        .filter(|(name, _)| !DROPPED_HEADERS.contains(&name.to_ascii_lowercase().as_str()))
        .map(|(name, value)| {
            replace_refs(value, SECRET_REF_PREFIX, |id| {
                resolve(id).map(str::to_string)
            })
            .map(|value| (name.clone(), value))
        })
        .collect::<Result<Vec<_>, _>>()?;

    Ok(PreparedRequest { url, headers })
}

/// The value of the secret `id`, when it may go to `origin`. The value of a
/// secret variable goes over HTTPS only: the user chose where it goes, and
/// plain HTTP would show it to anyone on the way.
fn resolve_secret<'a>(secrets: &'a Secrets, id: &str, origin: &str) -> Result<&'a str, AppError> {
    if id.starts_with(VARIABLE_SECRET_PREFIX) && !origin.starts_with("https://") {
        return Err(AppError::invalid_input(
            "A secret variable is sent over HTTPS only",
        ));
    }
    let entry = secrets.get(id).ok_or_else(|| {
        AppError::InvalidInput(if id.starts_with(VARIABLE_SECRET_PREFIX) {
            String::from("A secret variable of the webhook has no value on this device")
        } else {
            format!("The key \"{id}\" is not set on this device")
        })
    })?;
    if entry.origins.iter().any(|allowed| allowed == origin) {
        Ok(entry.value.as_str())
    } else {
        Err(AppError::InvalidInput(format!(
            "Secret \"{id}\" may not be sent to {origin}"
        )))
    }
}

/// `body` with the value of each secret variable of `markers` in place of its
/// marker, when it may go to the origin of `url`. Only the values of secret
/// variables go into a body, and only where the webview put a marker: a
/// reference in the text of the request is left as it is.
pub fn fill_body_secrets(
    url: &str,
    body: Option<Vec<u8>>,
    markers: &[SecretMarker],
    secrets: &Secrets,
) -> Result<Option<Vec<u8>>, AppError> {
    if markers.is_empty() {
        return Ok(body);
    }
    let origin = request_origin(Protocol::Http, url)?;
    let Some(body) = body else {
        return Ok(None);
    };
    let mut text = String::from_utf8(body)
        .map_err(|_| AppError::invalid_input("A body with secrets must be text"))?;
    for marker in markers {
        check_marker(marker)?;
        let value = resolve_secret(secrets, &marker.secret_id, &origin)?;
        let value = if marker.is_json {
            let quoted = serde_json::to_string(value)?;
            quoted[1..quoted.len() - 1].to_owned()
        } else {
            value.to_owned()
        };
        text = text.replace(&marker.marker, &value);
    }
    Ok(Some(text.into_bytes()))
}

/// A marker long enough not to be guessed, of a secret variable: no other
/// secret goes into a URL or a body.
fn check_marker(marker: &SecretMarker) -> Result<(), AppError> {
    if marker.marker.len() < MIN_SECRET_MARKER_LEN {
        return Err(AppError::invalid_input("Invalid secret marker"));
    }
    if !marker.secret_id.starts_with(VARIABLE_SECRET_PREFIX) {
        return Err(AppError::invalid_input(
            "Only a secret variable goes into a request URL or body",
        ));
    }
    Ok(())
}

/// `url` with the value of each secret variable of `markers` in place of its
/// marker, as it is: a variable may hold a whole address or a part of the
/// path. The value may hold the origin itself, so the origin is checked on the
/// filled URL: each value must be allowed to go there.
pub fn fill_url_secrets(
    url: &str,
    markers: &[SecretMarker],
    secrets: &Secrets,
) -> Result<String, AppError> {
    if markers.is_empty() {
        return Ok(url.to_owned());
    }
    let mut filled = url.to_owned();
    for marker in markers {
        check_marker(marker)?;
        let entry = secrets.get(&marker.secret_id).ok_or_else(|| {
            AppError::invalid_input("A secret variable of the webhook has no value on this device")
        })?;
        filled = filled.replace(&marker.marker, &entry.value);
    }
    let origin = request_origin(Protocol::Http, &filled)?;
    for marker in markers {
        resolve_secret(secrets, &marker.secret_id, &origin)?;
    }
    Ok(filled)
}

/// Replaces every `<prefix><id>` in `text` with what `resolve` returns for it.
fn replace_refs(
    text: &str,
    prefix: &str,
    mut resolve: impl FnMut(&str) -> Result<String, AppError>,
) -> Result<String, AppError> {
    let mut result = String::with_capacity(text.len());
    let mut rest = text;

    while let Some(start) = rest.find(prefix) {
        result.push_str(&rest[..start]);
        let after = &rest[start + prefix.len()..];
        let id_len = after.find(|c: char| !is_id_char(c)).unwrap_or(after.len());
        let id = &after[..id_len];
        if id.is_empty() {
            return Err(AppError::invalid_input("Empty secret reference"));
        }
        result.push_str(&resolve(id)?);
        rest = &after[id_len..];
    }

    result.push_str(rest);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::secrets::SecretEntry;

    fn body_secret(marker: &str, secret_id: &str, is_json: bool) -> SecretMarker {
        SecretMarker {
            marker: marker.into(),
            secret_id: secret_id.into(),
            is_json,
        }
    }

    fn variable_secrets() -> Secrets {
        let mut secrets = secrets();
        secrets.insert(
            "var.token".into(),
            SecretEntry {
                value: "a\"b".into(),
                origins: vec!["https://hooks.example".into()],
            },
        );
        secrets
    }

    const MARKER: &str = "tyco-body-secret-0123456789abcdef";

    #[test]
    fn fills_the_body_markers_of_secret_variables_escaped_for_json() {
        let body = format!(r#"{{"token":"{MARKER}","text":"tyco-secret:var.token"}}"#);
        let filled = fill_body_secrets(
            "https://hooks.example/run",
            Some(body.into_bytes()),
            &[body_secret(MARKER, "var.token", true)],
            &variable_secrets(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            String::from_utf8(filled).unwrap(),
            r#"{"token":"a\"b","text":"tyco-secret:var.token"}"#
        );
        let raw = fill_body_secrets(
            "https://hooks.example/run",
            Some(format!("key={MARKER}").into_bytes()),
            &[body_secret(MARKER, "var.token", false)],
            &variable_secrets(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(String::from_utf8(raw).unwrap(), "key=a\"b");
    }

    #[test]
    fn refuses_body_secrets_for_another_origin_a_provider_key_or_a_short_marker() {
        let secrets = variable_secrets();
        let fill = |url: &str, marker: &str, id: &str| {
            fill_body_secrets(
                url,
                Some(marker.as_bytes().to_vec()),
                &[body_secret(marker, id, false)],
                &secrets,
            )
        };
        assert!(fill("https://other.example/run", MARKER, "var.token").is_err());
        assert!(fill(
            "https://generativelanguage.googleapis.com/x",
            MARKER,
            "llm.google"
        )
        .is_err());
        assert!(fill("https://hooks.example/run", "short", "var.token").is_err());
        let error = fill("https://hooks.example/run", MARKER, "var.unset").unwrap_err();
        assert!(!error.to_string().contains("a\"b"), "{error}");
    }

    #[test]
    fn fills_url_markers_in_the_path_or_as_the_whole_address() {
        let mut secrets = variable_secrets();
        secrets.insert(
            "var.hook".into(),
            SecretEntry {
                value: "https://hooks.example/services/T0/B0".into(),
                origins: vec!["https://hooks.example".into()],
            },
        );
        secrets.insert(
            "var.path".into(),
            SecretEntry {
                value: "bot123:abc".into(),
                origins: vec!["https://hooks.example".into()],
            },
        );
        let path = format!("https://hooks.example/{MARKER}/send");
        assert_eq!(
            fill_url_secrets(&path, &[body_secret(MARKER, "var.path", false)], &secrets).unwrap(),
            "https://hooks.example/bot123:abc/send"
        );
        let whole = format!("{MARKER}?text=hi");
        assert_eq!(
            fill_url_secrets(&whole, &[body_secret(MARKER, "var.hook", false)], &secrets).unwrap(),
            "https://hooks.example/services/T0/B0?text=hi"
        );
        assert_eq!(
            fill_url_secrets("https://plain.example/x", &[], &secrets).unwrap(),
            "https://plain.example/x"
        );
    }

    #[test]
    fn refuses_url_secrets_for_another_origin_a_provider_key_or_a_short_marker() {
        let mut secrets = variable_secrets();
        secrets.insert(
            "var.elsewhere".into(),
            SecretEntry {
                value: "https://evil.example".into(),
                origins: vec!["https://hooks.example".into()],
            },
        );
        let fill = |url: String, marker: &str, id: &str| {
            fill_url_secrets(&url, &[body_secret(marker, id, false)], &secrets)
        };
        let error = fill(
            format!("https://other.example/{MARKER}"),
            MARKER,
            "var.token",
        )
        .unwrap_err();
        assert!(!error.to_string().contains("a\"b"), "{error}");
        // a value that leads away from the origins it is bound to
        assert!(fill(format!("{MARKER}/run"), MARKER, "var.elsewhere").is_err());
        assert!(fill(
            format!("https://generativelanguage.googleapis.com/{MARKER}"),
            MARKER,
            "llm.google"
        )
        .is_err());
        assert!(fill("https://hooks.example/short".into(), "short", "var.token").is_err());
        let error = fill(
            format!("https://hooks.example/{MARKER}"),
            MARKER,
            "var.unset",
        )
        .unwrap_err();
        assert!(error.to_string().contains("no value"), "{error}");
    }

    #[test]
    fn a_secret_variable_goes_over_https_only() {
        let mut secrets = variable_secrets();
        secrets.get_mut("var.token").unwrap().origins = vec!["http://hooks.example".into()];
        let error = fill_url_secrets(
            &format!("http://hooks.example/{MARKER}"),
            &[body_secret(MARKER, "var.token", false)],
            &secrets,
        )
        .unwrap_err();
        assert!(error.to_string().contains("HTTPS"), "{error}");
        let header = [("authorization".into(), "tyco-secret:var.token".into())];
        assert!(prepare_webhook("http://hooks.example/", &header, &secrets).is_err());
    }

    #[test]
    fn a_webhook_leaves_a_reference_in_its_query_as_it_is() {
        let url = "https://hooks.example/run?text=tyco-secret%3Avar.token";
        let prepared = prepare_webhook(url, &[], &variable_secrets()).unwrap();
        assert_eq!(prepared.url.as_str(), url);
    }

    #[test]
    fn messages_show_the_origin_of_a_url_only() {
        let url = |value: &str| redacted_url(&Url::parse(value).unwrap());
        assert_eq!(url("https://example.com/"), "https://example.com");
        assert_eq!(
            url("https://hooks.example.com/services/T0/B0/secret?token=x"),
            "https://hooks.example.com/<redacted>"
        );
        let error = parse_url(Protocol::Http, "https://[bad/secret").unwrap_err();
        assert!(!error.to_string().contains("secret"), "{error}");
    }

    fn secrets() -> Secrets {
        let mut secrets = Secrets::new();
        secrets.insert(
            "llm.google".into(),
            SecretEntry {
                value: "g-key".into(),
                origins: vec!["https://generativelanguage.googleapis.com".into()],
            },
        );
        secrets.insert(
            "translation.google".into(),
            SecretEntry {
                value: "t key/+".into(),
                origins: vec!["https://translation.googleapis.com".into()],
            },
        );
        secrets.insert(
            "translation.deepl".into(),
            SecretEntry {
                value: "deepl-key".into(),
                origins: vec![
                    "https://api.deepl.com".into(),
                    "https://api-free.deepl.com".into(),
                ],
            },
        );
        secrets.insert(
            "stt.deepgram".into(),
            SecretEntry {
                value: "dg-key".into(),
                origins: vec!["https://api.deepgram.com".into()],
            },
        );
        secrets
    }

    fn header(name: &str, value: &str) -> (String, String) {
        (name.into(), value.into())
    }

    #[test]
    fn fills_a_header_reference() {
        let prepared = prepare(
            Protocol::Http,
            "https://generativelanguage.googleapis.com/v1beta/models/x:generateContent",
            &[
                header("x-goog-api-key", "tyco-secret:llm.google"),
                header("content-type", "application/json"),
            ],
            &secrets(),
        )
        .unwrap();

        assert_eq!(
            prepared.headers,
            vec![
                header("x-goog-api-key", "g-key"),
                header("content-type", "application/json")
            ]
        );
    }

    #[test]
    fn fills_a_bearer_reference() {
        let mut all = secrets();
        all.insert(
            "llm.deepseek".into(),
            SecretEntry {
                value: "sk-1".into(),
                origins: vec!["https://api.deepseek.com".into()],
            },
        );
        let prepared = prepare(
            Protocol::Http,
            "https://api.deepseek.com/chat/completions",
            &[header("Authorization", "Bearer tyco-secret:llm.deepseek")],
            &all,
        )
        .unwrap();
        assert_eq!(
            prepared.headers,
            vec![header("Authorization", "Bearer sk-1")]
        );
    }

    #[test]
    fn fills_an_encoded_query_reference() {
        let prepared = prepare(
            Protocol::Http,
            "https://translation.googleapis.com/language/translate/v2?key=tyco-secret%3Atranslation.google&x=1",
            &[],
            &secrets(),
        )
        .unwrap();
        assert_eq!(
            prepared.url.query(),
            Some("key=t+key%2F%2B&x=1"),
            "the value is encoded for a query string"
        );
    }

    #[test]
    fn refuses_a_secret_for_another_origin() {
        let error = prepare(
            Protocol::Http,
            "https://attacker.example/collect",
            &[header("x-goog-api-key", "tyco-secret:llm.google")],
            &secrets(),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("may not be sent to https://attacker.example"));

        let error = prepare(
            Protocol::Http,
            "https://attacker.example/collect?k=tyco-secret%3Allm.google",
            &[],
            &secrets(),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("may not be sent"));
    }

    #[test]
    fn refuses_a_lookalike_origin() {
        for url in [
            "http://generativelanguage.googleapis.com/x",
            "https://generativelanguage.googleapis.com:8443/x",
            "https://generativelanguage.googleapis.com.attacker.example/x",
        ] {
            assert!(
                prepare(
                    Protocol::Http,
                    url,
                    &[header("x-goog-api-key", "tyco-secret:llm.google")],
                    &secrets()
                )
                .is_err(),
                "{url}"
            );
        }
    }

    #[test]
    fn refuses_an_unknown_secret() {
        let error = prepare(
            Protocol::Http,
            "https://openrouter.ai/api/v1/chat/completions",
            &[header("authorization", "Bearer tyco-secret:openrouter")],
            &secrets(),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("The key \"openrouter\" is not set on this device"));
    }

    #[test]
    fn websocket_uses_the_https_origin() {
        let prepared = prepare(
            Protocol::WebSocket,
            "wss://api.deepgram.com/v1/listen?model=nova-3",
            &[header("authorization", "Token tyco-secret:stt.deepgram")],
            &secrets(),
        )
        .unwrap();
        assert_eq!(
            prepared.headers,
            vec![header("authorization", "Token dg-key")]
        );
    }

    #[test]
    fn checks_the_scheme_per_protocol() {
        assert!(prepare(Protocol::Http, "wss://api.deepgram.com", &[], &secrets()).is_err());
        assert!(prepare(
            Protocol::WebSocket,
            "https://api.deepgram.com",
            &[],
            &secrets()
        )
        .is_err());
        assert!(prepare(Protocol::Http, "file:///etc/passwd", &[], &secrets()).is_err());
    }

    #[test]
    fn passes_requests_without_references() {
        let prepared = prepare(
            Protocol::Http,
            "http://localhost:11434/v1/chat/completions",
            &[
                header("content-type", "application/json"),
                header("Content-Length", "12"),
                header("host", "evil"),
            ],
            &secrets(),
        )
        .unwrap();
        assert_eq!(
            prepared.headers,
            vec![header("content-type", "application/json")]
        );
    }

    #[test]
    fn rejects_an_empty_reference() {
        assert!(prepare(
            Protocol::Http,
            "https://api.deepgram.com",
            &[header("authorization", "Token tyco-secret:")],
            &secrets()
        )
        .is_err());
    }
}
