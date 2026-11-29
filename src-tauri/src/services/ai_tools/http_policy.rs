//! What the `http_request` tool may reach where a call comes from: its
//! network access by address class and scheme, the origin rules of an AI
//! command and the secret variables it may send. Pure over the config and the profile,
//! read anew for every call, so that a revoked rule or grant takes effect.
//! See `dev_docs/architecture.md`, "The http_request tool".

use serde_json::Value;

use super::permissions::{
    ai_command_tools, is_core_tool_enabled, is_tool_available, whitelist_has, ToolCallContext,
    CORE_SOURCE_KIND,
};
use crate::errors::AppError;
use crate::models::user_config;
use crate::services::ai_workspace::{AiProfile, HttpAccess, HttpRule, HttpSettings};
use crate::services::net::address::{is_device_local_host, AddressClass};
use crate::services::secrets::origin_of;
use crate::services::variables;

/// The core source of the HTTP tool.
pub const HTTP_SOURCE_ID: &str = "http";
pub const HTTP_TOOL_NAME: &str = "http_request";

/// The methods the tool sends.
pub const METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
/// Headers a caller never sets: the client's own, and those that
/// would reach a cookie jar, a browser session or a proxy, none of which
/// there is.
pub const FORBIDDEN_HEADERS: &[&str] = &[
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "upgrade",
    "te",
    "trailer",
    "proxy-connection",
    "cookie",
    "proxy-authorization",
];
const MAX_RULES: usize = 200;
const MAX_HEADER_NAME_LEN: usize = 128;

/// Whether a method only reads.
pub fn is_read_method(method: &str) -> bool {
    matches!(method, "GET" | "HEAD")
}

fn refused(message: impl Into<String>) -> AppError {
    AppError::PermissionDenied(message.into())
}

/// The kind of a context for its defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ContextKind {
    Profile,
    Command,
    ProfileCommand,
}

/// The access of a context to a destination.
fn access_of(
    kind: ContextKind,
    settings: &HttpSettings,
    is_https: bool,
    class: AddressClass,
) -> HttpAccess {
    let access = &settings.access;
    let (own, profile_default, command_default) = match class {
        AddressClass::Blocked => return HttpAccess::Off,
        AddressClass::Public if is_https => (
            access.internet_https,
            HttpAccess::Regular,
            HttpAccess::Regular,
        ),
        AddressClass::Public => (access.internet_http, HttpAccess::AskEach, HttpAccess::Off),
        AddressClass::Private => (access.local_network, HttpAccess::AskEach, HttpAccess::Off),
        AddressClass::Loopback => (access.loopback, HttpAccess::AskEach, HttpAccess::Off),
    };
    match kind {
        ContextKind::Profile => own.unwrap_or(profile_default),
        // nobody answers in a command: asking means no
        ContextKind::Command | ContextKind::ProfileCommand => {
            match own.unwrap_or(if kind == ContextKind::Command {
                command_default
            } else {
                profile_default
            }) {
                HttpAccess::AskEach => HttpAccess::Off,
                other => other,
            }
        }
    }
}

/// The settings of a device for a profile (`profiles`) or a command
/// (`commands`): `tools.httpLocal` of the config.
fn device_settings(config: &Value, group: &str, id: &str) -> Option<HttpSettings> {
    let value = config.get("tools")?.get("httpLocal")?.get(group)?.get(id)?;
    serde_json::from_value(value.clone()).ok()
}

/// The shared settings of an AI command: `operationConfig.http`.
fn command_settings(config: &Value, command_id: &str) -> Option<HttpSettings> {
    serde_json::from_value(user_config::ai_command_http(config, command_id)?).ok()
}

/// What a call may reach in its context, decided before any connection.
#[derive(Debug, Clone)]
pub struct HttpContextPolicy {
    kind: ContextKind,
    pub settings: HttpSettings,
}

