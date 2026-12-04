//! What the `http_request` tool may reach where a call comes from: its
//! network access by address class and scheme, and the secret variables it
//! may send. Pure over the config and the profile, read anew for every call,
//! so that a revoked access or grant takes effect.
//! See `dev_docs/architecture.md`, "The http_request tool".

use serde_json::Value;

use super::permissions::{
    ai_command_tools, is_core_tool_enabled, is_profile_command_tool_allowed, is_tool_available,
    profile_command_config, whitelist_has, ToolCallContext, CORE_SOURCE_KIND,
};
use crate::errors::AppError;
use crate::models::user_config;
use crate::services::ai_workspace::{
    AiProfile, HttpAccess, HttpAccessSettings, HttpCommandSettings, HttpOriginApproval,
    HttpSecretGrant, HttpSettings, ProfileChatApprovals,
};
use crate::services::net::address::AddressClass;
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
    // the client decodes no compressed body: the model would read bytes
    "accept-encoding",
];
const MAX_VARIABLES: usize = 200;
const MAX_CHAT_APPROVALS: usize = 500;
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
}

/// The access a context set for a destination, or its default: a profile
/// asks everywhere, an AI or profile command reaches nothing until its
/// settings allow it, since nobody is asked there and what it reads may try to
/// steer the model. Keep in sync with `httpAccessSetting` in
/// `lib/chat-tools/http-access.ts` (`profile-command-access.json`).
fn own_access(
    kind: ContextKind,
    access: &HttpAccessSettings,
    is_https: bool,
    class: AddressClass,
) -> HttpAccess {
    let own = match class {
        AddressClass::Blocked => return HttpAccess::Off,
        AddressClass::Public if is_https => access.internet_https,
        AddressClass::Public => access.internet_http,
        AddressClass::Private => access.local_network,
        AddressClass::Loopback => access.loopback,
    };
    own.unwrap_or(match kind {
        ContextKind::Command => HttpAccess::Off,
        ContextKind::Profile => HttpAccess::Ask,
    })
}

/// Settings that do not read refuse the call rather than fall back to the
/// defaults: a value of a newer version must not widen the access.
fn unreadable(error: serde_json::Error) -> AppError {
    refused(format!("The HTTP settings here cannot be read: {error}"))
}

/// The settings of a device for a profile (`profiles`) or a command
/// (`commands`): `tools.httpLocal` of the config.
fn device_access(
    config: &Value,
    group: &str,
    id: &str,
) -> Result<Option<HttpAccessSettings>, AppError> {
    let Some(value) = config
        .get("tools")
        .and_then(|tools| tools.get("httpLocal"))
        .and_then(|local| local.get(group))
        .and_then(|items| items.get(id))
    else {
        return Ok(None);
    };
    serde_json::from_value::<HttpSettings>(value.clone())
        .map(|settings| Some(settings.access))
        .map_err(unreadable)
}

/// Shared command settings as stored, the defaults when absent.
fn command_settings_of(value: Option<&Value>) -> Result<HttpCommandSettings, AppError> {
    value
        .map(|value| serde_json::from_value(value.clone()).map_err(unreadable))
        .transpose()
        .map(Option::unwrap_or_default)
}

/// The secret variables a context gives out.
#[derive(Debug, Clone)]
enum SecretGrants {
    /// A profile chat: the picked ids, each bound to an origin upon chat
    /// approval; none unless picked.
    Profile(Vec<String>),
    /// An AI command or profile command: each for its one origin.
    Command(Vec<HttpSecretGrant>),
}

