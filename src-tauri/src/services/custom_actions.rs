mod command_logging;
mod file_dialogs;
mod process_runner;

pub use command_logging::{action_log_path, log_command_run, log_custom_action, CommandRunRecord};
pub use file_dialogs::{pick_directory, pick_file, pick_script_file};
pub use process_runner::{
    execute_script_with_timeout, ScriptExecutionResult, ScriptRequest, ScriptRuns,
    SELECTION_PLACEHOLDER, TEXT_PLACEHOLDER,
};

use std::path::Path;

use serde_json::Value;

use crate::services::secrets::Secrets;
use crate::services::variables::VariableValues;
use crate::{errors::AppError, models::user_config};

/// A run of a script saved in the library; the shell command and working
/// directory come from the config, never from the caller.
pub struct SavedScriptRun<'a> {
    pub command_id: &'a str,
    pub text: &'a str,
    pub selection_text: Option<&'a str>,
    pub should_capture_output: bool,
    pub should_log_output: bool,
    pub run_id: Option<&'a str>,
}

/// Runs the saved script `run.command_id` of `config`, its variables filled
/// with `variables`, the values of this device. `secrets` is read only when
/// the command refers to a secret variable.
pub fn execute_saved_script(
    runs: &ScriptRuns,
    config: &Value,
    variables: &VariableValues,
    secrets: impl FnOnce() -> Secrets,
    run: &SavedScriptRun,
    log_dir: Option<&Path>,
) -> Result<ScriptExecutionResult, AppError> {
    let command = user_config::script_command(config, run.command_id).ok_or_else(|| {
        AppError::InvalidInput(format!(
            "No saved script command with the id `{}`",
            run.command_id
        ))
    })?;
    if !command.is_enabled {
        return Err(AppError::InvalidInput(format!(
            "The command `{}` is disabled",
            run.command_id
        )));
    }
    if !command.is_on_this_platform {
        return Err(AppError::InvalidInput(format!(
            "The command `{}` does not run on this platform",
            run.command_id
        )));
    }
    let operation_config = &command.operation_config;
    let mut variables = variables.clone();
    variables.load_secrets(&operation_config.command, secrets);
    execute_script_with_timeout(
        runs,
        &ScriptRequest {
            name: &command.label,
            command: &operation_config.command,
            working_dir: Some(operation_config.working_directory.as_str())
                .filter(|dir| !dir.trim().is_empty()),
            text: run.text,
            selection_text: run.selection_text,
            should_capture_output: run.should_capture_output,
            is_detached: operation_config.is_detached,
            should_log_output: run.should_log_output,
            run_id: run.run_id,
            variables: &variables,
        },
        log_dir,
        user_config::command_run_limit(config),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unknown_disabled_or_non_script_command_is_refused_before_running() {
        let config = serde_json::json!({"commands": [
            {"id": "hook", "name": "Hook", "operationId": "webhook", "operationConfig": {"url": "x"}, "isEnabled": true},
            {"id": "off", "name": "Off", "operationId": "script", "operationConfig": {"command": "true"}, "isEnabled": false},
            {"id": "elsewhere", "name": "Elsewhere", "operationId": "script", "operationConfig": {"command": "true"}, "isEnabled": true,
             "platforms": [if cfg!(target_os = "windows") { "linux" } else { "windows" }]},
        ]});
        for command_id in ["missing", "hook", "off", "elsewhere"] {
            let result = execute_saved_script(
                &ScriptRuns::default(),
                &config,
                &VariableValues::default(),
                Secrets::new,
                &SavedScriptRun {
                    command_id,
                    text: "",
                    selection_text: None,
                    should_capture_output: true,
                    should_log_output: false,
                    run_id: None,
                },
                None,
            );
            assert!(matches!(result, Err(AppError::InvalidInput(_))));
        }
    }
}
