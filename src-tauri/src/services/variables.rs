//! Variables of the commands: a name the user data declares once
//! (`variables`), a value each device sets on its own (`variableValues`).
//! A template refers to one as `{{var:NAME}}`; see `variables.ts` of
//! `@tyco/shared`, which follows the same rules, and the shared fixtures that
//! check both.
//!
//! Nested variable references are resolved before escaping. Text and selection
//! placeholders inside values stay literal. A variable without a value on this device stops
//! the run instead of leaving an empty string in its place.
//!
//! A secret variable keeps its value in the secret store under
//! [`secret_id`]. Only the command of a script takes one here ([`Place::Script`]);
//! the webview puts a webhook's in its URL, headers and body as a reference
//! or a marker the network proxy fills. Its value is literal, and no other variable may refer
//! to it.
use std::collections::{BTreeMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::errors::AppError;
use crate::services::secrets::{Secrets, VARIABLE_SECRET_PREFIX};

/// The prefix of the built-in variables; a variable of the user never has it.
pub const BUILTIN_PREFIX: &str = "TYCO_";
/// The prefix a variable of the user takes in the environment of a script,
/// so that it never stands in for a variable of the system (`PATH`, …).
pub const ENV_PREFIX: &str = "TYCO_VAR_";
/// The user data folder.
pub const USER_DIR: &str = "TYCO_USER_DIR";
/// The id of this device.
pub const DEVICE_ID: &str = "TYCO_DEVICE_ID";

static REFERENCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{var:([A-Za-z_][A-Za-z0-9_]*)\}\}").expect("valid variable pattern")
});

/// The id of the secret that holds the value of the secret variable `id`.
pub fn secret_id(variable_id: &str) -> String {
    format!("{VARIABLE_SECRET_PREFIX}{variable_id}")
}

/// What a template is filled for: the escaping of a value depends on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    /// The command of a script: a value as it is; takes secret variables.
    Script,
    /// The URL of a webhook: a value as it is; takes secret variables.
    WebhookUrl,
    /// A prompt, a working directory: the value as it is.
    Text,
    /// A URL, e.g. the base URL of a provider: the value as it is, so that
    /// it may hold a base address; the URL is checked as a whole after.
    Url,
    /// The value of an HTTP header: as it is, without a line break.
    Header,
}

impl Place {
    #[cfg(test)]
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "text" => Some(Self::Text),
            "url" => Some(Self::Url),
            "header" => Some(Self::Header),
            _ => None,
        }
    }
}

/// The values the variables have on this device, by name, the built-in ones
/// included. A variable without a value is not there.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VariableValues {
    user: BTreeMap<String, String>,
    builtin: BTreeMap<String, String>,
    /// The secret variables: the id of the secret of each, by name.
    secret_ids: BTreeMap<String, String>,
    /// The values of the secret variables, once read from the secret store.
    secret_values: BTreeMap<String, String>,
}

#[derive(Default)]
struct Resolution {
    values: BTreeMap<String, String>,
    missing: Vec<String>,
    cycles: Vec<String>,
    /// Secret variables another variable refers to.
    nested_secrets: Vec<String>,
}

/// What the built-in variables stand for on this device.
pub struct Builtins<'a> {
    pub user_dir: &'a str,
    pub device_id: &'a str,
}

impl VariableValues {
    /// The values of `config`, joined by the backend: each declared variable
    /// with the value this device set for it.
    pub fn of(config: &Value, builtins: &Builtins) -> Self {
        let values = &config["variableValues"];
        let declared = || config["variables"].as_array().into_iter().flatten();
        let current_names: HashSet<_> = declared()
            .filter_map(|variable| variable["name"].as_str())
            .collect();
        let previous_names: BTreeMap<_, _> = declared()
            .filter_map(|variable| {
                let name = variable["name"].as_str()?;
                Some((name, variable["previousNames"].as_array()?))
            })
            .flat_map(|(name, previous)| {
                previous
                    .iter()
                    .filter_map(Value::as_str)
                    .map(move |old| (old, name))
            })
            .filter(|(old, _)| !current_names.contains(old) && !old.starts_with(BUILTIN_PREFIX))
            .collect();
        let user = declared()
            .filter(|variable| !is_secret(variable))
            .filter_map(|variable| {
                let name = variable["name"].as_str()?;
                let value = values[variable["id"].as_str()?].as_str()?;
                (!value.trim().is_empty()).then(|| {
                    let value = fill_references(value, |old| {
                        previous_names
                            .get(old)
                            .map(|current| format!("{{{{var:{current}}}}}"))
                    });
                    (name.to_owned(), value)
                })
            })
            .collect();
        let secret_ids = declared()
            .filter(|variable| is_secret(variable))
            .filter_map(|variable| {
                let name = variable["name"].as_str()?;
                Some((name.to_owned(), secret_id(variable["id"].as_str()?)))
            })
            .collect();
        let builtin = [
            (USER_DIR, builtins.user_dir),
            (DEVICE_ID, builtins.device_id),
        ]
        .into_iter()
        .filter(|(_, value)| !value.is_empty())
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect();
        Self {
            user,
            builtin,
            secret_ids,
            secret_values: BTreeMap::new(),
        }
    }