/// What a call may reach in its context, decided before any connection.
#[derive(Debug, Clone)]
pub struct HttpContextPolicy {
    kind: ContextKind,
    access: HttpAccessSettings,
    secrets: SecretGrants,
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
        let profile_access = |profile: &AiProfile, profile_id: &str| {
            Ok::<_, AppError>(HttpAccessSettings::merged(
                profile.http.as_ref().map(|http| &http.access),
                device_access(config, "profiles", profile_id.trim())?.as_ref(),
            ))
        };
        match context {
            ToolCallContext::AskAi => Err(refused("http_request is not offered in Ask AI")),
            ToolCallContext::Profile { profile_id } => {
                let profile = profile
                    .filter(|profile| is_core_tool_enabled(profile, HTTP_SOURCE_ID, HTTP_TOOL_NAME))
                    .ok_or_else(|| refused("http_request is not enabled in this profile"))?;
                Ok(Self {
                    kind: ContextKind::Profile,
                    access: profile_access(profile, profile_id)?,
                    secrets: SecretGrants::Profile(
                        profile
                            .http
                            .as_ref()
                            .and_then(|http| http.picked_secret_variable_ids.clone())
                            .unwrap_or_default(),
                    ),
                })
            }
            ToolCallContext::ProfileCommand {
                profile_id,
                command_id,
            } => {
                let _profile = profile.ok_or_else(|| refused("The profile is unavailable"))?;
                if !is_profile_command_tool_allowed(
                    config,
                    command_id,
                    profile_id,
                    HTTP_SOURCE_ID,
                    HTTP_TOOL_NAME,
                )? {
                    return Err(refused(
                        "http_request is not enabled for this profile command",
                    ));
                }
                let saved = profile_command_config(config, command_id, profile_id)?;
                let shared = command_settings_of(saved.get("http"))?;
                let device = device_access(config, "commands", command_id)?;
                Ok(Self {
                    kind: ContextKind::Command,
                    access: HttpAccessSettings::merged(Some(&shared.access), device.as_ref()),
                    secrets: SecretGrants::Command(shared.secret_variables),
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
                let shared =
                    command_settings_of(user_config::ai_command_http(config, command_id).as_ref())?;
                let device = device_access(config, "commands", command_id)?;
                Ok(Self {
                    kind: ContextKind::Command,
                    access: HttpAccessSettings::merged(Some(&shared.access), device.as_ref()),
                    secrets: SecretGrants::Command(shared.secret_variables),
                })
            }
        }
    }

    /// Whether somebody answers a call that asks: a profile chat. Elsewhere
    /// `Ask` refuses the call.
    pub fn can_ask(&self) -> bool {
        self.kind == ContextKind::Profile
    }

    /// The access to a destination as the context set it; in a command,
    /// where nobody answers, `Ask` refuses the call.
    pub fn access(&self, is_https: bool, class: AddressClass) -> HttpAccess {
        own_access(self.kind, &self.access, is_https, class)
    }

    /// Checks a call to a destination of `class` before it connects. In a
    /// profile chat `Ask` and `Allow` pass: the webview asks, see
    /// `architecture.md`, "Tool sources and permissions".
    pub fn ensure_allowed(&self, is_https: bool, class: AddressClass) -> Result<(), AppError> {
        if class == AddressClass::Blocked {
            return Err(refused(
                "The address is in a blocked range (link-local, metadata, multicast or reserved)",
            ));
        }
        let destination = describe_destination(is_https, class);
        match self.access(is_https, class) {
            HttpAccess::Off => {
                return Err(refused(format!(
                    "Network access to {destination} is turned off here"
                )))
            }
            HttpAccess::Ask if self.kind != ContextKind::Profile => {
                return Err(refused(format!(
                    "Network access to {destination} asks the user, and nobody answers in a command"
                )))
            }
            _ => {}
        }
        Ok(())
    }

    /// The secret variable `name`, granted here and, in an AI command,
    /// given for `origin`. A profile chat sends a picked one wherever the
    /// user allows the call; its card shows the destination.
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
        let granted = GrantedSecret {
            name: name.to_string(),
            variable_id: id.to_string(),
        };
        match &self.secrets {
            SecretGrants::Profile(ids) if ids.iter().any(|item| item == id) => Ok(granted),
            SecretGrants::Profile(_) => Err(refused(format!("\"{name}\" is not granted here"))),
            SecretGrants::Command(grants) => {
                let Some(grant) = grants.iter().find(|grant| grant.variable_id == id) else {
                    return Err(refused(format!("\"{name}\" is not granted here")));
                };
                if grant.origin == origin {
                    Ok(granted)
                } else {
                    Err(refused(format!(
                        "\"{name}\" may be sent only to {}, not to {origin}",
                        grant.origin
                    )))
                }
            }
        }
    }
}

