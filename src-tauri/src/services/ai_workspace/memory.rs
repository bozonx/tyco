use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use super::memory_journal::{self, MemoryJournalChange};
use super::operations::{existing_profile_dir, validate_id};
use super::types::{
    ProfileMemoryChange, ProfileMemoryChangeKind, ProfileMemoryJournalEntry,
    ProfileMemoryJournalFile, ProfileMemorySearchResult, ProfileMemoryTopic,
};
use crate::errors::AppError;
use crate::locks::RwLockExt;
use crate::services::atomic_file::{create_private_dir, write_private};

pub const PROFILE_MEMORY_DIR: &str = "memory";
pub const MEMORY_TOPICS_DIR: &str = "topics";
pub const MEMORY_SNAPSHOTS_DIR: &str = ".snapshots";
pub const MEMORY_CORE_FILE: &str = "core.md";
pub const DEFAULT_MEMORY_CORE: &str = "# Core memory\n\n## About the user\n\n## Standing rules\n";
/// The title of `core.md` when its file has none.
const MEMORY_CORE_TITLE: &str = "Core memory";
/// Snapshots of chats not changed for this long are dropped.
const MEMORY_SNAPSHOT_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(30 * 24 * 60 * 60);

pub const MAX_MEMORY_FACT_LEN: usize = 4_000;
pub const MAX_MEMORY_HEADING_LEN: usize = 120;
pub const MAX_MEMORY_DESCRIPTION_LEN: usize = 300;
/// `core.md` goes into every chat whole, so it stays small: about the 5,000
/// characters of a core memory block in Letta (MemGPT). The webview compacts
/// it from 80% of the limit, see `chat-profile-memory.ts`.
pub const MAX_MEMORY_CORE_CHARS: usize = 5_000;
/// A topic is read whole when it is needed: up to the 16,000 characters the
/// memory tool of the Claude API shows of a file at once.
pub const MAX_MEMORY_TOPIC_CHARS: usize = 16_000;
/// The most journal entries one call returns.
pub const MAX_MEMORY_JOURNAL_ENTRIES: usize = 50;
pub const MAX_MEMORY_TOPIC_FILES: usize = 50;
pub const MAX_MEMORY_SEARCH_RESULTS: usize = 100;

/// The hash of each memory file as the AI last read it, per profile and
/// chat, so that a write based on a stale read is refused. Two chats of a
/// profile never vouch for each other's reads. Managed by Tauri.
#[derive(Default)]
pub struct MemoryReadVersions(RwLock<HashMap<MemoryReadKey, String>>);

/// The workspace, the profile, the chat and the file of a read.
type MemoryReadKey = (PathBuf, String, String, String);

impl MemoryReadVersions {
    fn key(
        workspace_root: &Path,
        profile_id: &str,
        chat_id: Option<&str>,
        file: &str,
    ) -> MemoryReadKey {
        (
            crate::services::storage::data_root_relocation::normalized(workspace_root),
            profile_id.to_owned(),
            safe_chat_key(chat_id),
            file.to_owned(),
        )
    }

    fn record(
        &self,
        workspace_root: &Path,
        profile_id: &str,
        chat_id: Option<&str>,
        file: &str,
        content: &str,
    ) {
        self.0.write_locked().insert(
            Self::key(workspace_root, profile_id, chat_id, file),
            hash_content(content),
        );
    }

    /// Forgets the reads of `file` in every chat of the profile.
    fn forget(&self, workspace_root: &Path, profile_id: &str, file: &str) {
        let root = crate::services::storage::data_root_relocation::normalized(workspace_root);
        self.0
            .write_locked()
            .retain(|(workspace, profile, _, read_file), _| {
                workspace != &root || profile != profile_id || read_file != file
            });
    }

    pub fn clear_profile(&self, workspace_root: &Path, profile_id: &str) {
        let root = crate::services::storage::data_root_relocation::normalized(workspace_root);
        self.0
            .write_locked()
            .retain(|(workspace, profile, _, _), _| workspace != &root || profile != profile_id);
    }

    /// Fails when the file on disk differs from the version this chat last
    /// read; with `require_read`, also when the chat never read it.
    fn check(
        &self,
        workspace_root: &Path,
        profile_id: &str,
        chat_id: Option<&str>,
        file: &str,
        disk_content: &str,
        require_read: bool,
    ) -> Result<(), AppError> {
        let versions = self.0.read_locked();
        match versions.get(&Self::key(workspace_root, profile_id, chat_id, file)) {
            Some(last_hash) if *last_hash != hash_content(disk_content) => {
                Err(AppError::StaleRevision(
                    "The memory file was modified after it was read. Read it again before modifying.".into(),
                ))
            }
            None if require_read => Err(AppError::StaleRevision(format!(
                "Read {file} with memory_read before rewriting it."
            ))),
            _ => Ok(()),
        }
    }
}

/// Calculates a SHA-256 hash of the content for optimistic locking.
pub fn hash_content(content: &str) -> String {
    crate::services::sha256::sha256_hex(content.as_bytes())
}

/// Normalizes and validates a memory file name.
/// Valid inputs: `core.md`, `topics/foo.md`, `foo.md`.
/// Rules:
/// - Ends with `.md`
/// - Base stem only contains `[a-z0-9_-]`
/// - No nested directories or path traversal
pub fn normalize_and_validate_memory_file(file: &str) -> Result<String, AppError> {
    let trimmed = file.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Memory file name cannot be empty".into(),
        ));
    }
    if trimmed.contains("..") || trimmed.contains('\\') {
        return Err(AppError::InvalidInput("Invalid memory file path".into()));
    }
    let normalized = trimmed.strip_prefix("topics/").unwrap_or(trimmed);
    if normalized == MEMORY_CORE_FILE && normalized != trimmed {
        return Err(AppError::InvalidInput(
            "topics/core.md is not a topic: name the core file core.md".into(),
        ));
    }
    if normalized.contains('/') {
        return Err(AppError::InvalidInput(
            "Nested directories in memory are not allowed".into(),
        ));
    }
    if !normalized.ends_with(".md") {
        return Err(AppError::InvalidInput(
            "Memory file name must end with .md".into(),
        ));
    }
    let stem = &normalized[..normalized.len() - 3];
    if stem.is_empty() {
        return Err(AppError::InvalidInput(
            "Memory file name cannot be empty".into(),
        ));
    }
    if !stem
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err(AppError::InvalidInput(
            "Memory file name must contain only lowercase alphanumeric characters, hyphens, and underscores".into(),
        ));
    }
    Ok(normalized.to_string())
}