    /// Whether `template` refers to a secret variable.
    pub fn refers_to_secret(&self, template: &str) -> bool {
        references(template)
            .iter()
            .any(|name| self.secret_ids.contains_key(*name))
    }

    /// Takes the values of the secret variables `template` refers to from
    /// `secrets`, read only when there is one: reading may unlock the vault.
    /// One the store has no value for stays without a value.
    pub fn load_secrets(&mut self, template: &str, secrets: impl FnOnce() -> Secrets) {
        if !self.refers_to_secret(template) {
            return;
        }
        let secrets = secrets();
        for name in references(template) {
            if let Some(entry) = self.secret_ids.get(name).and_then(|id| secrets.get(id)) {
                self.secret_values
                    .insert(name.to_owned(), entry.value.clone());
            }
        }
    }

    /// The values of the secret variables read so far, e.g. to keep them out
    /// of a log.
    pub fn secret_values(&self) -> impl Iterator<Item = &str> {
        self.secret_values.values().map(String::as_str)
    }

    /// A secret variable with its value, for tests.
    #[cfg(test)]
    pub fn with_secret(mut self, name: &str, value: Option<&str>) -> Self {
        self.secret_ids
            .insert(name.to_owned(), secret_id(&name.to_ascii_lowercase()));
        if let Some(value) = value {
            self.secret_values.insert(name.to_owned(), value.to_owned());
        }
        self
    }

    /// Values by name, for tests.
    #[cfg(test)]
    pub fn from_pairs(pairs: &[(&str, &str)]) -> Self {
        let mut values = Self::default();
        for (name, value) in pairs {
            let map = if name.starts_with(BUILTIN_PREFIX) {
                &mut values.builtin
            } else {
                &mut values.user
            };
            map.insert((*name).to_owned(), (*value).to_owned());
        }
        values
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        if self.secret_ids.contains_key(name) {
            return self.secret_values.get(name).map(String::as_str);
        }
        self.builtin
            .get(name)
            .or_else(|| self.user.get(name))
            .map(String::as_str)
    }

    /// The id of the secret of the secret variable `name`.
    pub fn secret_id_of(&self, name: &str) -> Option<&str> {
        self.secret_ids.get(name).map(String::as_str)
    }

    fn is_secret(&self, name: &str) -> bool {
        self.secret_ids.contains_key(name)
    }

    /// The name a variable has in the environment of a script.
    pub fn env_name(name: &str) -> String {
        if name.starts_with(BUILTIN_PREFIX) {
            name.to_owned()
        } else {
            format!("{ENV_PREFIX}{name}")
        }
    }

    /// Resolve only the requested dependencies; built-in values stay literal.
    fn resolve_names(&self, names: &[&str]) -> Resolution {
        let mut result = Resolution::default();
        let mut visiting = HashSet::new();
        let mut visited = HashSet::new();
        for name in names {
            if self.is_secret(name) {
                // literal: a secret value is never a template
                match self.get(name) {
                    Some(value) => {
                        result.values.insert((*name).to_owned(), value.to_owned());
                    }
                    None if !result.missing.iter().any(|item| item == name) => {
                        result.missing.push((*name).to_owned());
                    }
                    None => {}
                }
                continue;
            }
            self.visit(name, &mut visiting, &mut visited, &mut result);
        }
        result
    }

