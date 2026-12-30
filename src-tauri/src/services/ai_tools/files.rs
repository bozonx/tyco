//! The file tools of a conversation. The model reaches the files attached to
//! the conversation under `attachments/`, read-only, and in a profile's chat
//! with its file tools on, the profile's `workspace/` and the projects the
//! profile has permissions for, by paths like `workspace/notes.md` and
//! `projects/<project-id>/src/main.rs`; it never sees, nor names, an absolute
//! path. See `dev_docs/chat-files.md`.
//!
//! The webview asks the user about `ask`; here a path is kept inside its root,
//! `deny` is enforced, and the files Tyco owns stay out of reach.

mod attachments;
mod copies;
mod reader;
mod sandbox;
mod scoped_io;
mod writer;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::file_search;
use super::permissions;
use super::sensitive_files::SensitiveFiles;
use crate::errors::AppError;
use crate::services::ai_workspace::{self, ProjectAccessMode};

pub use self::attachments::{AiAttachedFile, Attachments, ATTACHMENTS_ROOT};

/// Whether a model path is inside `attachments/`.
pub(super) fn attachment_part_of(path: &str) -> bool {
    attachments::attachment_part(path).is_some()
}
#[cfg(test)]
pub(super) use self::reader::page_lines;
pub(super) use self::reader::{file_format, page_lines_from, FileFormat};
pub(super) use self::sandbox::{is_forbidden, virtual_path, Resolved};
#[cfg(test)]
pub(super) use self::writer::{apply_edit, apply_edits};

/// The model's root of the profile files: `workspace/`.
pub const PROFILE_FILES_ROOT: &str = ai_workspace::PROFILE_FILES_DIR;
pub const PROJECTS_ROOT: &str = "projects";

/// Larger files are not read whole: the model searches them instead.
pub const MAX_READ_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_WRITE_BYTES: usize = 5 * 1024 * 1024;
pub use crate::desktop_contract::MAX_CHAT_FILE_BYTES as MAX_UPLOAD_BYTES;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Read,
    Write,
    Delete,
}

/// A folder the model may reach, as the profile sees it.
#[derive(Debug, Clone, Serialize, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct AiFileRoot {
    /// What the model calls it: `workspace` or `projects/<id>`.
    pub path: String,
    /// The project's name; none for the workspace.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    pub read: ProjectAccessMode,
    pub write: ProjectAccessMode,
    /// Never freer than `write`.
    pub delete: ProjectAccessMode,
    #[serde(skip)]
    pub(super) dir: PathBuf,
    /// An internal project keeps `project.json` at its top.
    #[serde(skip)]
    pub(super) has_project_file: bool,
    /// The file of instructions for agents at the top of a project:
    /// `AGENTS.md`, or `CLAUDE.md` without it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub instruction_file: Option<String>,
    /// Why the folder cannot be reached on this device: an external project
    /// without its folder here.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unavailable: Option<String>,
}

impl AiFileRoot {
    #[cfg(test)]
    pub(super) fn for_test(
        path: &str,
        dir: &Path,
        read: ProjectAccessMode,
        write: ProjectAccessMode,
        has_project_file: bool,
    ) -> Self {
        Self {
            path: path.into(),
            name: None,
            description: None,
            delete: write.clone(),
            read,
            write,
            dir: dir.to_path_buf(),
            has_project_file,
            instruction_file: None,
            unavailable: None,
        }
    }

    pub(super) fn access(&self, access: Access) -> &ProjectAccessMode {
        match access {
            Access::Read => &self.read,
            Access::Write => &self.write,
            Access::Delete => &self.delete,
        }
    }
}

fn is_zero(count: &usize) -> bool {
    *count == 0
}

