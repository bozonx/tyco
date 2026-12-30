//! The chats of a history: one file per chat, `<id>.json`, the only record
//! of it. The list of the chats is an index derived from those files and
//! kept in the state folder, apart from the user data folder, which may be
//! synced: it is rebuilt when the chat files change, telling them by their
//! size and modification time together, as either alone may be kept by a
//! sync tool or rounded by a file system.
use crate::locks::MutexExt;
use std::sync::Mutex;

use crate::services::chat_images::ChatFileIds;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use super::json_files::{remove_file_if_exists, write_json};
use super::DAY_MS;
use crate::errors::AppError;
use crate::models::user_config::{self, ChatHistoryConfig, HistoryStorage};
use crate::models::{Chat, ChatSummary};
use crate::services::ai_workspace::{WorkspaceChatHistory, WorkspaceHistoryStorage};
use crate::services::clock::now_ms;

use crate::services::chat_images::ChatImageStore;

/// The folders and files of one chat history.
#[derive(Clone, Debug)]
pub struct ChatDirs {
    /// The chat files and their `images` and `attachments` folders.
    pub chats: PathBuf,
    /// The derived index of the state folder.
    pub index: PathBuf,
    /// When each unreferenced image was first seen, see
    /// `chat_images::remove_orphan_images`.
    pub orphans: PathBuf,
}

impl ChatDirs {
    pub fn images(&self) -> PathBuf {
        chat_image_directory(&self.chats)
    }

    pub fn attachments(&self) -> PathBuf {
        chat_file_directory(&self.chats)
    }
}

/// The folder of the indexes in the state folder.
const INDEX_DIR: &str = "index";
const CHAT_INDEX_FILE: &str = "chats-v3.json";
const ORPHAN_IMAGES_FILE: &str = "orphan-images.json";

/// The chats of "Ask AI": `chats` of the user data folder.
pub fn app_chat_dirs(app: &AppHandle) -> Result<ChatDirs, AppError> {
    let index_dir = super::paths::state_sub_dir(app, INDEX_DIR)?;
    Ok(ChatDirs {
        chats: super::user_data::user_dir_for(app, super::UserDirAccess::Read)?.join("chats"),
        index: index_dir.join(CHAT_INDEX_FILE),
        orphans: index_dir.join(ORPHAN_IMAGES_FILE),
    })
}

/// The chats of a profile of the workspace `workspace_id`, the id of its marker. The
/// indexes of each workspace have a folder of their own named by that id: a workspace
/// that moves keeps its indexes, and two workspaces never share one.
pub fn profile_chat_dirs(
    app: &AppHandle,
    workspace_id: &str,
    profile_id: &str,
    chats_dir: PathBuf,
) -> Result<ChatDirs, AppError> {
    let index_dir = super::paths::state_sub_dir(app, INDEX_DIR)?;
    Ok(ChatDirs {
        chats: chats_dir,
        index: workspace_index_dir(&index_dir, workspace_id)
            .join(profile_id)
            .join(CHAT_INDEX_FILE),
        orphans: index_dir.join(ORPHAN_IMAGES_FILE),
    })
}

pub(super) fn workspace_index_dir(index_dir: &Path, workspace_id: &str) -> PathBuf {
    // an id read from a marker the user may have edited is used as a folder
    // name only when it is a plain one
    let name = if crate::services::file_ids::is_file_id(workspace_id) {
        workspace_id.to_owned()
    } else {
        crate::services::sha256::sha256_hex(workspace_id.as_bytes())[..16].to_owned()
    };
    index_dir.join("ai-vault").join(name)
}

