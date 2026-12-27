//! The `http_request` tool: an HTTP API call as the model gives it, the
//! response as it comes. A call goes in two steps. `prepare` validates the
//! request and checks the policy of its context for the destination class
//! the webview's approval assumed, without resolving the host, reading a
//! secret or connecting: nothing leaves the computer before the user allows
//! the call, not even a DNS query whose name could carry data. The webview
//! shows the prepared request on the approval card. `run` takes the same
//! immutable request by its single-use handle, checks the policy again,
//! resolves and classifies the host, reads the granted secret variables the
//! headers name as `{{var:NAME}}` and sends them through a client pinned to
//! the checked addresses. See `dev_docs/architecture.md`, "The http_request
//! tool".

use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::services::secrets::redaction::{redact, searched, MIN_REDACTED_LEN, REDACTED};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use super::http_policy::{
    check_header_name, is_read_method, GrantedSecret, HttpContextPolicy, METHODS,
};
use super::permissions::ToolCallContext;
use crate::errors::AppError;
use crate::locks::MutexExt;
use crate::services::net::address::{self, AddressClass};
use crate::services::secrets::{origin_of, SECRET_REF_PREFIX};
use crate::services::variables;

const MAX_REQUEST_BODY_BYTES: usize = 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 5 * 1024 * 1024;
const MAX_OUTPUT_CHARACTERS: usize = 50_000;
const DEFAULT_TIMEOUT_SECONDS: u64 = 30;
const MAX_TIMEOUT_SECONDS: u64 = 120;
const MAX_HEADERS: usize = 50;
const MAX_HEADER_VALUE_LEN: usize = 8 * 1024;
const MAX_REDIRECTS: usize = 5;
/// A returned header is cut to this, so that the headers fit the frame of
/// the output the webview reserves.
const MAX_HEADER_OUTPUT_CHARACTERS: usize = 300;
const DNS_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a prepared request waits for its approval; the webview prepares
/// it again after that, see `PREPARED_GONE`.
const PREPARED_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_PREPARED: usize = 64;
/// How long a cancel waits for a run that has not started yet.
const CANCELLED_TTL: Duration = Duration::from_secs(60);
const MAX_CANCELLED: usize = 256;
/// The start of the error of a handle that expired or was dropped: the
/// webview prepares the same request again.
pub const PREPARED_GONE: &str = "preparedRequestGone";
/// The start of the error of a host that resolved to another class than its
/// approval assumed: the webview drops that approval and asks again.
pub const CLASS_CHANGED: &str = "addressClassChanged";
const BODY_PREVIEW_CHARACTERS: usize = 2000;
const ENCODED_REF_PREFIX: &str = "tyco-secret%3a";
const USER_AGENT: &str = concat!("TyCo/", env!("CARGO_PKG_VERSION"));

/// The response headers the model is given; `x-ratelimit-*` too.
const RETURNED_HEADERS: &[&str] = &[
    "content-type",
    "content-length",
    "location",
    "retry-after",
    "etag",
    "last-modified",
    "link",
    "www-authenticate",
];

/// A call as the model makes it.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpToolRequest {
    pub method: String,
    pub url: String,
    /// A value may hold `{{var:NAME}}` of a secret variable granted here for
    /// the request's origin; Tyco puts the value in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub headers: Option<BTreeMap<String, String>>,
    /// A JSON body; an explicit `null` is the body `null`, not none.
    #[serde(
        default,
        deserialize_with = "present_json",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, type = "unknown")]
    pub json: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeout_seconds: Option<u64>,
}

/// What the approval card shows of a prepared request.
#[derive(Debug, Clone, Serialize, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpPreparedInfo {
    /// The single-use handle `execute` takes.
    pub handle: String,
    pub method: String,
    pub url: String,
    pub origin: String,
    pub address_class: AddressClass,
    pub is_encrypted: bool,
    /// As sent, sensitive values obscured; a header with a secret variable
    /// shows its `{{var:NAME}}` instead of the value.
    pub headers: Vec<(String, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body_preview: Option<String>,
    pub body_bytes: usize,
    /// The secret variables the headers send.
    pub secret_variables: Vec<String>,
}

