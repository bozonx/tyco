//! Origin authorization uses a typed policy rather than arbitrary configuration paths.
use super::request::{prepare, prepare_webhook, request_origin, PreparedRequest, Protocol};
use crate::errors::AppError;
use crate::models::user_config;
use crate::services::secrets::{origin_of, Secrets, VARIABLE_SECRET_PREFIX};
use crate::services::variables::{self, Place, VariableValues};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[derive(Default)]
pub struct NetworkPolicy {
    allowed_origins: HashSet<String>,
    /// Where the value of each secret variable may go, by secret id: the
    /// webhooks whose URL, headers or body refer to the variable.
    variable_secret_origins: BTreeMap<String, Vec<String>>,
    /// The webhooks whose URL refers to a secret variable: their origin is
    /// known only with the values of the secrets, see `bind_variable_secrets`.
    secret_url_webhooks: Vec<SecretUrlWebhook>,
    /// Current origin of each configurable-URL LLM provider (`billing`, `ollama`)
    /// on this device, by secret id (`llm.<provider id>`): keeps the key bound
    /// when `baseUrl` or a variable in it changes.
    provider_secret_origins: BTreeMap<String, Option<String>>,
    variables: VariableValues,
}

/// A webhook whose URL holds a secret variable, and the secrets it sends.
struct SecretUrlWebhook {
    url: String,
    secret_ids: Vec<String>,
}

impl NetworkPolicy {
    /// The endpoints of `config`, their variables filled with `variables`,
    /// the values of this device; one that refers to a variable without a
    /// value allows nothing.
    pub fn from_config(config: &Value, variables: &VariableValues) -> Self {
        let mut variable_secret_origins: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut secret_url_webhooks = Vec::new();
        for webhook in webhooks(config) {
            let Some(url) = webhook["url"].as_str() else {
                continue;
            };
            let headers = webhook["headers"]
                .as_object()
                .into_iter()
                .flat_map(|headers| headers.values());
            let is_get = webhook["method"]
                .as_str()
                .is_some_and(|method| method.eq_ignore_ascii_case("GET"));
            let body_template = (!is_get).then_some(&webhook["payloadTemplate"]);
            let templates = headers
                .chain(std::iter::once(&webhook["url"]))
                .chain(body_template)
                .filter_map(Value::as_str);
            let mut secret_ids: Vec<String> = Vec::new();
            for template in templates {
                for name in variables::references(template) {
                    if let Some(id) = variables.secret_id_of(name) {
                        if !secret_ids.iter().any(|known| known == id) {
                            secret_ids.push(id.to_owned());
                        }
                    }
                }
            }
            if variables.refers_to_secret(url) {
                secret_url_webhooks.push(SecretUrlWebhook {
                    url: url.to_owned(),
                    secret_ids,
                });
                continue;
            }
            let Some(origin) = origin_here(url, variables, Place::Url) else {
                continue;
            };
            for id in secret_ids {
                bind(&mut variable_secret_origins, id, &origin);
            }
        }
        let provider_secret_origins = configurable_llm_providers(config)
            .filter_map(|provider| {
                let id = provider.get("id").and_then(Value::as_str)?;
                let origin = provider
                    .get("baseUrl")
                    .and_then(Value::as_str)
                    .and_then(|url| origin_here(url, variables, Place::Url));
                Some((format!("llm.{id}"), origin))
            })
            .collect();
        let allowed_origins = configured_template_base_urls(config)
            .filter_map(|url| origin_here(url, variables, Place::Url))
            .chain(
                stt_base_urls(config)
                    .filter_map(|url| url::Url::parse(url).ok())
                    .filter_map(|url| origin_of(&url)),
            )
            .collect();
        Self {
            allowed_origins,
            variable_secret_origins,
            secret_url_webhooks,
            provider_secret_origins,
            variables: variables.clone(),
        }
    }

