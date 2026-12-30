//! Requests and sockets of the webview, sent from here; see `services::net`.
//! A task is steered only by the window that started it.

use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use ts_rs::TS;

use crate::errors::AppError;
use crate::events::{self, BillingAuthChanged, SecretsChanged};
use crate::ipc::BinaryRequest;
use crate::services::billing_auth::BillingAuthService;
use crate::services::net::authorization::NetworkPolicy;
use crate::services::net::http::{FetchPurpose, FetchRequest, UnauthorizedRetry};
use crate::services::net::request::Protocol;
use crate::services::net::socket::{SocketCommand, SocketRequest};
use crate::services::net::NetState;
use crate::services::secrets::{with_store, SecretEntry, SecretStore, Secrets};
use crate::state::AppState;

const BILLING_SECRET_ID: &str = "llm.billing";
const BILLING_SECRET_REF: &str = "tyco-secret:llm.billing";

/// Starts a request and returns its id at once; the response arrives through
/// `on_event`. A request that cannot be sent at all — a bad URL, a secret for
/// the wrong host — fails here instead. Async: the first request may wait
/// for the system keychain to open.
#[tauri::command]
pub async fn start_fetch(
    app: AppHandle,
    window: WebviewWindow,
    net: State<'_, NetState>,
    app_state: State<'_, AppState>,
    request: FetchRequest,
    on_event: Channel<InvokeResponseBody>,
) -> Result<u64, AppError> {
    let policy = network_policy(&app, &app_state);
    let url = request.url.clone();
    let headers = request.headers.clone();
    let origins = policy.billing_origins();
    let used_billing_token = Arc::new(Mutex::new(None::<String>));
    let retry_hook = if request.purpose.is_none() && references_billing_secret(&url, &headers) {
        Some(billing_retry_hook(
            app.clone(),
            Protocol::Http,
            url.clone(),
            headers.clone(),
            Arc::clone(&used_billing_token),
        ))
    } else {
        None
    };
    let is_webhook = request.purpose == Some(FetchPurpose::Webhook);
    crate::services::net::gateway::fetch_with_retry(
        &net,
        window.label(),
        policy,
        resolve_secrets_for_request(
            &app,
            origins,
            url,
            headers,
            !is_webhook,
            if is_webhook {
                None
            } else {
                Some(used_billing_token)
            },
        ),
        request,
        on_event,
        retry_hook,
    )
    .await
}

/// Lets the response `id` send one more body chunk: the webview took one.
#[tauri::command]
pub fn acknowledge_fetch_chunk(window: WebviewWindow, net: State<'_, NetState>, id: u64) {
    net.acknowledge_fetch_chunk(window.label(), id);
}

/// Stops a request or a socket. Unknown ids are fine: it may have finished.
#[tauri::command]
pub fn cancel_net_task(window: WebviewWindow, net: State<'_, NetState>, id: u64) {
    net.cancel_task(window.label(), id);
}

/// Returns an id before connecting, so the handshake is cancellable too.
#[tauri::command]
pub async fn open_socket(
    app: AppHandle,
    window: WebviewWindow,
    net: State<'_, NetState>,
    app_state: State<'_, AppState>,
    request: SocketRequest,
    on_event: Channel<InvokeResponseBody>,
) -> Result<u64, AppError> {
    let policy = network_policy(&app, &app_state);
    let url = request.url.clone();
    let headers = request.headers.clone();
    let origins = policy.billing_origins();
    let used_billing_token = Arc::new(Mutex::new(None::<String>));
    let retry_hook = if references_billing_secret(&url, &headers) {
        Some(billing_retry_hook(
            app.clone(),
            Protocol::WebSocket,
            url.clone(),
            headers.clone(),
            Arc::clone(&used_billing_token),
        ))
    } else {
        None
    };
    crate::services::net::gateway::open_socket(
        &net,
        window.label(),
        policy,
        resolve_secrets_for_request(&app, origins, url, headers, true, Some(used_billing_token)),
        request,
        on_event,
        retry_hook,
    )
    .await
}

#[tauri::command]
pub fn send_socket_text(
    window: WebviewWindow,
    net: State<'_, NetState>,
    id: u64,
    text: String,
) -> Result<(), AppError> {
    net.socket_command(window.label(), id, SocketCommand::Text(text))
}

#[derive(Deserialize, TS)]
pub struct SocketFrameMeta {
    /// The socket the frame is for.
    pub id: u64,
}

