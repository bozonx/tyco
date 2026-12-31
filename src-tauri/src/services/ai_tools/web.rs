//! Web search and webpage reading tools using Jina AI.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::header::HeaderValue;
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use crate::errors::AppError;

const JINA_SEARCH_ENDPOINT: &str = "https://s.jina.ai/";
const DEFAULT_SEARCH_COUNT: usize = 5;
const MAX_SEARCH_COUNT: usize = 20;
const MAX_SEARCH_PAGE: usize = 100;
const MAX_QUERY_LEN: usize = 1000;
const MAX_LOCATION_LEN: usize = 200;
const MAX_LANGUAGE_LEN: usize = 16;
const MAX_LOCALE_LEN: usize = 35;
const WEB_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_WEB_RESPONSE_BYTES: usize = 10 * 1024 * 1024;
const EARLY_CANCEL_TTL: Duration = Duration::from_secs(60);
const USER_AGENT: &str = concat!("TyCo/", env!("CARGO_PKG_VERSION"));

const MAX_FETCH_CHARS: usize = 50_000;
const MAX_SEARCH_SNIPPET_LEN: usize = 1000;
const FETCH_CACHE_TTL: Duration = Duration::from_secs(300);
const FETCH_CACHE_MAX_ENTRIES: usize = 32;

/// Billing gateway route configuration for `web_search` and `web_fetch`.
#[derive(Debug, Clone)]
pub struct BillingWebRoute {
    pub base_url: String,
    pub access_token: String,
    pub byok_jina_key: Option<String>,
}

/// An error returned by the web tool, carrying whether it was an HTTP 401 from Billing.
#[derive(Debug)]
pub struct WebRunError {
    pub error: AppError,
    pub billing_unauthorized: bool,
}

impl From<AppError> for WebRunError {
    fn from(error: AppError) -> Self {
        Self {
            error,
            billing_unauthorized: false,
        }
    }
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct FetchCacheKey {
    url: String,
    locale: Option<String>,
    route_scope: String,
}

#[derive(Clone)]
struct FetchCacheEntry {
    url: String,
    title: Option<String>,
    content: String,
    fetched_at: std::time::Instant,
}

/// In-memory TTL cache for fetched full pages so pagination does not re-bill.
#[derive(Default)]
pub struct WebFetchCache {
    entries: Mutex<HashMap<FetchCacheKey, FetchCacheEntry>>,
}

impl WebFetchCache {
    fn get(&self, key: &FetchCacheKey) -> Option<FetchCacheEntry> {
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, v| v.fetched_at.elapsed() < FETCH_CACHE_TTL);
        map.get(key).cloned()
    }

    fn insert(&self, key: FetchCacheKey, entry: FetchCacheEntry) {
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, v| v.fetched_at.elapsed() < FETCH_CACHE_TTL);
        if map.len() >= FETCH_CACHE_MAX_ENTRIES && !map.contains_key(&key) {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(key, entry);
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, ts_rs::TS)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiWebToolRequest {
    Search {
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        count: Option<usize>,
        /// Two-letter country code for regional results (Jina `gl`, e.g. `us`, `ru`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        country: Option<String>,
        /// Language code for search results (Jina `hl`, e.g. `en`, `ru`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        language: Option<String>,
        /// City or region name for localized search (e.g. `Moscow, Russia`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        location: Option<String>,
        /// 1-based search results page number.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        page: Option<usize>,
        /// Restrict search results to a single domain or URL prefix (Jina `X-Site`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        site: Option<String>,
    },
    Fetch {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        max_characters: Option<usize>,
        /// The character the returned page starts at, to read on after a cut
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        offset: Option<usize>,
        /// Preferred browser locale for rendering the page (Jina `X-Locale`, e.g. `en-US`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        locale: Option<String>,
    },
}

impl AiWebToolRequest {
    /// The name the model calls the tool by.
    pub fn tool_name(&self) -> &'static str {
        match self {
            Self::Search { .. } => "web_search",
            Self::Fetch { .. } => "web_fetch",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchResultItem {
    pub title: String,
    pub url: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub content: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, ts_rs::TS)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiWebToolOutput {
    Search {
        results: Vec<WebSearchResultItem>,
    },
    Fetch {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        /// The page from `offset`, at most `maxCharacters` long
        content: String,
        offset: usize,
        total_characters: usize,
    },
}

#[derive(Deserialize)]
struct JinaSearchEnvelope {
    #[serde(default)]
    data: Option<Vec<JinaSearchItem>>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Deserialize)]
struct JinaSearchItem {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    description: Option<String>,
}

#[derive(Deserialize)]
struct JinaReaderEnvelope {
    #[serde(default)]
    data: Option<JinaReaderData>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Deserialize)]
struct JinaReaderData {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    content: Option<String>,
}

#[derive(Serialize)]
struct JinaSearchPayload {
    q: String,
    num: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    gl: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hl: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<usize>,
}

struct PreparedSearch {
    payload: JinaSearchPayload,
    site: Option<HeaderValue>,
}

struct PreparedFetch {
    url: url::Url,
    offset: usize,
    limit: usize,
    locale: Option<HeaderValue>,
}

fn format_jina_http_error(
    service: &str,
    status: reqwest::StatusCode,
    body_text: &str,
    secret_present: bool,
) -> AppError {
    let code = status.as_u16();
    if code == 429 {
        let hint = if secret_present {
            "Please check your Jina AI plan or quota limits, or try again later."
        } else {
            "Rate limit exceeded on the shared free tier. Please add a Jina API key in LLM settings or try again later."
        };
        AppError::Failed(format!("{service} rate limit exceeded (HTTP 429). {hint}"))
    } else if code == 401 || code == 403 {
        let hint = if secret_present {
            "Please check your Jina API key in LLM settings."
        } else {
            "This request may require a Jina API key. Please add one in LLM settings."
        };
        AppError::Failed(format!(
            "{service} authentication failed (HTTP {code}). {hint}"
        ))
    } else if code == 404 {
        AppError::Failed(format!("{service} resource not found (HTTP 404)."))
    } else {
        let trimmed = body_text.trim();
        if is_html_body(trimmed) || trimmed.is_empty() {
            AppError::Failed(format!("{service} failed with HTTP {code}"))
        } else {
            let snippet: String = trimmed.chars().take(200).collect();
            AppError::Failed(format!("{service} failed with HTTP {code}: {snippet}"))
        }
    }
}

fn non_empty_trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_country(value: Option<String>) -> Result<Option<String>, AppError> {
    let Some(raw) = non_empty_trimmed(value) else {
        return Ok(None);
    };
    if raw.len() != 2 || !raw.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err(AppError::InvalidInput(
            "Country code must be a 2-letter ISO code (e.g. us, ru)".into(),
        ));
    }
    Ok(Some(raw.to_ascii_lowercase()))
}