/// One call of a file tool, as the webview sends it.
#[derive(Debug, Clone, Deserialize, PartialEq, ts_rs::TS)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiFileToolRequest {
    ListDir {
        /// Empty lists the roots.
        #[serde(default)]
        #[ts(as = "Option<String>", optional)]
        path: String,
        #[ts(optional = nullable)]
        depth: Option<usize>,
        /// A glob on file names, e.g. `*.md`.
        #[ts(optional = nullable)]
        pattern: Option<String>,
        /// Lists what `.gitignore` leaves out too.
        #[serde(default)]
        #[ts(as = "Option<bool>", optional)]
        include_ignored: bool,
    },
    ReadFile {
        path: String,
        /// The first line to read, from 1.
        #[ts(optional = nullable)]
        offset: Option<usize>,
        /// Characters to skip in the first line, from 0 (Unicode scalar values).
        #[ts(optional = nullable)]
        character_offset: Option<usize>,
        /// How many lines to read.
        #[ts(optional = nullable)]
        limit: Option<usize>,
        /// Whole lines are read up to this many characters.
        #[ts(optional = nullable)]
        max_characters: Option<usize>,
    },
    SearchFiles {
        /// Empty searches every root the profile may read.
        #[serde(default)]
        #[ts(as = "Option<String>", optional)]
        path: String,
        /// Text the lines must contain.
        #[ts(optional = nullable)]
        query: Option<String>,
        /// A glob the file names must match.
        #[ts(optional = nullable)]
        name_pattern: Option<String>,
        #[serde(default)]
        #[ts(as = "Option<bool>", optional)]
        is_regex: bool,
    },
    WriteFile {
        path: String,
        content: String,
        #[serde(default)]
        #[ts(as = "Option<bool>", optional)]
        create_only: bool,
        /// The `version` the conversation last read or wrote of the file:
        /// replacing an existing file needs it, and it must still match.
        #[ts(optional = nullable)]
        read_version: Option<String>,
    },
    EditFile {
        path: String,
        /// Applied one after another, each to the result of the one before;
        /// all of them or none.
        edits: Vec<TextEdit>,
        /// As for `WriteFile`: an edit needs it.
        #[ts(optional = nullable)]
        read_version: Option<String>,
    },
    MovePath {
        from: String,
        to: String,
    },
    DeletePath {
        path: String,
    },
}

/// One replacement of an `EditFile`.
#[derive(Debug, Clone, Deserialize, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "AiFileTextEdit")]
pub struct TextEdit {
    pub old_text: String,
    pub new_text: String,
    #[serde(default)]
    #[ts(as = "Option<bool>", optional)]
    pub replace_all: bool,
}

impl AiFileToolRequest {
    pub(crate) fn is_mutation(&self) -> bool {
        matches!(
            self,
            Self::WriteFile { .. }
                | Self::EditFile { .. }
                | Self::MovePath { .. }
                | Self::DeletePath { .. }
        )
    }

    /// Whether the call only reads the conversation's attachments.
    pub fn reads_attachments(&self) -> bool {
        match self {
            Self::ListDir { path, .. }
            | Self::ReadFile { path, .. }
            | Self::SearchFiles { path, .. } => attachment_part_of(path),
            _ => false,
        }
    }

    /// The name the model calls the tool by.
    pub fn tool_name(&self) -> &'static str {
        match self {
            Self::ListDir { .. } => "list_files",
            Self::ReadFile { .. } => "read_file",
            Self::SearchFiles { .. } => "search_files",
            Self::WriteFile { .. } => "write_file",
            Self::EditFile { .. } => "edit_file",
            Self::MovePath { .. } => "move_path",
            Self::DeletePath { .. } => "delete_path",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
#[ts(rename = "AiFileEntryKind")]
pub enum EntryKind {
    File,
    Dir,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "AiFileEntry")]
pub struct DirEntry {
    /// A folder's path ends with `/`.
    pub path: String,
    pub kind: EntryKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<u64>,
    /// When the file was last changed, in milliseconds since the Unix epoch.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub modified_at: Option<u64>,
    /// How many entries a folder whose content is not listed holds: one at
    /// the depth limit, or one left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub item_count: Option<u64>,
    /// Why a folder's content is not listed, though the walk went that deep.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub skipped: Option<SkippedFolder>,
    /// The name says the file may hold passwords or keys, see
    /// `sensitive_files`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub is_sensitive: bool,
}

impl DirEntry {
    pub(super) fn new(path: String, kind: EntryKind) -> Self {
        Self {
            path,
            kind,
            size: None,
            modified_at: None,
            item_count: None,
            skipped: None,
            is_sensitive: false,
        }
    }
}

/// Why a listing does not go into a folder.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "AiFileSkippedFolder")]
pub enum SkippedFolder {
    /// `.gitignore` leaves it out.
    Ignored,
    /// Dependencies or caches a tool made, e.g. `node_modules`.
    Generated,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "AiFileSearchMatch")]
pub struct SearchMatch {
    pub path: String,
    /// None when the file matched by its name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text: Option<String>,
}

