use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::services::net::address::AddressClass;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum ProjectAccessMode {
    Allow,
    Ask,
    Deny,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPermission {
    pub read: ProjectAccessMode,
    pub write: ProjectAccessMode,
    /// Never freer than `write`: the stricter of the two applies.
    pub delete: ProjectAccessMode,
}

impl ProjectPermission {
    pub fn is_disconnected(&self) -> bool {
        self.read == ProjectAccessMode::Deny
            && self.write == ProjectAccessMode::Deny
            && self.delete == ProjectAccessMode::Deny
    }

    /// The access to deleting, kept no freer than writing.
    pub fn effective_delete(&self) -> ProjectAccessMode {
        stricter_access(&self.write, &self.delete)
    }
}

/// The stricter of two access modes.
pub fn stricter_access(a: &ProjectAccessMode, b: &ProjectAccessMode) -> ProjectAccessMode {
    let rank = |mode: &ProjectAccessMode| match mode {
        ProjectAccessMode::Allow => 0,
        ProjectAccessMode::Ask => 1,
        ProjectAccessMode::Deny => 2,
    };
    if rank(a) >= rank(b) {
        a.clone()
    } else {
        b.clone()
    }
}

/// The state of one tool in a profile: off (the model does not see it),
/// asking before each call, or allowed.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum ToolState {
    Off,
    Ask,
    Allow,
}

/// Whether a tool source is switched on.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ToolSourceSettings {
    pub is_enabled: bool,
}

/// The tools a profile's chat may use, as the differences from the defaults:
/// the `core`, `plugin` and `commands` sources are on, `mcp` servers are
/// picked, every command is offered unless the profile picks some; a tool's
/// policy comes from its MCP annotations. See
/// `dev_docs/architecture.md`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileToolSettings {
    /// By source key, `<kind>:<id>`.
    #[serde(default)]
    pub sources: HashMap<String, ToolSourceSettings>,
    /// By tool key, `<kind>:<id>:<tool>`.
    #[serde(default)]
    pub tools: HashMap<String, ToolState>,
    /// The only commands the profile's chat may run; all of them when unset,
    /// so a new command is offered too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub picked_command_ids: Option<Vec<String>>,
}

/// How freely the `http_request` tool reaches one kind of destination: not
/// at all, after a question, or without one. Nobody answers in a command, so
/// there `Ask` counts as `Off`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum HttpAccess {
    Off,
    Ask,
    Allow,
}

/// The network access of `http_request`, by kind of destination; the
/// defaults of the context when unset, see `ai_tools::http_policy`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpAccessSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub internet_https: Option<HttpAccess>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub internet_http: Option<HttpAccess>,
    /// Device-local: kept in `tools.httpLocal` of this device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub local_network: Option<HttpAccess>,
    /// Device-local: kept in `tools.httpLocal` of this device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub loopback: Option<HttpAccess>,
}

impl HttpAccessSettings {
    /// The shared access with the device's local destinations on top.
    pub fn merged(shared: Option<&Self>, device: Option<&Self>) -> Self {
        let mut merged = shared.cloned().unwrap_or_default();
        merged.local_network = device.and_then(|device| device.local_network);
        merged.loopback = device.and_then(|device| device.loopback);
        merged
    }
}

/// What methods an HTTP origin approval covers.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum HttpOriginAccess {
    Read,
    Write,
}

/// A remembered HTTP approval for one origin: method level and/or secret variables.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpOriginApproval {
    pub origin: String,
    pub address_class: AddressClass,
    /// Absent when only a secret binding was remembered while the network row is `allow`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub access: Option<HttpOriginAccess>,
    /// Secret variables (by variable id) allowed for this origin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub secret_variable_ids: Option<Vec<String>>,
}

/// How freely a profile's chat may change its own `workspace/` files.
/// Defaults to `readAndCreate`: reading and creating new files run freely,
/// while overwriting, editing, moving and deleting ask.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum ProfileFilesAccess {
    #[default]
    ReadAndCreate,
    Write,
    Full,
}

/// Narrow permissions remembered from chat approvals ("Always allow") for this
/// profile. Synced with the profile: covers public HTTP origins and leak
/// targets.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileChatApprovals {
    /// Remembered HTTP approvals for public origins.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<HttpOriginApproval>>", optional)]
    pub http: Vec<HttpOriginApproval>,
    /// Remembered leak targets (e.g. `host:docs.rs`, `core:web:web_search`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub leak_targets: Vec<String>,
}

/// What `http_request` may reach in a profile: the network access and an
/// optional filter of secret variables. The device part, `tools.httpLocal`,
/// holds the local destinations and device-local HTTP approvals only.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpSettings {
    #[serde(default)]
    pub access: HttpAccessSettings,
    /// Optional filter of secret variables the model may put into a header as
    /// `{{var:NAME}}`. When absent, every secret variable is offered by name
    /// and bound to an origin upon approval in chat. Kept in the shared part only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub picked_secret_variable_ids: Option<Vec<String>>,
    /// Device-local remembered HTTP approvals (`private`/`loopback` origins).
    /// Kept only in `tools.httpLocal.profiles.<id>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub chat_approvals: Option<Vec<HttpOriginApproval>>,
}

