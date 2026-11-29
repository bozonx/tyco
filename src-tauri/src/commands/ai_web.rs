//! The web search and fetch tools of the chats and AI commands.

use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::{
    errors::AppError,
    services::ai_tools::permissions::{self, ToolCallContext},
    services::ai_tools::web::{self, AiWebToolOutput, AiWebToolRequest, WebRuns},
    services::ai_workspace,
    services::secrets::{with_store, SecretStore},
    state::AppState,
};

/// The background executor only handles command tool contexts.
pub(super) fn ensure_background_context(
    window: &WebviewWindow,
    context: &ToolCallContext,
) -> Result<(), AppError> {
    if window.label() == crate::services::runtime::QUIET_WINDOW_LABEL
        && !matches!(
            context,
            ToolCallContext::AiCommand { .. } | ToolCallContext::ProfileCommand { .. }
        )
    {
        return Err(AppError::invalid_input(
            "A background tool call must belong to a command",
        ));
    }
    Ok(())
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
    ensure_background_context(&window, &context)?;
    let config = app.state::<AppState>().user_config();
    let profile = profile_of_context(&app, &context)?;
    permissions::ensure_web_tool_allowed(&context, request.tool_name(), &config, profile.as_ref())?;

    let secret = with_store(&app, |store: &SecretStore| {
        store.snapshot().get("web.jina").map(|e| e.value.clone())
    })
    .await?;

    runs.run(run_id.as_deref(), web::run(secret.as_deref(), request))
        .await
}

#[tauri::command]
pub fn cancel_ai_web_tool(runs: State<'_, WebRuns>, run_id: String) -> bool {
    runs.cancel(&run_id)
}