/// What a file tool did, for the webview to tell the model.
#[derive(Debug, Clone, Serialize, PartialEq, ts_rs::TS)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiFileToolOutput {
    ListDir {
        path: String,
        entries: Vec<DirEntry>,
        is_truncated: bool,
        /// Files `.gitignore` leaves out of the listing, not named.
        #[serde(default, skip_serializing_if = "is_zero")]
        #[ts(as = "Option<usize>", optional)]
        ignored_file_count: usize,
    },
    ReadFile {
        path: String,
        content: String,
        start_line: usize,
        end_line: usize,
        total_lines: usize,
        /// The offset to read on from; none at the end of the file.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        next_offset: Option<usize>,
        /// Characters to skip when continuing a partially read line.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        next_character_offset: Option<usize>,
        /// The version of the whole file, which a write or an edit names to
        /// show that the file was read and has not changed since; none for an
        /// attachment, which is never changed.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        version: Option<String>,
    },
    /// A PDF or DOCX: the webview reads its text from the bytes.
    ReadDocument {
        path: String,
        media_type: String,
    },
    SearchFiles {
        matches: Vec<SearchMatch>,
        is_truncated: bool,
        /// Files that may hold secrets, whose content was not searched: read
        /// one to see it, which asks the user.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(as = "Option<Vec<String>>", optional)]
        skipped_sensitive: Vec<String>,
    },
    WriteFile {
        path: String,
        is_created: bool,
        bytes: usize,
        /// The version of the file as written, to change it again.
        version: String,
    },
    EditFile {
        path: String,
        replacement_count: usize,
        version: String,
    },
    MovePath {
        from: String,
        to: String,
    },
    DeletePath {
        path: String,
    },
}

impl AiFileToolOutput {
    pub fn record_project_activity(&self, app: &tauri::AppHandle, workspace_id: &str) {
        let paths = match self {
            Self::WriteFile { path, .. }
            | Self::EditFile { path, .. }
            | Self::DeletePath { path } => [Some(path), None],
            Self::MovePath { from, to } => [Some(from), Some(to)],
            _ => return,
        };
        let project_ids = paths.map(|path| {
            let mut parts = path?.split('/');
            (parts.next()? == PROJECTS_ROOT).then_some(parts.next()?)
        });
        let [first, second] = project_ids;
        for project_id in [first, second.filter(|id| Some(*id) != first)]
            .into_iter()
            .flatten()
        {
            ai_workspace::activity::record(app, workspace_id, project_id);
        }
    }
}

/// A change the user is asked about, before it is made.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct AiFileChangePreview {
    pub path: String,
    /// None for a file the change creates.
    pub before: Option<String>,
    pub after: String,
}

/// Access to the profile's `workspace/` files in a profile command. Read-only
/// when unset: a command's input is untrusted text, and the profile's chats
/// read what it writes there.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ProfileCommandFilesAccess {
    None,
    #[default]
    Read,
    ReadAndCreate,
    Write,
    Full,
}

/// Access to a connected project in a profile command.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProfileCommandProjectAccess {
    Read,
    Write,
    Full,
}

/// The file access explicitly granted to a profile command.
#[derive(Debug, Clone, Default)]
pub struct ProfileCommandFilePolicy {
    pub profile_files_access: ProfileCommandFilesAccess,
    pub project_permissions: HashMap<String, ProfileCommandProjectAccess>,
}