fn parse_language(value: Option<String>) -> Result<Option<String>, AppError> {
    let Some(raw) = non_empty_trimmed(value) else {
        return Ok(None);
    };
    if raw.len() > MAX_LANGUAGE_LEN
        || !raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::InvalidInput(
            "Language code must be a short code like en or ru".into(),
        ));
    }
    Ok(Some(raw))
}

fn parse_location(value: Option<String>) -> Result<Option<String>, AppError> {
    let Some(raw) = non_empty_trimmed(value) else {
        return Ok(None);
    };
    if raw.chars().count() > MAX_LOCATION_LEN || raw.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(format!(
            "Location must be at most {MAX_LOCATION_LEN} characters without control characters"
        )));
    }
    Ok(Some(raw))
}

fn parse_header_token(
    value: Option<String>,
    field: &str,
    max_len: Option<usize>,
) -> Result<Option<HeaderValue>, AppError> {
    let Some(raw) = non_empty_trimmed(value) else {
        return Ok(None);
    };
    if raw.chars().any(char::is_whitespace) || max_len.is_some_and(|max| raw.len() > max) {
        return Err(AppError::InvalidInput(format!(
            "Invalid {field} value: \"{raw}\""
        )));
    }
    let header = HeaderValue::from_str(&raw)
        .map_err(|_| AppError::InvalidInput(format!("Invalid {field} header value")))?;
    Ok(Some(header))
}

fn prepare_search(
    query: String,
    count: Option<usize>,
    country: Option<String>,
    language: Option<String>,
    location: Option<String>,
    page: Option<usize>,
    site: Option<String>,
) -> Result<PreparedSearch, AppError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Search query cannot be empty".into(),
        ));
    }
    if trimmed.chars().count() > MAX_QUERY_LEN {
        return Err(AppError::InvalidInput(format!(
            "Search query is too long (max {MAX_QUERY_LEN} characters)"
        )));
    }

    let num = count
        .unwrap_or(DEFAULT_SEARCH_COUNT)
        .clamp(1, MAX_SEARCH_COUNT);
    let site = site.map(|s| {
        s.trim()
            .strip_prefix("site:")
            .unwrap_or(s.trim())
            .to_string()
    });

    Ok(PreparedSearch {
        payload: JinaSearchPayload {
            q: trimmed.to_string(),
            num,
            gl: parse_country(country)?,
            hl: parse_language(language)?,
            location: parse_location(location)?,
            page: page.map(|p| p.clamp(1, MAX_SEARCH_PAGE)),
        },
        site: parse_header_token(site, "site", None)?,
    })
}

fn prepare_fetch(
    url: String,
    max_characters: Option<usize>,
    offset: Option<usize>,
    locale: Option<String>,
) -> Result<PreparedFetch, AppError> {
    let trimmed = url.trim();
    let parsed = url::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("Invalid URL: {e}")))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(AppError::InvalidInput(
            "URL must start with http:// or https://".into(),
        ));
    }
    Ok(PreparedFetch {
        url: parsed,
        offset: offset.unwrap_or(0),
        limit: max_characters
            .unwrap_or(MAX_FETCH_CHARS)
            .clamp(1, MAX_FETCH_CHARS),
        locale: parse_header_token(locale, "locale", Some(MAX_LOCALE_LEN))?,
    })
}

fn with_auth(req: reqwest::RequestBuilder, secret: Option<&str>) -> reqwest::RequestBuilder {
    match secret.filter(|s| !s.trim().is_empty()) {
        Some(token) => req.header("Authorization", format!("Bearer {token}")),
        None => req,
    }
}

fn build_search_request(
    client: &reqwest::Client,
    secret: Option<&str>,
    prepared: &PreparedSearch,
) -> Result<reqwest::Request, AppError> {
    let body = serde_json::to_vec(&prepared.payload)
        .map_err(|e| AppError::Failed(format!("Failed to serialize Jina search payload: {e}")))?;
    let mut req = client
        .post(JINA_SEARCH_ENDPOINT)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("User-Agent", USER_AGENT)
        .header("X-Respond-With", "no-content")
        .body(body);

    if let Some(site) = &prepared.site {
        req = req.header("X-Site", site);
    }

    with_auth(req, secret)
        .build()
        .map_err(|e| AppError::Failed(format!("Failed to build Jina search request: {e}")))
}

fn build_fetch_request(
    client: &reqwest::Client,
    secret: Option<&str>,
    prepared: &PreparedFetch,
) -> Result<reqwest::Request, AppError> {
    let target_url = format!("https://r.jina.ai/{}", prepared.url.as_str());
    let mut req = client
        .get(&target_url)
        .header("Accept", "application/json")
        .header("User-Agent", USER_AGENT)
        .header("X-Return-Format", "markdown");

    if let Some(locale) = &prepared.locale {
        req = req.header("X-Locale", locale);
    }

    with_auth(req, secret)
        .build()
        .map_err(|e| AppError::Failed(format!("Failed to build Jina reader request: {e}")))
}