/// Forgets the indexes of the chats of the workspace `workspace_id`, e.g. once it is
/// removed from this device; they are rebuilt when it comes back.
pub fn remove_workspace_indexes(app: &AppHandle, workspace_id: &str) -> Result<(), AppError> {
    let index_dir = super::paths::state_sub_dir(app, INDEX_DIR)?;
    match fs::remove_dir_all(workspace_index_dir(&index_dir, workspace_id)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// Forgets the index of the chats of one profile of the workspace `workspace_id`,
/// once the profile is deleted.
pub fn remove_profile_index(
    app: &AppHandle,
    workspace_id: &str,
    profile_id: &str,
) -> Result<(), AppError> {
    crate::services::ai_workspace::validate_id(profile_id)?;
    let index_dir = super::paths::state_sub_dir(app, INDEX_DIR)?;
    match fs::remove_dir_all(workspace_index_dir(&index_dir, workspace_id).join(profile_id)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// A chat file as the index last saw it.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexedFile {
    name: String,
    size: u64,
    /// Nanoseconds since the Unix epoch; 0 when the system cannot tell.
    modified_ns: u128,
}

/// A chat as the index keeps it: its summary, which the list shows, and what
/// only the backend reads.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexedChat {
    #[serde(flatten)]
    summary: ChatSummary,
    /// See `recent_prompts_of`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    recent_prompts: Vec<String>,
}

impl From<&Chat> for IndexedChat {
    fn from(chat: &Chat) -> Self {
        Self {
            summary: ChatSummary::from(chat),
            recent_prompts: crate::models::recent_prompts_of(chat),
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatIndex {
    version: u32,
    files: Vec<IndexedFile>,
    /// The chat of each file of `files`, in the same order.
    chats: Vec<IndexedChat>,
}

const CHAT_INDEX_VERSION: u32 = 1;

/// The chat files of a folder as they are now.
fn chat_files(chats_dir: &Path) -> Result<Vec<(IndexedFile, PathBuf)>, AppError> {
    let mut files = Vec::new();
    for (name, path) in super::user_files::list_own_files(chats_dir, |name| {
        chat_file_id(Path::new(name)).is_some()
    })? {
        let metadata = match fs::metadata(&path) {
            Ok(metadata) => metadata,
            // removed meanwhile, e.g. by a sync
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        let modified_ns = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_nanos());
        files.push((
            IndexedFile {
                name,
                size: metadata.len(),
                modified_ns,
            },
            path,
        ));
    }
    Ok(files)
}

fn read_index(path: &Path) -> Option<ChatIndex> {
    let raw = fs::read(path).ok()?;
    let index: ChatIndex = serde_json::from_slice(&raw).ok()?;
    (index.version == CHAT_INDEX_VERSION && index.files.len() == index.chats.len()).then_some(index)
}

pub fn list_chats(dirs: &ChatDirs) -> Result<Vec<ChatSummary>, AppError> {
    Ok(load_chat_index(dirs)?
        .into_iter()
        .map(|chat| chat.summary)
        .collect())
}

pub fn list_recent_quick_request_prompts(
    dirs: &ChatDirs,
    policy: ChatHistoryPolicy,
    limit: usize,
) -> Result<Vec<String>, AppError> {
    // with quick requests no longer saved, the stored ones are not offered
    if !policy.saves_quick_requests || limit == 0 {
        return Ok(Vec::new());
    }
    let chats = load_chat_index(dirs)?;
    let mut prompts = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for chat in chats
        .into_iter()
        .filter(|chat| chat.summary.is_quick_request == Some(true))
    {
        for prompt in chat.recent_prompts {
            if seen.insert(prompt.clone()) {
                prompts.push(prompt);
                if prompts.len() >= limit {
                    return Ok(prompts);
                }
            }
        }
    }

    Ok(prompts)
}

/// The summaries of the chats, the most recent first. A file the index saw
/// as it is now keeps its summary; any other is read again. A file that
/// cannot be parsed, or holds another chat, is set aside rather than listed
/// as a chat that never opens.
fn load_chat_index(dirs: &ChatDirs) -> Result<Vec<IndexedChat>, AppError> {
    let files = chat_files(&dirs.chats)?;
    let stored = read_index(&dirs.index).unwrap_or_default();
    if stored.files.len() == files.len()
        && stored
            .files
            .iter()
            .zip(&files)
            .all(|(indexed, (file, _))| indexed == file)
    {
        return Ok(sorted(stored.chats));
    }
    let known: HashMap<&IndexedFile, &IndexedChat> =
        stored.files.iter().zip(&stored.chats).collect();
    let mut index = ChatIndex {
        version: CHAT_INDEX_VERSION,
        ..ChatIndex::default()
    };
    for (file, path) in files {
        if let Some(summary) = known.get(&file) {
            index.chats.push((*summary).clone());
            index.files.push(file);
            continue;
        }
        // I/O failures do not establish corruption: leave the file untouched
        // and abort rebuilding instead of publishing an incomplete index.
        let raw = match fs::read(&path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        match parse_stored_chat(&path, &raw) {
            Ok(chat) => {
                index.chats.push(IndexedChat::from(&chat));
                index.files.push(file);
            }
            Err(error) => {
                log::warn!("Chat file {} is unreadable: {error}", path.display());
                if super::user_data::ensure_write_allowed(&path).is_ok() {
                    crate::services::atomic_file::quarantine(&path)?;
                }
            }
        }
    }
    // the index is derived: a failure costs a rebuild next time
    if let Err(error) = write_index(&dirs.index, &index) {
        log::warn!("Could not save the chat index: {error}");
    }
    Ok(sorted(index.chats))
}

fn write_index(path: &Path, index: &ChatIndex) -> Result<(), AppError> {
    if let Some(dir) = path.parent() {
        crate::services::atomic_file::create_private_dir(dir)?;
    }
    write_json(path, index)
}

/// Newest first by the last message; a tie keeps a fixed order.
fn sorted(mut chats: Vec<IndexedChat>) -> Vec<IndexedChat> {
    chats.sort_by(|a, b| {
        b.summary
            .last_message_at_ms
            .cmp(&a.summary.last_message_at_ms)
            .then_with(|| a.summary.id.cmp(&b.summary.id))
    });
    chats
}

/// The chat id of a chat file: `<id>.json` with a valid id.
fn chat_file_id(path: &Path) -> Option<&str> {
    let name = path.file_name()?.to_str()?;
    let id = name.strip_suffix(".json")?;
    validate_chat_id(id).ok().map(|_| id)
}

/// A project's id and approval scopes are local to the source workspace.
/// Detach them on the staged copy without rewriting any other chat fields.
pub(crate) fn detach_copied_project_chats(chats_dir: &Path) -> Result<(), AppError> {
    for (_, path) in chat_files(chats_dir)? {
        let raw = fs::read(&path)?;
        let Ok(Value::Object(mut chat)) = serde_json::from_slice(&raw) else {
            // Preserve damaged entries just as the history index does.
            continue;
        };
        let detached = chat.remove("projectId").is_some();
        let mut removed_approvals = false;
        if let Some(allowed) = chat
            .get_mut("toolPermissions")
            .and_then(|permissions| permissions.get_mut("allowed"))
            .and_then(Value::as_array_mut)
        {
            let before = allowed.len();
            allowed.retain(|value| !value.as_str().is_some_and(is_project_file_approval));
            removed_approvals = allowed.len() != before;
        }
        if detached || removed_approvals {
            write_json(&path, &chat)?;
        }
    }
    Ok(())
}

pub(super) fn is_project_file_approval(key: &str) -> bool {
    key.split_once(':')
        .is_some_and(|(_, scope)| scope.split('>').any(|path| path.starts_with("projects/")))
}

fn validate_stored_chat_id(path: &Path, chat: &Chat) -> Result<(), AppError> {
    validate_chat_id(&chat.id)?;
    if chat_file_id(path) != Some(chat.id.as_str()) {
        return Err(AppError::InvalidInput(
            "Chat id does not match its filename".into(),
        ));
    }
    Ok(())
}

pub fn chat_image_directory(chats_dir: &Path) -> PathBuf {
    chats_dir.join(crate::services::chat_images::IMAGES_DIR)
}

/// The folder of the attachment originals of the chats of `chats_dir`.
pub fn chat_file_directory(chats_dir: &Path) -> PathBuf {
    chats_dir.join(crate::services::chat_images::ATTACHMENTS_DIR)
}

fn chat_path(chats_dir: &Path, id: &str) -> Result<PathBuf, AppError> {
    Ok(chats_dir.join(format!("{}.json", validate_chat_id(id)?)))
}

pub fn save_chat(
    dirs: &ChatDirs,
    policy: ChatHistoryPolicy,
    images: &Mutex<ChatImageStore>,
    mut chat: Chat,
) -> Result<Vec<String>, AppError> {
    // the session mode keeps new chats in memory, see `session_history`
    if policy.is_session || !policy.saves(&chat) {
        return Ok(Vec::new());
    }
    // a title made from another one, e.g. of a branch, may outgrow the limit
    // a rename keeps; a stored title is always one a rename could give
    chat.title = clamp_chat_title(&chat.title);

    crate::services::atomic_file::create_private_dir(&dirs.chats)?;
    let path = chat_path(&dirs.chats, &chat.id)?;
    let mut history = list_chats(dirs)?;

    {
        let mut images = images.locked();
        images.persist(&dirs.images(), &chat)?;
        images.persist_files(&dirs.attachments(), &chat)?;
    }

    // the chat being saved stays, whatever date its last message has
    let mut removed = policy.drop_expired(&mut history, now_ms());
    removed.retain(|id| *id != chat.id);
    let mut dropped = stored_file_ids(&dirs.chats, &removed);
    // what the stored version refers to and the new one does not goes too
    dropped.extend(
        stored_file_ids(&dirs.chats, std::slice::from_ref(&chat.id))
            .without(&ChatFileIds::of(&chat)),
    );
    write_json(&path, &chat)?;
    remove_chat_files(&dirs.chats, &removed)?;
    remove_dropped(dirs, &dropped);
    Ok(removed)
}

/// Removes the files of the chats `ids`.
fn remove_chat_files(chats_dir: &Path, ids: &[String]) -> Result<(), AppError> {
    for id in ids {
        remove_file_if_exists(&chat_path(chats_dir, id)?)?;
    }
    if !ids.is_empty() {
        crate::services::atomic_file::sync_parent(&chats_dir.join("."))?;
    }
    Ok(())
}

/// Collects the images no chat refers to any more. Collection is the last
/// step of a change: a failure only delays it.
fn clean_images(dirs: &ChatDirs) {
    if let Err(error) =
        crate::services::chat_images::remove_orphan_images(&dirs.chats, &dirs.orphans, now_ms())
    {
        log::warn!("Could not collect unused chat images: {error}");
    }
}

/// What the stored chats `ids` refer to; a chat that cannot be read adds
/// nothing, its files wait for the orphan collection.
fn stored_file_ids(chats_dir: &Path, ids: &[String]) -> ChatFileIds {
    let mut stored = ChatFileIds::default();
    for id in ids {
        if let Ok(Some(chat)) = read_chat(chats_dir, id.clone()) {
            stored.add(&chat);
        }
    }
    stored
}

/// Removes the files the removed or changed chats no longer need, then
/// collects older orphans. Both are the last step of a change: a failure
/// only delays them.
fn remove_dropped(dirs: &ChatDirs, dropped: &ChatFileIds) {
    if let Err(error) = crate::services::chat_images::remove_dropped_files(&dirs.chats, dropped) {
        log::warn!("Could not remove the files of removed chats: {error}");
    }
    clean_images(dirs);
}

pub fn read_chat(chats_dir: &Path, id: String) -> Result<Option<Chat>, AppError> {
    let path = chat_path(chats_dir, &id)?;
    let Some(raw) = read_chat_bytes(&path)? else {
        return Ok(None);
    };
    parse_stored_chat(&path, &raw).map(Some)
}

/// The bytes of a chat file; `None` when there is none.
fn read_chat_bytes(path: &Path) -> Result<Option<Vec<u8>>, AppError> {
    match fs::read(path) {
        Ok(raw) => Ok(Some(raw)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn parse_stored_chat(path: &Path, raw: &[u8]) -> Result<Chat, AppError> {
    let chat: Chat = serde_json::from_slice(raw)?;
    validate_stored_chat_id(path, &chat)?;
    Ok(chat)
}

/// Reads a chat to open it. A file that cannot be parsed, or holds another
/// chat, is set aside the way a rebuild of the index sets it aside, and so
/// leaves the list: it would otherwise stay listed without ever opening.
pub(super) fn open_chat(dirs: &ChatDirs, id: String) -> Result<Option<Chat>, AppError> {
    let path = chat_path(&dirs.chats, &id)?;
    let Some(raw) = read_chat_bytes(&path)? else {
        return Ok(None);
    };
    match parse_stored_chat(&path, &raw) {
        Ok(chat) => Ok(Some(chat)),
        Err(error) => {
            if super::user_data::ensure_write_allowed(&path).is_err() {
                return Err(error);
            }
            let copy = crate::services::atomic_file::quarantine(&path)?;
            log::warn!(
                "Chat file {} is unreadable ({error}); moved it to {}",
                path.display(),
                copy.display()
            );
            clean_images(dirs);
            Ok(None)
        }
    }
}

/// Gives a stored chat another title. Neither its messages nor its place in
/// the list change: a rename is not activity in the chat.
pub fn rename_chat(dirs: &ChatDirs, id: String, title: String) -> Result<(), AppError> {
    let title = validate_chat_title(&title)?;
    // an unreadable chat is set aside and leaves the list, as on opening
    let Some(mut chat) = open_chat(dirs, id.clone())? else {
        return Err(AppError::NotFound(String::from("Chat not found")));
    };
    chat.title = title;
    write_json(&chat_path(&dirs.chats, &id)?, &chat)
}

/// The longest title a chat can be given, in characters; the sidebar uses the
/// same limit.
const MAX_CHAT_TITLE_CHARS: usize = 120;

/// A title as a rename stores it: trimmed, neither empty nor too long.
pub(super) fn validate_chat_title(title: &str) -> Result<String, AppError> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::InvalidInput("Chat title is empty".into()));
    }
    if title.chars().count() > MAX_CHAT_TITLE_CHARS {
        return Err(AppError::InvalidInput("Chat title is too long".into()));
    }
    Ok(title.to_string())
}

/// The title cut to `MAX_CHAT_TITLE_CHARS` characters, ending with an ellipsis
/// when cut.
pub(super) fn clamp_chat_title(title: &str) -> String {
    if title.chars().count() <= MAX_CHAT_TITLE_CHARS {
        return title.to_string();
    }
    let head: String = title.chars().take(MAX_CHAT_TITLE_CHARS - 1).collect();
    format!("{}…", head.trim_end())
}

/// The lowercase searchable text of chat files, reused while a file keeps its
/// modification time and size, so a search does not parse every chat again.
/// It holds at most `MAX_CACHED_SEARCH_BYTES` of text; the chats searched
/// longest ago are dropped first.
pub struct ChatSearchCache {
    state: Mutex<SearchCacheState>,
    max_bytes: usize,
}

impl Default for ChatSearchCache {
    fn default() -> Self {
        Self::with_max_bytes(MAX_CACHED_SEARCH_BYTES)
    }
}

#[derive(Default)]
struct SearchCacheState {
    entries: HashMap<PathBuf, CachedChatText>,
    total_bytes: usize,
    /// Counts the lookups, so the least recently used entry can be found.
    clock: u64,
}

struct CachedChatText {
    modified: SystemTime,
    size_bytes: u64,
    text: String,
    last_used: u64,
}

/// How much chat text the search keeps in memory, across every history.
const MAX_CACHED_SEARCH_BYTES: usize = 32 * 1024 * 1024;

impl SearchCacheState {
    fn remove(&mut self, path: &Path) {
        if let Some(entry) = self.entries.remove(path) {
            self.total_bytes -= entry.text.len();
        }
    }

    fn insert(&mut self, path: PathBuf, text: CachedText, max_bytes: usize) {
        let CachedText {
            modified,
            size_bytes,
            text,
        } = text;
        self.remove(&path);
        if text.len() > max_bytes {
            return;
        }
        while self.total_bytes + text.len() > max_bytes {
            let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(path, _)| path.clone())
            else {
                break;
            };
            self.remove(&oldest);
        }
        self.clock += 1;
        self.total_bytes += text.len();
        self.entries.insert(
            path,
            CachedChatText {
                modified,
                size_bytes,
                text,
                last_used: self.clock,
            },
        );
    }
}

/// A chat text as read, before it is cached.
struct CachedText {
    modified: SystemTime,
    size_bytes: u64,
    text: String,
}

impl ChatSearchCache {
    pub(super) fn invalidate(&self, path: &Path) {
        self.state.locked().remove(path);
    }

    fn with_max_bytes(max_bytes: usize) -> Self {
        Self {
            state: Mutex::default(),
            max_bytes,
        }
    }

    /// Whether the text of a chat file contains `query`; `None` when there is
    /// no file.
    fn matches(&self, chats_dir: &Path, id: &str, query: &str) -> Result<Option<bool>, AppError> {
        let path = chats_dir.join(format!("{}.json", validate_chat_id(id)?));
        let metadata = match fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let modified = metadata.modified()?;
        let size_bytes = metadata.len();
        {
            let mut state = self.state.locked();
            state.clock += 1;
            let now = state.clock;
            if let Some(cached) = state.entries.get_mut(&path) {
                if cached.modified == modified && cached.size_bytes == size_bytes {
                    cached.last_used = now;
                    return Ok(Some(cached.text.contains(query)));
                }
            }
        }
        let Some(chat) = read_chat(chats_dir, id.to_string())? else {
            return Ok(None);
        };
        let text = chat_search_text(&chat);
        let found = text.contains(query);
        self.state.locked().insert(
            path,
            CachedText {
                modified,
                size_bytes,
                text,
            },
            self.max_bytes,
        );
        Ok(Some(found))
    }

    /// Drops the chats of `chats_dir` the list no longer has.
    fn retain_listed(&self, chats_dir: &Path, history: &[ChatSummary]) {
        let mut state = self.state.locked();
        let gone: Vec<PathBuf> = state
            .entries
            .keys()
            .filter(|path| {
                path.parent() == Some(chats_dir)
                    && !history.iter().any(|item| {
                        path.file_stem().and_then(|stem| stem.to_str()) == Some(&item.id)
                    })
            })
            .cloned()
            .collect();
        for path in gone {
            state.remove(&path);
        }
    }

    #[cfg(test)]
    fn cached_bytes(&self) -> usize {
        self.state.locked().total_bytes
    }
}

/// Ids of the chats whose title or messages contain `query`, in index order.
/// The index holds no messages, so each chat file is read.
pub(super) fn search_chats(
    chats_dir: &Path,
    history: Vec<ChatSummary>,
    query: String,
    cache: &ChatSearchCache,
) -> Result<Vec<String>, AppError> {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return Ok(history.into_iter().map(|item| item.id).collect());
    }
    cache.retain_listed(chats_dir, &history);
    let mut found = Vec::new();
    for item in history {
        let matches = match cache.matches(chats_dir, &item.id, &query) {
            Ok(Some(found)) => found,
            // a chat the index lists without a file can still match by title
            Ok(None) => item.title.to_lowercase().contains(&query),
            Err(error) => {
                log::warn!("Searching chat {} by its title only: {error}", item.id);
                item.title.to_lowercase().contains(&query)
            }
        };
        if matches {
            found.push(item.id);
        }
    }

    Ok(found)
}

/// Everything a search looks in, lowercase: the title, the messages, the text
/// and names of their attachments and the names of their images. Pieces are
/// split by a line break so a query does not match across two of them.
pub(super) fn chat_search_text(chat: &Chat) -> String {
    let mut pieces = vec![chat.title.as_str()];
    for message in &chat.messages {
        pieces.push(&message.content);
        for attachment in &message.attachments {
            pieces.push(&attachment.text);
            pieces.extend(attachment.name.as_deref());
        }
        pieces.extend(
            message
                .images
                .iter()
                .filter_map(|image| image.name.as_deref()),
        );
    }
    pieces.join("\n").to_lowercase()
}

pub fn delete_chat(dirs: &ChatDirs, id: String) -> Result<(), AppError> {
    let ids = [id];
    let dropped = stored_file_ids(&dirs.chats, &ids);
    remove_chat_files(&dirs.chats, &ids)?;
    remove_dropped(dirs, &dropped);
    Ok(())
}

/// What the settings say about the chat history.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatHistoryPolicy {
    /// New and changed chats are kept in the memory of the process only; the
    /// stored ones stay on disk as they are.
    pub is_session: bool,
    /// Stored chats without a message for this many days are dropped; 0 keeps
    /// them forever, as does the session mode.
    pub retention_days: u64,
    /// Quick requests are kept along with the chats.
    pub saves_quick_requests: bool,
}

impl ChatHistoryPolicy {
    /// The policy of the chats of "Ask AI".
    pub fn from_config(user_config: &Value) -> Self {
        user_config::chat_history(user_config).into()
    }

    /// The policy of the profile chats of a workspace, which its own settings
    /// alone decide: the chat settings of the app govern "Ask AI" only.
    pub fn for_workspace(workspace: &WorkspaceChatHistory) -> Self {
        ChatHistoryConfig {
            storage: match workspace.storage {
                Some(WorkspaceHistoryStorage::Session) => HistoryStorage::Session,
                Some(WorkspaceHistoryStorage::Disk) | None => HistoryStorage::Disk,
            },
            retention_days: workspace.retention_days.unwrap_or(0),
            is_quick_request_saving_enabled: workspace.is_quick_request_saving_enabled,
        }
        .into()
    }

    /// The chat is to be kept: a quick request only when they are.
    pub fn saves(&self, chat: &Chat) -> bool {
        if chat.is_quick_request == Some(true) {
            self.saves_quick_requests
        } else {
            true
        }
    }

    /// Drops the chats whose last message is older than the retention period.
    /// Returns the ids of the dropped chats.
    fn drop_expired(&self, history: &mut Vec<ChatSummary>, now_ms: u64) -> Vec<String> {
        if self.retention_days == 0 {
            return Vec::new();
        }
        let cutoff = now_ms.saturating_sub(self.retention_days.saturating_mul(DAY_MS));
        let mut removed = Vec::new();
        history.retain(|item| {
            let keep = item.last_message_at_ms >= cutoff;
            if !keep {
                removed.push(item.id.clone());
            }
            keep
        });
        removed
    }
}

impl From<ChatHistoryConfig> for ChatHistoryPolicy {
    fn from(config: ChatHistoryConfig) -> Self {
        let is_session = config.storage == HistoryStorage::Session;
        Self {
            is_session,
            retention_days: if is_session { 0 } else { config.retention_days },
            saves_quick_requests: config.is_quick_request_saving_enabled.unwrap_or(true),
        }
    }
}

/// Brings the stored chats in line with the settings: expired ones are
/// dropped, also while no new chats are saved. Returns the dropped ids.
/// The unused images are collected each time, e.g. at startup: an image
/// waits out its grace period, so a collection only when a chat drops one
/// would hardly ever remove it.
pub(super) fn enforce_chat_history_policy(
    dirs: &ChatDirs,
    policy: ChatHistoryPolicy,
) -> Result<Vec<String>, AppError> {
    super::user_data::ensure_write_allowed(&dirs.chats)?;
    let mut history = list_chats(dirs)?;
    let removed = policy.drop_expired(&mut history, now_ms());
    let dropped = stored_file_ids(&dirs.chats, &removed);
    remove_chat_files(&dirs.chats, &removed)?;
    remove_dropped(dirs, &dropped);
    Ok(removed)
}

/// Removes the chat files, their images and attachments, and the index.
pub fn clear_chats(dirs: &ChatDirs) -> Result<(), AppError> {
    super::user_data::ensure_write_allowed(&dirs.chats)?;
    for files_dir in [dirs.images(), dirs.attachments()] {
        // a folder kept elsewhere through a link stays linked: its files go
        if crate::services::platform::filesystem::is_dir_link(&files_dir) {
            for entry in fs::read_dir(&files_dir)? {
                let path = entry?.path();
                if fs::symlink_metadata(&path)?.is_file() {
                    fs::remove_file(path)?;
                }
            }
        } else if files_dir.exists() {
            fs::remove_dir_all(files_dir)?;
        }
    }
    for (_, path) in super::user_files::list_own_files(&dirs.chats, |name| {
        chat_file_id(Path::new(name)).is_some()
    })? {
        remove_file_if_exists(&path)?;
    }
    remove_file_if_exists(&dirs.index)
}

fn validate_chat_id(id: &str) -> Result<String, AppError> {
    let is_safe = crate::services::file_ids::is_file_id(id);

    if !is_safe {
        return Err(AppError::InvalidInput(String::from("Invalid chat id")));
    }

    Ok(id.to_string())
}

#[cfg(test)]
mod tests;