/// The response as the model reads it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpToolOutput {
    pub status: u16,
    pub status_text: String,
    pub headers: BTreeMap<String, String>,
    /// The text, cut to the output limit; absent for a binary body.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body: Option<String>,
    pub is_truncated: bool,
    /// The bytes read, at most the response cap.
    pub body_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub content_type: Option<String>,
    pub is_binary: bool,
    /// The response came with a secret variable or from this computer or the
    /// local network: it may hold personal data.
    pub is_sensitive: bool,
}

/// A request checked on its own, before its destination is known.
#[derive(Debug, Clone, PartialEq)]
struct ValidatedRequest {
    method: String,
    url: Url,
    origin: String,
    is_https: bool,
    host: String,
    port: u16,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    /// The secret variables the header values name, each once.
    secret_variables: Vec<String>,
    timeout: Duration,
}

/// A field that is present is a body, `null` included.
fn present_json<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::InvalidInput(message.into())
}

/// Variables go only into header values: anywhere else they would be sent
/// as they are.
fn misplaced_variable(field: &str) -> AppError {
    invalid(format!(
        "Variables go only into header values, not into the {field}"
    ))
}

fn has_variable(text: &str) -> bool {
    !variables::references(text).is_empty()
}

fn json_has_variable(value: &Value) -> bool {
    match value {
        Value::String(text) => has_variable(text),
        Value::Array(items) => items.iter().any(json_has_variable),
        Value::Object(items) => items
            .iter()
            .any(|(key, value)| has_variable(key) || json_has_variable(value)),
        _ => false,
    }
}

fn has_secret_ref(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains(SECRET_REF_PREFIX) || lower.contains(ENCODED_REF_PREFIX)
}

fn json_has_secret_ref(value: &Value) -> bool {
    match value {
        Value::String(text) => has_secret_ref(text),
        Value::Array(items) => items.iter().any(json_has_secret_ref),
        Value::Object(items) => items
            .iter()
            .any(|(key, value)| has_secret_ref(key) || json_has_secret_ref(value)),
        _ => false,
    }
}