impl HttpContextPolicy {
    /// The policy of `context`, or why the tool may not be called there at
    /// all. `profile` is the profile of a profile chat, read for this call.
    pub fn of(
        context: &ToolCallContext,
        config: &Value,
        profile: Option<&AiProfile>,
    ) -> Result<Self, AppError> {
        if !is_tool_available(config, CORE_SOURCE_KIND, HTTP_SOURCE_ID, HTTP_TOOL_NAME) {
            return Err(refused("http_request is turned off in the settings"));
        }
        match context {
            ToolCallContext::AskAi => Err(refused("http_request is not offered in Ask AI")),
            ToolCallContext::Profile { profile_id } => {
                let profile = profile
                    .filter(|profile| is_core_tool_enabled(profile, HTTP_SOURCE_ID, HTTP_TOOL_NAME))
                    .ok_or_else(|| refused("http_request is not enabled in this profile"))?;
                let device = device_settings(config, "profiles", profile_id.trim());
                Ok(Self {
                    kind: ContextKind::Profile,
                    settings: HttpSettings::merged(profile.http.as_ref(), device.as_ref()),
                })
            }
            ToolCallContext::ProfileCommand {
                profile_id,
                command_id,
            } => {
                let profile = profile.ok_or_else(|| refused("The profile is unavailable"))?;
                if !super::permissions::is_profile_command_tool_allowed(
                    config,
                    command_id,
                    profile_id,
                    profile,
                    HTTP_SOURCE_ID,
                    HTTP_TOOL_NAME,
                    false,
                )? {
                    return Err(refused(
                        "http_request is not enabled for this profile command",
                    ));
                }
                let device = device_settings(config, "profiles", profile_id);
                Ok(Self {
                    kind: ContextKind::ProfileCommand,
                    settings: HttpSettings::merged(profile.http.as_ref(), device.as_ref()),
                })
            }
            ToolCallContext::AiCommand { command_id } => {
                if !whitelist_has(
                    &ai_command_tools(config, command_id),
                    CORE_SOURCE_KIND,
                    HTTP_SOURCE_ID,
                    HTTP_TOOL_NAME,
                ) {
                    return Err(refused("http_request is not enabled for this command"));
                }
                let shared = command_settings(config, command_id);
                let device = device_settings(config, "commands", command_id);
                Ok(Self {
                    kind: ContextKind::Command,
                    settings: HttpSettings::merged(shared.as_ref(), device.as_ref()),
                })
            }
        }
    }

    /// The access to a destination.
    pub fn access(&self, is_https: bool, class: AddressClass) -> HttpAccess {
        access_of(self.kind, &self.settings, is_https, class)
    }

    /// Checks a call to `origin`, resolved to `class`, before it connects.
    pub fn ensure_allowed(
        &self,
        method: &str,
        origin: &str,
        is_https: bool,
        class: AddressClass,
        has_credential: bool,
    ) -> Result<(), AppError> {
        if class == AddressClass::Blocked {
            return Err(refused(
                "The address is in a blocked range (link-local, metadata, multicast or reserved)",
            ));
        }
        if self.access(is_https, class) == HttpAccess::Off {
            return Err(refused(format!(
                "Network access to {} is turned off here",
                describe_destination(is_https, class)
            )));
        }
        if has_credential && !is_https && class == AddressClass::Public {
            return Err(refused(
                "A credential is never sent over plain HTTP to the internet",
            ));
        }
        if self.kind != ContextKind::Profile
            && !(self.kind == ContextKind::Command
                && is_read_method(method)
                && is_https
                && class == AddressClass::Public)
            && !self.has_rule(method, origin, class)
        {
            return Err(refused(format!(
                "No rule of this command allows {method} to {origin}"
            )));
        }
        Ok(())
    }

    /// Whether a rule allows `method` at `origin` of `class`.
    pub fn has_rule(&self, method: &str, origin: &str, class: AddressClass) -> bool {
        self.settings
            .rules
            .iter()
            .any(|rule| rule_matches(rule, method, origin, class))
    }

    /// The secret variable `name`, granted here and given for `origin`.
    pub fn secret_for(
        &self,
        config: &Value,
        name: &str,
        origin: &str,
    ) -> Result<GrantedSecret, AppError> {
        let variable = config["variables"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|variable| variable["name"].as_str() == Some(name))
            .ok_or_else(|| refused(format!("There is no variable \"{name}\"")))?;
        if !variables::is_secret(variable) {
            return Err(refused(format!(
                "\"{name}\" is not a secret variable; only secret variables go into a request"
            )));
        }
        let id = variable["id"].as_str().unwrap_or_default();
        if !self
            .settings
            .secret_variable_ids
            .iter()
            .any(|item| item == id)
        {
            return Err(refused(format!("\"{name}\" is not granted here")));
        }
        match variable[AI_HTTP_ORIGIN].as_str() {
            Some(own) if own == origin => Ok(GrantedSecret {
                name: name.to_string(),
                variable_id: id.to_string(),
            }),
            Some(own) => Err(refused(format!(
                "\"{name}\" may be sent only to {own}, not to {origin}"
            ))),
            None => Err(refused(format!(
                "\"{name}\" has no site where AI requests may send it"
            ))),
        }
    }
}

