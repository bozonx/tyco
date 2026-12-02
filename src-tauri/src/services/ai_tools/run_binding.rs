//! Binds the tool calls of a command run Rust started to that run. A hotkey,
//! the action menu, a visible external call and a quiet run go through a job
//! of `ExternalJobs`, claimed by the quick window or the background executor;
//! while that window holds a claimed job, its tool calls must come from the
//! job's command or a command it may run as a tool, never from a chat. So the
//! webview cannot run a command with the permissions of a profile chat, nor
//! pass one command off as another.
//!
//! A command run from a chat or by voice runs in the webview without a job:
//! there the webview names the context, as the chat itself does. See
//! `dev_docs/architecture.md`, "Tool sources and permissions".

use std::collections::BTreeSet;

use serde::Deserialize;
use serde_json::Value;

use super::permissions::{source_key, ToolCallContext, ToolRef};
use crate::errors::AppError;
use crate::services::ai_workspace::{join_ref, AiProfile};

/// The source of the commands a profile or a command may run as tools.
const COMMANDS_SOURCE: (&str, &str) = ("commands", "commands");

/// The commands a run may reach.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reach {
    /// Every command: a whitelist or profile names the whole source.
    All,
    Ids(BTreeSet<String>),
}

impl Reach {
    pub fn has(&self, command_id: &str) -> bool {
        match self {
            Self::All => true,
            Self::Ids(ids) => ids.contains(command_id),
        }
    }
}

/// The commands a profile runs as tools: none when it switched them off, the
/// picked ones, or all of them.
pub fn profile_commands(profile: &AiProfile) -> Reach {
    let settings = profile.tools.as_ref();
    let is_enabled = settings
        .and_then(|settings| {
            settings
                .sources
                .get(&source_key(COMMANDS_SOURCE.0, COMMANDS_SOURCE.1))
        })
        .is_none_or(|source| source.is_enabled);
    if !is_enabled {
        return Reach::Ids(BTreeSet::new());
    }
    match settings.and_then(|settings| settings.picked_command_ids.as_ref()) {
        Some(ids) => Reach::Ids(ids.iter().cloned().collect()),
        None => Reach::All,
    }
}

/// The reference of the profile a `core.profileTask` command runs in.
fn profile_ref_of(command: &Value) -> Option<String> {
    let config = &command["operationConfig"];
    let profile_id = config["profileId"].as_str()?.trim();
    let workspace_id = config["vaultId"].as_str().unwrap_or_default().trim();
    (!profile_id.is_empty()).then(|| join_ref(workspace_id, profile_id))
}

/// The commands a list of tool references names; `None` for the whole source.
fn named_commands(refs: &Value) -> Option<Vec<String>> {
    let mut ids = Vec::new();
    for item in refs.as_array().into_iter().flatten() {
        let Ok(tool) = ToolRef::deserialize(item) else {
            continue;
        };
        if (tool.source_kind.as_str(), tool.source_id.as_str()) != COMMANDS_SOURCE {
            continue;
        }
        ids.push(tool.tool_name?);
    }
    Some(ids)
}

/// The commands a run of `root` may run: `root` and every command an AI
/// command or a profile command of the chain may call as a tool.
/// `profile_commands_of` gives what a profile, by reference, runs as tools;
/// a profile it cannot read reaches no command.
pub fn reachable_commands(
    config: &Value,
    root: &str,
    profile_commands_of: &dyn Fn(&str) -> Reach,
) -> Reach {
    let mut seen = BTreeSet::new();
    let mut pending = vec![root.to_owned()];
    while let Some(id) = pending.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        let Some(command) = config["commands"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|command| command["id"].as_str() == Some(id.as_str()))
        else {
            continue;
        };
        let (refs, profile) = match command["operationId"].as_str() {
            Some("core.aiTask") => (&command["operationConfig"]["tools"], None),
            Some("core.profileTask") => (
                &command["operationConfig"]["extraTools"],
                profile_ref_of(command),
            ),
            _ => continue,
        };
        match named_commands(refs) {
            Some(ids) => pending.extend(ids),
            None => return Reach::All,
        }
        if let Some(profile) = profile {
            match profile_commands_of(&profile) {
                Reach::All => return Reach::All,
                Reach::Ids(ids) => pending.extend(ids),
            }
        }
    }
    Reach::Ids(seen)
}

/// The run a window holds, as the jobs know it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowRun<'a> {
    /// The window runs no job of its own: the webview names the context.
    None,
    /// The background executor without a claimed job: it runs nothing.
    Idle,
    /// A claimed job of this command.
    Job(&'a str),
}