    /// `secrets` with each secret variable bound to the webhooks that refer
    /// to it; one that no webhook refers to goes nowhere. A webhook whose URL
    /// holds a secret goes to the origin the values of this device give it.
    pub fn bind_variable_secrets(&self, mut secrets: Secrets) -> Secrets {
        let mut origins = self.variable_secret_origins.clone();
        for webhook in &self.secret_url_webhooks {
            let mut values = self.variables.clone();
            values.load_secrets(&webhook.url, || secrets.clone());
            let Some(origin) = origin_here(&webhook.url, &values, Place::WebhookUrl) else {
                continue;
            };
            for id in &webhook.secret_ids {
                bind(&mut origins, id.clone(), &origin);
            }
        }
        for (id, entry) in secrets.iter_mut() {
            if id.starts_with(VARIABLE_SECRET_PREFIX) {
                entry.origins = origins.get(id).cloned().unwrap_or_default();
            }
        }
        secrets
    }

    /// Updates origins of configurable-URL LLM provider keys (`billing`, `ollama`)
    /// to match the provider's resolved `baseUrl` on this device, so changing
    /// `baseUrl` or a variable in it does not break the saved API key.
    pub fn bind_provider_secrets(&self, mut secrets: Secrets) -> Secrets {
        for (id, origin) in &self.provider_secret_origins {
            if let Some(entry) = secrets.get_mut(id) {
                entry.origins = origin.iter().cloned().collect();
            }
        }
        secrets
    }

    /// Resolved origins configured for the `billing` provider on this device.
    pub fn billing_origins(&self) -> Vec<String> {
        self.provider_secret_origins
            .get("llm.billing")
            .and_then(|origin| origin.as_ref())
            .into_iter()
            .cloned()
            .collect()
    }

    pub fn ensure_allowed(
        &self,
        protocol: Protocol,
        url: &str,
        secrets: &Secrets,
    ) -> Result<(), AppError> {
        let origin = request_origin(protocol, url)?;
        if self.allowed_origins.contains(&origin)
            || secrets
                .values()
                .any(|entry| entry.origins.contains(&origin))
        {
            Ok(())
        } else {
            Err(AppError::InvalidInput(format!(
                "Network origin \"{origin}\" is not configured"
            )))
        }
    }

    pub fn prepare(
        &self,
        protocol: Protocol,
        url: &str,
        headers: &[(String, String)],
        secrets: &Secrets,
    ) -> Result<PreparedRequest, AppError> {
        self.ensure_allowed(protocol, url, secrets)?;
        prepare(protocol, url, headers, secrets)
    }

    /// `prepare` for a webhook, see `request::prepare_webhook`.
    pub fn prepare_webhook(
        &self,
        url: &str,
        headers: &[(String, String)],
        secrets: &Secrets,
    ) -> Result<PreparedRequest, AppError> {
        self.ensure_allowed(Protocol::Http, url, secrets)?;
        prepare_webhook(url, headers, secrets)
    }
}

/// The origin of the URL template `url` with the values of this device.
fn origin_here(url: &str, variables: &VariableValues, place: Place) -> Option<String> {
    variables::substitute(url, variables, place)
        .ok()
        .and_then(|value| url::Url::parse(&value).ok())
        .and_then(|value| origin_of(&value))
}

/// Lets the secret `id` go to `origin`.
fn bind(origins: &mut BTreeMap<String, Vec<String>>, id: String, origin: &str) {
    let origins = origins.entry(id).or_default();
    if !origins.iter().any(|known| known == origin) {
        origins.push(origin.to_owned());
    }
}

/// Endpoints whose URLs may contain `{{var:NAME}}`: language model providers
/// and enabled webhooks on this platform.
fn configured_template_base_urls(config: &serde_json::Value) -> impl Iterator<Item = &str> {
    let llm_providers = config
        .get("llm")
        .and_then(|value| value.get("providers"))
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.get("baseUrl"))
        .filter_map(serde_json::Value::as_str);

    let webhooks = webhooks(config)
        .filter_map(|config| config.get("url"))
        .filter_map(serde_json::Value::as_str);

    llm_providers.chain(webhooks)
}

/// Self-hosted speech servers (literal URLs, no variable substitution).
fn stt_base_urls(config: &serde_json::Value) -> impl Iterator<Item = &str> {
    config
        .get("stt")
        .and_then(|value| value.get("providers"))
        .and_then(serde_json::Value::as_object)
        .into_iter()
        .flat_map(|providers| providers.values())
        .filter_map(|entry| entry.get("baseUrl"))
        .filter_map(serde_json::Value::as_str)
}