fn validate(request: &HttpToolRequest) -> Result<ValidatedRequest, AppError> {
    let method = request.method.trim().to_ascii_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(invalid(format!(
            "Unsupported method \"{}\"; use one of {}",
            request.method,
            METHODS.join(", ")
        )));
    }
    let raw_url = request.url.trim();
    if has_secret_ref(raw_url) {
        return Err(invalid("Secret references are not allowed in a request"));
    }
    if has_variable(raw_url) {
        return Err(misplaced_variable("URL"));
    }
    let mut url = Url::parse(raw_url).map_err(|error| invalid(format!("Invalid URL: {error}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(invalid("Only http and https URLs are supported"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("The URL may not hold a user name or password"));
    }
    url.set_fragment(None);
    let origin = origin_of(&url).ok_or_else(|| invalid("The URL has no host"))?;
    let host = url
        .host_str()
        .ok_or_else(|| invalid("The URL has no host"))?
        .to_string();
    let port = url
        .port_or_known_default()
        .ok_or_else(|| invalid("The URL has no port"))?;
    let is_https = url.scheme() == "https";

    if request.json.is_some() && request.body.is_some() {
        return Err(invalid("Give either json or body, not both"));
    }
    let body = match (&request.json, &request.body) {
        (Some(json), _) => {
            if json_has_secret_ref(json) {
                return Err(invalid("Secret references are not allowed in a request"));
            }
            if json_has_variable(json) {
                return Err(misplaced_variable("body"));
            }
            Some(serde_json::to_vec(json)?)
        }
        (None, Some(body)) => {
            if has_secret_ref(body) {
                return Err(invalid("Secret references are not allowed in a request"));
            }
            if has_variable(body) {
                return Err(misplaced_variable("body"));
            }
            Some(body.as_bytes().to_vec())
        }
        (None, None) => None,
    };
    if body
        .as_ref()
        .is_some_and(|body| body.len() > MAX_REQUEST_BODY_BYTES)
    {
        return Err(invalid("The request body exceeds 1 MB"));
    }
    if body.is_some() && is_read_method(&method) {
        return Err(invalid(format!("A {method} request has no body")));
    }

    let given = request.headers.clone().unwrap_or_default();
    if given.len() > MAX_HEADERS {
        return Err(invalid(format!("At most {MAX_HEADERS} headers")));
    }
    let mut headers: Vec<(String, String)> = Vec::new();
    let mut secret_variables: Vec<String> = Vec::new();
    for (name, value) in given {
        let name = name.trim().to_string();
        // refused, not dropped: the model learns why its header is missing
        check_header_name(&name)?;
        if headers
            .iter()
            .any(|(known, _)| known.eq_ignore_ascii_case(&name))
        {
            return Err(invalid(format!(
                "The header \"{name}\" is given more than once"
            )));
        }
        if value.len() > MAX_HEADER_VALUE_LEN
            || value.chars().any(|c| c.is_control() && c != '\t')
            || reqwest::header::HeaderValue::from_str(&value).is_err()
        {
            return Err(invalid(format!("Invalid value of the header \"{name}\"")));
        }
        if has_secret_ref(&value) {
            return Err(invalid("Secret references are not allowed in a request"));
        }
        for reference in variables::references(&value) {
            if !secret_variables.iter().any(|known| known == reference) {
                secret_variables.push(reference.to_string());
            }
        }
        headers.push((name, value));
    }
    let has_content_type = headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("content-type"));
    if request.json.is_some() && !has_content_type {
        headers.push(("Content-Type".into(), "application/json".into()));
    }

    let timeout_seconds = request.timeout_seconds.unwrap_or(DEFAULT_TIMEOUT_SECONDS);
    if !(1..=MAX_TIMEOUT_SECONDS).contains(&timeout_seconds) {
        return Err(invalid("timeoutSeconds must be between 1 and 120"));
    }

    Ok(ValidatedRequest {
        method,
        url,
        origin,
        is_https,
        host,
        port,
        headers,
        body,
        secret_variables,
        timeout: Duration::from_secs(timeout_seconds),
    })
}

/// A request checked for the destination class its approval assumed; the
/// host is resolved only when it is sent.
#[derive(Debug, Clone)]
pub struct PreparedHttpCall {
    context: ToolCallContext,
    request: ValidatedRequest,
    /// The class the approval was given for: an IP literal's own, else the
    /// one the webview assumed.
    class: AddressClass,
    secrets: Vec<GrantedSecret>,
    created: Instant,
}

impl PreparedHttpCall {
    /// The secrets the call sends, `var.<id>`, by variable name.
    pub fn secret_ids(&self) -> Vec<(String, String)> {
        self.secrets
            .iter()
            .map(|secret| {
                (
                    secret.name.clone(),
                    variables::secret_id(&secret.variable_id),
                )
            })
            .collect()
    }
}

/// Checks the request in `policy` for its destination; pure, so that every
/// rule is unit-tested. `has_secret` tells whether this device has a value
/// for a secret id, without reading it.
fn check(
    policy: &HttpContextPolicy,
    config: &Value,
    request: &ValidatedRequest,
    class: AddressClass,
    has_secret: &dyn Fn(&str) -> bool,
) -> Result<Vec<GrantedSecret>, AppError> {
    let secrets = request
        .secret_variables
        .iter()
        .map(|name| policy.secret_for(config, name, &request.origin))
        .collect::<Result<Vec<_>, _>>()?;
    for secret in &secrets {
        if !has_secret(&variables::secret_id(&secret.variable_id)) {
            return Err(AppError::VariableNotSet(format!(
                "\"{}\" has no value on this device",
                secret.name
            )));
        }
    }
    policy.ensure_allowed(request.is_https, class)?;
    Ok(secrets)
}

