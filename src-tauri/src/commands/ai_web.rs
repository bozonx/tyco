//! The web search and fetch tools of the chats and AI commands.

use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::{
    errors::AppError,
    events::{self, BillingAuthChanged, SecretsChanged},
    services::ai_tools::permissions::{self, ToolCallContext},
    services::ai_tools::run_binding::{self, WindowRun},
    services::ai_tools::web::{self, AiWebToolOutput, AiWebToolRequest, BillingWebRoute, WebRuns},
    services::ai_workspace,
    services::billing_auth::BillingAuthService,
    services::external::jobs::ExternalJobs,
    services::secrets::{with_store, SecretStore},
    services::variables::{self, Place},
    state::AppState,
};

fn resolve_billing_base_url(app: &AppHandle, config: &serde_json::Value) -> Option<String> {
    let raw = config
        .get("llm")
        .and_then(|v| v.get("providers"))
        .and_then(serde_json::Value::as_array)?
        .iter()
        .find(|p| p.get("id").and_then(serde_json::Value::as_str) == Some("billing"))
        .and_then(|p| p.get("baseUrl"))
        .and_then(serde_json::Value::as_str)?
        .trim();
    if raw.is_empty() {
        return None;
    }
    let values = crate::services::storage::variable_values(app, config);
    let resolved = variables::substitute(raw, &values, Place::Url).ok()?;
    let trimmed = resolved.trim().trim_end_matches('/').to_string();
    (!trimmed.is_empty()).then_some(trimmed)
}

async fn resolve_billing_token(
    app: &AppHandle,
    stored_billing_key: Option<String>,
) -> Result<Option<(String, bool)>, AppError> {
    if let Some(auth) = app.try_state::<BillingAuthService>() {
        let had_credentials = auth.has_credentials().await;
        match auth.get_valid_access_token().await? {
            Some(token) => return Ok(Some((token, true))),
            None if had_credentials => {
                let status = auth.status().await;
                let _ = events::emit::<BillingAuthChanged, _>(app, status);
                let _ = events::emit::<SecretsChanged, _>(app, ());
            }
            None => {}
        }
    }
    Ok(stored_billing_key
        .filter(|k| !k.trim().is_empty())
        .map(|k| (k, false)))
}

/// Checks that a tool call belongs to the run of its window: the command
/// job the quick window or the background executor holds, see
/// `ai_tools::run_binding`.
pub(super) fn ensure_run_context(
    app: &AppHandle,
    window: &WebviewWindow,
    context: &ToolCallContext,
) -> Result<(), AppError> {
    use crate::services::runtime::{QUICK_WINDOW_LABEL, QUIET_WINDOW_LABEL};
    let label = window.label();
    let is_quiet = label == QUIET_WINDOW_LABEL;
    let command = if is_quiet || label == QUICK_WINDOW_LABEL {
        app.state::<ExternalJobs>().running_command(is_quiet)
    } else {
        None
    };
    let run = match command.as_deref() {
        Some(root) => WindowRun::Job(root),
        None if is_quiet => WindowRun::Idle,
        None => WindowRun::None,
    };
    run_binding::ensure_bound(context, run, |root| {
        let config = app.state::<AppState>().user_config();
        let Some(captured) = app.state::<ExternalJobs>().execution_config(is_quiet) else {
            return run_binding::Reach::new();
        };
        let catalog = app
            .state::<crate::services::external::command_library::OperationCatalogState>()
            .get();
        let current = run_binding::reachable_commands(&config, catalog.as_ref(), root);
        let original = run_binding::reachable_commands(&captured, catalog.as_ref(), root);
        current
            .intersection(&original)
            .filter(|id| run_binding::execution_settings_match(&config, &captured, id))
            .cloned()
            .collect()
    })
}

/// The profile of a chat or a profile command, read for this call.
pub(super) fn profile_of_context(
    app: &AppHandle,
    context: &ToolCallContext,
) -> Result<Option<ai_workspace::AiProfile>, AppError> {
    let Some(profile_id) = context.profile_id() else {
        return Ok(None);
    };
    let trimmed_id = profile_id.trim();
    if trimmed_id.is_empty() {
        return Err(AppError::InvalidInput("Profile ID cannot be empty".into()));
    }
    let (workspace_id, profile_id) = ai_workspace::split_ref(trimmed_id);
    Ok(Some(ai_workspace::with_workspace(
        app,
        workspace_id,
        |dir| ai_workspace::get_profile(dir, profile_id),
    )?))
}

#[tauri::command]
pub async fn run_ai_web_tool(
    app: AppHandle,
    window: WebviewWindow,
    runs: State<'_, WebRuns>,
    context: ToolCallContext,
    request: AiWebToolRequest,
    run_id: Option<String>,
) -> Result<AiWebToolOutput, AppError> {
    ensure_run_context(&app, &window, &context)?;
    let config = app.state::<AppState>().user_config();
    let profile = profile_of_context(&app, &context)?;
    permissions::ensure_web_tool_allowed(&context, request.tool_name(), &config, profile.as_ref())?;

    let cache = runs.fetch_cache();
    let billing_base_url = resolve_billing_base_url(&app, &config);

    runs.run(window.label(), run_id.as_deref(), async {
        let (jina_secret, stored_billing_key) = with_store(&app, |store: &SecretStore| {
            let snap = store.snapshot();
            (
                snap.get("web.jina").map(|e| e.value.clone()),
                snap.get("llm.billing").map(|e| e.value.clone()),
            )
        })
        .await?;

        if let Some(base_url) = billing_base_url {
            if let Some((token, from_oauth)) =
                resolve_billing_token(&app, stored_billing_key).await?
            {
                let route = BillingWebRoute {
                    base_url: base_url.clone(),
                    access_token: token.clone(),
                    byok_jina_key: jina_secret.clone(),
                };
                match web::run_with_route(
                    Some(&route),
                    jina_secret.as_deref(),
                    Some(cache.as_ref()),
                    request.clone(),
                )
                .await
                {
                    Ok(output) => return Ok(output),
                    Err(err) if err.billing_unauthorized && from_oauth => {
                        if let Some(auth) = app.try_state::<BillingAuthService>() {
                            if let Ok(Some(fresh_token)) =
                                auth.force_refresh_access_token(&token).await
                            {
                                let retry_route = BillingWebRoute {
                                    base_url,
                                    access_token: fresh_token,
                                    byok_jina_key: jina_secret.clone(),
                                };
                                return web::run_with_route(
                                    Some(&retry_route),
                                    jina_secret.as_deref(),
                                    Some(cache.as_ref()),
                                    request,
                                )
                                .await
                                .map_err(|e| e.error);
                            }
                        }
                        return Err(err.error);
                    }
                    Err(err) => return Err(err.error),
                }
            }
        }

        web::run_with_route(None, jina_secret.as_deref(), Some(cache.as_ref()), request)
            .await
            .map_err(|e| e.error)
    })
    .await
}

#[tauri::command]
pub fn cancel_ai_web_tool(window: WebviewWindow, runs: State<'_, WebRuns>, run_id: String) -> bool {
    runs.cancel(window.label(), &run_id)
}