fn configurable_llm_providers(config: &Value) -> impl Iterator<Item = &Value> {
    config
        .get("llm")
        .and_then(|value| value.get("providers"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|provider| {
            matches!(
                provider.get("type").and_then(Value::as_str),
                Some("billing" | "ollama" | "openaiCompatible")
            )
        })
}

/// The settings of the enabled webhook commands of `config` on this platform.
fn webhooks(config: &Value) -> impl Iterator<Item = &Value> {
    config
        .get("commands")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|command| {
            command.get("operationId").and_then(Value::as_str) == Some("webhook")
                && command.get("isEnabled").and_then(Value::as_bool) != Some(false)
                && command.get("platforms").is_none_or(|p| {
                    user_config::is_on_this_platform(&user_config::platforms_from(p))
                })
        })
        .filter_map(|command| command.get("operationConfig"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::secrets::SecretEntry;

    fn ensure_allowed_origin(
        protocol: Protocol,
        url: &str,
        config: &Value,
        secrets: &Secrets,
    ) -> Result<(), AppError> {
        NetworkPolicy::from_config(config, &VariableValues::default())
            .ensure_allowed(protocol, url, secrets)
    }

    #[test]
    fn endpoints_take_the_variables_of_this_device() {
        let config = serde_json::json!({
            "llm": {"providers": [{"type": "openaiCompatible", "baseUrl": "{{var:LOCAL_API}}/v1"}]},
            "commands": [{"operationId": "webhook", "operationConfig": {"url": "{{var:HOOKS}}/run"}}]
        });
        let secrets = crate::services::secrets::Secrets::new();
        let values = VariableValues::from_pairs(&[("LOCAL_API", "http://localhost:11434")]);
        let policy = NetworkPolicy::from_config(&config, &values);
        assert!(policy
            .ensure_allowed(Protocol::Http, "http://localhost:11434/v1/models", &secrets)
            .is_ok());
        // a variable without a value allows nothing
        let policy = NetworkPolicy::from_config(&config, &VariableValues::default());
        assert!(policy
            .ensure_allowed(Protocol::Http, "http://localhost:11434/v1/models", &secrets)
            .is_err());
    }

    #[test]
    fn a_secret_in_a_webhook_url_goes_to_the_origin_its_value_gives() {
        let config = serde_json::json!({
            "variables": [
                {"id": "hook", "name": "HOOK", "isSecret": true},
                {"id": "token", "name": "TOKEN", "isSecret": true}
            ],
            "commands": [
                {"operationId": "webhook", "operationConfig": {"url": "{{var:HOOK}}?text={{TEXT}}"}},
                {"operationId": "webhook", "operationConfig": {
                    "url": "https://api.example/bot{{var:TOKEN}}/send"
                }}
            ]
        });
        let values = VariableValues::of(
            &config,
            &variables::Builtins {
                user_dir: "",
                device_id: "",
            },
        );
        let policy = NetworkPolicy::from_config(&config, &values);
        let mut secrets = Secrets::new();
        for (id, value) in [
            ("var.hook", "https://hooks.example/services/T0"),
            ("var.token", "123:abc"),
        ] {
            secrets.insert(
                id.into(),
                SecretEntry {
                    value: value.into(),
                    origins: Vec::new(),
                },
            );
        }
        let bound = policy.bind_variable_secrets(secrets);
        assert_eq!(bound["var.hook"].origins, ["https://hooks.example"]);
        assert_eq!(bound["var.token"].origins, ["https://api.example"]);
        assert!(policy
            .ensure_allowed(Protocol::Http, "https://hooks.example/services/T0", &bound)
            .is_ok());
        // without the secret there is no origin to send to
        let unbound = policy.bind_variable_secrets(Secrets::new());
        assert!(policy
            .ensure_allowed(
                Protocol::Http,
                "https://hooks.example/services/T0",
                &unbound
            )
            .is_err());
    }

    #[test]
    fn a_secret_variable_goes_to_the_webhooks_that_refer_to_it() {
        let config = serde_json::json!({
            "variables": [{"id": "token", "name": "TOKEN", "isSecret": true}],
            "commands": [
                {"operationId": "webhook", "operationConfig": {
                    "url": "https://hooks.example/run",
                    "headers": {"authorization": "Bearer {{var:TOKEN}}"}
                }},
                {"operationId": "webhook", "operationConfig": {
                    "url": "https://body.example/run",
                    "payloadTemplate": "{\"token\": \"{{var:TOKEN}}\"}"
                }},
                {"operationId": "webhook", "operationConfig": {"url": "https://plain.example"}}
            ]
        });
        let values = VariableValues::of(
            &config,
            &variables::Builtins {
                user_dir: "",
                device_id: "",
            },
        );
        let policy = NetworkPolicy::from_config(&config, &values);
        let mut secrets = Secrets::new();
        for id in ["var.token", "var.unused"] {
            secrets.insert(
                id.into(),
                SecretEntry {
                    value: "key".into(),
                    origins: vec!["https://elsewhere.example".into()],
                },
            );
        }
        let bound = policy.bind_variable_secrets(secrets);
        assert_eq!(
            bound["var.token"].origins,
            ["https://hooks.example", "https://body.example"]
        );
        assert!(bound["var.unused"].origins.is_empty());
        let header = [(
            String::from("authorization"),
            String::from("Bearer tyco-secret:var.token"),
        )];
        assert!(policy
            .prepare(Protocol::Http, "https://hooks.example/run", &header, &bound)
            .is_ok());
        assert!(policy
            .prepare(Protocol::Http, "https://plain.example/", &header, &bound)
            .is_err());
    }

    #[test]
    fn allows_configured_webhooks_without_a_secret() {
        let config = serde_json::json!({"commands":[{"id":"hook", "operationId":"webhook", "operationConfig":{"url":"https://hooks.example/run?text={{TEXT}}"}}]});
        let secrets = crate::services::secrets::Secrets::new();
        assert!(ensure_allowed_origin(
            Protocol::Http,
            "https://hooks.example/run?text=value",
            &config,
            &secrets
        )
        .is_ok());
        assert!(ensure_allowed_origin(
            Protocol::Http,
            "https://other.example/run",
            &config,
            &secrets
        )
        .is_err());
    }

    #[test]
    fn allows_only_configured_or_secret_bound_origins() {
        let config = serde_json::json!({"llm":{"providers":[{"baseUrl":"http://localhost:11434/v1" }]
            },"stt":{"providers":{"sherpaOnnx":{"baseUrl":"wss://speech.example/v1" }}
        }});
        let mut secrets = crate::services::secrets::Secrets::new();
        secrets.insert(
            "llm.google".into(),
            SecretEntry {
                value: "key".into(),
                origins: vec!["https://generativelanguage.googleapis.com".into()],
            },
        );

        assert!(ensure_allowed_origin(
            Protocol::Http,
            "http://localhost:11434/v1/models",
            &config,
            &secrets
        )
        .is_ok());
        assert!(ensure_allowed_origin(
            Protocol::WebSocket,
            "wss://speech.example/v1",
            &config,
            &secrets
        )
        .is_ok());
        assert!(ensure_allowed_origin(
            Protocol::WebSocket,
            "wss://other-speech.example/v1",
            &config,
            &secrets
        )
        .is_err());
        assert!(ensure_allowed_origin(
            Protocol::Http,
            "https://generativelanguage.googleapis.com/v1/models",
            &config,
            &secrets
        )
        .is_ok());
        assert!(ensure_allowed_origin(
            Protocol::Http,
            "http://169.254.169.254/latest/meta-data",
            &config,
            &secrets
        )
        .is_err());
    }

    #[test]
    fn billing_provider_secret_follows_resolved_base_url() {
        let config = serde_json::json!({
            "llm": {
                "providers": [
                    {"id": "billing", "type": "billing", "baseUrl": "{{var:BILLING_URL}}/api/v1"}
                ]
            }
        });
        let values = VariableValues::from_pairs(&[("BILLING_URL", "https://billing.example:8443")]);
        let policy = NetworkPolicy::from_config(&config, &values);
        let mut secrets = Secrets::new();
        secrets.insert(
            "llm.billing".into(),
            SecretEntry {
                value: "gw-key".into(),
                origins: vec!["http://localhost:3011".into()],
            },
        );
        let bound = policy.bind_provider_secrets(secrets);
        assert_eq!(
            bound["llm.billing"].origins,
            ["https://billing.example:8443"]
        );
    }
}