/// The field of a secret variable that names the only origin `http_request`
/// may send its value to.
pub const AI_HTTP_ORIGIN: &str = "aiHttpOrigin";

/// A secret variable a call sends: checked for its context and origin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrantedSecret {
    /// As the request names it in `{{var:NAME}}`.
    pub name: String,
    /// The stable id; its value is the secret `var.<id>`.
    pub variable_id: String,
}

fn rule_matches(rule: &HttpRule, method: &str, origin: &str, class: AddressClass) -> bool {
    rule.origin == origin
        && rule.methods.iter().any(|item| item == method)
        && rule.address_class.is_none_or(|own| own == class)
}

/// A destination as messages name it.
pub fn describe_destination(is_https: bool, class: AddressClass) -> &'static str {
    match class {
        AddressClass::Public if is_https => "the internet over HTTPS",
        AddressClass::Public => "the internet over plain HTTP",
        AddressClass::Private => "the local network",
        AddressClass::Loopback => "this computer",
        AddressClass::Blocked => "a blocked address",
    }
}

/// The normalized origin of an origin value, or why it is not one.
pub fn checked_origin(value: &str) -> Result<String, AppError> {
    let url = url::Url::parse(value.trim())
        .map_err(|_| AppError::InvalidInput(format!("Invalid origin \"{value}\"")))?;
    let is_bare =
        matches!(url.path(), "" | "/") && url.query().is_none() && url.fragment().is_none();
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || !is_bare
    {
        return Err(AppError::InvalidInput(format!(
            "\"{value}\" is not an HTTP origin (scheme://host[:port])"
        )));
    }
    origin_of(&url).ok_or_else(|| AppError::InvalidInput(format!("Invalid origin \"{value}\"")))
}

/// Whether an origin names a destination that means something on one device
/// only: this computer, the local network, a single-label host name.
pub fn is_device_local_origin(origin: &str) -> bool {
    url::Url::parse(origin)
        .ok()
        .and_then(|url| url.host().map(|host| is_device_local_host(&host)))
        .unwrap_or(false)
}

/// Whether a rule belongs to the device: its origin is local, or it was
/// given for this computer or the local network, which a host name may
/// resolve to on this device only.
pub fn is_device_local_rule(rule: &HttpRule) -> bool {
    is_device_local_origin(&rule.origin)
        || matches!(
            rule.address_class,
            Some(AddressClass::Loopback | AddressClass::Private)
        )
}

/// Whether a header name is one a caller may set.
pub fn check_header_name(name: &str) -> Result<(), AppError> {
    let lower = name.to_ascii_lowercase();
    if name.is_empty()
        || name.len() > MAX_HEADER_NAME_LEN
        || reqwest::header::HeaderName::from_bytes(name.as_bytes()).is_err()
    {
        return Err(AppError::InvalidInput(format!(
            "Invalid header name \"{name}\""
        )));
    }
    if FORBIDDEN_HEADERS.contains(&lower.as_str()) {
        return Err(AppError::InvalidInput(format!(
            "The header \"{name}\" cannot be set"
        )));
    }
    Ok(())
}