/// The error of an approval given for another address class: the webview
/// drops that approval and asks again.
fn class_changed(assumed: AddressClass, actual: AddressClass) -> AppError {
    AppError::Stale(format!(
        "{CLASS_CHANGED}: the host resolves to {}, not {} as the approval assumed; nothing was sent. Call again to ask the user for this destination",
        class_name(actual),
        class_name(assumed)
    ))
}

fn prepared_gone(message: &str) -> AppError {
    AppError::Stale(format!("{PREPARED_GONE}: {message}"))
}

fn class_name(class: AddressClass) -> &'static str {
    match class {
        AddressClass::Public => "public",
        AddressClass::Loopback => "loopback",
        AddressClass::Private => "private",
        AddressClass::Blocked => "blocked",
    }
}

/// The value a header shows on the card: obscured when it looks secret.
fn shown_header_value(name: &str, value: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let is_sensitive = [
        "authorization",
        "auth",
        "token",
        "secret",
        "key",
        "signature",
        "session",
    ]
    .iter()
    .any(|word| lower.contains(word));
    if is_sensitive && !value.is_empty() {
        "••••••".into()
    } else {
        value.to_string()
    }
}

fn prepared_info(handle: &str, call: &PreparedHttpCall) -> HttpPreparedInfo {
    let request = &call.request;
    // a variable shows by its name: the value is put in only when sent
    let headers: Vec<(String, String)> = request
        .headers
        .iter()
        .map(|(name, value)| {
            let shown = if has_variable(value) {
                value.clone()
            } else {
                shown_header_value(name, value)
            };
            (name.clone(), shown)
        })
        .collect();
    let body_preview = request.body.as_ref().map(|body| {
        let text = String::from_utf8_lossy(body);
        let mut preview: String = text.chars().take(BODY_PREVIEW_CHARACTERS).collect();
        if text.chars().count() > BODY_PREVIEW_CHARACTERS {
            preview.push('…');
        }
        preview
    });
    HttpPreparedInfo {
        handle: handle.to_string(),
        method: request.method.clone(),
        url: request.url.to_string(),
        origin: request.origin.clone(),
        address_class: call.class,
        is_encrypted: request.is_https,
        headers,
        body_preview,
        body_bytes: request.body.as_ref().map_or(0, Vec::len),
        secret_variables: request.secret_variables.clone(),
    }
}

/// The IP address the URL names itself, known without resolving.
fn literal_ip(request: &ValidatedRequest) -> Option<IpAddr> {
    match request.url.host() {
        Some(url::Host::Ipv4(ip)) => Some(ip.into()),
        Some(url::Host::Ipv6(ip)) => Some(ip.into()),
        _ => None,
    }
}

/// The addresses of the request's host, all of one class.
async fn resolve_destination(
    request: &ValidatedRequest,
) -> Result<(Vec<SocketAddr>, AddressClass), AppError> {
    let addresses = match literal_ip(request) {
        Some(ip) => vec![SocketAddr::new(ip, request.port)],
        None => address::resolve(&request.host, request.port, DNS_TIMEOUT).await?,
    };
    let class = address::shared_class(&addresses).ok_or_else(|| {
        AppError::PermissionDenied(
            "The host resolves to addresses of different kinds and is refused".into(),
        )
    })?;
    Ok((addresses, class))
}

/// A run of a window: the run ids of different windows never meet.
type RunKey = (String, String);

/// The prepared requests waiting for their approval, and the calls in
/// flight, so that the chat can stop them.
#[derive(Default)]
pub struct HttpRuns {
    /// The abort handles of the calls in flight, by window and run id:
    /// aborting drops the resolution or the transfer where it is.
    runs: Mutex<HashMap<RunKey, futures_util::future::AbortHandle>>,
    /// Cancels that came before their run started: the run then ends at once.
    cancelled: Mutex<HashMap<RunKey, Instant>>,
    prepared: Mutex<HashMap<String, PreparedHttpCall>>,
}

fn cancelled_error() -> AppError {
    AppError::Failed("The tool call was cancelled".into())
}