/// Returns the file path within the profile's memory directory.
pub fn memory_file_path(memory_dir: &Path, normalized_file: &str) -> PathBuf {
    if normalized_file == MEMORY_CORE_FILE {
        memory_dir.join(MEMORY_CORE_FILE)
    } else {
        memory_dir.join(MEMORY_TOPICS_DIR).join(normalized_file)
    }
}

/// Initializes `memory/`, `memory/topics/`, and `memory/core.md` if they do not exist.
pub fn ensure_memory_dir_initialized(memory_dir: &Path) -> Result<(), AppError> {
    create_private_dir(memory_dir)?;
    create_private_dir(&memory_dir.join(MEMORY_TOPICS_DIR))?;
    let core_file = memory_dir.join(MEMORY_CORE_FILE);
    if !core_file.exists() {
        write_private(&core_file, DEFAULT_MEMORY_CORE)?;
    }
    Ok(())
}

/// Returns the memory directory of an existing profile.
pub fn profile_memory_dir(workspace_root: &Path, id: &str) -> Result<PathBuf, AppError> {
    let dir = existing_profile_dir(workspace_root, id)?.join(PROFILE_MEMORY_DIR);
    Ok(dir)
}

fn safe_chat_key(chat_id: Option<&str>) -> String {
    match chat_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id)
            if id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') =>
        {
            id.to_string()
        }
        Some(id) => hash_content(id),
        None => "_default".to_string(),
    }
}

/// The size limit of a memory file, in characters.
pub fn memory_file_char_limit(normalized_file: &str) -> usize {
    if normalized_file == MEMORY_CORE_FILE {
        MAX_MEMORY_CORE_CHARS
    } else {
        MAX_MEMORY_TOPIC_CHARS
    }
}

/// Refuses a content over the limit of its file, unless it is no longer than
/// the file was: a file that came over the limit (from a sync or an older
/// version) can still be shortened step by step.
fn ensure_within_limit(
    normalized_file: &str,
    before: Option<&str>,
    after: &str,
) -> Result<(), AppError> {
    let limit = memory_file_char_limit(normalized_file);
    let length = after.chars().count();
    if length <= limit || before.is_some_and(|before| length <= before.chars().count()) {
        return Ok(());
    }
    let advice = if normalized_file == MEMORY_CORE_FILE {
        "Replace or remove outdated facts, or move details to a topic file."
    } else {
        "Replace or remove outdated facts, or rewrite the file shorter."
    };
    Err(AppError::ResourceLimit(format!(
        "{normalized_file} would be {length} characters, over its limit of {limit}. {advice}"
    )))
}

/// Writes a change to the memory journal; a failure is only logged, the
/// change itself is made.
fn journal_change(
    memory_dir: &Path,
    kind: ProfileMemoryChangeKind,
    normalized_file: &str,
    chat_id: Option<&str>,
    before: Option<&str>,
    after: Option<&str>,
) {
    record_journal_change(
        memory_dir,
        kind,
        normalized_file,
        chat_id,
        before,
        after,
        false,
    );
}

/// Writes a change to the journal without its text and erases from the
/// journals what it forgets.
fn journal_erasing_change(
    memory_dir: &Path,
    kind: ProfileMemoryChangeKind,
    normalized_file: &str,
    before: Option<&str>,
    after: Option<&str>,
    erasure: memory_journal::JournalErasure<'_>,
) {
    record_journal_change(memory_dir, kind, normalized_file, None, before, after, true);
    if let Err(error) = memory_journal::erase_memory_journal(memory_dir, erasure) {
        log::warn!("Could not erase forgotten memory from the journal: {error}");
    }
}

/// The lines of `before` that `after` no longer has.
fn removed_lines<'a>(before: &'a str, after: &'a str) -> Vec<&'a str> {
    memory_journal::diff_lines(before, after)
        .into_iter()
        .filter_map(|(sign, line)| (sign == '-').then_some(line))
        .collect()
}

fn record_journal_change(
    memory_dir: &Path,
    kind: ProfileMemoryChangeKind,
    normalized_file: &str,
    chat_id: Option<&str>,
    before: Option<&str>,
    after: Option<&str>,
    omit_text: bool,
) {
    let chat_key = chat_id
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| safe_chat_key(Some(id)));
    if let Err(error) = memory_journal::record_memory_change(
        memory_dir,
        MemoryJournalChange {
            kind,
            file: normalized_file,
            chat_key: chat_key.as_deref(),
            before,
            after,
            omit_text,
        },
    ) {
        log::warn!("Could not write the memory journal: {error}");
    }
}

/// The snapshot folders of every chat.
fn chat_snapshot_dirs(memory_dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(memory_dir.join(MEMORY_SNAPSHOTS_DIR)) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect()
}