/// Checks settings before they are saved. `is_device` tells the part of the
/// device, which holds the local destinations only, from the shared part,
/// which holds none of them.
pub fn validate_settings(settings: &HttpSettings, is_device: bool) -> Result<(), AppError> {
    if settings.rules.len() > MAX_RULES || settings.secret_variable_ids.len() > MAX_RULES {
        return Err(AppError::InvalidInput(
            "Too many HTTP rules or variables".into(),
        ));
    }
    if is_device && !settings.secret_variable_ids.is_empty() {
        return Err(AppError::InvalidInput(
            "The granted variables are a shared setting".into(),
        ));
    }
    if settings
        .secret_variable_ids
        .iter()
        .any(|id| id.trim().is_empty())
    {
        return Err(AppError::InvalidInput("A grant names no variable".into()));
    }
    if !is_device && (settings.access.local_network.is_some() || settings.access.loopback.is_some())
    {
        return Err(AppError::InvalidInput(
            "Local network access is a setting of the device".into(),
        ));
    }
    let check_locality = |origin: &str, is_local: bool| {
        if is_local != is_device {
            Err(AppError::InvalidInput(format!(
                "{origin} belongs to the {} part of the settings",
                if is_device { "shared" } else { "device" }
            )))
        } else {
            Ok(())
        }
    };
    for rule in &settings.rules {
        if checked_origin(&rule.origin)? != rule.origin {
            return Err(AppError::InvalidInput(format!(
                "The origin \"{}\" is not normalized",
                rule.origin
            )));
        }
        check_locality(&rule.origin, is_device_local_rule(rule))?;
        if rule.methods.is_empty()
            || rule
                .methods
                .iter()
                .any(|method| !METHODS.contains(&method.as_str()))
        {
            return Err(AppError::InvalidInput(format!(
                "Invalid methods of the rule for {}",
                rule.origin
            )));
        }
        if rule.address_class == Some(AddressClass::Blocked) {
            return Err(AppError::InvalidInput(
                "A rule cannot allow a blocked address".into(),
            ));
        }
    }
    Ok(())
}