/// A secret variable a call sends: checked for its context and origin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrantedSecret {
    /// As the request names it in `{{var:NAME}}`.
    pub name: String,
    /// The stable id; its value is the secret `var.<id>`.
    pub variable_id: String,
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

/// Checks the access before it is saved: the shared part holds the internet,
/// the device part the local destinations.
fn validate_access(access: &HttpAccessSettings, is_device: bool) -> Result<(), AppError> {
    let has_local = access.local_network.is_some() || access.loopback.is_some();
    let has_internet = access.internet_https.is_some() || access.internet_http.is_some();
    if !is_device && has_local {
        return Err(AppError::InvalidInput(
            "Local network access is a setting of the device".into(),
        ));
    }
    if is_device && has_internet {
        return Err(AppError::InvalidInput(
            "Internet access is a shared setting".into(),
        ));
    }
    Ok(())
}

/// Checks remembered HTTP origin approvals: shared holds `public` only,
/// device-local (`tools.httpLocal`) holds `private` and `loopback` only.
pub fn validate_http_origin_approvals(
    approvals: &[HttpOriginApproval],
    is_device: bool,
) -> Result<(), AppError> {
    if approvals.len() > MAX_CHAT_APPROVALS {
        return Err(AppError::InvalidInput(
            "Too many remembered HTTP approvals".into(),
        ));
    }
    for (index, item) in approvals.iter().enumerate() {
        if checked_origin(&item.origin)? != item.origin {
            return Err(AppError::InvalidInput(format!(
                "The origin \"{}\" is not normalized",
                item.origin
            )));
        }
        match (is_device, item.address_class) {
            (false, AddressClass::Public) => {}
            (false, _) => {
                return Err(AppError::InvalidInput(
                    "Local HTTP approvals belong in tools.httpLocal".into(),
                ));
            }
            (true, AddressClass::Private | AddressClass::Loopback) => {}
            (true, _) => {
                return Err(AppError::InvalidInput(
                    "Public HTTP approvals belong in the profile".into(),
                ));
            }
        }
        let has_secrets = item
            .secret_variable_ids
            .as_ref()
            .is_some_and(|ids| !ids.is_empty());
        if item.access.is_none() && !has_secrets {
            return Err(AppError::InvalidInput(
                "An HTTP approval must grant access or a secret variable".into(),
            ));
        }
        if let Some(ids) = &item.secret_variable_ids {
            if ids.len() > MAX_VARIABLES {
                return Err(AppError::InvalidInput("Too many HTTP variables".into()));
            }
            if ids.iter().any(|id| id.trim().is_empty()) {
                return Err(AppError::InvalidInput(
                    "An HTTP approval names no variable".into(),
                ));
            }
        }
        if approvals[..index]
            .iter()
            .any(|other| other.origin == item.origin && other.address_class == item.address_class)
        {
            return Err(AppError::InvalidInput(format!(
                "Duplicate HTTP approval for \"{}\"",
                item.origin
            )));
        }
    }
    Ok(())
}

/// Checks `AiProfile.chatApprovals` before saving: public HTTP approvals and
/// unique non-empty leak targets.
pub fn validate_profile_chat_approvals(approvals: &ProfileChatApprovals) -> Result<(), AppError> {
    validate_http_origin_approvals(&approvals.http, false)?;
    if approvals.leak_targets.len() > MAX_CHAT_APPROVALS {
        return Err(AppError::InvalidInput(
            "Too many remembered leak targets".into(),
        ));
    }
    for (index, target) in approvals.leak_targets.iter().enumerate() {
        if target.trim().is_empty() || target.trim() != target {
            return Err(AppError::InvalidInput(
                "A leak target cannot be empty or have surrounding whitespace".into(),
            ));
        }
        if approvals.leak_targets[..index]
            .iter()
            .any(|other| other == target)
        {
            return Err(AppError::InvalidInput(format!(
                "Duplicate leak target \"{target}\""
            )));
        }
    }
    Ok(())
}

