//! What the config refers to in the secret store: `tyco-secret:<id>`
//! references, and the values of the secret variables, `var.<variable id>`.
//! A save removes the values of the variables it made plain or removed; the
//! startup removes those no saved variable has any more.
use serde_json::Value;
use std::collections::HashSet;

use crate::errors::AppError;
use crate::services::secrets::{SecretStore, SECRET_REF_PREFIX, VARIABLE_SECRET_PREFIX};
use crate::services::variables;

/// Removes the values of the secret variables a saved config dropped, once
/// the save is done.
pub struct PendingVariableSecrets<'a> {
    store: &'a SecretStore,
}

impl PendingVariableSecrets<'_> {
    /// Keeps every value when the disk state is uncertain.
    pub fn retain(self) {}
    pub fn commit(self, previous: &Value, next: &Value) {
        let candidates = secret_variable_ids(previous);
        cleanup(self.store, &secret_variable_ids(next), Some(&candidates));
    }
}

pub fn track_for_save(store: &SecretStore) -> PendingVariableSecrets<'_> {
    PendingVariableSecrets { store }
}

/// The secrets holding the values of the secret variables of `config`.
pub fn secret_variable_ids(config: &Value) -> HashSet<String> {
    config["variables"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|variable| variables::is_secret(variable))
        .filter_map(|variable| variable["id"].as_str())
        .map(variables::secret_id)
        .collect()
}

/// References can be shared by copied commands and opaque plugin settings.
pub fn referenced_secrets(config: &Value) -> HashSet<String> {
    let mut result = HashSet::new();
    collect_references(config, &mut result);
    result
}

/// Refuses removal if the secret is still referenced anywhere in the user
/// config. The value of a secret variable may always be removed: the variable
/// then has no value on this device.
pub fn ensure_secret_not_referenced(config: &Value, secret_id: &str) -> Result<(), AppError> {
    if referenced_secrets(config).contains(secret_id) {
        Err(AppError::InvalidInput(
            "The secret is still referenced by the saved configuration".into(),
        ))
    } else {
        Ok(())
    }
}

fn collect_references(value: &Value, result: &mut HashSet<String>) {
    match value {
        Value::String(text) => {
            if let Some(id) = text.strip_prefix(SECRET_REF_PREFIX) {
                result.insert(id.to_owned());
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_references(item, result);
            }
        }
        Value::Object(fields) => {
            for item in fields.values() {
                collect_references(item, result);
            }
        }
        _ => {}
    }
}

fn cleanup(store: &SecretStore, retained: &HashSet<String>, candidates: Option<&HashSet<String>>) {
    for id in store.ids() {
        if id.starts_with(VARIABLE_SECRET_PREFIX)
            && !retained.contains(&id)
            && candidates.is_none_or(|ids| ids.contains(&id))
        {
            if let Err(error) = store.remove(&id) {
                log::warn!("Could not remove the value of a secret variable: {error}");
            }
        }
    }
}

/// Startup has no outstanding drafts.
pub fn cleanup_after_startup(store: &SecretStore, config: &Value) {
    cleanup(store, &secret_variable_ids(config), None);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::test_support::TestDir;

    #[test]
    fn a_save_removes_only_the_values_of_the_variables_it_made_plain_or_removed() {
        let directory = TestDir::new("tyco-variable-secrets-");
        crate::services::atomic_file::create_private_dir(&directory).unwrap();
        let path = directory.join("secrets.json");
        let entry = serde_json::json!({ "origins": [] });
        let secrets: serde_json::Map<String, Value> = [
            "var.kept",
            "var.plain",
            "var.removed",
            "var.unknown",
            "llm.openai",
        ]
        .into_iter()
        .map(|id| (id.to_owned(), entry.clone()))
        .collect();
        std::fs::write(&path, serde_json::json!({ "secrets": secrets }).to_string()).unwrap();
        let store = SecretStore::load(path, None).unwrap();
        let previous = serde_json::json!({"variables": [
            {"id": "kept", "name": "KEPT", "isSecret": true},
            {"id": "plain", "name": "PLAIN", "isSecret": true},
            {"id": "removed", "name": "REMOVED", "isSecret": true}
        ]});
        let next = serde_json::json!({"variables": [
            {"id": "kept", "name": "KEPT", "isSecret": true},
            {"id": "plain", "name": "PLAIN", "isSecret": false}
        ]});
        track_for_save(&store).commit(&previous, &next);
        assert_eq!(
            store.ids(),
            ["llm.openai", "var.kept", "var.unknown"].map(String::from)
        );
        cleanup_after_startup(&store, &next);
        assert_eq!(store.ids(), ["llm.openai", "var.kept"].map(String::from));
    }

    #[test]
    fn ensure_secret_not_referenced_rejects_used_keys_and_allows_free_keys() {
        let config = serde_json::json!({
            "llm": {"providers": [{"apiKey": "tyco-secret:active-secret"}]},
            "nested": ["tyco-secret:nested-secret"],
            "variables": [{"id": "token", "name": "TOKEN", "isSecret": true}]
        });
        assert!(ensure_secret_not_referenced(&config, "active-secret").is_err());
        assert!(ensure_secret_not_referenced(&config, "nested-secret").is_err());
        assert!(ensure_secret_not_referenced(&config, "unused-secret").is_ok());
        assert!(ensure_secret_not_referenced(&config, "var.token").is_ok());
    }
}