fn is_html_body(body: &str) -> bool {
    let start: String = body.trim_start().chars().take(16).collect();
    let start = start.to_ascii_lowercase();
    start.starts_with("<!doctype") || start.starts_with("<html")
}

/// The part of the page the model asked for and the length of the whole page.
fn page_slice(content: &str, offset: usize, limit: usize) -> (String, usize) {
    let total = content.chars().count();
    (content.chars().skip(offset).take(limit).collect(), total)
}

/// Web tool calls in flight, so that the chat can stop them.
#[derive(Default)]
pub struct WebRuns {
    state: Mutex<WebRunsState>,
    fetch_cache: Arc<WebFetchCache>,
}

#[derive(Default)]
struct WebRunsState {
    runs: HashMap<(String, String), Arc<Notify>>,
    early_cancels: HashMap<(String, String), std::time::Instant>,
}

struct WebRunGuard<'a> {
    runs: &'a WebRuns,
    key: (String, String),
}

impl Drop for WebRunGuard<'_> {
    fn drop(&mut self) {
        self.runs.lock().runs.remove(&self.key);
    }
}

impl WebRuns {
    /// Returns the shared TTL cache for fetched web pages.
    pub fn fetch_cache(&self) -> Arc<WebFetchCache> {
        Arc::clone(&self.fetch_cache)
    }

    /// Runs `future` until it ends or `cancel(owner, run_id)` is called.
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
        let notify = Arc::new(Notify::new());
        {
            let mut state = self.lock();
            state
                .early_cancels
                .retain(|_, at| at.elapsed() < EARLY_CANCEL_TTL);
            if state.early_cancels.remove(&key).is_some() {
                return Err(AppError::Failed("The tool call was cancelled".into()));
            }
            if state.runs.contains_key(&key) {
                return Err(AppError::invalid_input(format!(
                    "Web tool run \"{run_id}\" is already in flight"
                )));
            }
            state.runs.insert(key.clone(), notify.clone());
        }
        let _guard = WebRunGuard { runs: self, key };
        tokio::select! {
            result = future => result,
            () = notify.notified() => Err(AppError::Failed("The tool call was cancelled".into())),
        }
    }

    /// Stops a run; records an early cancel if the run has not registered yet.
    pub fn cancel(&self, owner: &str, run_id: &str) -> bool {
        let key = (owner.to_string(), run_id.to_string());
        let mut state = self.lock();
        state
            .early_cancels
            .retain(|_, at| at.elapsed() < EARLY_CANCEL_TTL);
        match state.runs.remove(&key) {
            Some(notify) => {
                notify.notify_one();
                true
            }
            None => {
                state.early_cancels.insert(key, std::time::Instant::now());
                false
            }
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, WebRunsState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

async fn read_bounded_text(
    mut response: reqwest::Response,
    label: &str,
) -> Result<String, AppError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| AppError::Failed(format!("Failed to read {label} response: {e}")))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_WEB_RESPONSE_BYTES {
            return Err(AppError::ResourceLimit(format!(
                "{label} response exceeds {MAX_WEB_RESPONSE_BYTES} bytes"
            )));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Deserialize)]
struct BillingErrorEnvelope {
    #[serde(default)]
    code: Option<String>,
}

#[derive(Deserialize)]
struct BillingSearchResponse {
    results: Vec<WebSearchResultItem>,
}

#[derive(Deserialize)]
struct BillingFetchResponse {
    url: String,
    #[serde(default)]
    title: Option<String>,
    content: String,
}

fn map_billing_error(status: reqwest::StatusCode, body_text: &str) -> WebRunError {
    let http_code = status.as_u16();
    let code = serde_json::from_str::<BillingErrorEnvelope>(body_text)
        .ok()
        .and_then(|env| env.code);
    let message = match code.as_deref() {
        Some("INSUFFICIENT_CREDITS") => {
            "Insufficient credits for web search/fetch. Please top up your balance.".to_string()
        }
        Some("ENTITLEMENT_DENIED") => {
            "Web search/fetch is not available on your current plan.".to_string()
        }
        Some("RATE_LIMITED") | Some("PROVIDER_RATE_LIMITED") => {
            "Web search/fetch rate limit exceeded. Please try again later.".to_string()
        }
        Some("BYOK_PROVIDER_AUTH_FAILED") => {
            "Authentication failed with your web search API key. Please check your Jina AI key."
                .to_string()
        }
        Some("BYOK_PROVIDER_QUOTA_EXCEEDED") => {
            "Your web search provider quota has been exceeded.".to_string()
        }
        Some("MODEL_NOT_FOUND") => {
            "No web search/fetch model is configured in Billing.".to_string()
        }
        Some("PROVIDER_FAILED") => {
            "The web search provider failed to respond. Please try again later.".to_string()
        }
        Some(other) => format!("Web tool failed via Billing ({other}, HTTP {http_code})."),
        None => format!("Web tool failed via Billing (HTTP {http_code})."),
    };
    WebRunError {
        error: AppError::Failed(message),
        billing_unauthorized: http_code == 401,
    }
}

fn billing_endpoint(base_url: &str, path: &str) -> String {
    format!("{}/{path}", base_url.trim().trim_end_matches('/'))
}

fn new_idempotency_key(prefix: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{prefix}_{nanos}")
}