/// Checks the settings of a profile, or the device part of a profile or a
/// command (`is_device`), before they are saved.
pub fn validate_settings(settings: &HttpSettings, is_device: bool) -> Result<(), AppError> {
    validate_access(&settings.access, is_device)?;
    if let Some(ids) = &settings.picked_secret_variable_ids {
        if is_device {
            return Err(AppError::InvalidInput(
                "The granted variables are a shared setting".into(),
            ));
        }
        if ids.len() > MAX_VARIABLES {
            return Err(AppError::InvalidInput("Too many HTTP variables".into()));
        }
        if ids.iter().any(|id| id.trim().is_empty()) {
            return Err(AppError::InvalidInput("A grant names no variable".into()));
        }
    }
    if let Some(approvals) = &settings.chat_approvals {
        if !is_device {
            return Err(AppError::InvalidInput(
                "Local HTTP approvals belong in tools.httpLocal".into(),
            ));
        }
        validate_http_origin_approvals(approvals, true)?;
    }
    Ok(())
}

/// Checks the shared HTTP settings of an AI command before they are saved:
/// each granted variable once, for a normalized origin.
pub fn validate_command_settings(settings: &HttpCommandSettings) -> Result<(), AppError> {
    validate_access(&settings.access, false)?;
    if settings.secret_variables.len() > MAX_VARIABLES {
        return Err(AppError::InvalidInput("Too many HTTP variables".into()));
    }
    for (index, grant) in settings.secret_variables.iter().enumerate() {
        if grant.variable_id.trim().is_empty() {
            return Err(AppError::InvalidInput("A grant names no variable".into()));
        }
        if settings.secret_variables[..index]
            .iter()
            .any(|other| other.variable_id == grant.variable_id)
        {
            return Err(AppError::InvalidInput(
                "A variable is granted to one site only".into(),
            ));
        }
        if checked_origin(&grant.origin)? != grant.origin {
            return Err(AppError::InvalidInput(format!(
                "The origin \"{}\" is not normalized",
                grant.origin
            )));
        }
    }
    Ok(())
}