/// Erases forgotten lines from the undo snapshots of every chat, so that an
/// undo never brings them back.
fn erase_snapshot_lines(memory_dir: &Path, lines: &[&str]) {
    let lines: std::collections::HashSet<&str> = lines
        .iter()
        .copied()
        .filter(|line| !line.trim().is_empty())
        .collect();
    if lines.is_empty() {
        return;
    }
    for dir in chat_snapshot_dirs(memory_dir) {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for path in entries.flatten().map(|entry| entry.path()) {
            if path.extension().is_none_or(|ext| ext != "snapshot") {
                continue;
            }
            let Ok(content) = fs::read_to_string(&path) else {
                continue;
            };
            let kept: Vec<&str> = content
                .lines()
                .filter(|line| !lines.contains(line))
                .collect();
            if kept.len() == content.lines().count() {
                continue;
            }
            let mut erased = kept.join("\n");
            if content.ends_with('\n') {
                erased.push('\n');
            }
            if let Err(error) = write_private(&path, &erased) {
                log::warn!(
                    "Could not erase forgotten memory from {}: {error}",
                    path.display()
                );
            }
        }
    }
}

/// Removes the undo state of a file from every chat: the file is gone, and an
/// undo must not bring it back.
fn drop_file_snapshots(memory_dir: &Path, normalized_file: &str) {
    for dir in chat_snapshot_dirs(memory_dir) {
        for suffix in ["snapshot", "absent", "last"] {
            let path = dir.join(format!("{normalized_file}.{suffix}"));
            if fs::remove_file(&path).is_ok() {
                crate::services::storage::watcher::deleted(&path);
            }
        }
    }
}

/// A compaction keeps what the chats' changes made, so it does not block
/// their undo: a chat whose change left `before` now counts `after` as its
/// own. An undo restores the file as it was before the chat.
fn carry_chat_changes(memory_dir: &Path, normalized_file: &str, before: &str, after: &str) {
    let before_hash = hash_content(before);
    for dir in chat_snapshot_dirs(memory_dir) {
        let path = dir.join(format!("{normalized_file}.last"));
        let is_last = fs::read_to_string(&path).is_ok_and(|hash| hash.trim() == before_hash);
        if is_last {
            if let Err(error) = write_private(&path, &hash_content(after)) {
                log::warn!("Could not keep the undo of {}: {error}", path.display());
            }
        }
    }
}

fn count_topic_files(memory_dir: &Path) -> Result<usize, AppError> {
    let topics_dir = memory_dir.join(MEMORY_TOPICS_DIR);
    if !topics_dir.is_dir() {
        return Ok(0);
    }
    let mut count = 0;
    for entry in fs::read_dir(topics_dir)? {
        let path = entry?.path();
        if path.is_file() && path.extension().is_some_and(|ext| ext == "md") {
            count += 1;
        }
    }
    Ok(count)
}

fn format_stem_to_title(stem: &str) -> String {
    let mut result = String::new();
    let mut capitalize_next = true;
    for c in stem.chars() {
        if c == '_' || c == '-' {
            result.push(' ');
            capitalize_next = true;
        } else if capitalize_next {
            result.extend(c.to_uppercase());
            capitalize_next = false;
        } else {
            result.push(c);
        }
    }
    result
}

fn parse_topic_metadata(content: &str, fallback_name: &str) -> (String, Option<String>) {
    let mut lines = content.lines().map(str::trim).filter(|l| !l.is_empty());
    let title = lines
        .next()
        .map(|line| {
            line.strip_prefix('#')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(line)
                .to_string()
        })
        .unwrap_or_else(|| fallback_name.to_string());

    let description = lines.next().and_then(|line| {
        if line.starts_with('#') || line.starts_with('-') || line.starts_with('*') {
            None
        } else {
            Some(line.to_string())
        }
    });

    (title, description)
}

fn snapshot_dir(memory_dir: &Path, chat_id: Option<&str>) -> PathBuf {
    memory_dir
        .join(MEMORY_SNAPSHOTS_DIR)
        .join(safe_chat_key(chat_id))
}

/// Drops the snapshots of chats that changed nothing for a long time: they
/// sync with the workspace, and nothing else removes them.
fn prune_old_snapshots(memory_dir: &Path) {
    let Ok(entries) = fs::read_dir(memory_dir.join(MEMORY_SNAPSHOTS_DIR)) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > MEMORY_SNAPSHOT_MAX_AGE);
        if is_old && path.is_dir() {
            if let Err(error) = crate::services::storage::watcher::remove_tree(&path) {
                log::warn!(
                    "Could not remove the memory snapshots {}: {error}",
                    path.display()
                );
            }
        }
    }
}

fn save_snapshot_if_needed(
    memory_dir: &Path,
    chat_id: Option<&str>,
    normalized_file: &str,
    target_path: &Path,
) -> Result<(), AppError> {
    prune_old_snapshots(memory_dir);
    let snapshot_dir = snapshot_dir(memory_dir, chat_id);
    create_private_dir(&memory_dir.join(MEMORY_SNAPSHOTS_DIR))?;
    create_private_dir(&snapshot_dir)?;

    let snapshot_file = snapshot_dir.join(format!("{normalized_file}.snapshot"));
    let absent_file = snapshot_dir.join(format!("{normalized_file}.absent"));

    // Save snapshot only once per file within a chat
    if !snapshot_file.exists() && !absent_file.exists() {
        if target_path.exists() {
            let content = fs::read_to_string(target_path)?;
            write_private(&snapshot_file, &content)?;
        } else {
            write_private(&absent_file, "")?;
        }
    }
    Ok(())
}

/// Notes the content the chat's last change left, so that an undo can tell
/// whether anyone changed the file since.
fn note_chat_change(
    memory_dir: &Path,
    chat_id: Option<&str>,
    normalized_file: &str,
    content: &str,
) -> Result<(), AppError> {
    write_private(
        &snapshot_dir(memory_dir, chat_id).join(format!("{normalized_file}.last")),
        &hash_content(content),
    )
}