    fn visit(
        &self,
        name: &str,
        visiting: &mut HashSet<String>,
        visited: &mut HashSet<String>,
        result: &mut Resolution,
    ) {
        // reached from the value of another variable
        if self.is_secret(name) {
            if !result.nested_secrets.iter().any(|item| item == name) {
                result.nested_secrets.push(name.to_owned());
            }
            return;
        }
        if visiting.contains(name) {
            if !result.cycles.iter().any(|item| item == name) {
                result.cycles.push(name.to_owned());
            }
            return;
        }
        if !visited.insert(name.to_owned()) {
            return;
        }
        let Some(value) = self.get(name) else {
            result.missing.push(name.to_owned());
            return;
        };
        if name.starts_with(BUILTIN_PREFIX) {
            result.values.insert(name.to_owned(), value.to_owned());
            return;
        }
        visiting.insert(name.to_owned());
        let dependencies = references(value);
        for dependency in &dependencies {
            self.visit(dependency, visiting, visited, result);
        }
        visiting.remove(name);
        if dependencies
            .iter()
            .all(|dependency| result.values.contains_key(*dependency))
        {
            let value = REFERENCE
                .replace_all(value, |captures: &regex::Captures| {
                    result.values.get(&captures[1]).cloned().unwrap_or_default()
                })
                .into_owned();
            result.values.insert(name.to_owned(), value);
        }
    }

    /// Resolves `names` in a single pass; entries with missing or cyclic
    /// dependencies are omitted.
    pub fn resolve_all(&self, names: &[&str]) -> BTreeMap<String, String> {
        self.resolve_names(names).values
    }

    /// The environment of a script: every successfully resolved variable,
    /// and the secret ones only when `command` refers to them.
    pub fn env(&self, command: &str) -> Vec<(String, String)> {
        let secrets = references(command)
            .into_iter()
            .filter_map(|name| {
                let value = self.secret_values.get(name)?;
                Some((Self::env_name(name), value.clone()))
            })
            .collect::<Vec<_>>();
        let non_secret_names: Vec<&str> = self
            .builtin
            .keys()
            .chain(self.user.keys())
            .map(String::as_str)
            .collect();
        let resolved = self.resolve_names(&non_secret_names).values;
        self.builtin
            .keys()
            .chain(self.user.keys())
            .filter_map(|name| {
                resolved
                    .get(name)
                    .map(|value| (Self::env_name(name), value.clone()))
            })
            .chain(secrets)
            .collect()
    }
}

/// The names `template` refers to, each once, in their order.
pub fn references(template: &str) -> Vec<&str> {
    let mut seen = HashSet::new();
    REFERENCE
        .captures_iter(template)
        .filter_map(|captures| captures.get(1).map(|name| name.as_str()))
        .filter(|name| seen.insert(*name))
        .collect()
}

/// `template` with each reference replaced by `value_of` its name; one
/// without a value stays as it is.
pub fn fill_references(template: &str, value_of: impl Fn(&str) -> Option<String>) -> String {
    REFERENCE
        .replace_all(template, |captures: &regex::Captures| {
            value_of(&captures[1]).unwrap_or_else(|| captures[0].to_string())
        })
        .into_owned()
}

/// Missing dependencies and cyclic references, each once.
#[cfg(test)]
pub fn missing<'a>(
    templates: impl IntoIterator<Item = &'a str>,
    values: &VariableValues,
) -> Vec<String> {
    let names: Vec<&str> = templates.into_iter().flat_map(references).collect();
    let result = values.resolve_names(&names);
    result.missing.into_iter().chain(result.cycles).collect()
}

/// The error of a run that refers to variables without a value here.
pub fn not_set_error(names: &[String]) -> AppError {
    AppError::VariableNotSet(format!(
        "Set the value of {} on this device: {}",
        if names.len() == 1 {
            "the variable"
        } else {
            "the variables"
        },
        names.join(", ")
    ))
}