impl HttpRuns {
    /// Prepares a call in `context`: what the approval card shows, and the
    /// handle that sends exactly that. `assumed` is the address class the
    /// webview's approval key assumed.
    pub fn prepare(
        &self,
        context: ToolCallContext,
        policy: &HttpContextPolicy,
        config: &Value,
        request: &HttpToolRequest,
        assumed: AddressClass,
        has_secret: &(dyn Fn(&str) -> bool + Sync),
    ) -> Result<HttpPreparedInfo, AppError> {
        let request = validate(request)?;
        // an IP literal is known now; a name is resolved only when it is sent
        let class = match literal_ip(&request) {
            Some(ip) => address::classify(ip),
            None => assumed,
        };
        if class != assumed {
            return Err(class_changed(assumed, class));
        }
        let secrets = check(policy, config, &request, class, has_secret)?;
        let call = PreparedHttpCall {
            context,
            request,
            class,
            secrets,
            created: Instant::now(),
        };
        let handle = crate::services::random_id::new_uuid();
        let info = prepared_info(&handle, &call);
        let mut prepared = self.prepared.locked();
        prepared.retain(|_, call| call.created.elapsed() < PREPARED_TTL);
        if prepared.len() >= MAX_PREPARED {
            if let Some(oldest) = prepared
                .iter()
                .min_by_key(|(_, call)| call.created)
                .map(|(handle, _)| handle.clone())
            {
                prepared.remove(&oldest);
            }
        }
        prepared.insert(handle, call);
        Ok(info)
    }

    /// Takes a prepared call by its handle, once, in the context it was
    /// prepared in.
    pub fn take(
        &self,
        handle: &str,
        context: &ToolCallContext,
    ) -> Result<PreparedHttpCall, AppError> {
        let call = self
            .prepared
            .locked()
            .remove(handle)
            .ok_or_else(|| prepared_gone("the prepared request is gone; prepare it again"))?;
        if &call.context != context {
            return Err(AppError::PermissionDenied(
                "The request was prepared for another context".into(),
            ));
        }
        if call.created.elapsed() >= PREPARED_TTL {
            return Err(prepared_gone(
                "the prepared request expired; prepare it again",
            ));
        }
        Ok(call)
    }

    /// Runs `future` of the window `owner` until it ends or
    /// `cancel(owner, run_id)` is called, also before it started.
    pub async fn run<T>(
        &self,
        owner: &str,
        run_id: Option<&str>,
        future: impl std::future::Future<Output = Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let Some(run_id) = run_id else {
            return future.await;
        };
        let key = (owner.to_string(), run_id.to_string());
        let (handle, registration) = futures_util::future::AbortHandle::new_pair();
        {
            // one lock order everywhere: `cancelled`, then `runs`
            let mut cancelled = self.cancelled.locked();
            if cancelled.remove(&key).is_some() {
                return Err(cancelled_error());
            }
            let mut runs = self.runs.locked();
            if runs.contains_key(&key) {
                return Err(AppError::InvalidInput(format!(
                    "The run id \"{run_id}\" is already running"
                )));
            }
            runs.insert(key.clone(), handle);
        }
        let result = futures_util::future::Abortable::new(future, registration).await;
        self.runs.locked().remove(&key);
        result.unwrap_or_else(|_| Err(cancelled_error()))
    }

    /// Stops a run of the window `owner`; false when it is not running yet,
    /// and then it ends as soon as it starts.
    pub fn cancel(&self, owner: &str, run_id: &str) -> bool {
        let key = (owner.to_string(), run_id.to_string());
        let mut cancelled = self.cancelled.locked();
        if let Some(handle) = self.runs.locked().remove(&key) {
            handle.abort();
            return true;
        }
        cancelled.retain(|_, at| at.elapsed() < CANCELLED_TTL);
        if cancelled.len() >= MAX_CANCELLED {
            if let Some(oldest) = cancelled
                .iter()
                .min_by_key(|(_, at)| **at)
                .map(|(key, _)| key.clone())
            {
                cancelled.remove(&oldest);
            }
        }
        cancelled.insert(key, Instant::now());
        false
    }
}

