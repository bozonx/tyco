//! OAuth 2.0 Authorization Code + PKCE authentication for Billing (RFC 7636, RFC 8252).
//!
//! - `refresh_token` is stored in the OS keyring (`SystemKeychain`) under its own
//!   item id (`auth.billing.refresh_token`), never in `secrets.json` or the webview.
//! - `access_token` lives in memory only and is silently refreshed before expiry.
//! - Logout calls the OIDC revocation endpoint (best-effort) and clears both memory
//!   and the OS keyring.

pub mod account;
pub mod loopback;
pub mod oidc;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::AppHandle;
use tokio::sync::watch;
use ts_rs::TS;

use crate::errors::AppError;
use crate::locks::MutexExt;
use crate::services::secrets::{system_vault, vault_namespace_for_app, SecretVault};

use account::AccountFetchError;
pub use account::BillingAccountInfo;
use loopback::LoopbackServer;
use oidc::{OidcDiscovery, TokenError, TokenResponse};

/// Keyring item id for the Billing OAuth refresh token.
/// Stored separately from `SecretStore` so it is never exposed in `get_secret_statuses`
/// or substituted into outgoing proxy requests.
pub const REFRESH_TOKEN_KEY: &str = "auth.billing.refresh_token";

const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(180);
const ACCESS_TOKEN_REFRESH_SKEW: Duration = Duration::from_secs(60);
const DEFAULT_ACCESS_TOKEN_TTL_SECS: u64 = 3600;
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

const DEFAULT_CLIENT_ID: &str = "tyco";
const DEFAULT_SCOPES: &str = "openid profile email offline_access";
#[cfg(debug_assertions)]
const DEV_DEFAULT_ISSUER: &str = "http://127.0.0.1:8088/default";
#[cfg(debug_assertions)]
const DEV_DEFAULT_AUDIENCE: &str = "default";
#[cfg(debug_assertions)]
const DEV_DEFAULT_BILLING_API_URL: &str = "http://localhost:3010/api/v1";

#[derive(Debug, Clone)]
pub struct BillingAuthConfig {
    pub issuer: String,
    pub client_id: String,
    pub audience: Option<String>,
    pub scopes: String,
    /// Empty means an ephemeral port (`127.0.0.1:0`, RFC 8252 §7.3).
    pub redirect_ports: Vec<u16>,
    pub billing_api_url: String,
}

