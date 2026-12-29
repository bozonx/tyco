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

use serde::Deserialize;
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

/// Validates the settings used to prepare the script's input and respects a
/// saved script that was disabled or replaced while its job was running.
pub fn ensure_script_settings(
    id: &str,
    live: &Value,
    captured: Option<&Value>,
    expected: Option<&Value>,
) -> Result<(), AppError> {
    let expected = expected
        .map(user_config::ScriptOperationConfig::deserialize)
        .transpose()
        .map_err(|error| AppError::InvalidInput(error.to_string()))?;
    let live_script = user_config::script_command(live, id);
    let configured = captured.map_or_else(
        || live_script.clone(),
        |config| user_config::script_command(config, id),
    );
    let matches_live =
        configured
            .as_ref()
            .zip(live_script.as_ref())
            .is_some_and(|(configured, live)| {
                configured.operation_config == live.operation_config
                    && configured.is_enabled == live.is_enabled
                    && configured.is_on_this_platform == live.is_on_this_platform
            });
    if (captured.is_some() && !matches_live)
        || expected.as_ref().is_some_and(|expected| {
            configured
                .as_ref()
                .is_none_or(|command| &command.operation_config != expected)
        })
    {
        return Err(AppError::InvalidInput(
            "The saved script changed during the run".into(),
        ));
    }
    Ok(())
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
    fn a_script_must_match_the_settings_used_to_prepare_its_input() {
        let captured = serde_json::json!({"commands": [
            {"id": "run", "operationId": "script", "operationConfig": {"command": "echo {{TEXT}}"}}
        ]});
        let expected = &captured["commands"][0]["operationConfig"];
        assert!(ensure_script_settings("run", &captured, Some(&captured), Some(expected)).is_ok());

        let mut changed = captured.clone();
        changed["commands"][0]["operationConfig"]["command"] = serde_json::json!("true");
        assert!(ensure_script_settings("run", &changed, Some(&captured), None).is_err());
        assert!(ensure_script_settings("run", &changed, None, Some(expected)).is_err());
    }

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