/// Refuses a change by the model when the profile's memory mode does not let
/// it write: only `auto` does.
fn ensure_model_may_write(workspace_root: &Path, profile_id: &str) -> Result<(), AppError> {
    let profile = super::operations::get_profile(workspace_root, profile_id)?;
    match profile.memory_mode {
        super::types::ProfileMemoryMode::Auto => Ok(()),
        super::types::ProfileMemoryMode::ReadOnly | super::types::ProfileMemoryMode::Off => Err(
            AppError::InvalidInput("The memory of this profile cannot be changed by the AI".into()),
        ),
    }
}

/// Refuses a read by the model when the profile's memory is off.
fn ensure_model_may_read(workspace_root: &Path, profile_id: &str) -> Result<(), AppError> {
    let profile = super::operations::get_profile(workspace_root, profile_id)?;
    if profile.memory_mode == super::types::ProfileMemoryMode::Off {
        return Err(AppError::InvalidInput(
            "The memory of this profile is off".into(),
        ));
    }
    Ok(())
}

/// Indents the lines after the first under the bullet and escapes a heading
/// among them, so that a fact never adds a section of its own.
fn single_bullet_text(fact: &str) -> String {
    let mut lines = fact.lines();
    let mut text = lines.next().unwrap_or_default().to_owned();
    for line in lines {
        text.push_str("\n  ");
        let trimmed = line.trim_start();
        if trimmed.starts_with('#') {
            text.push('\\');
        }
        text.push_str(trimmed);
    }
    text
}

fn read_memory_file(
    workspace_root: &Path,
    profile_id: &str,
    file: &str,
) -> Result<(String, String), AppError> {
    validate_id(profile_id)?;
    let normalized = normalize_and_validate_memory_file(file)?;
    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let target_path = memory_file_path(&memory_dir, &normalized);

    if !target_path.is_file() {
        return Err(AppError::NotFound(format!(
            "Memory file not found: {normalized}"
        )));
    }
    Ok((normalized, fs::read_to_string(&target_path)?))
}

/// Reads a memory file (`core.md` or topic file) for the model of a chat and
/// records its version, so that the chat's later changes are checked
/// against it.
pub fn read_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    chat_id: Option<&str>,
    file: &str,
) -> Result<String, AppError> {
    ensure_model_may_read(workspace_root, profile_id)?;
    let (normalized, content) = read_memory_file(workspace_root, profile_id, file)?;
    versions.record(workspace_root, profile_id, chat_id, &normalized, &content);
    Ok(content)
}

/// Reads a memory file without recording a read: for the instructions of a
/// chat, a preview or the settings.
pub fn peek_profile_memory(
    workspace_root: &Path,
    profile_id: &str,
    file: &str,
) -> Result<String, AppError> {
    read_memory_file(workspace_root, profile_id, file).map(|(_, content)| content)
}

/// Stores a memory file the user edited in the settings. With
/// `expected_content` the file must still be as the editor opened it. The
/// reads of every chat are forgotten: the model reads the file anew.
pub fn save_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    file: &str,
    content: &str,
    expected_content: Option<&str>,
) -> Result<(), AppError> {
    store_profile_memory(
        workspace_root,
        versions,
        profile_id,
        file,
        content,
        expected_content,
        ProfileMemoryChangeKind::Edit,
    )
}

/// Stores the compacted text of a memory file, made from `expected_content`:
/// refused when the file changed since. The journal tells it from an edit.
pub fn store_compacted_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    file: &str,
    content: &str,
    expected_content: &str,
) -> Result<(), AppError> {
    if content.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "A compacted memory file cannot be empty".into(),
        ));
    }
    store_profile_memory(
        workspace_root,
        versions,
        profile_id,
        file,
        content,
        Some(expected_content),
        ProfileMemoryChangeKind::Compact,
    )?;
    carry_chat_changes(
        &profile_memory_dir(workspace_root, profile_id)?,
        &normalize_and_validate_memory_file(file)?,
        expected_content,
        content,
    );
    Ok(())
}

