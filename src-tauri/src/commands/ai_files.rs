//! The file tools of a conversation. The webview names where the call comes
//! from (see `ToolCallContext`),
//! the attachments of the conversation by name and id, and a path the model
//! gave; the folders and the permissions are read here, anew for every call,
//! since the user may change them by hand meanwhile. See
//! `dev_docs/chat-files.md`.

use tauri::{AppHandle, Manager, WebviewWindow};

use super::run_blocking;
use crate::{
    errors::AppError,
    services::ai_tools::files::{
        AiAttachedFile, AiFileChangePreview, AiFileRoot, AiFileToolOutput, AiFileToolRequest,
        Attachments, ConversationFiles, ProfileCommandFilePolicy,
    },
    services::ai_tools::permissions::{profile_command_config, ToolCallContext},
    services::{ai_workspace, chat_images::ChatImages, storage, storage::ChatScope},
    state::AppState,
};

/// Runs `operation` on what the file tools of the conversation reach.
fn with_conversation_files<T>(
    app: &AppHandle,
    window: &WebviewWindow,
    context: ToolCallContext,
    attached: Vec<AiAttachedFile>,
    is_mutation: bool,
    operation: impl FnOnce(&ConversationFiles<'_>, Option<&str>) -> Result<T, AppError>,
) -> Result<T, AppError> {
    if window.label() == crate::services::runtime::QUIET_WINDOW_LABEL
        && !matches!(context, ToolCallContext::ProfileCommand { .. })
    {
        return Err(AppError::invalid_input(
            "The background executor may only access files through a profile command",
        ));
    }
    super::ai_web::ensure_run_context(app, window, &context)?;
    let profile_id = context.profile_id().map(str::to_owned);
    let config = app.state::<AppState>().user_config();
    // an AI command has no conversation, and so no attachments nor folders
    let profile_command_policy = if let ToolCallContext::ProfileCommand {
        profile_id,
        command_id,
    } = &context
    {
        let saved = profile_command_config(&config, command_id, profile_id)?;
        Some(ProfileCommandFilePolicy::from_operation_config(saved))
    } else {
        None
    };
    let attached = match &context {
        ToolCallContext::AiCommand { .. } | ToolCallContext::ProfileCommand { .. } => Vec::new(),
        _ => attached,
    };
    let scope = ChatScope::from_profile_id(profile_id.clone());
    let attachments = if attached.is_empty() {
        Attachments::none()
    } else {
        let [files_dir, session_dir] = storage::chat_files_dirs(app, &scope)?;
        let images = app.state::<ChatImages>();
        Attachments::new(
            attached,
            Box::new(move |id| {
                let mut images = images.lock();
                images
                    .get_file(&files_dir, id)
                    .or_else(|_| images.get_file(&session_dir, id))
            }),
        )?
    };
    match profile_id {
        None => operation(
            &ConversationFiles::general(attachments).with_config(config),
            None,
        ),
        // a profile reaches the projects and files of its own workspace only
        Some(profile_id) => {
            let (workspace_id, profile_id) = ai_workspace::split_ref(&profile_id);
            let load = |dir: &std::path::Path, paths: &ai_workspace::ProjectPaths<'_>| {
                ConversationFiles::load(dir, paths, profile_id, attachments).map(|files| {
                    let files = files.with_config(config);
                    if let Some(policy) = profile_command_policy.as_ref() {
                        (
                            files.for_profile_command(policy),
                            paths.workspace_id.to_owned(),
                        )
                    } else {
                        (files, paths.workspace_id.to_owned())
                    }
                })
            };
            let run = |(files, workspace_id): (ConversationFiles<'_>, String)| {
                operation(&files, Some(&workspace_id))
            };
            // Keep writes under the same lock as a move or removal of the
            // source tree. Long searches release the lock after loading.
            if is_mutation {
                ai_workspace::with_projects(app, workspace_id, |dir, paths| run(load(dir, paths)?))
            } else {
                ai_workspace::with_projects_then(app, workspace_id, load, run)
            }
        }
    }
}

/// The folders the conversation's file tools reach, with the permissions to each.
#[tauri::command]
pub async fn list_ai_file_roots(
    app: AppHandle,
    window: WebviewWindow,
    context: ToolCallContext,
    attachments: Vec<AiAttachedFile>,
) -> Result<Vec<AiFileRoot>, AppError> {
    run_blocking(move || {
        with_conversation_files(&app, &window, context, attachments, false, |files, _| {
            Ok(files.roots().to_vec())
        })
    })
    .await?
}

#[tauri::command]
pub async fn run_ai_file_tool(
    app: AppHandle,
    window: WebviewWindow,
    context: ToolCallContext,
    attachments: Vec<AiAttachedFile>,
    request: AiFileToolRequest,
    preview: Option<AiFileChangePreview>,
) -> Result<AiFileToolOutput, AppError> {
    run_blocking(move || {
        let is_mutation = request.is_mutation();
        with_conversation_files(
            &app,
            &window,
            context,
            attachments,
            is_mutation,
            |files, workspace_id| {
                let output = files.run_reviewed(request, preview)?;
                if let Some(workspace_id) = workspace_id {
                    output.record_project_activity(&app, workspace_id);
                }
                Ok(output)
            },
        )
    })
    .await?
}

/// What a write or an edit would change, for the user to decide on.
#[tauri::command]
pub async fn preview_ai_file_change(
    app: AppHandle,
    window: WebviewWindow,
    context: ToolCallContext,
    attachments: Vec<AiAttachedFile>,
    request: AiFileToolRequest,
) -> Result<AiFileChangePreview, AppError> {
    run_blocking(move || {
        with_conversation_files(&app, &window, context, attachments, false, |files, _| {
            files.preview(request)
        })
    })
    .await?
}

/// The bytes of a document the model reads, for the webview to extract its text.
#[tauri::command]
pub async fn read_ai_file_bytes(
    app: AppHandle,
    window: WebviewWindow,
    context: ToolCallContext,
    attachments: Vec<AiAttachedFile>,
    path: String,
) -> Result<tauri::ipc::Response, AppError> {
    run_blocking(move || {
        with_conversation_files(&app, &window, context, attachments, false, |files, _| {
            files.read_bytes(&path).map(tauri::ipc::Response::new)
        })
    })
    .await?
}

/// Copies a file attached to a chat of the profile into the profile files,
/// where it stays when the chat goes. Returns the path the model reaches it by.
#[tauri::command]
pub async fn save_chat_file_to_profile_files(
    app: AppHandle,
    profile_id: String,
    file_id: String,
    name: String,
) -> Result<String, AppError> {
    run_blocking(move || {
        let scope = ChatScope::from_profile_id(Some(profile_id.clone()));
        let bytes = storage::read_chat_file(&app, &scope, &file_id)?;
        let (workspace_id, profile_id) = ai_workspace::split_ref(&profile_id);
        ai_workspace::with_workspace(&app, workspace_id, |dir| {
            ConversationFiles::profile_files(dir, profile_id)?.save_copy(&name, &bytes)
        })
    })
    .await?
}
