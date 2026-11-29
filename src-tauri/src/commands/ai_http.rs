//! The `http_request` tool of profile chats and AI commands: prepare a
//! request for its approval card, then send exactly that by its handle.

use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::{
    errors::AppError,
    services::ai_tools::http::{self, HttpPreparedInfo, HttpRuns, HttpToolOutput, HttpToolRequest},
    services::ai_tools::http_policy::HttpContextPolicy,
    services::ai_tools::permissions::ToolCallContext,
    services::net::address::AddressClass,
    services::secrets::{with_store, SecretStore},
    state::AppState,
};

use super::ai_web::{ensure_background_context, profile_of_context};

/// The policy of `context`, read anew: the config and the profile as they
/// are now.
fn policy_of(
    app: &AppHandle,
    context: &ToolCallContext,
) -> Result<(std::sync::Arc<serde_json::Value>, HttpContextPolicy), AppError> {
    let config = app.state::<AppState>().user_config();
    let profile = profile_of_context(app, context)?;
    let policy = HttpContextPolicy::of(context, &config, profile.as_ref())?;
    Ok((config, policy))
}

/// The secrets this device stores, without reaching the vault.
async fn secret_ids(app: &AppHandle) -> Result<Vec<String>, AppError> {
    with_store(app, |store: &SecretStore| store.ids()).await
}

#[tauri::command]
pub async fn prepare_ai_http_request(
    app: AppHandle,
    window: WebviewWindow,
    runs: State<'_, HttpRuns>,
    context: ToolCallContext,
    request: HttpToolRequest,
    assumed_class: AddressClass,
) -> Result<HttpPreparedInfo, AppError> {
    ensure_background_context(&window, &context)?;
    let (config, policy) = policy_of(&app, &context)?;
    let ids = secret_ids(&app).await?;
    let has_secret = |id: &str| ids.iter().any(|known| known == id);
    runs.prepare(
        context,
        &policy,
        &config,
        &request,
        assumed_class,
        &has_secret,
    )
    .await
}

#[tauri::command]
pub async fn run_ai_http_request(
    app: AppHandle,
    window: WebviewWindow,
    runs: State<'_, HttpRuns>,
    context: ToolCallContext,
    handle: String,
    output_limit_characters: usize,
    run_id: Option<String>,
) -> Result<HttpToolOutput, AppError> {
    ensure_background_context(&window, &context)?;
    let call = runs.take(&handle, &context)?;
    let (config, policy) = policy_of(&app, &context)?;
    let ids = secret_ids(&app).await?;
    http::recheck(&call, &policy, &config, &|id| {
        ids.iter().any(|known| known == id)
    })?;
    // the value is read only now, after every check; this may unlock the vault
    let secret = match call.secret_id() {
        Some(id) => {
            with_store(&app, move |store: &SecretStore| {
                store.snapshot().get(&id).map(|entry| entry.value.clone())
            })
            .await?
        }
        None => None,
    };
    runs.run(
        run_id.as_deref(),
        http::send(call, secret, output_limit_characters),
    )
    .await
}

#[tauri::command]
pub fn cancel_ai_http_request(runs: State<'_, HttpRuns>, run_id: String) -> bool {
    runs.cancel(&run_id)
}