fn store_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    file: &str,
    content: &str,
    expected_content: Option<&str>,
    kind: ProfileMemoryChangeKind,
) -> Result<(), AppError> {
    validate_id(profile_id)?;
    let normalized = normalize_and_validate_memory_file(file)?;
    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let target_path = memory_file_path(&memory_dir, &normalized);
    let current = match fs::read_to_string(&target_path) {
        Ok(current) => Some(current),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    if let Some(expected) = expected_content {
        if current.as_deref() != Some(expected) {
            return Err(AppError::StaleRevision(format!(
                "{normalized} was changed after it was opened"
            )));
        }
    }
    ensure_within_limit(&normalized, current.as_deref(), content)?;
    if current.is_none() && normalized != MEMORY_CORE_FILE {
        if count_topic_files(&memory_dir)? >= MAX_MEMORY_TOPIC_FILES {
            return Err(AppError::ResourceLimit(format!(
                "Maximum number of topic files ({MAX_MEMORY_TOPIC_FILES}) reached"
            )));
        }
        create_private_dir(&memory_dir.join(MEMORY_TOPICS_DIR))?;
    }
    write_private(&target_path, content)?;
    versions.forget(workspace_root, profile_id, &normalized);
    journal_change(
        &memory_dir,
        kind,
        &normalized,
        None,
        current.as_deref(),
        Some(content),
    );
    Ok(())
}

/// Appends a single fact/thesis to a memory file.
/// If a topic file does not exist, it is created.
pub fn add_profile_memory_fact<'a>(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    chat_id: Option<&str>,
    file: &str,
    entry: impl Into<MemoryEntry<'a>>,
) -> Result<ProfileMemoryChange, AppError> {
    let entry = entry.into();
    validate_id(profile_id)?;
    let normalized = normalize_and_validate_memory_file(file)?;
    ensure_model_may_write(workspace_root, profile_id)?;
    let fact_trimmed = entry.fact.trim();
    if fact_trimmed.is_empty() {
        return Err(AppError::InvalidInput("Memory fact cannot be empty".into()));
    }
    if fact_trimmed.chars().count() > MAX_MEMORY_FACT_LEN {
        return Err(AppError::InvalidInput(format!(
            "Memory fact exceeds maximum allowed length of {MAX_MEMORY_FACT_LEN} characters"
        )));
    }
    let section = entry
        .section
        .map(|section| section.trim().trim_start_matches('#').trim())
        .filter(|section| !section.is_empty());
    if section.is_some_and(|section| {
        section.chars().count() > MAX_MEMORY_HEADING_LEN || section.contains('\n')
    }) {
        return Err(AppError::InvalidInput(format!(
            "Memory section must be a single line of at most {MAX_MEMORY_HEADING_LEN} characters"
        )));
    }
    let bullet = format_memory_bullet(&single_bullet_text(fact_trimmed));

    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let target_path = memory_file_path(&memory_dir, &normalized);

    let (before, after) = if target_path.exists() {
        let existing = fs::read_to_string(&target_path)?;
        versions.check(
            workspace_root,
            profile_id,
            chat_id,
            &normalized,
            &existing,
            false,
        )?;
        let next = append_memory_bullet(&existing, &bullet, section);
        (Some(existing), next)
    } else {
        if normalized != MEMORY_CORE_FILE {
            let topic_count = count_topic_files(&memory_dir)?;
            if topic_count >= MAX_MEMORY_TOPIC_FILES {
                return Err(AppError::ResourceLimit(format!(
                    "Maximum number of topic files ({MAX_MEMORY_TOPIC_FILES}) reached"
                )));
            }
        }
        let stem = &normalized[..normalized.len() - 3];
        let title = format_stem_to_title(stem);
        let mut header = format!("# {title}\n\n");
        let description = entry
            .description
            .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|text| !text.is_empty());
        if let Some(description) = description {
            if description.chars().count() > MAX_MEMORY_DESCRIPTION_LEN {
                return Err(AppError::InvalidInput(format!(
                    "Memory topic description exceeds {MAX_MEMORY_DESCRIPTION_LEN} characters"
                )));
            }
            // Keep the description from being parsed as a list item or heading.
            let description = description.trim_start_matches(['#', '-', '*', ' ']);
            header.push_str(description);
            header.push_str("\n\n");
        }
        (None, append_memory_bullet(&header, &bullet, section))
    };

    ensure_within_limit(&normalized, before.as_deref(), &after)?;
    save_snapshot_if_needed(&memory_dir, chat_id, &normalized, &target_path)?;

    if target_path.parent().is_some_and(|parent| !parent.is_dir()) {
        // a sync may not bring an empty `topics/`
        create_private_dir(&memory_dir.join(MEMORY_TOPICS_DIR))?;
    }
    write_private(&target_path, &after)?;
    versions.record(workspace_root, profile_id, chat_id, &normalized, &after);
    note_chat_change(&memory_dir, chat_id, &normalized, &after)?;
    journal_change(
        &memory_dir,
        ProfileMemoryChangeKind::Add,
        &normalized,
        chat_id,
        before.as_deref(),
        Some(&after),
    );

    Ok(ProfileMemoryChange {
        file: normalized,
        before,
        after,
    })
}

/// A fact appended by `add_profile_memory_fact`, with optional placement.
#[derive(Debug, Default, Clone, Copy)]
pub struct MemoryEntry<'a> {
    pub fact: &'a str,
    /// Heading to append under; created at the end of the file when missing.
    pub section: Option<&'a str>,
    /// One-line summary written under the title when a new topic is created.
    pub description: Option<&'a str>,
}

impl<'a> From<&'a str> for MemoryEntry<'a> {
    fn from(fact: &'a str) -> Self {
        Self {
            fact,
            ..Self::default()
        }
    }
}

impl<'a> From<&'a String> for MemoryEntry<'a> {
    fn from(fact: &'a String) -> Self {
        fact.as_str().into()
    }
}

fn format_memory_bullet(fact: &str) -> String {
    if fact.starts_with('-') || fact.starts_with('*') {
        fact.to_owned()
    } else {
        format!("- {fact}")
    }
}

/// Returns the level and text of a Markdown ATX heading.
fn markdown_heading(line: &str) -> Option<(usize, &str)> {
    let trimmed = line.trim_start();
    let level = trimmed.chars().take_while(|c| *c == '#').count();
    if level == 0 || level > 6 {
        return None;
    }
    let rest = &trimmed[level..];
    if !rest.is_empty() && !rest.starts_with(' ') {
        return None;
    }
    Some((level, rest.trim()))
}

/// Appends a bullet to the end of `section` (case-insensitive heading match),
/// to a new `## section` at the end of the file, or to the end of the file.
pub fn append_memory_bullet(text: &str, bullet: &str, section: Option<&str>) -> String {
    let Some(section) = section else {
        let mut next = text.to_owned();
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        next.push_str(bullet);
        next.push('\n');
        return next;
    };
    let wanted = section.to_lowercase();
    let lines: Vec<&str> = text.lines().collect();
    let found = lines.iter().enumerate().find_map(|(index, line)| {
        markdown_heading(line)
            .filter(|(_, heading)| heading.to_lowercase() == wanted)
            .map(|(level, _)| (index, level))
    });
    let Some((start, level)) = found else {
        let mut next = text.trim_end().to_owned();
        if !next.is_empty() {
            next.push_str("\n\n");
        }
        next.push_str(&format!("## {section}\n\n{bullet}\n"));
        return next;
    };
    let end = lines[start + 1..]
        .iter()
        .position(|line| markdown_heading(line).is_some_and(|(found, _)| found <= level))
        .map_or(lines.len(), |offset| start + 1 + offset);
    let mut insert_at = end;
    while insert_at > start + 1 && lines[insert_at - 1].trim().is_empty() {
        insert_at -= 1;
    }
    let mut out: Vec<&str> = lines[..insert_at].to_vec();
    if insert_at == start + 1 {
        out.push("");
    }
    out.push(bullet);
    if end < lines.len() {
        out.push("");
        out.extend_from_slice(&lines[end..]);
    }
    let mut next = out.join("\n");
    next.push('\n');
    next
}