/// Checks the HTTP settings of a config: those of the AI commands and the
/// device part, `tools.httpLocal`.
pub fn validate_config(config: &Value) -> Result<(), AppError> {
    let invalid = |error: serde_json::Error| {
        AppError::InvalidInput(format!("Invalid HTTP settings: {error}"))
    };
    for command in config["commands"].as_array().into_iter().flatten() {
        let Some(value) = command.pointer("/operationConfig/http") else {
            continue;
        };
        let settings: HttpCommandSettings =
            serde_json::from_value(value.clone()).map_err(invalid)?;
        validate_command_settings(&settings)?;
    }
    let Some(local) = config.get("tools").and_then(|tools| tools.get("httpLocal")) else {
        return Ok(());
    };
    for (group, allow_chat_approvals) in [("profiles", true), ("commands", false)] {
        for value in local
            .get(group)
            .and_then(Value::as_object)
            .into_iter()
            .flat_map(|items| items.values())
        {
            let settings: HttpSettings = serde_json::from_value(value.clone()).map_err(invalid)?;
            validate_settings(&settings, true)?;
            if !allow_chat_approvals && settings.chat_approvals.is_some() {
                return Err(AppError::InvalidInput(
                    "Commands do not store chat approvals".into(),
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::ai_workspace::{ProfileToolSettings, ToolSourceSettings};
    use serde_json::json;
    use std::collections::HashMap;

    const VARIABLES: &str = r#"[
        { "id": "tok", "name": "EXAMPLE_TOKEN", "isSecret": true },
        { "id": "other", "name": "OTHER_TOKEN", "isSecret": true },
        { "id": "plain", "name": "PLAIN" }
    ]"#;

    fn command_config(http: Value, device: Value) -> Value {
        json!({
            "variables": serde_json::from_str::<Value>(VARIABLES).unwrap(),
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

    fn profile(http: Option<HttpSettings>, tools: Option<ProfileToolSettings>) -> AiProfile {
        AiProfile {
            id: "p1".into(),
            name: "Profile".into(),
            model_id: None,
            quick_request_model_id: None,
            temperature: None,
            max_output_tokens: None,
            project_permissions: HashMap::new(),
            tools,
            memory_mode: Default::default(),
            http,
            profile_files_access: None,
            chat_approvals: None,
            created_at: 1,
            updated_at: 1,
            revision: None,
        }
    }

    fn profile_context() -> ToolCallContext {
        ToolCallContext::Profile {
            profile_id: "p1".into(),
        }
    }

    fn profile_command_config(tools: Value, http: Value, device: Value) -> Value {
        json!({
            "variables": serde_json::from_str::<Value>(VARIABLES).unwrap(),
            "tools": { "httpLocal": { "commands": { "review": device } } },
            "commands": [{ "id": "review", "operationId": "core.profileTask",
                "operationConfig": { "profileId": "p1", "vaultId": "work", "tools": tools, "http": http } }]
        })
    }

    fn profile_command() -> ToolCallContext {
        ToolCallContext::ProfileCommand {
            profile_id: "work:p1".into(),
            command_id: "review".into(),
        }
    }

    fn access(
        internet_https: Option<HttpAccess>,
        internet_http: Option<HttpAccess>,
    ) -> HttpSettings {
        HttpSettings {
            access: HttpAccessSettings {
                internet_https,
                internet_http,
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn a_command_reaches_nothing_by_default() {
        let policy =
            HttpContextPolicy::of(&command(), &command_config(json!({}), json!({})), None).unwrap();
        for (is_https, class) in [
            (true, AddressClass::Public),
            (false, AddressClass::Public),
            (false, AddressClass::Private),
            (true, AddressClass::Loopback),
        ] {
            assert!(policy.ensure_allowed(is_https, class).is_err());
        }
    }

    #[test]
    fn unreadable_settings_refuse_the_call_rather_than_fall_back() {
        let shared = command_config(
            json!({ "access": { "internetHttps": "sometimes" } }),
            json!({}),
        );
        assert!(matches!(
            HttpContextPolicy::of(&command(), &shared, None),
            Err(AppError::PermissionDenied(_))
        ));
        let device = command_config(json!({}), json!({ "access": { "loopback": 1 } }));
        assert!(HttpContextPolicy::of(&command(), &device, None).is_err());
    }

    #[test]
    fn a_command_that_is_off_grants_nothing() {
        let mut config = command_config(json!({}), json!({}));
        config["commands"][0]["isEnabled"] = json!(false);
        assert!(HttpContextPolicy::of(&command(), &config, None).is_err());
    }

    #[test]
    fn a_command_reaches_what_its_rows_allow_and_nothing_that_asks() {
        let config = command_config(
            json!({ "access": { "internetHttps": "off", "internetHttp": "allow" } }),
            json!({ "access": { "loopback": "allow", "localNetwork": "ask" } }),
        );
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        assert!(policy.ensure_allowed(true, AddressClass::Public).is_err());
        assert!(policy.ensure_allowed(false, AddressClass::Public).is_ok());
        assert!(policy.ensure_allowed(false, AddressClass::Loopback).is_ok());
        assert!(policy.ensure_allowed(false, AddressClass::Private).is_err());
    }

    #[test]
    fn a_profile_asks_everywhere_by_default_and_refuses_only_what_is_off() {
        let config = json!({ "tools": { "httpLocal": { "profiles": { "p1": {
            "access": { "loopback": "off" } } } } } });
        let profile = profile(None, None);
        let policy = HttpContextPolicy::of(&profile_context(), &config, Some(&profile)).unwrap();
        assert_eq!(policy.access(true, AddressClass::Public), HttpAccess::Ask);
        assert_eq!(policy.access(false, AddressClass::Public), HttpAccess::Ask);
        assert_eq!(policy.access(false, AddressClass::Private), HttpAccess::Ask);
        assert_eq!(policy.access(true, AddressClass::Loopback), HttpAccess::Off);
        assert_eq!(policy.access(true, AddressClass::Blocked), HttpAccess::Off);
        // the webview asks; Rust refuses what is off only
        assert!(policy.ensure_allowed(true, AddressClass::Public).is_ok());
        assert!(policy.ensure_allowed(true, AddressClass::Loopback).is_err());
    }

    #[test]
    fn the_device_decides_the_local_destinations() {
        let shared = HttpAccessSettings {
            loopback: Some(HttpAccess::Allow),
            internet_http: Some(HttpAccess::Off),
            ..Default::default()
        };
        let merged = HttpAccessSettings::merged(Some(&shared), None);
        assert_eq!(merged.loopback, None);
        assert_eq!(merged.internet_http, Some(HttpAccess::Off));
    }

    #[test]
    fn blocked_addresses_are_refused_and_plain_http_follows_network_rows() {
        let config = command_config(json!({ "access": { "internetHttp": "allow" } }), json!({}));
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        assert!(policy.ensure_allowed(false, AddressClass::Blocked).is_err());
        assert!(policy.ensure_allowed(false, AddressClass::Public).is_ok());
    }

    #[test]
    fn a_command_sends_a_secret_only_to_the_origin_of_its_grant() {
        let config = command_config(
            json!({ "secretVariables": [
                { "variableId": "tok", "origin": "https://api.example.com" },
                { "variableId": "other", "origin": "http://api.example.com" },
                { "variableId": "plain", "origin": "https://api.example.com" }
            ] }),
            json!({}),
        );
        let policy = HttpContextPolicy::of(&command(), &config, None).unwrap();
        let origin = "https://api.example.com";
        let secret = policy.secret_for(&config, "EXAMPLE_TOKEN", origin).unwrap();
        assert_eq!(secret.variable_id, "tok");
        assert_eq!(secret.name, "EXAMPLE_TOKEN");
        for other in [
            "https://other.example.com",
            "https://api.example.com:8443",
            "http://api.example.com",
        ] {
            assert!(policy.secret_for(&config, "EXAMPLE_TOKEN", other).is_err());
        }
        // an http:// grant matches http:// only, never https://
        assert!(policy
            .secret_for(&config, "OTHER_TOKEN", "http://api.example.com")
            .is_ok());
        assert!(policy.secret_for(&config, "OTHER_TOKEN", origin).is_err());
        // only secret variables are eligible
        assert!(policy.secret_for(&config, "PLAIN", origin).is_err());
        assert!(policy.secret_for(&config, "MISSING", origin).is_err());
    }

    #[test]
    fn a_profile_offers_no_secret_by_default_and_the_picked_ones_when_picked() {
        let config =
            serde_json::from_str::<Value>(&format!(r#"{{ "variables": {VARIABLES} }}"#)).unwrap();
        let default_profile = profile(None, None);
        let default_policy =
            HttpContextPolicy::of(&profile_context(), &config, Some(&default_profile)).unwrap();
        assert!(default_policy
            .secret_for(&config, "EXAMPLE_TOKEN", "https://api.example.com")
            .is_err());
        assert!(default_policy
            .secret_for(&config, "OTHER_TOKEN", "http://localhost:8080")
            .is_err());
        assert!(default_policy
            .secret_for(&config, "PLAIN", "https://api.example.com")
            .is_err());
        assert!(default_policy
            .ensure_allowed(false, AddressClass::Loopback)
            .is_ok());

        let http = HttpSettings {
            picked_secret_variable_ids: Some(vec!["tok".into()]),
            ..Default::default()
        };
        let picked_profile = profile(Some(http), None);
        let picked_policy =
            HttpContextPolicy::of(&profile_context(), &config, Some(&picked_profile)).unwrap();
        for origin in ["https://api.example.com", "http://other.example.com"] {
            assert!(picked_policy
                .secret_for(&config, "EXAMPLE_TOKEN", origin)
                .is_ok());
        }
        assert!(picked_policy
            .secret_for(&config, "OTHER_TOKEN", "https://api.example.com")
            .is_err());
    }

    #[test]
    fn a_profile_command_uses_its_own_http_settings_and_secrets() {
        let config = profile_command_config(
            json!([{ "sourceKind": "core", "sourceId": "http" }]),
            json!({
                "access": { "internetHttps": "allow", "internetHttp": "ask" },
                "secretVariables": [{ "variableId": "tok", "origin": "https://api.example.com" }]
            }),
            json!({}),
        );
        let profile = profile(None, None);
        let policy = HttpContextPolicy::of(&profile_command(), &config, Some(&profile)).unwrap();
        assert!(policy.ensure_allowed(true, AddressClass::Public).is_ok());
        // asking is no in a command; local destinations are off by default
        assert!(policy.ensure_allowed(false, AddressClass::Public).is_err());
        assert!(policy
            .ensure_allowed(false, AddressClass::Loopback)
            .is_err());
        // command secrets work for their exact origin only
        assert!(policy
            .secret_for(&config, "EXAMPLE_TOKEN", "https://api.example.com")
            .is_ok());
        assert!(policy
            .secret_for(&config, "EXAMPLE_TOKEN", "https://other.example.com")
            .is_err());
    }

    #[test]
    fn a_profile_command_requires_http_in_its_own_tools_list() {
        let none = profile_command_config(json!([]), json!({}), json!({}));
        let granted = profile_command_config(
            json!([{ "sourceKind": "core", "sourceId": "http" }]),
            json!({}),
            json!({}),
        );
        let off_in_profile = ProfileToolSettings {
            sources: HashMap::from([(
                "core:http".to_string(),
                ToolSourceSettings { is_enabled: false },
            )]),
            tools: HashMap::new(),
            picked_command_ids: None,
        };
        assert!(
            HttpContextPolicy::of(&profile_command(), &none, Some(&profile(None, None))).is_err()
        );
        assert!(HttpContextPolicy::of(
            &profile_command(),
            &granted,
            Some(&profile(None, Some(off_in_profile)))
        )
        .is_ok());
    }

    #[test]
    fn profile_command_http_access_matches_the_shared_cases() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../../../../packages/shared/fixtures/profile-command-access.json"
        ))
        .unwrap();
        for entry in fixtures["http"].as_array().unwrap() {
            let access = &entry["access"];
            let pick = |keys: &[&str]| {
                json!(keys
                    .iter()
                    .filter_map(|key| access
                        .get(*key)
                        .map(|value| (key.to_string(), value.clone())))
                    .collect::<serde_json::Map<_, _>>())
            };
            let shared_access = pick(&["internetHttps", "internetHttp"]);
            let device = pick(&["localNetwork", "loopback"]);
            let tools = if entry["granted"] == true {
                json!([{ "sourceKind": "core", "sourceId": "http" }])
            } else {
                json!([])
            };
            let secrets = if entry["secret"].is_string() {
                json!([{ "variableId": "tok", "origin": "https://api.example.com" }])
            } else {
                json!([])
            };
            let mut config = profile_command_config(
                tools,
                json!({ "access": shared_access, "secretVariables": secrets }),
                json!({ "access": device }),
            );
            if entry["globalOff"] == true {
                config["tools"]["tools"] =
                    json!({ "core:http:http_request": { "isEnabled": false } });
            }
            let profile = profile(None, None);
            let policy = HttpContextPolicy::of(&profile_command(), &config, Some(&profile));
            assert_eq!(policy.is_ok(), entry["offered"] == true, "{entry}");
            let (is_https, class) = match entry["destination"].as_str().unwrap() {
                "internetHttps" => (true, AddressClass::Public),
                "internetHttp" => (false, AddressClass::Public),
                "localNetwork" => (false, AddressClass::Private),
                _ => (false, AddressClass::Loopback),
            };
            let is_allowed = policy.is_ok_and(|policy| {
                policy.ensure_allowed(is_https, class).is_ok()
                    && match entry["secret"].as_str() {
                        Some("matching") => policy
                            .secret_for(&config, "EXAMPLE_TOKEN", "https://api.example.com")
                            .is_ok(),
                        Some("otherOrigin") => policy
                            .secret_for(&config, "EXAMPLE_TOKEN", "https://other.example.com")
                            .is_ok(),
                        _ => true,
                    }
            });
            assert_eq!(is_allowed, entry["expected"] == true, "{entry}");
        }
    }

    #[test]
    fn granted_variables_are_shared_and_command_sites_are_checked() {
        let granted = HttpSettings {
            picked_secret_variable_ids: Some(vec!["tok".into()]),
            ..Default::default()
        };
        assert!(validate_settings(&granted, false).is_ok());
        assert!(validate_settings(&granted, true).is_err());
        let site = |origin: &str| {
            validate_config(&command_config(
                json!({ "secretVariables": [{ "variableId": "tok", "origin": origin }] }),
                json!({}),
            ))
        };
        assert!(site("https://api.example.com").is_ok());
        assert!(site("https://api.example.com/v1").is_err());
        assert!(site("https://API.example.com").is_err());
        let twice = validate_config(&command_config(
            json!({ "secretVariables": [
                { "variableId": "tok", "origin": "https://a.example.com" },
                { "variableId": "tok", "origin": "https://b.example.com" }
            ] }),
            json!({}),
        ));
        assert!(twice.is_err());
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
        assert!(HttpContextPolicy::of(&profile_context(), &config, None).is_err());
    }

    #[test]
    fn settings_split_the_access_between_the_device_and_the_shared_part() {
        let internet = access(Some(HttpAccess::Allow), None);
        assert!(validate_settings(&internet, false).is_ok());
        assert!(validate_settings(&internet, true).is_err());
        let local = HttpSettings {
            access: HttpAccessSettings {
                loopback: Some(HttpAccess::Allow),
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(validate_settings(&local, false).is_err());
        assert!(validate_settings(&local, true).is_ok());
        let command_local = command_config(json!({ "access": { "loopback": "allow" } }), json!({}));
        assert!(validate_config(&command_local).is_err());
        let device_internet =
            command_config(json!({}), json!({ "access": { "internetHttps": "allow" } }));
        assert!(validate_config(&device_internet).is_err());
    }

    #[test]
    fn header_names_follow_the_request_restrictions() {
        assert!(check_header_name("Authorization").is_ok());
        assert!(check_header_name("X-Api-Key").is_ok());
        for name in ["Cookie", "proxy-authorization", "Host", "bad header", ""] {
            assert!(check_header_name(name).is_err(), "{name}");
        }
    }

    #[test]
    fn chat_approvals_validate_address_class_origins_and_duplicates() {
        use crate::services::ai_workspace::HttpOriginAccess;

        let public_ok = ProfileChatApprovals {
            http: vec![HttpOriginApproval {
                origin: "https://api.example.com".into(),
                address_class: AddressClass::Public,
                access: Some(HttpOriginAccess::Read),
                secret_variable_ids: Some(vec!["tok".into()]),
            }],
            leak_targets: vec!["host:docs.rs".into()],
        };
        assert!(validate_profile_chat_approvals(&public_ok).is_ok());

        // Local approval in shared profile is rejected
        let local_in_profile = ProfileChatApprovals {
            http: vec![HttpOriginApproval {
                origin: "http://localhost:8080".into(),
                address_class: AddressClass::Loopback,
                access: Some(HttpOriginAccess::Write),
                secret_variable_ids: None,
            }],
            leak_targets: vec![],
        };
        assert!(validate_profile_chat_approvals(&local_in_profile).is_err());

        // Empty approval (no access, no secrets) is rejected
        let empty_rule = ProfileChatApprovals {
            http: vec![HttpOriginApproval {
                origin: "https://api.example.com".into(),
                address_class: AddressClass::Public,
                access: None,
                secret_variable_ids: None,
            }],
            leak_targets: vec![],
        };
        assert!(validate_profile_chat_approvals(&empty_rule).is_err());

        // Duplicate leak target is rejected
        let dup_leak = ProfileChatApprovals {
            http: vec![],
            leak_targets: vec!["host:docs.rs".into(), "host:docs.rs".into()],
        };
        assert!(validate_profile_chat_approvals(&dup_leak).is_err());

        // Device-local HTTP approvals: loopback/private ok, public rejected, commands rejected
        let device_ok = json!({
            "tools": {
                "httpLocal": {
                    "profiles": {
                        "p1": {
                            "access": {},
                            "chatApprovals": [{
                                "origin": "http://localhost:8080",
                                "addressClass": "loopback",
                                "access": "write"
                            }]
                        }
                    }
                }
            }
        });
        assert!(validate_config(&device_ok).is_ok());

        let device_public = json!({
            "tools": {
                "httpLocal": {
                    "profiles": {
                        "p1": {
                            "access": {},
                            "chatApprovals": [{
                                "origin": "https://api.example.com",
                                "addressClass": "public",
                                "access": "read"
                            }]
                        }
                    }
                }
            }
        });
        assert!(validate_config(&device_public).is_err());

        let command_with_approvals = json!({
            "tools": {
                "httpLocal": {
                    "commands": {
                        "cmd": {
                            "access": {},
                            "chatApprovals": [{
                                "origin": "http://localhost:8080",
                                "addressClass": "loopback",
                                "access": "read"
                            }]
                        }
                    }
                }
            }
        });
        assert!(validate_config(&command_with_approvals).is_err());
    }
}