fn build_billing_search_request(
    client: &reqwest::Client,
    route: &BillingWebRoute,
    prepared: &PreparedSearch,
) -> Result<reqwest::Request, AppError> {
    let site = prepared
        .site
        .as_ref()
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let mut payload = serde_json::json!({
        "query": prepared.payload.q,
        "count": prepared.payload.num,
    });
    if let Some(country) = &prepared.payload.gl {
        payload["country"] = serde_json::Value::String(country.clone());
    }
    if let Some(language) = &prepared.payload.hl {
        payload["language"] = serde_json::Value::String(language.clone());
    }
    if let Some(location) = &prepared.payload.location {
        payload["location"] = serde_json::Value::String(location.clone());
    }
    if let Some(page) = prepared.payload.page {
        payload["page"] = serde_json::Value::Number(page.into());
    }
    if let Some(site) = site {
        payload["site"] = serde_json::Value::String(site);
    }

    let body = serde_json::to_vec(&payload)
        .map_err(|e| AppError::Failed(format!("Failed to serialize billing web search payload: {e}")))?;
    let mut req = client
        .post(billing_endpoint(&route.base_url, "web/search"))
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("User-Agent", USER_AGENT)
        .header("Authorization", format!("Bearer {}", route.access_token))
        .header("Idempotency-Key", new_idempotency_key("web_s"))
        .body(body);
    if let Some(key) = route.byok_jina_key.as_deref().filter(|k| !k.trim().is_empty()) {
        req = req
            .header("x-billing-byok-mode", "auto")
            .header("x-byok-api-key", key);
    }
    req.build()
        .map_err(|e| AppError::Failed(format!("Failed to build billing web search request: {e}")))
}

fn build_billing_fetch_request(
    client: &reqwest::Client,
    route: &BillingWebRoute,
    prepared: &PreparedFetch,
) -> Result<reqwest::Request, AppError> {
    let locale = prepared
        .locale
        .as_ref()
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let mut payload = serde_json::json!({
        "url": prepared.url.as_str(),
    });
    if let Some(locale) = locale {
        payload["locale"] = serde_json::Value::String(locale);
    }
    let body = serde_json::to_vec(&payload)
        .map_err(|e| AppError::Failed(format!("Failed to serialize billing web fetch payload: {e}")))?;
    let mut req = client
        .post(billing_endpoint(&route.base_url, "web/fetch"))
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("User-Agent", USER_AGENT)
        .header("Authorization", format!("Bearer {}", route.access_token))
        .header("Idempotency-Key", new_idempotency_key("web_f"))
        .body(body);
    if let Some(key) = route.byok_jina_key.as_deref().filter(|k| !k.trim().is_empty()) {
        req = req
            .header("x-billing-byok-mode", "auto")
            .header("x-byok-api-key", key);
    }
    req.build()
        .map_err(|e| AppError::Failed(format!("Failed to build billing web fetch request: {e}")))
}

pub async fn run_with_route(
    billing_route: Option<&BillingWebRoute>,
    direct_secret: Option<&str>,
    cache: Option<&WebFetchCache>,
    request: AiWebToolRequest,
) -> Result<AiWebToolOutput, WebRunError> {
    let client = crate::services::net::client_builder()
        .timeout(WEB_TIMEOUT)
        .build()
        .map_err(|e| AppError::Failed(format!("Failed to build HTTP client: {e}")))?;
    match billing_route {
        Some(route) => {
            run_billing_with_client(&client, route, cache, request, |req| client.execute(req))
                .await
        }
        None => run_with_client_and_cache(&client, direct_secret, cache, request, |req| {
            client.execute(req)
        })
        .await
        .map_err(WebRunError::from),
    }
}

#[cfg(test)]
pub async fn run(
    secret: Option<&str>,
    request: AiWebToolRequest,
) -> Result<AiWebToolOutput, AppError> {
    let client = crate::services::net::client_builder()
        .timeout(WEB_TIMEOUT)
        .build()
        .map_err(|e| AppError::Failed(format!("Failed to build HTTP client: {e}")))?;
    run_with_client(&client, secret, request, |request| client.execute(request)).await
}

async fn run_billing_with_client<F>(
    client: &reqwest::Client,
    route: &BillingWebRoute,
    cache: Option<&WebFetchCache>,
    request: AiWebToolRequest,
    execute: impl FnOnce(reqwest::Request) -> F,
) -> Result<AiWebToolOutput, WebRunError>
where
    F: std::future::Future<Output = Result<reqwest::Response, reqwest::Error>>,
{
    match request {
        AiWebToolRequest::Search {
            query,
            count,
            country,
            language,
            location,
            page,
            site,
        } => {
            let prepared = prepare_search(query, count, country, language, location, page, site)?;
            let count = prepared.payload.num;
            let req = build_billing_search_request(client, route, &prepared)?;
            let response = execute(req)
                .await
                .map_err(|e| AppError::Failed(format!("Billing web search request failed: {e}")))?;
            let status = response.status();
            let body_text = read_bounded_text(response, "Billing web search").await?;
            if !status.is_success() {
                return Err(map_billing_error(status, &body_text));
            }
            let parsed: BillingSearchResponse = serde_json::from_str(&body_text).map_err(|_| {
                AppError::Failed("Failed to parse search response from Billing".into())
            })?;
            let results = parsed.results.into_iter().take(count).collect();
            Ok(AiWebToolOutput::Search { results })
        }
        AiWebToolRequest::Fetch {
            url,
            max_characters,
            offset,
            locale,
        } => {
            let prepared = prepare_fetch(url, max_characters, offset, locale)?;
            let cache_key = FetchCacheKey {
                url: prepared.url.as_str().to_string(),
                locale: prepared
                    .locale
                    .as_ref()
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string),
                route_scope: format!("billing:{}", route.base_url.trim().trim_end_matches('/')),
            };
            if let Some(entry) = cache.and_then(|c| c.get(&cache_key)) {
                let (content, total_characters) =
                    page_slice(&entry.content, prepared.offset, prepared.limit);
                return Ok(AiWebToolOutput::Fetch {
                    url: entry.url,
                    title: entry.title,
                    content,
                    offset: prepared.offset,
                    total_characters,
                });
            }
            let req = build_billing_fetch_request(client, route, &prepared)?;
            let response = execute(req)
                .await
                .map_err(|e| AppError::Failed(format!("Billing web fetch request failed: {e}")))?;
            let status = response.status();
            let body_text = read_bounded_text(response, "Billing web fetch").await?;
            if !status.is_success() {
                return Err(map_billing_error(status, &body_text));
            }
            let parsed: BillingFetchResponse = serde_json::from_str(&body_text).map_err(|_| {
                AppError::Failed("Failed to parse fetch response from Billing".into())
            })?;
            if let Some(c) = cache {
                c.insert(
                    cache_key,
                    FetchCacheEntry {
                        url: parsed.url.clone(),
                        title: parsed.title.clone(),
                        content: parsed.content.clone(),
                        fetched_at: std::time::Instant::now(),
                    },
                );
            }
            let (content, total_characters) =
                page_slice(&parsed.content, prepared.offset, prepared.limit);
            Ok(AiWebToolOutput::Fetch {
                url: parsed.url,
                title: parsed.title,
                content,
                offset: prepared.offset,
                total_characters,
            })
        }
    }
}

