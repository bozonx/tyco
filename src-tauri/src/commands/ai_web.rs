//! The web search and fetch tools of the chats and AI commands.

use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::{
    errors::AppError,
    services::ai_tools::permissions::{self, ToolCallContext},
    services::ai_tools::run_binding::{self, Reach, WindowRun},
    services::ai_tools::web::{self, AiWebToolOutput, AiWebToolRequest, WebRuns},
    services::ai_workspace,
    services::external::jobs::ExternalJobs,
    services::secrets::{with_store, SecretStore},
    state::AppState,
};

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
        run_binding::reachable_commands(&config, root, &|profile_ref| {
            let (workspace_id, profile_id) = ai_workspace::split_ref(profile_ref);
            ai_workspace::with_workspace(app, workspace_id, |dir| {
                ai_workspace::get_profile(dir, profile_id)
            })
            .map_or(Reach::Ids(Default::default()), |profile| {
                run_binding::profile_commands(&profile)
            })
        })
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