/// Checks that a tool call belongs to the run of its window: a command
/// context of the job's chain while the window holds a job, nothing at all
/// from an idle background executor. `reach` gives the commands the job may
/// run, read only when needed.
pub fn ensure_bound(
    context: &ToolCallContext,
    run: WindowRun<'_>,
    reach: impl FnOnce(&str) -> Reach,
) -> Result<(), AppError> {
    let root = match run {
        WindowRun::None => return Ok(()),
        WindowRun::Idle => {
            return Err(refused(
                "The background executor runs no command that could call a tool",
            ))
        }
        WindowRun::Job(root) => root,
    };
    let command_id = match context {
        ToolCallContext::AiCommand { command_id }
        | ToolCallContext::ProfileCommand { command_id, .. } => command_id,
        ToolCallContext::AskAi | ToolCallContext::Profile { .. } => {
            return Err(refused(
                "A tool call of a command run must come from that command, not from a chat",
            ))
        }
    };
    if reach(root).has(command_id) {
        Ok(())
    } else {
        Err(refused("The command is not part of the run of this window"))
    }
}

fn refused(message: &str) -> AppError {
    AppError::PermissionDenied(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::ai_workspace::{ProfileToolSettings, ToolSourceSettings};
    use serde_json::json;
    use std::collections::HashMap;

    fn config() -> Value {
        json!({ "commands": [
            { "id": "summary", "operationId": "core.aiTask", "operationConfig": {
                "tools": [
                    { "sourceKind": "core", "sourceId": "web" },
                    { "sourceKind": "commands", "sourceId": "commands", "toolName": "review" }
                ] } },
            { "id": "review", "operationId": "core.profileTask", "operationConfig": {
                "profileId": "writer", "vaultId": "work",
                "extraTools": [
                    { "sourceKind": "commands", "sourceId": "commands", "toolName": "upper" }
                ] } },
            { "id": "upper", "operationId": "script", "operationConfig": {} },
            { "id": "other", "operationId": "core.aiTask", "operationConfig": { "tools": [] } },
            { "id": "open", "operationId": "core.aiTask", "operationConfig": {
                "tools": [{ "sourceKind": "commands", "sourceId": "commands" }] } }
        ] })
    }

    fn ids(items: &[&str]) -> Reach {
        Reach::Ids(items.iter().map(|item| item.to_string()).collect())
    }

    fn profile_with(picked: Option<Vec<String>>, is_enabled: bool) -> AiProfile {
        AiProfile {
            id: "writer".into(),
            name: "Writer".into(),
            model_id: None,
            quick_request_model_id: None,
            temperature: None,
            max_output_tokens: None,
            project_permissions: HashMap::new(),
            tools: Some(ProfileToolSettings {
                sources: HashMap::from([(
                    "commands:commands".to_string(),
                    ToolSourceSettings { is_enabled },
                )]),
                tools: HashMap::new(),
                picked_command_ids: picked,
            }),
            memory_mode: Default::default(),
            http: None,
            profile_files_access: None,
            chat_approvals: None,
            created_at: 1,
            updated_at: 1,
            revision: None,
        }
    }

    #[test]
    fn a_run_reaches_the_commands_of_its_chain() {
        let config = config();
        let picked = |profile: &str| {
            assert_eq!(profile, "work:writer");
            ids(&["other"])
        };
        assert_eq!(
            reachable_commands(&config, "summary", &picked),
            ids(&["other", "review", "summary", "upper"])
        );
        assert_eq!(
            reachable_commands(&config, "other", &picked),
            ids(&["other"])
        );
        // the whole source, in a whitelist or by the profile
        assert_eq!(reachable_commands(&config, "open", &picked), Reach::All);
        assert_eq!(
            reachable_commands(&config, "review", &|_| Reach::All),
            Reach::All
        );
    }

    #[test]
    fn a_profile_reaches_its_picked_commands_or_all_or_none() {
        let picked = profile_with(Some(vec!["a".into()]), true);
        assert_eq!(profile_commands(&picked), ids(&["a"]));
        assert_eq!(profile_commands(&profile_with(None, true)), Reach::All);
        assert_eq!(profile_commands(&profile_with(None, false)), ids(&[]));
    }

    #[test]
    fn a_window_with_a_job_calls_tools_for_its_chain_only() {
        let config = config();
        let reach = |root: &str| reachable_commands(&config, root, &|_| ids(&[]));
        let command = |id: &str| ToolCallContext::AiCommand {
            command_id: id.into(),
        };
        let profile_command = ToolCallContext::ProfileCommand {
            profile_id: "work:writer".into(),
            command_id: "review".into(),
        };
        let chat = ToolCallContext::Profile {
            profile_id: "work:writer".into(),
        };
        let job = WindowRun::Job("summary");
        assert!(ensure_bound(&command("summary"), job, reach).is_ok());
        assert!(ensure_bound(&profile_command, job, reach).is_ok());
        assert!(ensure_bound(&command("other"), job, reach).is_err());
        // a chat's permissions are not a command's
        assert!(ensure_bound(&chat, job, reach).is_err());
        assert!(ensure_bound(&ToolCallContext::AskAi, job, reach).is_err());
        // an idle background executor calls nothing
        assert!(ensure_bound(&command("summary"), WindowRun::Idle, reach).is_err());
        // without a job the webview names the context
        assert!(ensure_bound(&chat, WindowRun::None, reach).is_ok());
    }
}