/// Resolves the host of a call checked by `recheck` and checks what it
/// resolves to: the addresses to pin and their class. In a profile chat a
/// class other than the approved one asks the user again; in a command,
/// where nobody is asked, the access of the actual class decides.
pub async fn resolve(
    call: &PreparedHttpCall,
    policy: &HttpContextPolicy,
) -> Result<(Vec<SocketAddr>, AddressClass), AppError> {
    let (addresses, class) = resolve_destination(&call.request).await?;
    if class == AddressClass::Blocked {
        policy.ensure_allowed(call.request.is_https, class)?;
    }
    if class != call.class {
        if policy.can_ask() {
            return Err(class_changed(call.class, class));
        }
        policy.ensure_allowed(call.request.is_https, class)?;
    }
    Ok((addresses, class))
}

/// Checks a prepared call again right before it is sent: a rule, a grant or
/// a site changed since takes effect.
pub fn recheck(
    call: &PreparedHttpCall,
    policy: &HttpContextPolicy,
    config: &Value,
    has_secret: &dyn Fn(&str) -> bool,
) -> Result<(), AppError> {
    let secrets = check(policy, config, &call.request, call.class, has_secret)?;
    if secrets != call.secrets {
        return Err(AppError::Stale(
            "The granted variables changed; prepare the request again".into(),
        ));
    }
    Ok(())
}

/// Drops a start of a secret the text ends with: a body cut at the size cap
/// may end in the middle of it.
fn trim_secret_start(text: &mut String, secrets: &[&str]) {
    let mut longest = 0;
    for secret in searched(secrets) {
        for length in (1..secret.len()).rev() {
            if length > longest
                && secret.is_char_boundary(length)
                && text.ends_with(&secret[..length])
            {
                longest = length;
                break;
            }
        }
    }
    if longest > 0 {
        text.truncate(text.len() - longest);
        text.push_str(REDACTED);
    }
}

fn is_text_type(content_type: &str) -> bool {
    let essence = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    essence.starts_with("text/")
        || essence == "application/json"
        || essence.ends_with("+json")
        || essence == "application/xml"
        || essence.ends_with("+xml")
        || essence == "application/x-www-form-urlencoded"
        || essence == "application/javascript"
        || essence == "application/ecmascript"
        || essence == "application/x-ndjson"
}

fn cut_to_chars(text: &str, limit: usize) -> (String, bool) {
    match text.char_indices().nth(limit) {
        Some((index, _)) => (text[..index].to_string(), true),
        None => (text.to_string(), false),
    }
}

/// An error that may cross IPC: no URL (its query may hold data), no
/// secret.
fn sanitized_error(error: &reqwest::Error, origin: &str, secrets: &[&str]) -> AppError {
    let message = if error.is_timeout() {
        "The request timed out".to_string()
    } else if error.is_connect() {
        format!("Could not connect to {origin}")
    } else {
        let mut source: Option<&dyn std::error::Error> = std::error::Error::source(error);
        let mut detail = String::new();
        while let Some(inner) = source {
            detail = inner.to_string();
            source = inner.source();
        }
        if detail.is_empty() {
            "The request failed".to_string()
        } else {
            format!("The request failed: {detail}")
        }
    };
    AppError::Failed(redact(&message, secrets))
}

/// The `Location` of a redirect as the model may see it.
fn sanitized_location(base: &Url, value: &str, secrets: &[&str]) -> String {
    match base.join(value) {
        Ok(mut url) => {
            let _ = url.set_username("");
            let _ = url.set_password(None);
            redact(url.as_str(), secrets)
        }
        Err(_) => redact(value, secrets),
    }
}

/// Whether a redirect keeps the method and the body.
fn keeps_method(status: u16, method: &str) -> bool {
    match status {
        307 | 308 => true,
        301..=303 => is_read_method(method),
        _ => false,
    }
}

