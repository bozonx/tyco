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

use std::collections::{BTreeSet, VecDeque};

use serde_json::Value;

use super::permissions::ToolCallContext;
use crate::errors::AppError;
use crate::services::external::command_library::{
    agent_tools, command_by_id, granted_command, OperationCatalog, MAX_COMMAND_DEPTH,
};

pub type Reach = BTreeSet<String>;

/// The commands reachable under the captured configuration and the current policy.
pub fn reachable_commands(config: &Value, catalog: Option<&OperationCatalog>, root: &str) -> Reach {
    let mut seen = BTreeSet::new();
    let mut pending = VecDeque::from([(root, 1)]);
    while let Some((id, depth)) = pending.pop_front() {
        if !seen.insert(id.to_owned()) || depth >= MAX_COMMAND_DEPTH {
            continue;
        }
        let Some(command) = command_by_id(config, id) else {
            continue;
        };
        for grant in agent_tools(command) {
            if let Ok(Some(child)) = granted_command(config, catalog, grant) {
                if let Some(id) = child["id"].as_str() {
                    pending.push_back((id, depth + 1));
                }
            }
        }
    }
    seen
}

pub fn execution_settings_match(current_config: &Value, captured_config: &Value, id: &str) -> bool {
    let (Some(current), Some(captured)) = (
        command_by_id(current_config, id),
        command_by_id(captured_config, id),
    ) else {
        return false;
    };
    let local_http = |config: &Value| config["tools"]["httpLocal"]["commands"].get(id).cloned();
    local_http(current_config) == local_http(captured_config)
        && [
            "isEnabled",
            "operationId",
            "operationConfig",
            "platforms",
            "isLlmPreTransformEnabled",
            "llmPreTransformPrompt",
            "isLlmArgumentParsingEnabled",
        ]
        .iter()
        .all(|field| current[field] == captured[field])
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
    if reach(root).contains(command_id) {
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
    use serde_json::json;

    fn catalog(config: &Value) -> OperationCatalog {
        let mut catalog = OperationCatalog::new();
        for command in config["commands"].as_array().unwrap() {
            let operation = command["operationId"].as_str().unwrap();
            let entry = catalog.entry(operation.to_owned()).or_insert_with(|| {
                serde_json::from_value(json!({"id": operation, "input": "none", "available": true}))
                    .unwrap()
            });
            entry.command_inputs.insert(command["id"].as_str().unwrap().into(),
                serde_json::from_value(json!({
                    "operationConfig": command["operationConfig"], "input": "none", "inputSchema": {},
                    "recipientRevision": "approved", "availableToAgent": true
                })).unwrap());
        }
        catalog
    }

    fn config() -> Value {
        json!({ "commands": [
            { "id": "summary", "operationId": "core.aiTask", "operationConfig": {
                "tools": [
                    { "sourceKind": "core", "sourceId": "web" },
                    { "sourceKind": "commands", "sourceId": "commands", "toolName": "review", "recipientRevision": "approved" }
                ] } },
            { "id": "review", "operationId": "core.profileTask", "operationConfig": {
                "profileId": "writer", "vaultId": "work",
                "tools": [
                    { "sourceKind": "commands", "sourceId": "commands", "toolName": "upper", "recipientRevision": "approved" }
                ] } },
            { "id": "upper", "operationId": "script", "operationConfig": {} },
            { "id": "other", "operationId": "core.aiTask", "operationConfig": { "tools": [] } },
            { "id": "open", "operationId": "core.aiTask", "operationConfig": {
                "tools": [{ "sourceKind": "commands", "sourceId": "commands" }] } }
        ] })
    }

    fn ids(items: &[&str]) -> Reach {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn a_run_reaches_the_commands_of_its_chain() {
        let config = config();
        let catalog = catalog(&config);
        assert_eq!(
            reachable_commands(&config, Some(&catalog), "summary"),
            ids(&["review", "summary", "upper"])
        );
        assert_eq!(
            reachable_commands(&config, Some(&catalog), "other"),
            ids(&["other"])
        );
        // A whole-source reference cannot authorize an individual command.
        assert_eq!(
            reachable_commands(&config, Some(&catalog), "open"),
            ids(&["open"])
        );
    }

    #[test]
    fn a_run_keeps_its_execution_settings_when_the_command_is_renamed() {
        let captured = config();
        let mut current = captured.clone();
        current["commands"][0]["name"] = json!("New label");
        assert!(execution_settings_match(&current, &captured, "summary"));
    }

    #[test]
    fn a_run_rejects_changed_execution_settings_and_local_http_access() {
        let captured = config();
        let mut current = captured.clone();
        current["commands"][0]["operationConfig"]["prompt"] = json!("New prompt");
        assert!(!execution_settings_match(&current, &captured, "summary"));

        let mut current = captured.clone();
        current["tools"]["httpLocal"]["commands"]["summary"] =
            json!({ "access": { "loopback": "allow" } });
        assert!(!execution_settings_match(&current, &captured, "summary"));
        assert!(!execution_settings_match(&current, &captured, "missing"));
    }

    #[test]
    fn a_window_with_a_job_calls_tools_for_its_chain_only() {
        let config = config();
        let catalog = catalog(&config);
        let reach = |root: &str| reachable_commands(&config, Some(&catalog), root);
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