fn apply_memory_replace(text: &str, old_text: &str, new_text: &str) -> Result<String, AppError> {
    if old_text.is_empty() {
        return Err(AppError::InvalidInput(
            "The old text to replace cannot be empty".into(),
        ));
    }
    let (old_text_clean, new_text_clean) =
        if !text.contains(old_text) && text.contains("\r\n") && !old_text.contains("\r\n") {
            (
                old_text.replace('\n', "\r\n"),
                new_text.replace('\n', "\r\n"),
            )
        } else {
            (old_text.to_string(), new_text.to_string())
        };

    let count = text.matches(&old_text_clean).count();
    match count {
        0 => Err(AppError::InvalidInput(
            "The old text was not found in the file. Read it again and copy the exact text.".into(),
        )),
        1 => {
            if new_text_clean.is_empty() {
                let with_newline = format!("{old_text_clean}\n");
                if text.matches(&with_newline).count() == 1 {
                    return Ok(text.replacen(&with_newline, "", 1));
                }
                let with_crlf = format!("{old_text_clean}\r\n");
                if text.matches(&with_crlf).count() == 1 {
                    return Ok(text.replacen(&with_crlf, "", 1));
                }
            }
            Ok(text.replacen(&old_text_clean, &new_text_clean, 1))
        }
        _ => Err(AppError::InvalidInput(format!(
            "The old text was found {count} times. Provide unique text to replace."
        ))),
    }
}

/// Replaces an outdated fact or thesis with a new one.
/// If `new_text` is empty, deletes the thesis.
#[cfg(test)]
pub fn replace_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    chat_id: Option<&str>,
    file: &str,
    old_text: &str,
    new_text: &str,
) -> Result<ProfileMemoryChange, AppError> {
    change_profile_memory_text(
        workspace_root,
        versions,
        profile_id,
        chat_id,
        file,
        old_text,
        new_text,
        false,
    )
}

/// Removes a fact the user asked to forget, see `change_profile_memory_text`.
#[cfg(test)]
pub fn forget_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    chat_id: Option<&str>,
    file: &str,
    old_text: &str,
) -> Result<ProfileMemoryChange, AppError> {
    change_profile_memory_text(
        workspace_root,
        versions,
        profile_id,
        chat_id,
        file,
        old_text,
        "",
        true,
    )
}

/// Replaces an outdated fact or thesis with a new one; an empty `new_text`
/// removes it. With `forget` the user asked to forget it, and it leaves no
/// trace: the journal records that something was forgotten, not what, and the
/// removed lines are erased from the journals and the undo snapshots of every
/// chat.
#[allow(clippy::too_many_arguments)]
pub fn change_profile_memory_text(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    chat_id: Option<&str>,
    file: &str,
    old_text: &str,
    new_text: &str,
    forget: bool,
) -> Result<ProfileMemoryChange, AppError> {
    if forget && !new_text.is_empty() {
        return Err(AppError::InvalidInput(
            "A fact to forget is removed: leave the new text empty".into(),
        ));
    }
    validate_id(profile_id)?;
    let normalized = normalize_and_validate_memory_file(file)?;
    ensure_model_may_write(workspace_root, profile_id)?;
    if new_text.chars().count() > MAX_MEMORY_FACT_LEN {
        return Err(AppError::InvalidInput(format!(
            "Replacement text exceeds maximum allowed length of {MAX_MEMORY_FACT_LEN} characters"
        )));
    }

    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let target_path = memory_file_path(&memory_dir, &normalized);

    if !target_path.is_file() {
        return Err(AppError::NotFound(format!(
            "Memory file not found: {normalized}"
        )));
    }

    let before = fs::read_to_string(&target_path)?;
    versions.check(
        workspace_root,
        profile_id,
        chat_id,
        &normalized,
        &before,
        false,
    )?;

    let after = apply_memory_replace(&before, old_text, new_text)?;
    ensure_within_limit(&normalized, Some(&before), &after)?;

    save_snapshot_if_needed(&memory_dir, chat_id, &normalized, &target_path)?;
    write_private(&target_path, &after)?;
    versions.record(workspace_root, profile_id, chat_id, &normalized, &after);
    note_chat_change(&memory_dir, chat_id, &normalized, &after)?;
    if forget {
        let removed = removed_lines(&before, &after);
        erase_snapshot_lines(&memory_dir, &removed);
        journal_erasing_change(
            &memory_dir,
            ProfileMemoryChangeKind::Forget,
            &normalized,
            Some(&before),
            Some(&after),
            memory_journal::JournalErasure::Lines(&removed),
        );
    } else {
        journal_change(
            &memory_dir,
            ProfileMemoryChangeKind::Replace,
            &normalized,
            chat_id,
            Some(&before),
            Some(&after),
        );
    }

    Ok(ProfileMemoryChange {
        file: normalized,
        before: Some(before),
        after,
    })
}

