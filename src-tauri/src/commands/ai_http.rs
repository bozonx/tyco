//! The `http_request` tool of profile chats and AI commands: prepare a
//! request for its approval card, then send exactly that by its handle.

use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::{
    errors::AppError,
    services::ai_tools::http::{
        self, Destination, HttpPreparedInfo, HttpRuns, HttpToolOutput, HttpToolRequest,
    },
    services::ai_tools::http_policy::HttpContextPolicy,
    services::ai_tools::permissions::ToolCallContext,
    services::net::address::AddressClass,
    services::secrets::{with_store, SecretStore},
    state::AppState,
};

use super::ai_web::{ensure_run_context, profile_of_context};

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
    ensure_run_context(&app, &window, &context)?;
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
    ensure_run_context(&app, &window, &context)?;
    let call = runs.take(&handle, &context)?;
    // cancellable from here on: the checks, the vault and the resolution
    // take time, and a cancel that comes before the run starts still counts
    let run = async {
        let (config, policy) = policy_of(&app, &context)?;
        let ids = secret_ids(&app).await?;
        http::recheck(&call, &policy, &config, &|id| {
            ids.iter().any(|known| known == id)
        })?;
        let (addresses, class) = http::resolve(&call, &policy).await?;
        // the values are read only now, after every check; this may unlock
        // the vault
        let ids = call.secret_ids();
        let secrets = if ids.is_empty() {
            Default::default()
        } else {
            with_store(&app, move |store: &SecretStore| {
                let snapshot = store.snapshot();
                ids.into_iter()
                    .filter_map(|(name, id)| {
                        snapshot.get(&id).map(|entry| (name, entry.value.clone()))
                    })
                    .collect::<std::collections::BTreeMap<_, _>>()
            })
            .await?
        };
        http::send(
            call,
            Destination { addresses, class },
            secrets,
            output_limit_characters,
        )
        .await
    };
    runs.run(window.label(), run_id.as_deref(), run).await
}

#[tauri::command]
pub fn cancel_ai_http_request(
    window: WebviewWindow,
    runs: State<'_, HttpRuns>,
    run_id: String,
) -> bool {
    runs.cancel(window.label(), &run_id)
}