/// The header values with the secret variables put in.
fn filled_headers(
    request: &ValidatedRequest,
    values: &BTreeMap<String, String>,
) -> Result<Vec<(String, reqwest::header::HeaderValue)>, AppError> {
    request
        .headers
        .iter()
        .map(|(name, template)| {
            let text = if has_variable(template) {
                variables::fill_references(template, |name| values.get(name).cloned())
            } else {
                template.clone()
            };
            let mut value = reqwest::header::HeaderValue::from_str(&text).map_err(|_| {
                invalid(format!(
                    "A variable cannot be sent in the header \"{name}\""
                ))
            })?;
            if has_variable(template) {
                value.set_sensitive(true);
            }
            Ok((name.clone(), value))
        })
        .collect()
}

/// Where `send` connects: the addresses `resolve` checked and their class.
#[derive(Debug, Clone)]
pub struct Destination {
    pub addresses: Vec<SocketAddr>,
    pub class: AddressClass,
}

/// Sends a prepared call to its resolved destination with the values of its
/// secret variables, by name.
pub async fn send(
    call: PreparedHttpCall,
    destination: Destination,
    secrets: BTreeMap<String, String>,
    output_limit_characters: usize,
) -> Result<HttpToolOutput, AppError> {
    let timeout = call.request.timeout;
    tokio::time::timeout(
        timeout,
        send_within(call, destination, secrets, output_limit_characters),
    )
    .await
    .map_err(|_| AppError::Failed("The request timed out".into()))?
}

async fn send_within(
    call: PreparedHttpCall,
    destination: Destination,
    values: BTreeMap<String, String>,
    output_limit_characters: usize,
) -> Result<HttpToolOutput, AppError> {
    let request = &call.request;
    for secret in &call.secrets {
        match values.get(&secret.name).map(String::as_str) {
            None | Some("") => {
                return Err(AppError::VariableNotSet(format!(
                    "\"{}\" has no value on this device",
                    secret.name
                )))
            }
            // a value this short could not be told apart in the response,
            // so it could not be hidden there: it is not sent at all
            Some(value) if value.len() < MIN_REDACTED_LEN => {
                return Err(AppError::InvalidInput(format!(
                    "The value of \"{}\" is shorter than {MIN_REDACTED_LEN} characters and is not sent",
                    secret.name
                )))
            }
            Some(_) => {}
        }
    }
    let secrets: Vec<&str> = call
        .secrets
        .iter()
        .filter_map(|secret| values.get(&secret.name).map(String::as_str))
        .collect();
    let secrets = secrets.as_slice();
    let headers = filled_headers(request, &values)?;
    let host = request.host.trim_start_matches('[').trim_end_matches(']');
    // pinned to the checked addresses against DNS rebinding; no ambient
    // proxy; the hostname stays for routing and TLS verification
    let client = crate::services::net::client_builder()
        .no_proxy()
        .resolve_to_addrs(host, &destination.addresses)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .user_agent(USER_AGENT)
        .build()
        .map_err(|error| AppError::Failed(format!("HTTP client: {error}")))?;
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| invalid("Invalid method"))?;

    let mut url = request.url.clone();
    let mut hops = 0;
    let response = loop {
        let mut builder = client.request(method.clone(), url.clone());
        for (name, value) in &headers {
            builder = builder.header(name, value.clone());
        }
        if let Some(body) = &request.body {
            builder = builder.body(body.clone());
        }
        let response = builder
            .send()
            .await
            .map_err(|error| sanitized_error(&error, &request.origin, secrets))?;
        let status = response.status().as_u16();
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| url.join(value).ok());
        let Some(next) = location.filter(|_| response.status().is_redirection()) else {
            break response;
        };
        let is_same_origin = origin_of(&next).as_deref() == Some(request.origin.as_str());
        if !is_same_origin || !keeps_method(status, &request.method) || hops >= MAX_REDIRECTS {
            break response;
        }
        hops += 1;
        url = next;
    };
    read_response(
        response,
        &url,
        &call,
        destination.class,
        secrets,
        output_limit_characters,
    )
    .await
}