impl ProfileCommandFilePolicy {
    pub fn from_operation_config(saved: &Value) -> Self {
        let profile_files_access = saved
            .get("profileFilesAccess")
            .and_then(|value| {
                serde_json::from_value::<ProfileCommandFilesAccess>(value.clone()).ok()
            })
            .unwrap_or_default();
        let project_permissions = saved
            .get("projectPermissions")
            .and_then(Value::as_object)
            .map(|map| {
                map.iter()
                    .filter_map(|(id, value)| {
                        let access =
                            serde_json::from_value::<ProfileCommandProjectAccess>(value.clone())
                                .ok()?;
                        Some((id.clone(), access))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            profile_files_access,
            project_permissions,
        }
    }
}

/// What the file tools of one conversation reach: its attachments, and the
/// folders of its profile with the permissions to each.
pub struct ConversationFiles<'a> {
    roots: Vec<AiFileRoot>,
    attachments: Attachments<'a>,
    /// Why the profile's folders are out of reach, when they are.
    folders_off: Option<&'static str>,
    /// The user config, read for the call: the tools switched off everywhere.
    config: Arc<Value>,
    /// The files that may hold secrets, by the user config.
    sensitive: SensitiveFiles,
    is_profile_command: bool,
    profile_files_create_only: bool,
}

impl<'a> ConversationFiles<'a> {
    fn new(
        mut roots: Vec<AiFileRoot>,
        attachments: Attachments<'a>,
        folders_off: Option<&'static str>,
    ) -> Self {
        if !attachments.is_empty() {
            roots.insert(0, attachments.root());
        }
        Self {
            roots,
            attachments,
            folders_off,
            config: Arc::new(Value::Null),
            sensitive: SensitiveFiles::default(),
            is_profile_command: false,
            profile_files_create_only: false,
        }
    }

    /// Follows the tools the user config switches off everywhere.
    pub fn with_config(mut self, config: Arc<Value>) -> Self {
        self.sensitive = SensitiveFiles::from_config(&config);
        self.config = config;
        self
    }

    pub fn for_profile_command(mut self, policy: &ProfileCommandFilePolicy) -> Self {
        self.is_profile_command = true;
        self.profile_files_create_only =
            policy.profile_files_access == ProfileCommandFilesAccess::ReadAndCreate;
        if self.config.pointer("/tools/sources/core:files/isEnabled") == Some(&Value::Bool(false)) {
            self.roots.clear();
        }
        if self.sensitive.access == super::sensitive_files::SensitiveFileAccess::Ask {
            self.sensitive.access = super::sensitive_files::SensitiveFileAccess::Deny;
        }
        self.roots.retain_mut(|root| {
            if root.unavailable.is_some() {
                return false;
            }
            if root.path == PROFILE_FILES_ROOT {
                match policy.profile_files_access {
                    ProfileCommandFilesAccess::None => return false,
                    ProfileCommandFilesAccess::Read => {
                        root.read = ProjectAccessMode::Allow;
                        root.write = ProjectAccessMode::Deny;
                        root.delete = ProjectAccessMode::Deny;
                    }
                    ProfileCommandFilesAccess::ReadAndCreate | ProfileCommandFilesAccess::Write => {
                        root.read = ProjectAccessMode::Allow;
                        root.write = ProjectAccessMode::Allow;
                        root.delete = ProjectAccessMode::Deny;
                    }
                    ProfileCommandFilesAccess::Full => {
                        root.read = ProjectAccessMode::Allow;
                        root.write = ProjectAccessMode::Allow;
                        root.delete = ProjectAccessMode::Allow;
                    }
                }
                return true;
            }
            let Some(project_id) = root.path.strip_prefix(&format!("{PROJECTS_ROOT}/")) else {
                return false;
            };
            let Some(access) = policy.project_permissions.get(project_id) else {
                return false;
            };
            if root.read != ProjectAccessMode::Allow {
                return false;
            }
            // The command's explicit grant can run without asking, up to the
            // operations the profile already allows without asking.
            let can_write = *access != ProfileCommandProjectAccess::Read
                && root.write == ProjectAccessMode::Allow;
            let can_delete = can_write
                && *access == ProfileCommandProjectAccess::Full
                && root.delete == ProjectAccessMode::Allow;
            root.read = ProjectAccessMode::Allow;
            root.write = if can_write {
                ProjectAccessMode::Allow
            } else {
                ProjectAccessMode::Deny
            };
            root.delete = if can_delete {
                ProjectAccessMode::Allow
            } else {
                ProjectAccessMode::Deny
            };
            true
        });
        self
    }

    #[cfg(test)]
    pub(super) fn from_roots(roots: Vec<AiFileRoot>) -> Self {
        Self::new(roots, Attachments::none(), None)
    }

    #[cfg(test)]
    pub(super) fn with_attachments(roots: Vec<AiFileRoot>, attachments: Attachments<'a>) -> Self {
        Self::new(roots, attachments, None)
    }
}

impl ConversationFiles<'_> {
    pub fn roots(&self) -> &[AiFileRoot] {
        &self.roots
    }

    pub(super) fn sensitive(&self) -> &SensitiveFiles {
        &self.sensitive
    }

    #[cfg(test)]
    pub fn run(&self, request: AiFileToolRequest) -> Result<AiFileToolOutput, AppError> {
        self.run_reviewed(request, None)
    }

    pub fn run_reviewed(
        &self,
        mut request: AiFileToolRequest,
        preview: Option<AiFileChangePreview>,
    ) -> Result<AiFileToolOutput, AppError> {
        static MUTATIONS: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = request
            .is_mutation()
            .then(|| MUTATIONS.lock().unwrap_or_else(|error| error.into_inner()));
        if let Some(preview) = preview {
            if self.preview(request.clone())? != preview {
                return Err(AppError::invalid_input(
                    "The file changed since approval. Request a new preview.",
                ));
            }
            if let (None, AiFileToolRequest::WriteFile { create_only, .. }) =
                (preview.before, &mut request)
            {
                *create_only = true;
            }
        }
        self.run_with(request, |path| {
            trash::delete(path)
                .map_err(|error| AppError::Failed(format!("Could not move to the trash: {error}")))
        })
    }

    /// Runs a call; `remove` takes a deleted path away, to the trash in the app.
    pub(super) fn run_with(
        &self,
        request: AiFileToolRequest,
        remove: impl FnOnce(&Path) -> Result<(), AppError>,
    ) -> Result<AiFileToolOutput, AppError> {
        self.ensure_tool_allowed(&request)?;
        match &request {
            AiFileToolRequest::WriteFile { path, .. }
            | AiFileToolRequest::EditFile { path, .. }
            | AiFileToolRequest::DeletePath { path } => self.ensure_writable(path)?,
            AiFileToolRequest::MovePath { from, to } => {
                self.ensure_writable(from)?;
                self.ensure_writable(to)?;
            }
            _ => {}
        }
        match request {
            AiFileToolRequest::ListDir { path, pattern, .. }
                if attachments::attachment_part(&path).is_some() =>
            {
                self.list_attachments(&path, pattern.as_deref())
            }
            AiFileToolRequest::ListDir {
                path,
                depth,
                pattern,
                include_ignored,
            } => self.list_dir(&path, depth, pattern.as_deref(), include_ignored),
            AiFileToolRequest::ReadFile {
                path,
                offset,
                limit,
                max_characters,
                character_offset,
            } if attachments::attachment_part(&path).is_some() => {
                self.read_attachment(&path, offset, limit, max_characters, character_offset)
            }
            AiFileToolRequest::ReadFile {
                path,
                offset,
                limit,
                max_characters,
                character_offset,
            } => self.read_file(&path, offset, limit, max_characters, character_offset),
            AiFileToolRequest::SearchFiles {
                path,
                query,
                name_pattern,
                is_regex,
            } => file_search::search(
                self,
                &path,
                query.as_deref(),
                name_pattern.as_deref(),
                is_regex,
            ),
            AiFileToolRequest::WriteFile {
                path,
                content,
                create_only,
                read_version,
            } => self.write_file(&path, &content, create_only, read_version.as_deref()),
            AiFileToolRequest::EditFile {
                path,
                edits,
                read_version,
            } => self.edit_file(&path, &edits, read_version.as_deref()),
            AiFileToolRequest::MovePath { from, to } => self.move_path(&from, &to),
            AiFileToolRequest::DeletePath { path } => {
                let target = self.resolve(&path, Access::Delete, false)?;
                if target.is_root() {
                    return Err(AppError::invalid_input("A root folder cannot be deleted"));
                }
                let meta = fs::symlink_metadata(&target.path)
                    .map_err(|_| AppError::invalid_input(format!("{path} does not exist")))?;
                if meta.is_dir() {
                    let (parent, name) = target.parent(false)?;
                    let dir = parent.open_dir(name)?;
                    scoped_io::ensure_no_repository(&dir, &path)?;
                    scoped_io::ensure_no_sensitive(&dir, self.sensitive(), &path)?;
                }
                let path = target.virtual_path();
                target.ensure_ambient_path()?;
                remove(&target.path)?;
                Ok(AiFileToolOutput::DeletePath { path })
            }
        }
    }
}

impl ConversationFiles<'_> {
    /// Refuses a tool switched off in the settings; the roots decide the
    /// rest. Reading the conversation's attachments is the always-on
    /// `attachments` source, which that switch does not take away.
    pub(super) fn ensure_tool_allowed(&self, request: &AiFileToolRequest) -> Result<(), AppError> {
        if self.profile_files_create_only {
            let changes_profile_files = match request {
                AiFileToolRequest::WriteFile {
                    path, create_only, ..
                } => !create_only && self.is_profile_files_path(path),
                AiFileToolRequest::EditFile { path, .. } => self.is_profile_files_path(path),
                AiFileToolRequest::MovePath { from, to } => {
                    self.is_profile_files_path(from) || self.is_profile_files_path(to)
                }
                AiFileToolRequest::DeletePath { path } => self.is_profile_files_path(path),
                _ => false,
            };
            if changes_profile_files {
                return Err(AppError::invalid_input(
                    "A profile command may only create new files in the profile files",
                ));
            }
        }
        if request.reads_attachments() {
            return Ok(());
        }
        permissions::ensure_file_tool_allowed(&self.config, request.tool_name())
    }
}