#[cfg(test)]
async fn run_with_client<F>(
    client: &reqwest::Client,
    secret: Option<&str>,
    request: AiWebToolRequest,
    execute: impl FnOnce(reqwest::Request) -> F,
) -> Result<AiWebToolOutput, AppError>
where
    F: std::future::Future<Output = Result<reqwest::Response, reqwest::Error>>,
{
    run_with_client_and_cache(client, secret, None, request, execute).await
}

async fn run_with_client_and_cache<F>(
    client: &reqwest::Client,
    secret: Option<&str>,
    cache: Option<&WebFetchCache>,
    request: AiWebToolRequest,
    execute: impl FnOnce(reqwest::Request) -> F,
) -> Result<AiWebToolOutput, AppError>
where
    F: std::future::Future<Output = Result<reqwest::Response, reqwest::Error>>,
{
    let has_secret = secret.map(|s| !s.trim().is_empty()).unwrap_or(false);

    match request {
        AiWebToolRequest::Search {
            query,
            count,
            country,
            language,
            location,
            page,
            site,
        } => {
            let prepared = prepare_search(query, count, country, language, location, page, site)?;
            let count = prepared.payload.num;
            let req = build_search_request(client, secret, &prepared)?;

            let response = execute(req)
                .await
                .map_err(|e| AppError::Failed(format!("Jina search request failed: {e}")))?;

            let status = response.status();
            let body_text = read_bounded_text(response, "Jina search").await?;

            if !status.is_success() {
                return Err(format_jina_http_error(
                    "Jina search",
                    status,
                    &body_text,
                    has_secret,
                ));
            }

            if let Ok(envelope) = serde_json::from_str::<JinaSearchEnvelope>(&body_text) {
                if let Some(items) = envelope.data {
                    let results = items
                        .into_iter()
                        .take(count)
                        .map(|item| {
                            let description = item.description.unwrap_or_default();
                            let truncated_desc =
                                if description.chars().count() > MAX_SEARCH_SNIPPET_LEN {
                                    let t: String =
                                        description.chars().take(MAX_SEARCH_SNIPPET_LEN).collect();
                                    format!("{t}...")
                                } else {
                                    description
                                };
                            WebSearchResultItem {
                                title: item.title.unwrap_or_default(),
                                url: item.url.unwrap_or_default(),
                                description: truncated_desc,
                                content: None,
                            }
                        })
                        .collect();
                    return Ok(AiWebToolOutput::Search { results });
                }
                if let Some(msg) = envelope.message {
                    return Err(AppError::Failed(format!("Jina search error: {msg}")));
                }
            }

            Err(AppError::Failed(
                "Failed to parse search response from Jina AI".into(),
            ))
        }
        AiWebToolRequest::Fetch {
            url,
            max_characters,
            offset,
            locale,
        } => {
            let prepared = prepare_fetch(url, max_characters, offset, locale)?;
            let cache_key = FetchCacheKey {
                url: prepared.url.as_str().to_string(),
                locale: prepared
                    .locale
                    .as_ref()
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string),
                route_scope: "direct:jina".to_string(),
            };
            if let Some(entry) = cache.and_then(|c| c.get(&cache_key)) {
                let (content, total_characters) =
                    page_slice(&entry.content, prepared.offset, prepared.limit);
                return Ok(AiWebToolOutput::Fetch {
                    url: entry.url,
                    title: entry.title,
                    content,
                    offset: prepared.offset,
                    total_characters,
                });
            }
            let req = build_fetch_request(client, secret, &prepared)?;

            let response = execute(req)
                .await
                .map_err(|e| AppError::Failed(format!("Jina reader request failed: {e}")))?;

            let status = response.status();
            let body_text = read_bounded_text(response, "Jina reader").await?;

            if !status.is_success() {
                return Err(format_jina_http_error(
                    "Jina reader",
                    status,
                    &body_text,
                    has_secret,
                ));
            }

            let fallback_url = prepared.url.as_str().to_string();
            let offset = prepared.offset;
            let limit = prepared.limit;

            if let Ok(envelope) = serde_json::from_str::<JinaReaderEnvelope>(&body_text) {
                if let Some(data) = envelope.data {
                    let full_content = data.content.unwrap_or_default();
                    let resolved_url = data.url.unwrap_or(fallback_url);
                    if let Some(c) = cache {
                        c.insert(
                            cache_key,
                            FetchCacheEntry {
                                url: resolved_url.clone(),
                                title: data.title.clone(),
                                content: full_content.clone(),
                                fetched_at: std::time::Instant::now(),
                            },
                        );
                    }
                    let (content, total_characters) = page_slice(&full_content, offset, limit);
                    return Ok(AiWebToolOutput::Fetch {
                        url: resolved_url,
                        title: data.title,
                        content,
                        offset,
                        total_characters,
                    });
                }
                if let Some(msg) = envelope.message {
                    return Err(AppError::Failed(format!("Jina reader error: {msg}")));
                }
            }

            // Fallback for a plain Markdown response; an HTML page is an error page
            let trimmed_body = body_text.trim();
            if is_html_body(trimmed_body) {
                return Err(AppError::Failed(
                    "Jina reader returned an unexpected HTML page instead of article content"
                        .into(),
                ));
            }

            if let Some(c) = cache {
                c.insert(
                    cache_key,
                    FetchCacheEntry {
                        url: fallback_url.clone(),
                        title: None,
                        content: trimmed_body.to_string(),
                        fetched_at: std::time::Instant::now(),
                    },
                );
            }
            let (content, total_characters) = page_slice(trimmed_body, offset, limit);
            Ok(AiWebToolOutput::Fetch {
                url: fallback_url,
                title: None,
                content,
                offset,
                total_characters,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn run_against_fixture(
        request: AiWebToolRequest,
        body: &'static str,
        inspect: impl FnOnce(&reqwest::Request),
    ) -> AiWebToolOutput {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target =
            reqwest::Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(socket.read_u8().await.unwrap());
            }
            let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
            if let Some(length) = request.lines().find_map(|line| {
                line.strip_prefix("content-length: ")
                    .map(|value| value.parse::<usize>().unwrap())
            }) {
                socket.read_exact(&mut vec![0; length]).await.unwrap();
            }
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        });
        let client = crate::services::net::client_builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap();
        let result = run_with_client(&client, None, request, |mut request| {
            inspect(&request);
            *request.url_mut() = target;
            client.execute(request)
        })
        .await
        .unwrap();
        server.await.unwrap();
        result
    }

    #[tokio::test]
    async fn integration_web_search_limits_the_results_from_the_provider() {
        let result = run_against_fixture(
            AiWebToolRequest::Search {
                query: "  local test  ".into(),
                count: Some(1),
                country: None,
                language: None,
                location: None,
                page: None,
                site: None,
            },
            r#"{"data":[{"title":"First","url":"https://example.test/first","description":"Snippet","content":"Full text"},{"title":"Second"}]}"#,
            |request| {
                assert_eq!(request.url().as_str(), JINA_SEARCH_ENDPOINT);
                assert_eq!(request.method(), reqwest::Method::POST);
                let payload: serde_json::Value = serde_json::from_slice(
                    request.body().unwrap().as_bytes().unwrap(),
                )
                .unwrap();
                assert_eq!(payload["q"], "local test");
                assert_eq!(payload["num"], 1);
            },
        )
        .await;
        let AiWebToolOutput::Search { results } = result else {
            panic!("Expected search results");
        };
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "First");
        assert_eq!(results[0].description, "Snippet");
        assert_eq!(results[0].content, None);
    }

    #[tokio::test]
    async fn integration_web_fetch_pages_a_reader_response() {
        let result = run_against_fixture(
            AiWebToolRequest::Fetch {
                url: "https://example.test/article".into(),
                max_characters: Some(2),
                offset: Some(1),
                locale: None,
            },
            r#"{"data":{"title":"Fixture","content":"aé🙂z"}}"#,
            |request| {
                assert_eq!(request.url().host_str(), Some("r.jina.ai"));
                assert_eq!(request.headers()["x-return-format"], "markdown");
            },
        )
        .await;
        let AiWebToolOutput::Fetch {
            content,
            offset,
            total_characters,
            ..
        } = result
        else {
            panic!("Expected a page");
        };
        assert_eq!(content, "é🙂");
        assert_eq!(offset, 1);
        assert_eq!(total_characters, 4);
    }

    #[test]
    fn test_prepare_and_build_search_request() {
        let prepared = prepare_search(
            "  rust async  ".into(),
            Some(12),
            Some("RU".into()),
            Some("ru".into()),
            Some("Moscow, Russia".into()),
            Some(2),
            Some("site:doc.rust-lang.org".into()),
        )
        .unwrap();
        assert_eq!(prepared.payload.q, "rust async");
        assert_eq!(prepared.payload.num, 12);
        assert_eq!(prepared.payload.gl.as_deref(), Some("ru"));
        assert_eq!(prepared.payload.hl.as_deref(), Some("ru"));
        assert_eq!(prepared.payload.location.as_deref(), Some("Moscow, Russia"));
        assert_eq!(prepared.payload.page, Some(2));

        let client = crate::services::net::client_builder().build().unwrap();
        let req = build_search_request(&client, Some("secret-key"), &prepared).unwrap();
        assert_eq!(req.method(), reqwest::Method::POST);
        assert_eq!(req.url().as_str(), "https://s.jina.ai/");
        assert_eq!(req.headers().get("X-Respond-With").unwrap(), "no-content");
        assert_eq!(req.headers().get("X-Site").unwrap(), "doc.rust-lang.org");
        assert_eq!(
            req.headers().get("Authorization").unwrap(),
            "Bearer secret-key"
        );
        let body: serde_json::Value =
            serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(
            body,
            serde_json::json!({
                "q": "rust async",
                "num": 12,
                "gl": "ru",
                "hl": "ru",
                "location": "Moscow, Russia",
                "page": 2
            })
        );
    }

    #[test]
    fn test_prepare_search_counts_unicode_characters_not_bytes() {
        let cyrillic_1000 = "я".repeat(MAX_QUERY_LEN);
        assert!(cyrillic_1000.len() > MAX_QUERY_LEN);
        assert!(prepare_search(cyrillic_1000, None, None, None, None, None, None).is_ok());

        let cyrillic_1001 = "я".repeat(MAX_QUERY_LEN + 1);
        assert!(matches!(
            prepare_search(cyrillic_1001, None, None, None, None, None, None),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn test_prepare_and_build_fetch_request_with_locale() {
        let prepared = prepare_fetch(
            "https://example.com/shop".into(),
            None,
            Some(50),
            Some("ru-RU".into()),
        )
        .unwrap();
        let client = crate::services::net::client_builder().build().unwrap();
        let req = build_fetch_request(&client, None, &prepared).unwrap();
        assert_eq!(req.method(), reqwest::Method::GET);
        assert_eq!(
            req.url().as_str(),
            "https://r.jina.ai/https://example.com/shop"
        );
        assert_eq!(req.headers().get("X-Return-Format").unwrap(), "markdown");
        assert_eq!(req.headers().get("X-Locale").unwrap(), "ru-RU");
        assert!(req.headers().get("Authorization").is_none());
    }

    #[test]
    fn fetch_limit_respects_the_output_budget_and_page_cap() {
        let url = "https://example.com";
        for (max_characters, expected) in [(None, 50_000), (Some(60_000), 50_000), (Some(400), 400)]
        {
            let prepared = prepare_fetch(url.into(), max_characters, None, None).unwrap();
            assert_eq!(prepared.limit, expected);
        }
    }

    #[test]
    fn test_parse_jina_search_response() {
        let json = r#"{
            "code": 200,
            "data": [
                {
                    "title": "Rust Programming Language",
                    "url": "https://www.rust-lang.org/",
                    "description": "A language empowering everyone to build reliable and efficient software.",
                    "content": "Rust is blazingly fast and memory-efficient..."
                }
            ]
        }"#;

        let envelope: JinaSearchEnvelope = serde_json::from_str(json).unwrap();
        let items = envelope.data.unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title.as_deref(), Some("Rust Programming Language"));
        assert_eq!(items[0].url.as_deref(), Some("https://www.rust-lang.org/"));
    }

    #[test]
    fn test_parse_jina_reader_response() {
        let json = "{\"code\": 200, \"data\": {\"title\": \"Example Page\", \"url\": \"https://example.com\", \"content\": \"# Hello World\\n\\nThis is a test.\"}}";

        let envelope: JinaReaderEnvelope = serde_json::from_str(json).unwrap();
        let data = envelope.data.unwrap();
        assert_eq!(data.title.as_deref(), Some("Example Page"));
        assert_eq!(
            data.content.as_deref(),
            Some("# Hello World\n\nThis is a test.")
        );
    }

    #[test]
    fn test_page_slice() {
        assert_eq!(page_slice("Hello World", 0, 20), ("Hello World".into(), 11));

        let long = "Привет, это длинный текст";
        assert_eq!(page_slice(long, 0, 10), ("Привет, эт".into(), 25));
        assert_eq!(page_slice(long, 20, 10), ("текст".into(), 25));
        assert_eq!(page_slice(long, 100, 10), (String::new(), 25));
    }

    #[test]
    fn test_is_html_body() {
        assert!(is_html_body("  <!DOCTYPE html><html>"));
        assert!(is_html_body("<HTML>"));
        assert!(!is_html_body("# Title"));
    }

    #[tokio::test]
    async fn test_web_runs_cancel() {
        let runs = Arc::new(WebRuns::default());
        let pending = {
            let runs = runs.clone();
            tokio::spawn(async move {
                runs.run(
                    "main",
                    Some("r1"),
                    std::future::pending::<Result<(), AppError>>(),
                )
                .await
            })
        };
        while !runs
            .lock()
            .runs
            .contains_key(&("main".to_string(), "r1".to_string()))
        {
            tokio::task::yield_now().await;
        }
        assert!(runs.cancel("main", "r1"));
        assert!(pending.await.unwrap().is_err());
        assert!(!runs.cancel("main", "r1"));
        assert!(runs.run("main", Some("r2"), async { Ok(1) }).await.is_ok());
    }

    #[test]
    fn test_format_jina_http_error() {
        let err_429_free = format_jina_http_error(
            "Jina search",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            "rate limit",
            false,
        );
        assert!(err_429_free.to_string().contains("shared free tier"));

        let err_429_paid = format_jina_http_error(
            "Jina search",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            "rate limit",
            true,
        );
        assert!(err_429_paid.to_string().contains("quota limits"));

        let err_401_paid = format_jina_http_error(
            "Jina reader",
            reqwest::StatusCode::UNAUTHORIZED,
            "unauthorized",
            true,
        );
        assert!(err_401_paid
            .to_string()
            .contains("Please check your Jina API key"));

        let err_401_free = format_jina_http_error(
            "Jina search",
            reqwest::StatusCode::UNAUTHORIZED,
            "unauthorized",
            false,
        );
        assert!(err_401_free
            .to_string()
            .contains("Please add one in LLM settings"));

        let err_html = format_jina_http_error(
            "Jina search",
            reqwest::StatusCode::BAD_GATEWAY,
            "<!DOCTYPE html><html><body>Error</body></html>",
            false,
        );
        assert_eq!(err_html.to_string(), "Jina search failed with HTTP 502");
    }

    #[tokio::test]
    async fn test_run_input_validation() {
        // Empty search query
        let res = run(
            None,
            AiWebToolRequest::Search {
                query: "   ".into(),
                count: None,
                country: None,
                language: None,
                location: None,
                page: None,
                site: None,
            },
        )
        .await;
        assert!(matches!(res, Err(AppError::InvalidInput(_))));

        // Invalid country code
        let res = run(
            None,
            AiWebToolRequest::Search {
                query: "rust".into(),
                count: None,
                country: Some("USA".into()),
                language: None,
                location: None,
                page: None,
                site: None,
            },
        )
        .await;
        assert!(matches!(res, Err(AppError::InvalidInput(_))));

        // Invalid site with whitespace
        let res = run(
            None,
            AiWebToolRequest::Search {
                query: "rust".into(),
                count: None,
                country: None,
                language: None,
                location: None,
                page: None,
                site: Some("a.com b.com".into()),
            },
        )
        .await;
        assert!(matches!(res, Err(AppError::InvalidInput(_))));

        // Invalid URL
        let res = run(
            None,
            AiWebToolRequest::Fetch {
                url: "not a url".into(),
                max_characters: None,
                offset: None,
                locale: None,
            },
        )
        .await;
        assert!(matches!(res, Err(AppError::InvalidInput(_))));

        // Non-http(s) scheme
        let res = run(
            None,
            AiWebToolRequest::Fetch {
                url: "ftp://example.com/file.txt".into(),
                max_characters: None,
                offset: None,
                locale: None,
            },
        )
        .await;
        assert!(matches!(res, Err(AppError::InvalidInput(_))));
    }

    #[test]
    fn test_format_jina_http_error_empty_secret() {
        let has_secret = Some("   ")
            .map(|s: &str| !s.trim().is_empty())
            .unwrap_or(false);
        assert!(!has_secret);

        let err = format_jina_http_error(
            "Jina search",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            "rate limit",
            has_secret,
        );
        assert!(err.to_string().contains("shared free tier"));
    }

    #[tokio::test]
    async fn test_billing_web_search_and_byok_headers() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut req_buf = Vec::new();
            while !req_buf.ends_with(b"\r\n\r\n") {
                req_buf.push(socket.read_u8().await.unwrap());
            }
            let headers = String::from_utf8(req_buf).unwrap();
            let lower = headers.to_ascii_lowercase();
            let content_len = lower
                .lines()
                .find_map(|line| {
                    line.strip_prefix("content-length: ")
                        .and_then(|v| v.parse::<usize>().ok())
                })
                .unwrap_or(0);
            let mut body_buf = vec![0u8; content_len];
            socket.read_exact(&mut body_buf).await.unwrap();

            assert!(lower.starts_with("post /api/v1/web/search "));
            assert!(lower.contains("authorization: bearer billing-jwt"));
            assert!(lower.contains("x-billing-byok-mode: auto"));
            assert!(lower.contains("x-byok-api-key: user-jina-key"));
            assert!(lower.contains("idempotency-key: web_s_"));

            let payload: serde_json::Value = serde_json::from_slice(&body_buf).unwrap();
            assert_eq!(payload["query"], "rust");
            assert_eq!(payload["count"], 2);
            assert_eq!(payload["site"], "rust-lang.org");

            let resp_body = r#"{"results":[{"title":"Rust","url":"https://rust-lang.org","description":"Fast"}],"provider":"jina","model":"search","usage":{"tokens":42}}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                resp_body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        });

        let route = BillingWebRoute {
            base_url,
            access_token: "billing-jwt".into(),
            byok_jina_key: Some("user-jina-key".into()),
        };
        let out = run_with_route(
            Some(&route),
            None,
            None,
            AiWebToolRequest::Search {
                query: "rust".into(),
                count: Some(2),
                country: None,
                language: None,
                location: None,
                page: None,
                site: Some("site:rust-lang.org".into()),
            },
        )
        .await
        .unwrap();
        server.await.unwrap();

        match out {
            AiWebToolOutput::Search { results } => {
                assert_eq!(results.len(), 1);
                assert_eq!(results[0].title, "Rust");
            }
            _ => panic!("expected Search output"),
        }
    }

    #[tokio::test]
    async fn test_billing_web_fetch_uses_ttl_cache_for_pagination() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let hit_count = Arc::new(AtomicUsize::new(0));
        let hits = Arc::clone(&hit_count);

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                hits.fetch_add(1, Ordering::SeqCst);
                let mut req_buf = Vec::new();
                while !req_buf.ends_with(b"\r\n\r\n") {
                    req_buf.push(socket.read_u8().await.unwrap());
                }
                let lower = String::from_utf8(req_buf).unwrap().to_ascii_lowercase();
                let content_len = lower
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length: ")
                            .and_then(|v| v.parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                let mut body_buf = vec![0u8; content_len];
                socket.read_exact(&mut body_buf).await.unwrap();

                let resp_body = r#"{"url":"https://example.com/doc","title":"Doc","content":"0123456789abcdefghij","provider":"jina","model":"reader","usage":{"tokens":10}}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });

        let route = BillingWebRoute {
            base_url,
            access_token: "billing-jwt".into(),
            byok_jina_key: None,
        };
        let cache = WebFetchCache::default();

        let first = run_with_route(
            Some(&route),
            None,
            Some(&cache),
            AiWebToolRequest::Fetch {
                url: "https://example.com/doc".into(),
                max_characters: Some(10),
                offset: Some(0),
                locale: Some("en-US".into()),
            },
        )
        .await
        .unwrap();

        let second = run_with_route(
            Some(&route),
            None,
            Some(&cache),
            AiWebToolRequest::Fetch {
                url: "https://example.com/doc".into(),
                max_characters: Some(10),
                offset: Some(10),
                locale: Some("en-US".into()),
            },
        )
        .await
        .unwrap();

        assert_eq!(hit_count.load(Ordering::SeqCst), 1);

        match first {
            AiWebToolOutput::Fetch {
                content,
                offset,
                total_characters,
                ..
            } => {
                assert_eq!(content, "0123456789");
                assert_eq!(offset, 0);
                assert_eq!(total_characters, 20);
            }
            _ => panic!("expected Fetch output"),
        }
        match second {
            AiWebToolOutput::Fetch {
                content,
                offset,
                total_characters,
                ..
            } => {
                assert_eq!(content, "abcdefghij");
                assert_eq!(offset, 10);
                assert_eq!(total_characters, 20);
            }
            _ => panic!("expected Fetch output"),
        }

        // Different locale bypasses the cache key and performs a second request.
        let _third = run_with_route(
            Some(&route),
            None,
            Some(&cache),
            AiWebToolRequest::Fetch {
                url: "https://example.com/doc".into(),
                max_characters: Some(10),
                offset: Some(0),
                locale: Some("ru-RU".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(hit_count.load(Ordering::SeqCst), 2);
        server.abort();
    }

    #[test]
    fn test_map_billing_error() {
        let unauth = map_billing_error(
            reqwest::StatusCode::UNAUTHORIZED,
            r#"{"code":"INVALID_API_KEY"}"#,
        );
        assert!(unauth.billing_unauthorized);

        let credits = map_billing_error(
            reqwest::StatusCode::PAYMENT_REQUIRED,
            r#"{"code":"INSUFFICIENT_CREDITS"}"#,
        );
        assert!(!credits.billing_unauthorized);
        assert!(credits.error.to_string().contains("Insufficient credits"));
    }
}