/// Completely rewrites a memory file for the model of a chat; an existing
/// file must have been read by that chat first.
pub fn rewrite_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    chat_id: Option<&str>,
    file: &str,
    content: &str,
) -> Result<ProfileMemoryChange, AppError> {
    validate_id(profile_id)?;
    let normalized = normalize_and_validate_memory_file(file)?;
    ensure_model_may_write(workspace_root, profile_id)?;

    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let target_path = memory_file_path(&memory_dir, &normalized);

    let before = if target_path.exists() {
        let existing = fs::read_to_string(&target_path)?;
        versions.check(
            workspace_root,
            profile_id,
            chat_id,
            &normalized,
            &existing,
            true,
        )?;
        ensure_within_limit(&normalized, Some(&existing), content)?;
        save_snapshot_if_needed(&memory_dir, chat_id, &normalized, &target_path)?;
        Some(existing)
    } else {
        ensure_within_limit(&normalized, None, content)?;
        if normalized != MEMORY_CORE_FILE {
            let topic_count = count_topic_files(&memory_dir)?;
            if topic_count >= MAX_MEMORY_TOPIC_FILES {
                return Err(AppError::ResourceLimit(format!(
                    "Maximum number of topic files ({MAX_MEMORY_TOPIC_FILES}) reached"
                )));
            }
        }
        save_snapshot_if_needed(&memory_dir, chat_id, &normalized, &target_path)?;
        create_private_dir(&memory_dir.join(MEMORY_TOPICS_DIR))?;
        None
    };

    write_private(&target_path, content)?;
    versions.record(workspace_root, profile_id, chat_id, &normalized, content);
    note_chat_change(&memory_dir, chat_id, &normalized, content)?;
    journal_change(
        &memory_dir,
        ProfileMemoryChangeKind::Rewrite,
        &normalized,
        chat_id,
        before.as_deref(),
        Some(content),
    );

    Ok(ProfileMemoryChange {
        file: normalized,
        before,
        after: content.to_string(),
    })
}