/// `template` with every variable filled for `place`.
pub fn substitute(
    template: &str,
    values: &VariableValues,
    place: Place,
) -> Result<String, AppError> {
    let names = references(template);
    if let Some(name) = names
        .iter()
        .find(|name| !matches!(place, Place::Script | Place::WebhookUrl) && values.is_secret(name))
    {
        return Err(secret_misplaced_error(name));
    }
    let resolved = values.resolve_names(&names);
    if let Some(name) = resolved.nested_secrets.first() {
        return Err(secret_misplaced_error(name));
    }
    if !resolved.cycles.is_empty() {
        return Err(AppError::InvalidInput(format!(
            "Cyclic variable references: {}",
            resolved.cycles.join(", ")
        )));
    }
    if !resolved.missing.is_empty() {
        return Err(not_set_error(&resolved.missing));
    }
    if place == Place::Header {
        if let Some(name) = references(template).into_iter().find(|name| {
            resolved
                .values
                .get(*name)
                .is_some_and(|value| value.contains(['\r', '\n']))
        }) {
            return Err(AppError::InvalidInput(format!(
                "The value of the variable {name} has a line break and cannot go into a header"
            )));
        }
    }
    Ok(REFERENCE
        .replace_all(template, |captures: &regex::Captures| {
            resolved
                .values
                .get(&captures[1])
                .cloned()
                .unwrap_or_default()
        })
        .into_owned())
}

/// A secret variable where it cannot go: the error names the variable, never
/// its value.
fn secret_misplaced_error(name: &str) -> AppError {
    AppError::InvalidInput(format!(
        "The secret variable {name} can be used only in the URL, the headers and the body of a webhook and in the command of a script"
    ))
}

/// Whether the declaration `variable` is of a secret variable.
pub fn is_secret(variable: &Value) -> bool {
    variable["isSecret"].as_bool().unwrap_or(false)
}