/// A secret variable an AI command gives out, with the only origin its value
/// goes to: nobody is asked in a command, so the grant names the site.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpSecretGrant {
    pub variable_id: String,
    /// `scheme://host[:port]`.
    pub origin: String,
}

/// What `http_request` may reach in an AI command (`operationConfig.http`).
/// The device part, `tools.httpLocal.commands`, holds the local destinations
/// only, as an `HttpSettings` without variables.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct HttpCommandSettings {
    #[serde(default)]
    pub access: HttpAccessSettings,
    #[serde(default)]
    pub secret_variables: Vec<HttpSecretGrant>,
}

/// The memory mode of a profile.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default, ts_rs::TS)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileMemoryMode {
    #[default]
    Auto,
    ReadOnly,
    Off,
}

/// Summary of a memory file or topic in a profile's memory.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMemoryTopic {
    pub file: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    pub bytes: u64,
    /// The length of the file in characters, what the size limits count.
    pub characters: u64,
    pub updated_at: u64,
}

/// What a change of a memory file was, as the journal names it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum ProfileMemoryChangeKind {
    /// The model of a chat added a fact.
    Add,
    /// The model of a chat replaced or removed a fact.
    Replace,
    /// The model of a chat rewrote the file.
    Rewrite,
    /// The file was compacted, in the background or from the settings.
    Compact,
    /// The user saved the file in the settings.
    Edit,
    /// The user undid the changes of a chat.
    Undo,
    /// The user deleted the file, or reset `core.md`; what it held is
    /// erased from the journal.
    Delete,
    /// A fact the user asked to forget was removed; it is erased from the
    /// journal and from the undo snapshots.
    Forget,
}

impl ProfileMemoryChangeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Add => "add",
            Self::Replace => "replace",
            Self::Rewrite => "rewrite",
            Self::Compact => "compact",
            Self::Edit => "edit",
            Self::Undo => "undo",
            Self::Delete => "delete",
            Self::Forget => "forget",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "add" => Self::Add,
            "replace" => Self::Replace,
            "rewrite" => Self::Rewrite,
            "compact" => Self::Compact,
            "edit" => Self::Edit,
            "undo" => Self::Undo,
            "delete" => Self::Delete,
            "forget" => Self::Forget,
            _ => return None,
        })
    }
}

/// One change of the memory journal.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMemoryJournalEntry {
    /// The journal file the entry is in.
    pub journal_file: String,
    #[ts(type = "number")]
    pub timestamp_ms: i64,
    pub kind: ProfileMemoryChangeKind,
    /// The memory file that changed.
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub chat_id: Option<String>,
    pub added: Vec<String>,
    pub removed: Vec<String>,
}

/// A file of the memory journal: one device, one month.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMemoryJournalFile {
    pub file: String,
    pub bytes: u64,
    pub updated_at: u64,
}

/// A line matching a memory text search.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMemorySearchResult {
    pub file: String,
    pub line_number: usize,
    pub text: String,
}

/// The change applied to a profile memory file.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMemoryChange {
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub before: Option<String>,
    pub after: String,
}

/// A profile; its root instruction lives next to it in `SOUL.md`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct AiProfile {
    pub id: String,
    pub name: String,
    /// The model the profile's chats run on; the first usable one when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model_id: Option<String>,
    /// The model last picked for quick AI requests in this profile; the
    /// quick request model of the settings when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub quick_request_model_id: Option<String>,
    /// Overrides the temperature of the model; the model's own when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub temperature: Option<f64>,
    /// Caps the answer length below the model's own limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_output_tokens: Option<u32>,
    #[serde(default)]
    pub project_permissions: HashMap<String, ProjectPermission>,
    /// The defaults of every source and tool when unset, see
    /// [`ProfileToolSettings`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tools: Option<ProfileToolSettings>,
    /// Long-term memory mode; defaults to `auto`.
    #[serde(default)]
    pub memory_mode: ProfileMemoryMode,
    /// What the `http_request` tool may reach; the local destinations are
    /// in `tools.httpLocal` of the device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub http: Option<HttpSettings>,
    /// Access to the profile's own `workspace/` folder in chat; defaults to
    /// `readAndCreate`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub profile_files_access: Option<ProfileFilesAccess>,
    /// Narrow permissions remembered from chat approvals (public HTTP origins
    /// and leak targets).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub chat_approvals: Option<ProfileChatApprovals>,
    pub created_at: u64,
    pub updated_at: u64,
    /// The SHA-256 of the file as it was read, for a save to check that no
    /// other device or editor changed it since; never stored in the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct AiProject {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    pub is_external: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub target_path: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    /// The SHA-256 of the file as it was read, for a save to check that no
    /// other device or editor changed it since; never stored in the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<String>,
    /// The folder of an external project lies inside the data folder or a
    /// workspace and is synced with it; never stored in the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub is_inside_synced_folder: Option<bool>,
    /// The project folder cannot be opened on this device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub is_folder_unavailable: Option<bool>,
    /// Last use on this device, in Unix milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_used_at: Option<u64>,
}

/// The root instruction of a profile with its revision, empty for no file.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSoul {
    pub content: String,
    pub revision: String,
}