/// Checks the HTTP settings of a config: the sites of the secret variables,
/// those of the AI commands and the device part, `tools.httpLocal`.
pub fn validate_config(config: &Value) -> Result<(), AppError> {
    for variable in config["variables"].as_array().into_iter().flatten() {
        let Some(value) = variable.get(AI_HTTP_ORIGIN) else {
            continue;
        };
        let origin = value.as_str().unwrap_or_default();
        if !variables::is_secret(variable) {
            return Err(AppError::InvalidInput(
                "Only a secret variable has a site for AI requests".into(),
            ));
        }
        if checked_origin(origin)? != origin {
            return Err(AppError::InvalidInput(format!(
                "The origin \"{origin}\" is not normalized"
            )));
        }
    }
    for command in config["commands"].as_array().into_iter().flatten() {
        let Some(value) = command.pointer("/operationConfig/http") else {
            continue;
        };
        let settings: HttpSettings = serde_json::from_value(value.clone())
            .map_err(|error| AppError::InvalidInput(format!("Invalid HTTP settings: {error}")))?;
        validate_settings(&settings, false)?;
    }
    let Some(local) = config.get("tools").and_then(|tools| tools.get("httpLocal")) else {
        return Ok(());
    };
    for group in ["profiles", "commands"] {
        for value in local
            .get(group)
            .and_then(Value::as_object)
            .into_iter()
            .flat_map(|items| items.values())
        {
            let settings: HttpSettings =
                serde_json::from_value(value.clone()).map_err(|error| {
                    AppError::InvalidInput(format!("Invalid HTTP settings: {error}"))
                })?;
            validate_settings(&settings, true)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::ai_workspace::HttpAccessSettings;
    use serde_json::json;

    fn command_config(http: Value, device: Value) -> Value {
        json!({
            "variables": [
                { "id": "tok", "name": "EXAMPLE_TOKEN", "isSecret": true },
                { "id": "plain", "name": "PLAIN" }
            ],
            "tools": { "httpLocal": { "commands": { "cmd": device } } },
            "commands": [{ "id": "cmd", "operationId": "core.aiTask", "operationConfig": {
                "tools": [{ "sourceKind": "core", "sourceId": "http" }],
                "http": http
            } }]
        })
    }

    fn command() -> ToolCallContext {
        ToolCallContext::AiCommand {
            command_id: "cmd".into(),
        }
    }

    #[test]
    fn a_command_reads_the_internet_over_https_and_needs_rules_for_the_rest() {
        let config = command_config(json!({}), json!({}));
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        let origin = "https://api.example.com";
        assert!(policy
            .ensure_allowed("GET", origin, true, AddressClass::Public, false)
            .is_ok());
        assert!(policy
            .ensure_allowed("HEAD", origin, true, AddressClass::Public, false)
            .is_ok());
        assert!(policy
            .ensure_allowed("POST", origin, true, AddressClass::Public, false)
            .is_err());
        // plain HTTP, the local network and this computer are off
        assert!(policy
            .ensure_allowed(
                "GET",
                "http://api.example.com",
                false,
                AddressClass::Public,
                false
            )
            .is_err());
        assert!(policy
            .ensure_allowed(
                "GET",
                "http://10.0.0.2",
                false,
                AddressClass::Private,
                false
            )
            .is_err());
        assert!(policy
            .ensure_allowed(
                "GET",
                "http://localhost:3000",
                false,
                AddressClass::Loopback,
                false
            )
            .is_err());
    }

    #[test]
    fn a_command_rule_allows_its_methods_at_its_origin() {
        let config = command_config(
            json!({ "rules": [{ "origin": "https://api.example.com", "methods": ["POST"] }] }),
            json!({
                "access": { "loopback": "regular" },
                "rules": [{ "origin": "http://localhost:3000", "methods": ["GET"] }]
            }),
        );
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        let public = "https://api.example.com";
        assert!(policy
            .ensure_allowed("POST", public, true, AddressClass::Public, false)
            .is_ok());
        assert!(policy
            .ensure_allowed("DELETE", public, true, AddressClass::Public, false)
            .is_err());
        assert!(policy
            .ensure_allowed(
                "POST",
                "https://other.example.com",
                true,
                AddressClass::Public,
                false
            )
            .is_err());
        let local = "http://localhost:3000";
        assert!(policy
            .ensure_allowed("GET", local, false, AddressClass::Loopback, false)
            .is_ok());
        assert!(policy
            .ensure_allowed("POST", local, false, AddressClass::Loopback, false)
            .is_err());
        // a rule never opens an access that is off
        assert!(policy
            .ensure_allowed(
                "GET",
                "http://10.0.0.2",
                false,
                AddressClass::Private,
                false
            )
            .is_err());
    }

    #[test]
    fn asking_each_call_is_off_in_a_command() {
        let config = command_config(
            json!({}),
            json!({ "access": { "localNetwork": "askEach" } }),
        );
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        assert_eq!(policy.access(false, AddressClass::Private), HttpAccess::Off);
    }

    #[test]
    fn a_profile_asks_for_local_destinations_by_default() {
        let settings = HttpSettings::default();
        let access = |https, class| access_of(ContextKind::Profile, &settings, https, class);
        assert_eq!(access(true, AddressClass::Public), HttpAccess::Regular);
        assert_eq!(access(false, AddressClass::Public), HttpAccess::AskEach);
        assert_eq!(access(false, AddressClass::Private), HttpAccess::AskEach);
        assert_eq!(access(true, AddressClass::Loopback), HttpAccess::AskEach);
        assert_eq!(access(true, AddressClass::Blocked), HttpAccess::Off);
    }

    #[test]
    fn the_device_decides_the_local_destinations() {
        let shared = HttpSettings {
            access: HttpAccessSettings {
                loopback: Some(HttpAccess::Regular),
                internet_http: Some(HttpAccess::Off),
                ..Default::default()
            },
            ..Default::default()
        };
        let merged = HttpSettings::merged(Some(&shared), None);
        assert_eq!(merged.access.loopback, None);
        assert_eq!(merged.access.internet_http, Some(HttpAccess::Off));
    }

    #[test]
    fn blocked_addresses_and_plain_http_credentials_are_refused() {
        let config = command_config(
            json!({ "access": { "internetHttp": "regular" },
                    "rules": [{ "origin": "http://api.example.com", "methods": ["GET"] }] }),
            json!({}),
        );
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        assert!(policy
            .ensure_allowed(
                "GET",
                "http://169.254.169.254",
                false,
                AddressClass::Blocked,
                false
            )
            .is_err());
        let plain = "http://api.example.com";
        assert!(policy
            .ensure_allowed("GET", plain, false, AddressClass::Public, false)
            .is_ok());
        assert!(policy
            .ensure_allowed("GET", plain, false, AddressClass::Public, true)
            .is_err());
    }

    #[test]
    fn a_secret_is_sent_only_where_granted_and_only_to_its_site() {
        let mut config = command_config(
            json!({ "secretVariableIds": ["tok", "plain", "nosite"] }),
            json!({}),
        );
        config["variables"] = json!([
            { "id": "tok", "name": "EXAMPLE_TOKEN", "isSecret": true,
              "aiHttpOrigin": "https://api.example.com" },
            { "id": "other", "name": "OTHER_TOKEN", "isSecret": true,
              "aiHttpOrigin": "https://api.example.com" },
            { "id": "nosite", "name": "NO_SITE", "isSecret": true },
            { "id": "plain", "name": "PLAIN" }
        ]);
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        let origin = "https://api.example.com";
        let secret = policy.secret_for(&config, "EXAMPLE_TOKEN", origin).unwrap();
        assert_eq!(secret.variable_id, "tok");
        assert_eq!(secret.name, "EXAMPLE_TOKEN");
        // another origin, port or scheme
        for other in [
            "https://other.example.com",
            "https://api.example.com:8443",
            "http://api.example.com",
        ] {
            assert!(policy.secret_for(&config, "EXAMPLE_TOKEN", other).is_err());
        }
        // not granted in this command
        assert!(policy.secret_for(&config, "OTHER_TOKEN", origin).is_err());
        // no site given
        assert!(policy.secret_for(&config, "NO_SITE", origin).is_err());
        // only secret variables are eligible
        assert!(policy.secret_for(&config, "PLAIN", origin).is_err());
        assert!(policy.secret_for(&config, "MISSING", origin).is_err());
    }

    #[test]
    fn granted_variables_are_shared_and_sites_are_checked() {
        let granted = HttpSettings {
            secret_variable_ids: vec!["tok".into()],
            ..Default::default()
        };
        assert!(validate_settings(&granted, false).is_ok());
        assert!(validate_settings(&granted, true).is_err());
        let site = |variable: Value| validate_config(&json!({ "variables": [variable] }));
        assert!(site(json!({ "id": "a", "name": "A", "isSecret": true,
                             "aiHttpOrigin": "https://api.example.com" }))
        .is_ok());
        assert!(site(json!({ "id": "a", "name": "A", "isSecret": true,
                             "aiHttpOrigin": "https://api.example.com/v1" }))
        .is_err());
        assert!(site(json!({ "id": "a", "name": "A",
                             "aiHttpOrigin": "https://api.example.com" }))
        .is_err());
    }

    #[test]
    fn the_tool_is_refused_where_it_is_not_enabled() {
        let config = command_config(json!({}), json!({}));
        assert!(HttpContextPolicy::of(&ToolCallContext::AskAi, &config, None).is_err());
        let other = ToolCallContext::AiCommand {
            command_id: "missing".into(),
        };
        assert!(HttpContextPolicy::of(&other, &config, None).is_err());
        let mut off = config.clone();
        off["tools"]["sources"] = json!({ "core:http": { "isEnabled": false } });
        assert!(HttpContextPolicy::of(&command(), &off, None).is_err());
        let profile = ToolCallContext::Profile {
            profile_id: "p1".into(),
        };
        assert!(HttpContextPolicy::of(&profile, &config, None).is_err());
    }

    #[test]
    fn settings_keep_local_destinations_on_the_device() {
        let rule = |origin: &str| HttpSettings {
            rules: vec![HttpRule {
                origin: origin.into(),
                methods: vec!["GET".into()],
                address_class: None,
            }],
            ..Default::default()
        };
        assert!(validate_settings(&rule("https://api.example.com"), false).is_ok());
        assert!(validate_settings(&rule("https://api.example.com"), true).is_err());
        assert!(validate_settings(&rule("http://192.168.1.10"), false).is_err());
        assert!(validate_settings(&rule("http://192.168.1.10"), true).is_ok());
        assert!(validate_settings(&rule("http://nas:5000"), true).is_ok());
        // a host name that resolved to the local network stays on the device
        let mut resolved_local = rule("https://nas.example.com");
        resolved_local.rules[0].address_class = Some(AddressClass::Private);
        assert!(validate_settings(&resolved_local, false).is_err());
        assert!(validate_settings(&resolved_local, true).is_ok());
        assert!(validate_settings(&rule("https://api.example.com/path"), false).is_err());
        assert!(validate_settings(&rule("https://API.example.com"), false).is_err());
        let mut bad = rule("https://api.example.com");
        bad.rules[0].methods = vec!["OPTIONS".into()];
        assert!(validate_settings(&bad, false).is_err());
        let local = HttpSettings {
            access: HttpAccessSettings {
                loopback: Some(HttpAccess::Regular),
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(validate_settings(&local, false).is_err());
        assert!(validate_settings(&local, true).is_ok());
    }

    #[test]
    fn header_names_follow_the_request_restrictions() {
        assert!(check_header_name("Authorization").is_ok());
        assert!(check_header_name("X-Api-Key").is_ok());
        for name in ["Cookie", "proxy-authorization", "Host", "bad header", ""] {
            assert!(check_header_name(name).is_err(), "{name}");
        }
    }
}