fn resolve_env_value(runtime_key: &str, compile_time: Option<&'static str>) -> Option<String> {
    let runtime = std::env::var(runtime_key)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if runtime.is_some() {
        return runtime;
    }
    compile_time
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

impl BillingAuthConfig {
    pub fn from_env() -> Self {
        #[cfg(debug_assertions)]
        let issuer = resolve_env_value("TYCO_OIDC_ISSUER", option_env!("TYCO_OIDC_ISSUER"))
            .unwrap_or_else(|| String::from(DEV_DEFAULT_ISSUER));
        #[cfg(not(debug_assertions))]
        let issuer = resolve_env_value("TYCO_OIDC_ISSUER", option_env!("TYCO_OIDC_ISSUER"))
            .unwrap_or_default();

        #[cfg(debug_assertions)]
        let audience = resolve_env_value("TYCO_OIDC_AUDIENCE", option_env!("TYCO_OIDC_AUDIENCE"))
            .or_else(|| Some(String::from(DEV_DEFAULT_AUDIENCE)));
        #[cfg(not(debug_assertions))]
        let audience = resolve_env_value("TYCO_OIDC_AUDIENCE", option_env!("TYCO_OIDC_AUDIENCE"));

        #[cfg(debug_assertions)]
        let billing_api_url =
            resolve_env_value("TYCO_BILLING_API_URL", option_env!("TYCO_BILLING_API_URL"))
                .unwrap_or_else(|| String::from(DEV_DEFAULT_BILLING_API_URL));
        #[cfg(not(debug_assertions))]
        let billing_api_url =
            resolve_env_value("TYCO_BILLING_API_URL", option_env!("TYCO_BILLING_API_URL"))
                .unwrap_or_default();

        let client_id =
            resolve_env_value("TYCO_OIDC_CLIENT_ID", option_env!("TYCO_OIDC_CLIENT_ID"))
                .unwrap_or_else(|| String::from(DEFAULT_CLIENT_ID));
        let scopes = resolve_env_value("TYCO_OIDC_SCOPES", option_env!("TYCO_OIDC_SCOPES"))
            .unwrap_or_else(|| String::from(DEFAULT_SCOPES));
        let redirect_ports = resolve_env_value(
            "TYCO_OIDC_REDIRECT_PORTS",
            option_env!("TYCO_OIDC_REDIRECT_PORTS"),
        )
        .map(|raw| parse_redirect_ports(&raw))
        .unwrap_or_default();

        Self {
            issuer,
            client_id,
            audience,
            scopes,
            redirect_ports,
            billing_api_url,
        }
    }

    pub fn is_configured(&self) -> bool {
        !self.issuer.trim().is_empty() && !self.client_id.trim().is_empty()
    }
}

pub fn parse_redirect_ports(raw: &str) -> Vec<u16> {
    raw.split(',')
        .filter_map(|part| part.trim().parse::<u16>().ok())
        .filter(|port| *port > 0)
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum BillingAuthState {
    SignedOut,
    SigningIn,
    SignedIn,
    VaultUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BillingAuthStatus {
    pub state: BillingAuthState,
    pub account: Option<BillingAccountInfo>,
    pub is_configured: bool,
}

#[derive(Default)]
struct SessionState {
    access_token: Option<String>,
    id_token: Option<String>,
    expires_at: Option<Instant>,
    account: Option<BillingAccountInfo>,
    discovery: Option<OidcDiscovery>,
    is_signing_in: bool,
    force_login_prompt: bool,
}

pub struct BillingAuthService {
    config: BillingAuthConfig,
    client: reqwest::Client,
    vault: Option<Arc<dyn SecretVault>>,
    session: tokio::sync::Mutex<SessionState>,
    sign_in_cancel: Mutex<Option<(u64, watch::Sender<bool>)>>,
    next_sign_in_id: AtomicU64,
}

impl BillingAuthService {
    pub fn load_for_app(app: &AppHandle) -> Result<Self, AppError> {
        let namespace = vault_namespace_for_app(app)?;
        let vault = system_vault(namespace).map(Arc::from);
        let config = BillingAuthConfig::from_env();
        Self::new(config, vault)
    }

    pub fn new(
        config: BillingAuthConfig,
        vault: Option<Arc<dyn SecretVault>>,
    ) -> Result<Self, AppError> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .map_err(|error| {
                AppError::ServiceUnavailable(format!("Could not create HTTP client: {error}"))
            })?;
        Ok(Self {
            config,
            client,
            vault,
            session: tokio::sync::Mutex::new(SessionState::default()),
            sign_in_cancel: Mutex::new(None),
            next_sign_in_id: AtomicU64::new(0),
        })
    }

    /// Quick credential check for `get_secret_statuses`.
    pub async fn has_credentials(&self) -> bool {
        if !self.config.is_configured() {
            return false;
        }
        let has_access = {
            let session = self.session.lock().await;
            session.access_token.is_some()
        };
        if has_access {
            return true;
        }
        self.read_refresh_token().await.ok().flatten().is_some()
    }

    pub async fn status(&self) -> BillingAuthStatus {
        let is_configured = self.config.is_configured();
        let (is_signing_in, has_access, account) = {
            let session = self.session.lock().await;
            (
                session.is_signing_in,
                session.access_token.is_some(),
                session.account.clone(),
            )
        };
        if is_signing_in {
            return BillingAuthStatus {
                state: BillingAuthState::SigningIn,
                account,
                is_configured,
            };
        }
        if !is_configured {
            return BillingAuthStatus {
                state: BillingAuthState::SignedOut,
                account: None,
                is_configured: false,
            };
        }
        if has_access {
            return BillingAuthStatus {
                state: BillingAuthState::SignedIn,
                account,
                is_configured,
            };
        }
        if self.vault.is_none() {
            return BillingAuthStatus {
                state: BillingAuthState::VaultUnavailable,
                account: None,
                is_configured,
            };
        }
        match self.read_refresh_token().await {
            Ok(Some(_)) => BillingAuthStatus {
                state: BillingAuthState::SignedIn,
                account,
                is_configured,
            },
            Ok(None) => BillingAuthStatus {
                state: BillingAuthState::SignedOut,
                account: None,
                is_configured,
            },
            Err(error) => {
                log::warn!("Could not read billing refresh token from keychain: {error}");
                BillingAuthStatus {
                    state: BillingAuthState::VaultUnavailable,
                    account: None,
                    is_configured,
                }
            }
        }
    }

    /// Starts Authorization Code + PKCE in the system browser via `open_browser`.
    pub async fn sign_in(
        &self,
        open_browser: impl FnOnce(&str) -> Result<(), AppError>,
    ) -> Result<BillingAuthStatus, AppError> {
        if !self.config.is_configured() {
            return Err(AppError::InvalidInput(String::from(
                "Billing sign-in is not configured",
            )));
        }
        if self.vault.is_none() {
            return Err(AppError::ServiceUnavailable(String::from(
                "The system keychain is unavailable, so sign-in cannot be stored",
            )));
        }

        // Cancel any previous in-flight sign-in attempt.
        let attempt_id = self.next_sign_in_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (cancel_tx, cancel_rx) = watch::channel(false);
        {
            let mut slot = self.sign_in_cancel.locked();
            if let Some((_, previous)) = slot.replace((attempt_id, cancel_tx)) {
                let _ = previous.send(true);
            }
        }
        {
            let mut session = self.session.lock().await;
            session.is_signing_in = true;
        }

        let result = self.run_sign_in(open_browser, cancel_rx).await;

        let is_current = {
            let mut slot = self.sign_in_cancel.locked();
            if slot.as_ref().map(|(id, _)| *id) == Some(attempt_id) {
                *slot = None;
                true
            } else {
                false
            }
        };
        if is_current {
            let mut session = self.session.lock().await;
            session.is_signing_in = false;
        }

        result
    }

    async fn run_sign_in(
        &self,
        open_browser: impl FnOnce(&str) -> Result<(), AppError>,
        cancel_rx: watch::Receiver<bool>,
    ) -> Result<BillingAuthStatus, AppError> {
        let discovery = oidc::discover(&self.client, &self.config.issuer).await?;

        let loopback = LoopbackServer::bind(&self.config.redirect_ports).await?;
        let redirect_uri = loopback.redirect_uri();
        let force_login = {
            let session = self.session.lock().await;
            session.force_login_prompt
        };
        let auth_req = oidc::build_authorize_request(
            &discovery,
            &self.config,
            &redirect_uri,
            force_login.then_some("login"),
        )?;

        open_browser(&auth_req.authorize_url)?;

        let code = loopback
            .wait_for_callback(auth_req.csrf_state.secret(), SIGN_IN_TIMEOUT, cancel_rx)
            .await?;

        let tokens = oidc::exchange_code(
            &self.client,
            &discovery,
            &self.config.client_id,
            &code,
            &redirect_uri,
            auth_req.pkce_verifier,
            &auth_req.nonce,
            self.config.audience.as_deref(),
        )
        .await?;

        if let Some(refresh_token) = tokens
            .refresh_token
            .as_deref()
            .filter(|v| !v.trim().is_empty())
        {
            self.write_refresh_token(refresh_token).await?;
        } else {
            log::warn!(
                "OIDC token response did not include a refresh_token; session will not persist across restarts"
            );
        }

        let account = self
            .fetch_account_best_effort(&tokens.access_token, tokens.id_token.as_deref())
            .await;

        {
            let mut session = self.session.lock().await;
            apply_tokens(&mut session, tokens);
            session.discovery = Some(discovery);
            session.account = account.clone();
            session.is_signing_in = false;
            session.force_login_prompt = false;
        }

        Ok(BillingAuthStatus {
            state: BillingAuthState::SignedIn,
            account,
            is_configured: true,
        })
    }

    pub fn cancel_sign_in(&self) {
        if let Some((_, tx)) = self.sign_in_cancel.locked().as_ref() {
            let _ = tx.send(true);
        }
    }

    /// Returns a valid `access_token`, silently refreshing it with `refresh_token` if expired.
    /// Single-flight under the session mutex.
    pub async fn get_valid_access_token(&self) -> Result<Option<String>, AppError> {
        let mut session = self.session.lock().await;
        if let (Some(token), Some(expires_at)) = (&session.access_token, session.expires_at) {
            if Instant::now() + ACCESS_TOKEN_REFRESH_SKEW < expires_at {
                return Ok(Some(token.clone()));
            }
        }
        self.refresh_under_lock(&mut session).await
    }

    /// Forces a token refresh after an upstream `401` for `rejected_token`.
    /// If another task already rotated the token while waiting for the lock,
    /// returns that newer token without issuing a duplicate refresh request.
    pub async fn force_refresh_access_token(
        &self,
        rejected_token: &str,
    ) -> Result<Option<String>, AppError> {
        let mut session = self.session.lock().await;
        if let (Some(current), Some(expires_at)) = (&session.access_token, session.expires_at) {
            if current != rejected_token && Instant::now() + ACCESS_TOKEN_REFRESH_SKEW < expires_at
            {
                return Ok(Some(current.clone()));
            }
        }
        session.access_token = None;
        session.expires_at = None;
        self.refresh_under_lock(&mut session).await
    }

    async fn refresh_under_lock(
        &self,
        session: &mut SessionState,
    ) -> Result<Option<String>, AppError> {
        let Some(refresh_token) = self.read_refresh_token().await? else {
            session.access_token = None;
            session.expires_at = None;
            session.account = None;
            return Ok(None);
        };

        if !self.config.is_configured() {
            return Ok(None);
        }

        let discovery = match session.discovery.clone() {
            Some(cached) => cached,
            None => {
                let fetched = oidc::discover(&self.client, &self.config.issuer).await?;
                session.discovery = Some(fetched.clone());
                fetched
            }
        };

        let refreshed = oidc::refresh_tokens(
            &self.client,
            &discovery,
            &self.config.client_id,
            &refresh_token,
            self.config.audience.as_deref(),
        )
        .await;

        match refreshed {
            Ok(tokens) => {
                if let Some(next_refresh) = tokens
                    .refresh_token
                    .as_deref()
                    .filter(|v| !v.trim().is_empty())
                {
                    if let Err(error) = self.write_refresh_token(next_refresh).await {
                        log::warn!("Could not persist rotated billing refresh token: {error}");
                    }
                }
                let access = tokens.access_token.clone();
                apply_tokens(session, tokens);
                Ok(Some(access))
            }
            Err(TokenError::InvalidGrant(message)) => {
                log::warn!("Billing refresh token rejected; clearing session: {message}");
                if let Err(error) = self.delete_refresh_token().await {
                    log::warn!("Could not delete rejected billing refresh token: {error}");
                }
                session.access_token = None;
                session.expires_at = None;
                session.account = None;
                Ok(None)
            }
            Err(TokenError::Other(error)) => Err(error),
        }
    }

    pub async fn refresh_account(&self) -> Result<BillingAuthStatus, AppError> {
        let Some(mut access_token) = self.get_valid_access_token().await? else {
            return Ok(self.status().await);
        };
        if self.config.billing_api_url.trim().is_empty() {
            return Ok(self.status().await);
        }
        let id_token = {
            let session = self.session.lock().await;
            session.id_token.clone()
        };
        let account = match account::fetch_account_info(
            &self.client,
            &self.config.billing_api_url,
            &access_token,
            id_token.as_deref(),
        )
        .await
        {
            Ok(info) => info,
            Err(AccountFetchError::Unauthorized) => {
                let Some(fresh_token) = self.force_refresh_access_token(&access_token).await?
                else {
                    return Ok(self.status().await);
                };
                access_token = fresh_token;
                let fresh_id_token = {
                    let session = self.session.lock().await;
                    session.id_token.clone()
                };
                match account::fetch_account_info(
                    &self.client,
                    &self.config.billing_api_url,
                    &access_token,
                    fresh_id_token.as_deref(),
                )
                .await
                {
                    Ok(info) => info,
                    Err(AccountFetchError::Unauthorized) => {
                        let mut session = self.session.lock().await;
                        if session.access_token.as_deref() == Some(access_token.as_str()) {
                            session.access_token = None;
                            session.id_token = None;
                            session.expires_at = None;
                        }
                        return Err(AppError::from(AccountFetchError::Unauthorized));
                    }
                    Err(AccountFetchError::Other(error)) => return Err(error),
                }
            }
            Err(AccountFetchError::Other(error)) => return Err(error),
        };
        {
            let mut session = self.session.lock().await;
            if session.access_token.as_deref() != Some(access_token.as_str()) {
                drop(session);
                return Ok(self.status().await);
            }
            session.account = Some(account.clone());
        }
        Ok(BillingAuthStatus {
            state: BillingAuthState::SignedIn,
            account: Some(account),
            is_configured: self.config.is_configured(),
        })
    }

    /// Revokes the stored refresh token at the IdP (best-effort) and clears keyring and memory.
    pub async fn sign_out(&self) -> Result<BillingAuthStatus, AppError> {
        self.cancel_sign_in();
        let refresh_token = self.read_refresh_token().await.unwrap_or(None);

        let discovery = {
            let session = self.session.lock().await;
            session.discovery.clone()
        };
        let discovery = match discovery {
            Some(cached) => Some(cached),
            None if refresh_token.is_some() && self.config.is_configured() => {
                oidc::discover(&self.client, &self.config.issuer).await.ok()
            }
            None => None,
        };

        if let (Some(token), Some(discovery)) = (refresh_token.as_deref(), discovery.as_ref()) {
            if let Err(error) =
                oidc::revoke_token(&self.client, discovery, &self.config.client_id, token).await
            {
                log::warn!("Could not revoke billing refresh token: {error}");
            }
        }

        if let Err(error) = self.delete_refresh_token().await {
            log::warn!("Could not delete billing refresh token from keychain: {error}");
        }

        {
            let mut session = self.session.lock().await;
            session.access_token = None;
            session.id_token = None;
            session.expires_at = None;
            session.account = None;
            session.is_signing_in = false;
            session.force_login_prompt = true;
        }

        Ok(BillingAuthStatus {
            state: BillingAuthState::SignedOut,
            account: None,
            is_configured: self.config.is_configured(),
        })
    }

    async fn fetch_account_best_effort(
        &self,
        access_token: &str,
        id_token: Option<&str>,
    ) -> Option<BillingAccountInfo> {
        if self.config.billing_api_url.trim().is_empty() {
            return None;
        }
        match account::fetch_account_info(
            &self.client,
            &self.config.billing_api_url,
            access_token,
            id_token,
        )
        .await
        {
            Ok(info) => Some(info),
            Err(error) => {
                log::warn!("Could not fetch billing account info after sign-in: {error}");
                None
            }
        }
    }

    async fn read_refresh_token(&self) -> Result<Option<String>, AppError> {
        let Some(vault) = self.vault.clone() else {
            return Ok(None);
        };
        tokio::task::spawn_blocking(move || vault.get(REFRESH_TOKEN_KEY))
            .await
            .map_err(|error| {
                AppError::ServiceUnavailable(format!("Keychain task failed: {error}"))
            })?
            .map_err(|error| {
                AppError::ServiceUnavailable(format!("Could not read refresh token: {error}"))
            })
            .map(|opt| opt.filter(|value| !value.trim().is_empty()))
    }

    async fn write_refresh_token(&self, token: &str) -> Result<(), AppError> {
        let Some(vault) = self.vault.clone() else {
            return Err(AppError::ServiceUnavailable(String::from(
                "The system keychain is unavailable",
            )));
        };
        let value = token.to_owned();
        tokio::task::spawn_blocking(move || vault.set(REFRESH_TOKEN_KEY, &value))
            .await
            .map_err(|error| {
                AppError::ServiceUnavailable(format!("Keychain task failed: {error}"))
            })?
            .map_err(|error| {
                AppError::ServiceUnavailable(format!("Could not save refresh token: {error}"))
            })
    }

    async fn delete_refresh_token(&self) -> Result<(), AppError> {
        let Some(vault) = self.vault.clone() else {
            return Ok(());
        };
        tokio::task::spawn_blocking(move || vault.delete(REFRESH_TOKEN_KEY))
            .await
            .map_err(|error| {
                AppError::ServiceUnavailable(format!("Keychain task failed: {error}"))
            })?
            .map_err(|error| {
                AppError::ServiceUnavailable(format!("Could not remove refresh token: {error}"))
            })
    }
}

fn apply_tokens(session: &mut SessionState, tokens: TokenResponse) {
    let ttl = tokens.expires_in.unwrap_or(DEFAULT_ACCESS_TOKEN_TTL_SECS);
    session.access_token = Some(tokens.access_token);
    if tokens.id_token.is_some() {
        session.id_token = tokens.id_token;
    }
    session.expires_at = Some(Instant::now() + Duration::from_secs(ttl));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::secrets::VaultError;
    use std::collections::BTreeMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use url::Url;

    #[derive(Default)]
    struct MemoryVault {
        items: Mutex<BTreeMap<String, String>>,
    }

    impl SecretVault for MemoryVault {
        fn get(&self, id: &str) -> Result<Option<String>, VaultError> {
            Ok(self.items.locked().get(id).cloned())
        }
        fn set(&self, id: &str, value: &str) -> Result<(), VaultError> {
            self.items.locked().insert(id.to_owned(), value.to_owned());
            Ok(())
        }
        fn delete(&self, id: &str) -> Result<(), VaultError> {
            self.items.locked().remove(id);
            Ok(())
        }
    }

    #[test]
    fn parses_redirect_ports_list() {
        assert_eq!(
            parse_redirect_ports("41980, 41981,0,bad,41982"),
            vec![41980, 41981, 41982]
        );
        assert!(parse_redirect_ports("").is_empty());
    }

    #[test]
    fn resolve_env_prefers_runtime_over_compile_time() {
        let key = "TYCO_TEST_RESOLVE_ENV_VAR";
        std::env::remove_var(key);
        assert_eq!(
            resolve_env_value(key, Some(" https://compile.example ")).as_deref(),
            Some("https://compile.example")
        );
        assert_eq!(resolve_env_value(key, Some("   ")), None);
        std::env::set_var(key, " https://runtime.example ");
        assert_eq!(
            resolve_env_value(key, Some("https://compile.example")).as_deref(),
            Some("https://runtime.example")
        );
        std::env::remove_var(key);
    }

    async fn spawn_mock_oidc() -> (
        String,
        Arc<Mutex<Vec<(String, String)>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let issuer = format!("http://127.0.0.1:{port}");
        let issuer_for_server = issuer.clone();
        let calls: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let calls_for_server = Arc::clone(&calls);

        let handle = tokio::spawn(async move {
            let mut token_counter = 0u32;
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = Vec::with_capacity(4096);
                let mut chunk = [0u8; 4096];
                let header_end = loop {
                    let Ok(n) = stream.read(&mut chunk).await else {
                        break None;
                    };
                    if n == 0 {
                        break None;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break Some(pos + 4);
                    }
                };
                let Some(header_end) = header_end else {
                    continue;
                };
                let headers_str = String::from_utf8_lossy(&buf[..header_end]).into_owned();
                let content_length = headers_str
                    .lines()
                    .find_map(|line| {
                        let (name, val) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| val.trim().parse::<usize>().ok())?
                    })
                    .unwrap_or(0);
                while buf.len() < header_end + content_length {
                    let Ok(n) = stream.read(&mut chunk).await else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                let first_line = headers_str.lines().next().unwrap_or_default();
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or_default();
                let path = parts.next().unwrap_or_default();
                let body = String::from_utf8_lossy(
                    &buf[header_end..(header_end + content_length).min(buf.len())],
                )
                .into_owned();
                calls_for_server
                    .locked()
                    .push((format!("{method} {path}"), body.clone()));

                let (status, resp_body) = match (method, path) {
                    ("GET", "/.well-known/openid-configuration") => (
                        "200 OK",
                        serde_json::json!({
                            "issuer": issuer_for_server,
                            "authorization_endpoint": format!("{issuer_for_server}/authorize"),
                            "token_endpoint": format!("{issuer_for_server}/token"),
                            "jwks_uri": format!("{issuer_for_server}/jwks"),
                            "revocation_endpoint": format!("{issuer_for_server}/revoke"),
                            "response_types_supported": ["code"],
                            "subject_types_supported": ["public"],
                            "id_token_signing_alg_values_supported": ["RS256"]
                        })
                        .to_string(),
                    ),
                    ("GET", "/jwks") => ("200 OK", serde_json::json!({ "keys": [] }).to_string()),
                    ("POST", "/token") => {
                        if body.contains("refresh_token=trigger-invalid-request") {
                            (
                                "400 Bad Request",
                                serde_json::json!({
                                    "error": "invalid_request",
                                    "error_description": "temporary bad request"
                                })
                                .to_string(),
                            )
                        } else if body.contains("refresh_token=trigger-invalid-grant") {
                            (
                                "400 Bad Request",
                                serde_json::json!({
                                    "error": "invalid_grant",
                                    "error_description": "revoked"
                                })
                                .to_string(),
                            )
                        } else {
                            token_counter += 1;
                            let access = format!("access-{token_counter}");
                            let refresh = format!("refresh-{token_counter}");
                            let expires_in = if body.contains("grant_type=authorization_code") {
                                1u64
                            } else {
                                3600u64
                            };
                            (
                                "200 OK",
                                serde_json::json!({
                                    "access_token": access,
                                    "refresh_token": refresh,
                                    "expires_in": expires_in,
                                    "token_type": "Bearer"
                                })
                                .to_string(),
                            )
                        }
                    }
                    ("POST", "/revoke") => ("200 OK", String::new()),
                    ("GET", "/api/v1/me") => (
                        "200 OK",
                        serde_json::json!({
                            "accountId": "acc-1",
                            "email": "user@example.com",
                            "emailVerified": true,
                            "displayName": "Test User",
                            "status": "active",
                            "products": [{
                                "productId": "prod-1",
                                "productCode": "tyco",
                                "productName": "TyCo",
                                "balanceMilli": "5000",
                                "heldMilli": "500",
                                "debtMilli": "0"
                            }]
                        })
                        .to_string(),
                    ),
                    _ => ("404 Not Found", String::new()),
                };

                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.flush().await;
            }
        });

        (issuer, calls, handle)
    }

    #[tokio::test]
    async fn integration_full_pkce_login_refresh_and_logout_flow() {
        let (issuer, calls, server_task) = spawn_mock_oidc().await;
        let vault = Arc::new(MemoryVault::default());
        let service = BillingAuthService::new(
            BillingAuthConfig {
                issuer: issuer.clone(),
                client_id: "tyco".into(),
                audience: Some("default".into()),
                scopes: "openid profile email offline_access".into(),
                redirect_ports: Vec::new(),
                billing_api_url: format!("{issuer}/api/v1"),
            },
            Some(vault.clone()),
        )
        .unwrap();

        assert_eq!(service.status().await.state, BillingAuthState::SignedOut);

        let status = service
            .sign_in(|authorize_url| {
                let parsed = Url::parse(authorize_url).unwrap();
                let query: BTreeMap<_, _> = parsed.query_pairs().into_owned().collect();
                let redirect_uri = query["redirect_uri"].clone();
                let state = query["state"].clone();
                let callback_url = format!("{redirect_uri}?code=test-code&state={state}");
                tokio::spawn(async move {
                    let client = reqwest::Client::new();
                    let _ = client.get(callback_url).send().await;
                });
                Ok(())
            })
            .await
            .unwrap();

        assert_eq!(status.state, BillingAuthState::SignedIn);
        assert_eq!(
            status.account.as_ref().and_then(|a| a.email.as_deref()),
            Some("user@example.com")
        );
        assert_eq!(
            vault.get(REFRESH_TOKEN_KEY).unwrap().as_deref(),
            Some("refresh-1")
        );

        // expires_in=1s is within the 60s skew, so get_valid_access_token triggers refresh.
        let refreshed = service.get_valid_access_token().await.unwrap();
        assert_eq!(refreshed.as_deref(), Some("access-2"));
        assert_eq!(
            vault.get(REFRESH_TOKEN_KEY).unwrap().as_deref(),
            Some("refresh-2")
        );

        // Subsequent call reuses the cached access token without refreshing again.
        let cached = service.get_valid_access_token().await.unwrap();
        assert_eq!(cached.as_deref(), Some("access-2"));

        // Logout revokes the rotated refresh token and clears the keyring.
        let out = service.sign_out().await.unwrap();
        assert_eq!(out.state, BillingAuthState::SignedOut);
        assert_eq!(vault.get(REFRESH_TOKEN_KEY).unwrap(), None);
        assert!(calls.locked().iter().any(|(req, body)| req == "POST /token"
            && body.contains("grant_type=authorization_code")
            && !body.contains("resource=")));
        assert!(
            calls
                .locked()
                .iter()
                .any(|(req, body)| req == "POST /revoke" && body.contains("token=refresh-2")),
            "unexpected calls: {:?}",
            *calls.locked()
        );

        server_task.abort();
    }

    #[tokio::test]
    async fn overlapping_sign_in_does_not_clear_active_attempt_state() {
        let (issuer, _calls, server_task) = spawn_mock_oidc().await;
        let vault = Arc::new(MemoryVault::default());
        let service = Arc::new(
            BillingAuthService::new(
                BillingAuthConfig {
                    issuer,
                    client_id: "tyco".into(),
                    audience: Some("default".into()),
                    scopes: "openid profile email offline_access".into(),
                    redirect_ports: Vec::new(),
                    billing_api_url: String::new(),
                },
                Some(vault),
            )
            .unwrap(),
        );

        let (started1_tx, started1_rx) = tokio::sync::oneshot::channel();
        let (started2_tx, started2_rx) = tokio::sync::oneshot::channel();
        let svc1 = Arc::clone(&service);
        let first = tokio::spawn(async move {
            svc1.sign_in(move |_url| {
                let _ = started1_tx.send(());
                Ok(())
            })
            .await
        });
        started1_rx.await.unwrap();

        let svc2 = Arc::clone(&service);
        let second = tokio::spawn(async move {
            svc2.sign_in(move |_url| {
                let _ = started2_tx.send(());
                Ok(())
            })
            .await
        });
        started2_rx.await.unwrap();

        // First attempt should finish cancelled without clearing the second attempt's state.
        let first_res = first.await.unwrap();
        assert!(matches!(first_res, Err(AppError::Failed(_))));
        assert_eq!(service.status().await.state, BillingAuthState::SigningIn);

        service.cancel_sign_in();
        let second_res = second.await.unwrap();
        assert!(matches!(second_res, Err(AppError::Failed(_))));
        assert_eq!(service.status().await.state, BillingAuthState::SignedOut);

        server_task.abort();
    }

    #[tokio::test]
    async fn integration_refresh_preserves_token_on_invalid_request_and_clears_on_invalid_grant() {
        let (issuer, _calls, server_task) = spawn_mock_oidc().await;
        let vault = Arc::new(MemoryVault::default());
        vault
            .set(REFRESH_TOKEN_KEY, "trigger-invalid-request")
            .unwrap();
        let service = BillingAuthService::new(
            BillingAuthConfig {
                issuer,
                client_id: "tyco".into(),
                audience: Some("default".into()),
                scopes: "openid profile email offline_access".into(),
                redirect_ports: Vec::new(),
                billing_api_url: String::new(),
            },
            Some(vault.clone()),
        )
        .unwrap();

        let err = service.get_valid_access_token().await;
        assert!(matches!(err, Err(AppError::ServiceUnavailable(_))));
        assert_eq!(
            vault.get(REFRESH_TOKEN_KEY).unwrap().as_deref(),
            Some("trigger-invalid-request")
        );

        vault
            .set(REFRESH_TOKEN_KEY, "trigger-invalid-grant")
            .unwrap();
        let cleared = service.get_valid_access_token().await.unwrap();
        assert_eq!(cleared, None);
        assert_eq!(vault.get(REFRESH_TOKEN_KEY).unwrap(), None);

        server_task.abort();
    }

    #[tokio::test]
    async fn integration_force_refresh_reuses_token_rotated_by_peer() {
        let (issuer, calls, server_task) = spawn_mock_oidc().await;
        let vault = Arc::new(MemoryVault::default());
        vault.set(REFRESH_TOKEN_KEY, "initial-rt").unwrap();
        let service = BillingAuthService::new(
            BillingAuthConfig {
                issuer,
                client_id: "tyco".into(),
                audience: Some("default".into()),
                scopes: "openid profile email offline_access".into(),
                redirect_ports: Vec::new(),
                billing_api_url: String::new(),
            },
            Some(vault),
        )
        .unwrap();

        let first = service
            .force_refresh_access_token("stale-at")
            .await
            .unwrap();
        assert_eq!(first.as_deref(), Some("access-1"));
        let second = service
            .force_refresh_access_token("stale-at")
            .await
            .unwrap();
        assert_eq!(second.as_deref(), Some("access-1"));

        let token_posts = calls
            .locked()
            .iter()
            .filter(|(req, _)| req == "POST /token")
            .count();
        assert_eq!(token_posts, 1);

        server_task.abort();
    }
}