/// Restores a memory file to its state prior to any modifications made during a chat.
pub fn undo_profile_memory(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    chat_id: Option<&str>,
    file: &str,
) -> Result<ProfileMemoryChange, AppError> {
    validate_id(profile_id)?;
    let normalized = normalize_and_validate_memory_file(file)?;
    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let target_path = memory_file_path(&memory_dir, &normalized);

    let snapshot_dir = snapshot_dir(&memory_dir, chat_id);
    let snapshot_file = snapshot_dir.join(format!("{normalized}.snapshot"));
    let absent_file = snapshot_dir.join(format!("{normalized}.absent"));
    let last_file = snapshot_dir.join(format!("{normalized}.last"));

    // an undo restores the file as it was before the chat only while the
    // chat's own change is the last one: another chat's, or the user's,
    // would be lost
    if let Ok(last) = fs::read_to_string(&last_file) {
        let current = match fs::read_to_string(&target_path) {
            Ok(current) => Some(hash_content(&current)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        if current.as_deref() != Some(last.trim()) {
            return Err(AppError::StaleRevision(format!(
                "{normalized} was changed after this chat's change: undo it by editing the memory"
            )));
        }
    }
    let forget_last = || {
        if fs::remove_file(&last_file).is_ok() {
            crate::services::storage::watcher::deleted(&last_file);
        }
    };

    if absent_file.exists() {
        let before = if target_path.exists() {
            let current = fs::read_to_string(&target_path)?;
            if normalized == MEMORY_CORE_FILE {
                write_private(&target_path, DEFAULT_MEMORY_CORE)?;
            } else {
                crate::services::storage::user_data::ensure_write_allowed(&target_path)?;
                fs::remove_file(&target_path)?;
                crate::services::storage::watcher::deleted(&target_path);
            }
            Some(current)
        } else {
            None
        };
        if fs::remove_file(&absent_file).is_ok() {
            crate::services::storage::watcher::deleted(&absent_file);
        }
        forget_last();
        versions.forget(workspace_root, profile_id, &normalized);
        let after = if normalized == MEMORY_CORE_FILE {
            DEFAULT_MEMORY_CORE.to_string()
        } else {
            String::new()
        };
        journal_change(
            &memory_dir,
            ProfileMemoryChangeKind::Undo,
            &normalized,
            chat_id,
            before.as_deref(),
            (!after.is_empty()).then_some(after.as_str()),
        );
        return Ok(ProfileMemoryChange {
            file: normalized,
            before,
            after,
        });
    }

    if snapshot_file.exists() {
        let before = if target_path.exists() {
            Some(fs::read_to_string(&target_path)?)
        } else {
            None
        };
        let restored = fs::read_to_string(&snapshot_file)?;
        if target_path.parent().is_some_and(|parent| !parent.is_dir()) {
            create_private_dir(&memory_dir.join(MEMORY_TOPICS_DIR))?;
        }
        write_private(&target_path, &restored)?;
        versions.forget(workspace_root, profile_id, &normalized);
        if fs::remove_file(&snapshot_file).is_ok() {
            crate::services::storage::watcher::deleted(&snapshot_file);
        }
        forget_last();
        journal_change(
            &memory_dir,
            ProfileMemoryChangeKind::Undo,
            &normalized,
            chat_id,
            before.as_deref(),
            Some(&restored),
        );
        return Ok(ProfileMemoryChange {
            file: normalized,
            before,
            after: restored,
        });
    }

    Err(AppError::NotFound(format!(
        "No undo snapshot found for {normalized}"
    )))
}

/// Searches all memory files (`core.md` and `topics/*.md`) for matching text lines.
pub fn search_profile_memory(
    workspace_root: &Path,
    profile_id: &str,
    query: &str,
) -> Result<Vec<ProfileMemorySearchResult>, AppError> {
    validate_id(profile_id)?;
    ensure_model_may_read(workspace_root, profile_id)?;
    let query_trimmed = query.trim();
    if query_trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let query_lower = query_trimmed.to_lowercase();
    let mut results = Vec::new();

    let mut files_to_search = Vec::new();
    let core_file = memory_dir.join(MEMORY_CORE_FILE);
    if core_file.is_file() {
        files_to_search.push((MEMORY_CORE_FILE.to_string(), core_file));
    }

    let topics_dir = memory_dir.join(MEMORY_TOPICS_DIR);
    if topics_dir.is_dir() {
        let mut topic_entries = Vec::new();
        for entry in fs::read_dir(topics_dir)? {
            let path = entry?.path();
            if path.is_file() && path.extension().is_some_and(|ext| ext == "md") {
                if let Some(file_name) = path.file_name().and_then(|n| n.to_str()) {
                    topic_entries.push((file_name.to_string(), path));
                }
            }
        }
        topic_entries.sort_by(|a, b| a.0.cmp(&b.0));
        files_to_search.extend(topic_entries);
    }

    'search_loop: for (file_name, path) in files_to_search {
        if let Ok(content) = fs::read_to_string(&path) {
            for (line_idx, line) in content.lines().enumerate() {
                if line.to_lowercase().contains(&query_lower) {
                    results.push(ProfileMemorySearchResult {
                        file: file_name.clone(),
                        line_number: line_idx + 1,
                        text: line.to_string(),
                    });
                    if results.len() >= MAX_MEMORY_SEARCH_RESULTS {
                        break 'search_loop;
                    }
                }
            }
        }
    }

    Ok(results)
}

/// Lists overview summaries of `core.md` and all topic files.
pub fn list_profile_memory_topics(
    workspace_root: &Path,
    profile_id: &str,
) -> Result<Vec<ProfileMemoryTopic>, AppError> {
    validate_id(profile_id)?;
    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let mut topics = Vec::new();

    let core_path = memory_dir.join(MEMORY_CORE_FILE);
    if core_path.is_file() {
        let meta = fs::metadata(&core_path)?;
        let content = fs::read_to_string(&core_path).unwrap_or_default();
        let characters = content.chars().count() as u64;
        let (title, description) = parse_topic_metadata(&content, MEMORY_CORE_TITLE);
        let updated_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        topics.push(ProfileMemoryTopic {
            file: MEMORY_CORE_FILE.to_string(),
            title,
            description,
            bytes: meta.len(),
            characters,
            updated_at,
        });
    }

    let topics_dir = memory_dir.join(MEMORY_TOPICS_DIR);
    if topics_dir.is_dir() {
        let mut topic_files = Vec::new();
        for entry in fs::read_dir(topics_dir)? {
            let path = entry?.path();
            if path.is_file() && path.extension().is_some_and(|ext| ext == "md") {
                if let Some(file_name) = path.file_name().and_then(|n| n.to_str()) {
                    topic_files.push((file_name.to_string(), path));
                }
            }
        }
        topic_files.sort_by(|a, b| a.0.cmp(&b.0));

        for (file_name, path) in topic_files {
            let meta = fs::metadata(&path)?;
            let content = fs::read_to_string(&path).unwrap_or_default();
            let characters = content.chars().count() as u64;
            let stem = &file_name[..file_name.len() - 3];
            let fallback_title = format_stem_to_title(stem);
            let (title, description) = parse_topic_metadata(&content, &fallback_title);
            let updated_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            topics.push(ProfileMemoryTopic {
                file: file_name,
                title,
                description,
                bytes: meta.len(),
                characters,
                updated_at,
            });
        }
    }

    Ok(topics)
}

/// Deletes one memory file. `core.md` always exists: it is reset to its
/// default instead. The reads of the file are forgotten, so a chat that read
/// it reads it again before changing it. The user deletes a file to have it
/// forgotten: the text of all its journal entries is erased, and no chat can
/// undo its way back to it.
pub fn delete_profile_memory_file(
    workspace_root: &Path,
    versions: &MemoryReadVersions,
    profile_id: &str,
    file: &str,
) -> Result<(), AppError> {
    validate_id(profile_id)?;
    let normalized = normalize_and_validate_memory_file(file)?;
    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    let path = memory_file_path(&memory_dir, &normalized);
    let before = match fs::read_to_string(&path) {
        Ok(content) => Some(content),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let after = if normalized == MEMORY_CORE_FILE {
        create_private_dir(&memory_dir)?;
        write_private(&path, DEFAULT_MEMORY_CORE)?;
        Some(DEFAULT_MEMORY_CORE)
    } else {
        crate::services::storage::user_data::ensure_write_allowed(&path)?;
        match fs::remove_file(&path) {
            Ok(()) => crate::services::storage::watcher::deleted(&path),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        None
    };
    versions.forget(workspace_root, profile_id, &normalized);
    drop_file_snapshots(&memory_dir, &normalized);
    journal_erasing_change(
        &memory_dir,
        ProfileMemoryChangeKind::Delete,
        &normalized,
        before.as_deref(),
        after,
        memory_journal::JournalErasure::File(&normalized),
    );
    Ok(())
}

/// The files of the memory journal of a profile, the newest month first.
pub fn list_profile_memory_journal(
    workspace_root: &Path,
    profile_id: &str,
) -> Result<Vec<ProfileMemoryJournalFile>, AppError> {
    validate_id(profile_id)?;
    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    memory_journal::prune_memory_journal(&memory_dir);
    memory_journal::list_memory_journal_files(&memory_dir)
}

/// The latest changes of a profile's memory, at most `limit`, the newest first.
pub fn recent_profile_memory_changes(
    workspace_root: &Path,
    profile_id: &str,
    limit: usize,
) -> Result<Vec<ProfileMemoryJournalEntry>, AppError> {
    validate_id(profile_id)?;
    let memory_dir = profile_memory_dir(workspace_root, profile_id)?;
    memory_journal::prune_memory_journal(&memory_dir);
    memory_journal::recent_memory_changes(&memory_dir, limit.clamp(1, MAX_MEMORY_JOURNAL_ENTRIES))
}

/// The path of a journal file of a profile; the webview names only the file.
pub fn profile_memory_journal_path(
    workspace_root: &Path,
    profile_id: &str,
    file: &str,
) -> Result<PathBuf, AppError> {
    validate_id(profile_id)?;
    memory_journal::memory_journal_file_path(&profile_memory_dir(workspace_root, profile_id)?, file)
}

/// Deletes the memory journal of a profile, the files of every device.
pub fn clear_profile_memory_journal(
    workspace_root: &Path,
    profile_id: &str,
) -> Result<(), AppError> {
    validate_id(profile_id)?;
    memory_journal::clear_memory_journal(&profile_memory_dir(workspace_root, profile_id)?)
}