/// The placeholder of the variable `name`.
pub fn placeholder(name: &str) -> String {
    format!("{{{{var:{name}}}}}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn values_come_from_the_declarations_and_the_device() {
        let config = json!({
            "variables": [
                {"id": "notes", "name": "NOTES_DIR"},
                {"id": "api", "name": "LOCAL_API"},
                {"id": "blank", "name": "BLANK"}
            ],
            "variableValues": {"notes": "/n", "blank": "  ", "gone": "x"}
        });
        let values = VariableValues::of(
            &config,
            &Builtins {
                user_dir: "/sync/tyco",
                device_id: "d1",
            },
        );
        assert_eq!(values.get("NOTES_DIR"), Some("/n"));
        assert_eq!(values.get("LOCAL_API"), None);
        assert_eq!(values.get("BLANK"), None);
        assert_eq!(values.get(USER_DIR), Some("/sync/tyco"));
        assert_eq!(
            values.env(""),
            vec![
                (String::from("TYCO_DEVICE_ID"), String::from("d1")),
                (String::from("TYCO_USER_DIR"), String::from("/sync/tyco")),
                (String::from("TYCO_VAR_NOTES_DIR"), String::from("/n")),
            ]
        );
    }

    #[test]
    fn device_values_use_the_current_name_of_a_synced_variable() {
        let config = json!({
            "variables": [
                {"id": "root", "name": "ROOT", "previousNames": ["OLD_ROOT"]},
                {"id": "child", "name": "CHILD"}
            ],
            "variableValues": {"root": "/notes", "child": "{{var:OLD_ROOT}}/today"}
        });
        let values = VariableValues::of(
            &config,
            &Builtins {
                user_dir: "",
                device_id: "",
            },
        );
        assert!(values
            .env("")
            .contains(&("TYCO_VAR_CHILD".into(), "/notes/today".into())));
    }

    #[test]
    fn script_environment_resolves_dependencies_and_omits_invalid_values() {
        let values = VariableValues::from_pairs(&[
            ("ROOT", "/a b"),
            ("CHILD", "{{var:ROOT}}/notes"),
            ("CYCLE", "{{var:CYCLE}}"),
            ("MISSING", "{{var:UNSET}}"),
        ]);
        assert_eq!(
            values.env(""),
            vec![
                ("TYCO_VAR_CHILD".to_owned(), "/a b/notes".to_owned()),
                ("TYCO_VAR_ROOT".to_owned(), "/a b".to_owned()),
            ]
        );
    }

    #[test]
    fn a_missing_variable_stops_the_substitution_and_is_named() {
        let values = VariableValues::from_pairs(&[("A", "1")]);
        let error = substitute("{{var:A}}/{{var:B}}/{{var:B}}", &values, Place::Url).unwrap_err();
        assert!(matches!(&error, AppError::VariableNotSet(message) if message.ends_with(": B")));
        assert_eq!(
            missing(["{{var:A}} {{var:C}}", "{{var:B}}"], &values),
            ["C", "B"]
        );
    }

    #[test]
    fn a_secret_variable_goes_only_into_the_command_of_a_script() {
        let config = json!({
            "variables": [
                {"id": "token", "name": "TOKEN", "isSecret": true},
                {"id": "plain", "name": "PLAIN"}
            ],
            "variableValues": {"token": "stale plain value", "plain": "p"}
        });
        let mut values = VariableValues::of(
            &config,
            &Builtins {
                user_dir: "",
                device_id: "",
            },
        );
        // the value of a secret variable is never the plain one of the device
        assert_eq!(values.get("TOKEN"), None);
        let mut read = false;
        values.load_secrets("echo {{var:PLAIN}}", || {
            read = true;
            Secrets::new()
        });
        assert!(!read, "a template without a secret does not open the vault");
        values.load_secrets("curl -H {{var:TOKEN}}", || {
            let mut secrets = Secrets::new();
            secrets.insert(
                secret_id("token"),
                crate::services::secrets::SecretEntry {
                    value: String::from("s3cret"),
                    origins: Vec::new(),
                },
            );
            secrets
        });
        assert_eq!(
            substitute("{{var:TOKEN}}", &values, Place::Script).unwrap(),
            "s3cret"
        );
        for place in [Place::Text, Place::Url, Place::Header] {
            let error = substitute("{{var:TOKEN}}", &values, place).unwrap_err();
            assert!(!error.to_string().contains("s3cret"), "{error}");
        }
        // the script gets it only when its command refers to it
        assert!(!values
            .env("echo")
            .iter()
            .any(|(_, value)| value == "s3cret"));
        assert!(values
            .env("echo {{var:TOKEN}}")
            .contains(&(String::from("TYCO_VAR_TOKEN"), String::from("s3cret"))));
        assert_eq!(values.secret_values().collect::<Vec<_>>(), ["s3cret"]);
    }

    #[test]
    fn no_variable_refers_to_a_secret_one_and_its_value_stays_literal() {
        let values = VariableValues::from_pairs(&[("URL", "https://x/{{var:TOKEN}}")])
            .with_secret("TOKEN", Some("{{var:URL}}"));
        assert!(matches!(
            substitute("{{var:URL}}", &values, Place::Script),
            Err(AppError::InvalidInput(_))
        ));
        assert_eq!(
            substitute("{{var:TOKEN}}", &values, Place::Script).unwrap(),
            "{{var:URL}}"
        );
        assert!(values.env("").is_empty());
        let unset = VariableValues::default().with_secret("TOKEN", None);
        assert!(matches!(
            substitute("{{var:TOKEN}}", &unset, Place::Script),
            Err(AppError::VariableNotSet(_))
        ));
    }

    /// The cases of `packages/shared/fixtures/variable-substitution.json` the
    /// backend fills: those without the text of a run and of its places.
    #[test]
    fn shared_substitution_fixtures_match_the_webview() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../packages/shared/fixtures/variable-substitution.json"
        ))
        .unwrap();
        let mut count = 0;
        for case in cases {
            let name = &case["name"];
            let Some(place) = case["place"].as_str().and_then(Place::parse) else {
                continue;
            };
            if case.get("text").is_some() {
                continue;
            }
            let pairs: Vec<(String, String)> = case["values"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(name, value)| (name.clone(), value.as_str().unwrap().to_owned()))
                .collect();
            let pairs: Vec<(&str, &str)> = pairs
                .iter()
                .map(|(name, value)| (name.as_str(), value.as_str()))
                .collect();
            let values = VariableValues::from_pairs(&pairs);
            let template = case["template"].as_str().unwrap();
            let result = substitute(template, &values, place);
            if let Some(expected) = case["expected"].as_str() {
                assert_eq!(result.unwrap(), expected, "{name}");
            } else if case.get("cycles").is_some() {
                assert!(matches!(result, Err(AppError::InvalidInput(_))), "{name}");
            } else if let Some(names) = case["missing"].as_array() {
                let names: Vec<&str> = names.iter().filter_map(Value::as_str).collect();
                assert_eq!(missing([template], &values), names, "{name}");
                assert!(matches!(result, Err(AppError::VariableNotSet(_))), "{name}");
            } else {
                assert!(matches!(result, Err(AppError::InvalidInput(_))), "{name}");
            }
            count += 1;
        }
        assert!(count > 0);
    }
}