/// A binary frame as the raw IPC body, so audio is not turned into JSON.
#[tauri::command]
pub fn send_socket_binary(
    window: WebviewWindow,
    net: State<'_, NetState>,
    request: BinaryRequest<SocketFrameMeta>,
) -> Result<(), AppError> {
    net.socket_command(
        window.label(),
        request.meta.id,
        SocketCommand::Binary(request.bytes),
    )
}

/// With `final_message`, sends it and lets the server close the socket, e.g.
/// after the end of an audio stream; without, closes it at once.
#[tauri::command]
pub fn close_socket(
    window: WebviewWindow,
    net: State<'_, NetState>,
    id: u64,
    final_message: Option<String>,
) -> Result<(), AppError> {
    // Closing a socket that has already gone is not an error.
    match net.socket_command(window.label(), id, SocketCommand::Close(final_message)) {
        Err(error @ AppError::ResourceLimit(_)) => Err(error),
        _ => Ok(()),
    }
}

/// The endpoints the user configured, with the variables of this device.
fn network_policy(app: &AppHandle, app_state: &AppState) -> NetworkPolicy {
    let config = app_state.user_config();
    NetworkPolicy::from_config(
        &config,
        &crate::services::storage::variable_values(app, &config),
    )
}

fn references_billing_secret(url: &str, headers: &[(String, String)]) -> bool {
    url.contains(BILLING_SECRET_REF)
        || url.contains("tyco-secret%3Allm.billing")
        || headers
            .iter()
            .any(|(_, value)| value.contains(BILLING_SECRET_REF))
}

async fn resolve_secrets_for_request(
    app: &AppHandle,
    billing_origins: Vec<String>,
    url: String,
    headers: Vec<(String, String)>,
    allow_billing_auth: bool,
    used_billing_token: Option<Arc<Mutex<Option<String>>>>,
) -> Result<Secrets, AppError> {
    let mut secrets = with_store(app, SecretStore::snapshot).await?;
    if allow_billing_auth && references_billing_secret(&url, &headers) {
        secrets.remove(BILLING_SECRET_ID);
        if let Some(auth) = app.try_state::<BillingAuthService>() {
            let had_credentials = auth.has_credentials().await;
            match auth.get_valid_access_token().await? {
                Some(access_token) => {
                    if let Some(slot) = used_billing_token {
                        *slot.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some(access_token.clone());
                    }
                    secrets.insert(
                        BILLING_SECRET_ID.to_owned(),
                        SecretEntry {
                            value: access_token,
                            origins: billing_origins,
                        },
                    );
                }
                None if had_credentials => {
                    let status = auth.status().await;
                    let _ = events::emit::<BillingAuthChanged, _>(app, status);
                    let _ = events::emit::<SecretsChanged, _>(app, ());
                }
                None => {}
            }
        }
    }
    Ok(secrets)
}

fn billing_retry_hook(
    app: AppHandle,
    protocol: Protocol,
    url: String,
    headers: Vec<(String, String)>,
    used_billing_token: Arc<Mutex<Option<String>>>,
) -> UnauthorizedRetry {
    Arc::new(move || {
        let app = app.clone();
        let url = url.clone();
        let headers = headers.clone();
        let used_billing_token = Arc::clone(&used_billing_token);
        Box::pin(async move {
            let rejected_token = used_billing_token
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()?;
            let auth = app.try_state::<BillingAuthService>()?;
            match auth.force_refresh_access_token(&rejected_token).await {
                Ok(Some(fresh_token)) => {
                    let app_state = app.try_state::<AppState>()?;
                    let policy = network_policy(&app, &app_state);
                    let origins = policy.billing_origins();
                    let mut secrets = with_store(&app, SecretStore::snapshot).await.ok()?;
                    secrets.insert(
                        BILLING_SECRET_ID.to_owned(),
                        SecretEntry {
                            value: fresh_token,
                            origins,
                        },
                    );
                    let secrets = policy.bind_provider_secrets(secrets);
                    policy.prepare(protocol, &url, &headers, &secrets).ok()
                }
                Ok(None) => {
                    let status = auth.status().await;
                    let _ = events::emit::<BillingAuthChanged, _>(&app, status);
                    let _ = events::emit::<SecretsChanged, _>(&app, ());
                    None
                }
                Err(error) => {
                    log::warn!("Could not refresh billing access token after 401: {error}");
                    None
                }
            }
        })
    })
}