async fn read_response(
    response: reqwest::Response,
    url: &Url,
    call: &PreparedHttpCall,
    class: AddressClass,
    secrets: &[&str],
    output_limit_characters: usize,
) -> Result<HttpToolOutput, AppError> {
    let status = response.status();
    let content_length = response.content_length();
    let mut headers = BTreeMap::new();
    for (name, value) in response.headers() {
        let name = name.as_str().to_ascii_lowercase();
        if !(RETURNED_HEADERS.contains(&name.as_str()) || name.starts_with("x-ratelimit-")) {
            continue;
        }
        let value = String::from_utf8_lossy(value.as_bytes()).to_string();
        let value = if name == "location" {
            sanitized_location(url, &value, secrets)
        } else {
            redact(&value, secrets)
        };
        // redacted first, then cut: the output frame has room for short ones
        let (value, _) = cut_to_chars(&value, MAX_HEADER_OUTPUT_CHARACTERS);
        headers
            .entry(name)
            .and_modify(|joined: &mut String| {
                if joined.chars().count() < MAX_HEADER_OUTPUT_CHARACTERS {
                    joined.push_str(", ");
                    joined.push_str(&value);
                }
            })
            .or_insert(value);
    }
    let content_type = headers.get("content-type").cloned();
    let is_sensitive =
        !call.secrets.is_empty() || matches!(class, AddressClass::Loopback | AddressClass::Private);

    // a body the model is not shown is not kept, and with its length known
    // not even read
    let is_binary_type = content_type
        .as_deref()
        .is_some_and(|kind| !is_text_type(kind));
    if is_binary_type {
        let (body_bytes, is_cut) = match content_length {
            Some(length) => (length, false),
            None => count_body(response, &call.request.origin, secrets).await?,
        };
        return Ok(HttpToolOutput {
            status: status.as_u16(),
            status_text: status.canonical_reason().unwrap_or_default().to_string(),
            headers,
            body: None,
            is_truncated: is_cut,
            body_bytes,
            content_type,
            is_binary: true,
            is_sensitive,
        });
    }

    let mut bytes = Vec::new();
    let mut is_cut = false;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk =
            chunk.map_err(|error| sanitized_error(&error, &call.request.origin, secrets))?;
        let room = MAX_RESPONSE_BYTES - bytes.len();
        if chunk.len() > room {
            bytes.extend_from_slice(&chunk[..room]);
            is_cut = true;
            break;
        }
        bytes.extend_from_slice(&chunk);
    }
    drop(stream);

    let text = match &content_type {
        Some(_) => Some(String::from_utf8_lossy(&bytes).to_string()),
        None => match std::str::from_utf8(&bytes) {
            Ok(text) => Some(text.to_string()),
            // a cut may split the last character
            Err(error) if is_cut && error.error_len().is_none() => {
                Some(String::from_utf8_lossy(&bytes[..error.valid_up_to()]).to_string())
            }
            Err(_) => None,
        },
    };
    let limit = output_limit_characters.clamp(1, MAX_OUTPUT_CHARACTERS);
    let (body, is_truncated) = match text {
        Some(text) => {
            let mut text = redact(&text, secrets);
            if is_cut {
                trim_secret_start(&mut text, secrets);
            }
            let (body, is_longer) = cut_to_chars(&text, limit);
            (Some(body), is_cut || is_longer)
        }
        None => (None, is_cut),
    };
    Ok(HttpToolOutput {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_string(),
        headers,
        is_binary: body.is_none(),
        body,
        is_truncated,
        body_bytes: bytes.len() as u64,
        content_type,
        is_sensitive,
    })
}

/// The length of a body of unknown length, read up to the cap and dropped:
/// the bytes and whether there was more.
async fn count_body(
    response: reqwest::Response,
    origin: &str,
    secrets: &[&str],
) -> Result<(u64, bool), AppError> {
    let mut count = 0usize;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| sanitized_error(&error, origin, secrets))?;
        count += chunk.len();
        if count > MAX_RESPONSE_BYTES {
            return Ok((MAX_RESPONSE_BYTES as u64, true));
        }
    }
    Ok((count as u64, false))
}

#[cfg(test)]
mod tests;
