use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::entity_files::{check_entry_links, copy_tree, remove_entry, summarize, TreeSummary};
use super::types::{AiProfile, AiProject, ProfileSoul};
use crate::errors::AppError;
use crate::services::atomic_file::{create_private_dir, write_private};
use crate::services::file_ids::{is_file_id, MAX_FILE_ID_LEN};
use crate::services::storage::device::DeviceStore;

pub(super) const PROFILE_FILE: &str = "profile.json";
/// What an internal project keeps its settings in, next to its files.
pub const PROJECT_FILE: &str = "project.json";
const SOUL_FILE: &str = "SOUL.md";
/// The chats of a profile, laid out as the app's own `chats` folder.
pub(super) const PROFILE_CHATS_DIR: &str = "chats";
/// The folder of the profile files, named `workspace/` for the model and on
/// disk; it is not the AI workspace that holds the profile.
pub const PROFILE_FILES_DIR: &str = "workspace";
pub(super) use crate::desktop_contract::MAX_PROFILE_TEMPERATURE as MAX_TEMPERATURE;

/// The revision of a file: the SHA-256 of its bytes, empty when there is none.
pub fn file_revision(path: &Path) -> Result<String, AppError> {
    match fs::read(path) {
        Ok(bytes) => Ok(crate::services::storage::watcher::content_hash(&bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(error.into()),
    }
}

/// Writes `content` over `path` when the file is still at `expected`, the
/// revision the caller read; no revision writes without a check. Returns the
/// new revision.
fn write_checked(path: &Path, content: &str, expected: Option<&str>) -> Result<String, AppError> {
    if let Some(expected) = expected {
        if file_revision(path)? != expected {
            return Err(AppError::StaleRevision(format!(
                "{} was changed on another device or outside TyCo",
                path.display()
            )));
        }
    }
    write_private(path, content)?;
    Ok(crate::services::storage::watcher::content_hash(
        content.as_bytes(),
    ))
}

pub fn validate_id(id: &str) -> Result<(), AppError> {
    if id.is_empty() {
        return Err(AppError::InvalidInput("ID cannot be empty".into()));
    }
    if id.len() > MAX_FILE_ID_LEN {
        return Err(AppError::InvalidInput(format!(
            "ID cannot exceed {MAX_FILE_ID_LEN} characters"
        )));
    }
    if !is_file_id(id) {
        return Err(AppError::InvalidInput(
            "ID may only contain alphanumeric characters, hyphens, and underscores".into(),
        ));
    }
    Ok(())
}

/// The root may be a folder of the user's own: only the workspace's own
/// subfolders are closed to other users.
pub fn ensure_workspace_dirs(workspace_root: &Path) -> Result<(), AppError> {
    if crate::services::storage::user_data::ensure_write_allowed(workspace_root).is_err() {
        crate::services::storage::user_data::ensure_read_allowed(workspace_root)?;
        return Ok(());
    }
    fs::create_dir_all(workspace_root)?;
    create_private_dir(&workspace_root.join("profiles"))?;
    create_private_dir(&workspace_root.join("projects"))?;
    Ok(())
}

pub(super) fn create_entity_dir(path: &Path) -> Result<(), AppError> {
    crate::services::storage::user_data::ensure_write_allowed(path)?;
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            AppError::AlreadyExists(format!("Entity already exists: {}", path.display()))
        } else {
            error.into()
        }
    })
}

pub(super) fn not_found(what: &str, id: &str) -> AppError {
    AppError::NotFound(format!("{what} not found: {id}"))
}

/// Reads every `<dir>/<id>/<file>` of the folder; an unreadable one is
/// skipped and logged, leaving the file for the user to fix.
fn read_entries<T: serde::de::DeserializeOwned + serde::Serialize>(
    dir: &Path,
    file: &str,
) -> Result<Vec<(T, String)>, AppError> {
    let mut entries = Vec::new();
    let listing = match fs::read_dir(dir) {
        Ok(listing) => listing,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(entries),
        Err(error) => return Err(error.into()),
    };
    let listing = listing.collect::<Result<Vec<_>, _>>()?;
    for entry in listing {
        let Ok(id) = entry.file_name().into_string() else {
            continue;
        };
        if !entry.file_type()?.is_dir() || !is_file_id(&id) {
            continue;
        }
        let path = entry.path().join(file);
        if !path.is_file() {
            continue;
        }
        match fs::read_to_string(&path)
            .map_err(AppError::from)
            .and_then(|raw| {
                let revision = crate::services::storage::watcher::content_hash(raw.as_bytes());
                let value: T = serde_json::from_str(&raw)?;
                if serde_json::to_value(&value)?["id"].as_str() != Some(&id) {
                    return Err(AppError::InvalidInput(format!(
                        "Entity id does not match its folder: {}",
                        path.display()
                    )));
                }
                Ok((value, revision))
            }) {
            Ok(entry) => entries.push(entry),
            Err(error) => log::warn!("Skipping unreadable {}: {error}", path.display()),
        }
    }
    Ok(entries)
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

pub(super) fn profile_dir(workspace_root: &Path, id: &str) -> Result<PathBuf, AppError> {
    validate_id(id)?;
    Ok(workspace_root.join("profiles").join(id))
}

/// The folder of a profile that exists; nothing is created for an unknown id.
pub(super) fn existing_profile_dir(workspace_root: &Path, id: &str) -> Result<PathBuf, AppError> {
    let dir = profile_dir(workspace_root, id)?;
    match fs::metadata(dir.join(PROFILE_FILE)) {
        Ok(metadata) if metadata.is_file() => Ok(dir),
        Ok(_) => Err(AppError::InvalidData("Profile path is not a file".into())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(not_found("Profile", id)),
        Err(error) => Err(error.into()),
    }
}

fn validate_profile(profile: &AiProfile) -> Result<(), AppError> {
    validate_id(&profile.id)?;
    if profile.name.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Profile name cannot be empty".into(),
        ));
    }
    if profile
        .temperature
        .is_some_and(|value| !(0.0..=MAX_TEMPERATURE).contains(&value))
    {
        return Err(AppError::InvalidInput(
            "Temperature must be between 0 and 2".into(),
        ));
    }
    if profile.max_output_tokens == Some(0) {
        return Err(AppError::InvalidInput(
            "Maximum output tokens must be positive".into(),
        ));
    }
    for project_id in profile.project_permissions.keys() {
        validate_id(project_id)?;
    }
    if profile
        .project_permissions
        .values()
        .any(super::ProjectPermission::is_disconnected)
    {
        return Err(AppError::invalid_input(
            "Disconnect a project by removing its permission entry",
        ));
    }
    if let Some(http) = &profile.http {
        crate::services::ai_tools::http_policy::validate_settings(http, false)?;
    }
    if let Some(chat_approvals) = &profile.chat_approvals {
        crate::services::ai_tools::http_policy::validate_profile_chat_approvals(chat_approvals)?;
    }
    Ok(())
}

fn profile_file_content(profile: &AiProfile) -> Result<String, AppError> {
    let stored = AiProfile {
        revision: None,
        ..profile.clone()
    };
    Ok(serde_json::to_string_pretty(&stored)?)
}

pub fn list_profiles(workspace_root: &Path) -> Result<Vec<AiProfile>, AppError> {
    ensure_workspace_dirs(workspace_root)?;
    let mut profiles: Vec<AiProfile> =
        read_entries(&workspace_root.join("profiles"), PROFILE_FILE)?
            .into_iter()
            .map(|(mut profile, revision): (AiProfile, _)| {
                profile
                    .project_permissions
                    .retain(|_, access| !access.is_disconnected());
                profile.revision = Some(revision);
                profile
            })
            .collect();
    profiles.sort_by_key(|a| a.created_at);
    Ok(profiles)
}

/// The profile as it is on disk now: the user may edit the file by hand.
pub fn get_profile(workspace_root: &Path, id: &str) -> Result<AiProfile, AppError> {
    let dir = existing_profile_dir(workspace_root, id)?;
    let raw = fs::read_to_string(dir.join(PROFILE_FILE))?;
    let mut profile: AiProfile = serde_json::from_str(&raw)?;
    if profile.id != id {
        return Err(AppError::InvalidInput(
            "Profile id does not match its folder".into(),
        ));
    }
    profile
        .project_permissions
        .retain(|_, access| !access.is_disconnected());
    Ok(AiProfile {
        revision: Some(crate::services::storage::watcher::content_hash(
            raw.as_bytes(),
        )),
        ..profile
    })
}

/// The hidden folder a new profile is laid out in; never a valid id.
pub(super) const STAGING_PREFIX: &str = ".creating-";

/// Removes the folders profiles were laid out in that a crash left behind.
pub(super) fn remove_stale_staging(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let is_staging = entry
            .file_name()
            .to_str()
            .is_some_and(|name| name.starts_with(STAGING_PREFIX));
        let is_old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age.as_secs() > 60 * 60);
        if is_staging && is_old {
            if let Err(error) = crate::services::storage::watcher::remove_tree(&entry.path()) {
                log::warn!("Could not remove {}: {error}", entry.path().display());
            }
        }
    }
}

/// Creates the profile folder with its root instruction. An existing folder
/// of that id is never written into: the caller picks another id.
pub fn create_profile(
    workspace_root: &Path,
    profile: AiProfile,
    soul: &str,
) -> Result<String, AppError> {
    validate_profile(&profile)?;
    ensure_workspace_dirs(workspace_root)?;

    let dir = profile_dir(workspace_root, &profile.id)?;
    // any folder of that id, e.g. one a sync is still bringing, is taken
    if dir.symlink_metadata().is_ok() {
        return Err(AppError::AlreadyExists(format!(
            "Profile already exists: {}",
            profile.id
        )));
    }
    // the profile is laid out in a hidden folder and moved into place
    // whole, so a failure never leaves a folder that takes the id but has
    // no profile in it
    remove_stale_staging(&workspace_root.join("profiles"));
    let staging = workspace_root.join("profiles").join(format!(
        "{STAGING_PREFIX}{}-{}",
        profile.id,
        crate::services::random_id::new_uuid()
    ));
    create_entity_dir(&staging)?;
    let content = profile_file_content(&profile)?;
    let laid_out = (|| -> Result<(), AppError> {
        create_private_dir(&staging.join(PROFILE_CHATS_DIR))?;
        let files = staging.join(PROFILE_FILES_DIR);
        for sub in ["generated", "downloads"] {
            create_private_dir(&files.join(sub))?;
        }
        let memory = staging.join(super::memory::PROFILE_MEMORY_DIR);
        super::memory::ensure_memory_dir_initialized(&memory)?;
        write_private(&staging.join(SOUL_FILE), soul)?;
        write_private(&staging.join(PROFILE_FILE), &content)?;
        if dir.symlink_metadata().is_ok() {
            return Err(AppError::AlreadyExists(format!(
                "Profile already exists: {}",
                profile.id
            )));
        }
        fs::rename(&staging, &dir).map_err(|error| {
            if dir.symlink_metadata().is_ok() {
                AppError::AlreadyExists(format!("Profile already exists: {}", profile.id))
            } else {
                error.into()
            }
        })
    })();
    if let Err(error) = laid_out {
        if let Err(cleanup) = crate::services::storage::watcher::remove_tree(&staging) {
            log::warn!("Could not remove {}: {cleanup}", staging.display());
        }
        return Err(error);
    }
    Ok(crate::services::storage::watcher::content_hash(
        content.as_bytes(),
    ))
}

/// Updates a profile that exists; a deleted one is not brought back. With
/// `expected_revision` the file must be as the caller read it, see
/// [`write_checked`]. Returns the new revision.
pub fn save_profile(
    workspace_root: &Path,
    profile: AiProfile,
    expected_revision: Option<&str>,
) -> Result<String, AppError> {
    validate_profile(&profile)?;
    let dir = existing_profile_dir(workspace_root, &profile.id)?;
    write_checked(
        &dir.join(PROFILE_FILE),
        &profile_file_content(&profile)?,
        expected_revision,
    )
}

pub fn delete_profile(
    workspace_root: &Path,
    versions: &super::memory::MemoryReadVersions,
    id: &str,
) -> Result<(), AppError> {
    let dir = profile_dir(workspace_root, id)?;
    if dir.exists() {
        versions.clear_profile(workspace_root, id);
        crate::services::storage::watcher::remove_tree(&dir)?;
    }
    Ok(())
}

/// The root instruction with its revision; an empty one for no file.
pub fn read_profile_soul_revision(
    workspace_root: &Path,
    id: &str,
) -> Result<ProfileSoul, AppError> {
    let path = existing_profile_dir(workspace_root, id)?.join(SOUL_FILE);
    match fs::read_to_string(path) {
        Ok(content) => {
            let revision = crate::services::storage::watcher::content_hash(content.as_bytes());
            Ok(ProfileSoul { content, revision })
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(ProfileSoul {
            content: String::new(),
            revision: String::new(),
        }),
        Err(error) => Err(error.into()),
    }
}

/// Writes the root instruction, checking `expected_revision` as
/// [`save_profile`] does; an empty revision expects no file.
pub fn write_profile_soul(
    workspace_root: &Path,
    id: &str,
    content: &str,
    expected_revision: Option<&str>,
) -> Result<String, AppError> {
    let dir = existing_profile_dir(workspace_root, id)?;
    write_checked(&dir.join(SOUL_FILE), content, expected_revision)
}

/// Where the profile keeps its chats; only an existing profile has one.
pub fn profile_chats_dir(workspace_root: &Path, id: &str) -> Result<PathBuf, AppError> {
    let dir = existing_profile_chats_path(workspace_root, id)?;
    create_private_dir(&dir)?;
    Ok(dir)
}

/// The chat folder of an existing profile, which may not exist yet: reading
/// chats creates nothing.
pub fn existing_profile_chats_path(workspace_root: &Path, id: &str) -> Result<PathBuf, AppError> {
    Ok(existing_profile_dir(workspace_root, id)?.join(PROFILE_CHATS_DIR))
}

/// The chat folders of every profile in the workspace, for the history settings
/// all profiles share. Nothing is created: a workspace or a profile without one
/// has no chats to keep.
pub fn all_profile_chats_dirs(workspace_root: &Path) -> Result<Vec<PathBuf>, AppError> {
    let entries = match fs::read_dir(workspace_root.join("profiles")) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut dirs = Vec::new();
    for entry in entries {
        let dir = entry?.path();
        let is_profile = dir
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(is_file_id)
            && dir.join(PROFILE_FILE).is_file();
        let chats = dir.join(PROFILE_CHATS_DIR);
        if is_profile && chats.is_dir() {
            dirs.push(chats);
        }
    }
    dirs.sort();
    Ok(dirs)
}

/// The folder of the profile files, the one its file tools always reach.
pub fn profile_files_dir(workspace_root: &Path, id: &str) -> Result<PathBuf, AppError> {
    let dir = existing_profile_dir(workspace_root, id)?.join(PROFILE_FILES_DIR);
    create_private_dir(&dir)?;
    Ok(dir)
}

/// The folder to show the user: the workspace, or one profile in it.
pub fn workspace_dir_to_open(
    workspace_root: &Path,
    profile_id: Option<&str>,
) -> Result<PathBuf, AppError> {
    ensure_workspace_dirs(workspace_root)?;
    match profile_id {
        Some(id) => existing_profile_dir(workspace_root, id),
        None => Ok(workspace_root.to_path_buf()),
    }
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

pub(super) fn project_dir(workspace_root: &Path, id: &str) -> Result<PathBuf, AppError> {
    validate_id(id)?;
    Ok(workspace_root.join("projects").join(id))
}

/// The folders of the external projects of one workspace on this device: the
/// description of a project is synced with the workspace, its folder is set on
/// each device. Kept in `device.json`, see `DeviceFile::ai_project_paths`.
pub struct ProjectPaths<'a> {
    pub device: &'a DeviceStore,
    pub workspace_id: &'a str,
    /// Folders an external project may neither lie in nor hold: the data
    /// folder and every workspace of this device. The workspace of these paths is
    /// always protected, listed or not.
    pub protected_roots: Vec<PathBuf>,
}

impl ProjectPaths<'_> {
    pub(super) fn get(&self, project_id: &str) -> Option<String> {
        self.device
            .snapshot()
            .ai_project_paths
            .get(self.workspace_id)
            .and_then(|paths| paths.get(project_id))
            .cloned()
    }

    pub(super) fn set(&self, project_id: &str, path: Option<&str>) -> Result<(), AppError> {
        self.device.update(|file| {
            let paths = file
                .ai_project_paths
                .entry(self.workspace_id.to_owned())
                .or_default();
            match path {
                Some(path) => {
                    paths.insert(project_id.to_owned(), path.to_owned());
                }
                None => {
                    paths.remove(project_id);
                }
            }
            if paths.is_empty() {
                file.ai_project_paths.remove(self.workspace_id);
            }
        })
    }
}

fn validate_project(project: &AiProject) -> Result<(), AppError> {
    validate_id(&project.id)?;
    if project.name.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Project name cannot be empty".into(),
        ));
    }
    Ok(())
}

/// Refuses a folder for an external project that lies inside a protected
/// root or holds one: the file tools of its profiles would reach the
/// profiles, memories and chats kept there.
pub fn check_project_folder(
    target: &Path,
    workspace_root: &Path,
    protected_roots: &[PathBuf],
) -> Result<(), AppError> {
    let target_parts = crate::services::storage::sync_roots::comparable_parts(target);
    let overlapping = std::iter::once(workspace_root)
        .chain(protected_roots.iter().map(PathBuf::as_path))
        .find(|root| {
            let root_parts = crate::services::storage::sync_roots::comparable_parts(root);
            crate::services::storage::sync_roots::is_nested_parts(&target_parts, &root_parts)
        });
    match overlapping {
        Some(root) => Err(AppError::InvalidInput(format!(
            "The folder of an external project cannot be inside {} or hold it: \
             TyCo keeps profiles and their memory there",
            root.display()
        ))),
        None => Ok(()),
    }
}

/// The folder an external project is given on this device, checked to be an
/// existing absolute folder out of the protected roots; `None` when none is
/// given.
fn checked_target<'p>(
    project: &'p AiProject,
    workspace_root: &Path,
    paths: &ProjectPaths,
) -> Result<Option<&'p str>, AppError> {
    let Some(target) = project
        .target_path
        .as_deref()
        .map(str::trim)
        .filter(|target| !target.is_empty())
    else {
        return Ok(None);
    };
    let target_path = Path::new(target);
    if !target_path.is_absolute() || !target_path.is_dir() {
        return Err(AppError::InvalidInput(
            "External target path must be an existing absolute directory".into(),
        ));
    }
    check_project_folder(target_path, workspace_root, &paths.protected_roots)?;
    Ok(Some(target))
}

/// The file holds the description only: the folder of an external project
/// belongs to the device.
fn project_file_content(project: &AiProject) -> Result<String, AppError> {
    let shared = AiProject {
        target_path: None,
        revision: None,
        is_inside_synced_folder: None,
        is_folder_unavailable: None,
        last_used_at: None,
        ..project.clone()
    };
    Ok(serde_json::to_string_pretty(&shared)?)
}

/// Where the files of a project are: its own folder in the workspace, or the
/// folder an external project has on this device. An external project
/// without one here is not connected: the model gets that as the result of
/// its tool, not as a failure of the chat.
pub fn project_files_dir(workspace_root: &Path, project: &AiProject) -> Result<PathBuf, AppError> {
    if !project.is_external {
        return project_dir(workspace_root, &project.id);
    }
    match project.target_path.as_deref().map(str::trim) {
        Some(target) if !target.is_empty() && Path::new(target).is_dir() => {
            // a folder set by hand in `device.json` is checked too
            check_project_folder(Path::new(target), workspace_root, &[]).map_err(|error| {
                AppError::ProjectUnavailable(format!(
                    "The project {} is not available: {error}",
                    project.id
                ))
            })?;
            Ok(PathBuf::from(target))
        }
        Some(target) if !target.is_empty() => Err(AppError::ProjectUnavailable(format!(
            "The project {} is not connected on this device: its folder {target} is not there",
            project.id
        ))),
        _ => Err(AppError::ProjectUnavailable(format!(
            "The project {} is not connected on this device: its folder is not set here",
            project.id
        ))),
    }
}

/// [`project_files_dir`], with the folder of an external project kept out of
/// every protected root of `paths` as well.
pub fn project_files_dir_checked(
    workspace_root: &Path,
    paths: &ProjectPaths,
    project: &AiProject,
) -> Result<PathBuf, AppError> {
    let dir = project_files_dir(workspace_root, project)?;
    if project.is_external {
        check_project_folder(&dir, workspace_root, &paths.protected_roots).map_err(|error| {
            AppError::ProjectUnavailable(format!(
                "The project {} is not available: {error}",
                project.id
            ))
        })?;
    }
    Ok(dir)
}

/// The projects of the workspace, each external one with its folder on this
/// device, if it has one. The folders of projects not found are kept: a
/// `project.json` a sync has not brought yet, or cannot be read now, is not a
/// deleted project. Only `delete_project` here forgets a folder.
pub fn list_projects(
    workspace_root: &Path,
    paths: &ProjectPaths,
) -> Result<Vec<AiProject>, AppError> {
    ensure_workspace_dirs(workspace_root)?;
    let mut projects: Vec<AiProject> =
        read_entries(&workspace_root.join("projects"), PROJECT_FILE)?
            .into_iter()
            .map(|(project, revision)| AiProject {
                revision: Some(revision),
                ..project
            })
            .collect();
    projects.sort_by_key(|a| a.created_at);
    for project in &mut projects {
        project.target_path = project
            .is_external
            .then(|| paths.get(&project.id))
            .flatten();
    }
    Ok(projects)
}

/// Creates the project; an external one needs its folder on this device.
pub fn create_project(
    workspace_root: &Path,
    paths: &ProjectPaths,
    project: AiProject,
) -> Result<String, AppError> {
    validate_project(&project)?;
    let target = checked_target(&project, workspace_root, paths)?;
    if project.is_external && target.is_none() {
        return Err(AppError::InvalidInput(
            "External project requires a target path".into(),
        ));
    }
    ensure_workspace_dirs(workspace_root)?;
    let dir = project_dir(workspace_root, &project.id)?;
    if dir.symlink_metadata().is_ok() {
        return Err(AppError::AlreadyExists(format!(
            "Project already exists: {}",
            project.id
        )));
    }
    let content = project_file_content(&project)?;
    create_entity_dir(&dir)?;
    if let Err(error) = write_private(&dir.join(PROJECT_FILE), &content) {
        if let Err(cleanup) = fs::remove_dir(&dir) {
            log::warn!("Could not remove {}: {cleanup}", dir.display());
        }
        return Err(error);
    }
    if project.is_external {
        paths.set(&project.id, target)?;
    }
    Ok(crate::services::storage::watcher::content_hash(
        content.as_bytes(),
    ))
}

/// Creates a project and sets the originating profile's access under the workspace lock.
pub fn create_project_for_profile(
    root: &Path,
    paths: &ProjectPaths,
    project: AiProject,
    profile_ref: Option<&str>,
) -> Result<String, AppError> {
    let (workspace_ref, _) = super::split_ref(&project.id);
    let profile = profile_ref
        .map(|reference| {
            let (profile_workspace, profile_id) = super::split_ref(reference);
            if profile_workspace != workspace_ref {
                return Err(AppError::invalid_input(
                    "Profile and project must share a workspace",
                ));
            }
            get_profile(root, profile_id)
        })
        .transpose()?;
    let project = super::project_from_ref(project);
    let project_id = project.id.clone();
    let is_external = project.is_external;
    let revision = create_project(root, paths, project)?;
    if let Some(mut profile) = profile {
        use super::{ProjectAccessMode, ProjectPermission};
        profile.project_permissions.insert(
            project_id.clone(),
            ProjectPermission {
                read: ProjectAccessMode::Allow,
                write: ProjectAccessMode::Allow,
                delete: ProjectAccessMode::Ask,
            },
        );
        let expected = profile.revision.take();
        if let Err(error) = save_profile(root, profile, expected.as_deref()) {
            let cleanup = (|| -> Result<(), AppError> {
                let dir = project_dir(root, &project_id)?;
                fs::remove_file(dir.join(PROJECT_FILE))?;
                fs::remove_dir(dir)?;
                if is_external {
                    paths.set(&project_id, None)?;
                }
                Ok(())
            })();
            if let Err(cleanup) = cleanup {
                log::warn!("Could not roll back project creation: {cleanup}");
            }
            return Err(error);
        }
    }
    Ok(revision)
}

/// Creates an internal project for a profile chat under the workspace lock.
pub fn create_internal_project_from_chat(
    root: &Path,
    paths: &ProjectPaths,
    config: &serde_json::Value,
    profile_ref: &str,
    name: &str,
    request_id: &str,
) -> Result<AiProject, AppError> {
    use crate::services::ai_tools::permissions::{
        is_core_tool_enabled, is_tool_available, CORE_SOURCE_KIND, CREATE_PROJECT_TOOL,
        PROJECTS_SOURCE_ID,
    };

    let (workspace_id, profile_id) = super::split_ref(profile_ref);
    let profile = get_profile(root, profile_id)?;
    if !is_tool_available(
        config,
        CORE_SOURCE_KIND,
        PROJECTS_SOURCE_ID,
        CREATE_PROJECT_TOOL,
    ) || !is_core_tool_enabled(&profile, PROJECTS_SOURCE_ID, CREATE_PROJECT_TOOL)
    {
        return Err(AppError::invalid_input(
            "create_project is not enabled here",
        ));
    }

    let name = name.trim();
    if request_id.is_empty() {
        return Err(AppError::invalid_input(
            "Project creation request ID cannot be empty",
        ));
    }
    let digest =
        crate::services::sha256::sha256_hex(format!("{profile_id}:{request_id}").as_bytes());
    let id = format!("project-{}", &digest[..32]);
    let dir = project_dir(root, &id)?;
    if let Ok(metadata) = dir.symlink_metadata() {
        if !metadata.is_dir() || !profile.project_permissions.contains_key(&id) {
            return Err(AppError::AlreadyExists(
                "Project creation request already used".into(),
            ));
        }
        let raw = fs::read_to_string(dir.join(PROJECT_FILE))?;
        let mut project: AiProject = serde_json::from_str(&raw)?;
        if project.id != id || project.is_external || project.name != name {
            return Err(AppError::AlreadyExists(
                "Project creation request already used".into(),
            ));
        }
        project.id = super::join_ref(workspace_id, &id);
        project.revision = Some(crate::services::storage::watcher::content_hash(
            raw.as_bytes(),
        ));
        return Ok(project);
    }

    let now = crate::services::clock::now_ms();
    let mut project = AiProject {
        id: super::join_ref(workspace_id, &id),
        name: name.to_owned(),
        description: None,
        is_external: false,
        target_path: None,
        created_at: now,
        updated_at: now,
        revision: None,
        is_inside_synced_folder: None,
        is_folder_unavailable: None,
        last_used_at: None,
    };
    project.revision = Some(create_project_for_profile(
        root,
        paths,
        project.clone(),
        Some(profile_ref),
    )?);
    Ok(project)
}

/// Updates the project. The folder given for an external project becomes
/// its folder on this device; none given leaves the one it has here. The
/// description is checked against `expected_revision` as [`save_profile`]
/// does. Returns the new revision.
pub fn save_project(
    workspace_root: &Path,
    paths: &ProjectPaths,
    project: AiProject,
    expected_revision: Option<&str>,
) -> Result<String, AppError> {
    validate_project(&project)?;
    let target = checked_target(&project, workspace_root, paths)?;
    let dir = project_dir(workspace_root, &project.id)?;
    if !dir.join(PROJECT_FILE).is_file() {
        return Err(not_found("Project", &project.id));
    }
    if read_project(&dir)?.is_external != project.is_external {
        return Err(AppError::InvalidInput(
            "The type of a project is changed by converting it".into(),
        ));
    }
    let revision = write_checked(
        &dir.join(PROJECT_FILE),
        &project_file_content(&project)?,
        expected_revision,
    )?;
    match (project.is_external, target) {
        (true, Some(target)) => paths.set(&project.id, Some(target))?,
        (true, None) => {}
        (false, _) => paths.set(&project.id, None)?,
    }
    Ok(revision)
}

pub(super) fn read_project(dir: &Path) -> Result<AiProject, AppError> {
    Ok(serde_json::from_str(&fs::read_to_string(
        dir.join(PROJECT_FILE),
    )?)?)
}

/// The folder of the project `id` on this device: its workspace folder, or the
/// folder of an external project, checked as for the file tools.
pub fn project_folder_on_device(
    workspace_root: &Path,
    paths: &ProjectPaths,
    id: &str,
) -> Result<PathBuf, AppError> {
    let dir = project_dir(workspace_root, id)?;
    if !dir.join(PROJECT_FILE).is_file() {
        return Err(not_found("Project", id));
    }
    let stored = read_project(&dir)?;
    project_files_dir_checked(
        workspace_root,
        paths,
        &AiProject {
            target_path: paths.get(id),
            ..stored
        },
    )
}

/// What converting a project would transfer, for the settings to show
/// before anything changes.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTransferPreview {
    /// The files that would be transferred: those of the workspace folder of an
    /// internal project, or of the folder of an external one on this device.
    pub files: TreeSummary,
    /// Names of the project that the destination holds already.
    pub taken_names: Vec<String>,
    /// The files go to another disk: they are copied byte by byte.
    pub is_other_disk: bool,
    /// Other projects of this device, in any workspace, with overlapping folders.
    pub shared_folder_count: u32,
}

/// Takes a folder away once its files are copied: the trash, in the app.
pub type DiscardFolder<'a> = dyn Fn(&Path) -> Result<(), AppError> + 'a;

/// The result of a conversion.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProjectConversion {
    /// The revision of the new description.
    pub revision: String,
    /// The project was converted and its files are in the new place, but
    /// some could not be removed from the old one.
    pub is_source_left: bool,
}

/// What converting the project `id` would transfer; `target_path` is the
/// folder an internal project would get.
pub fn inspect_project_transfer(
    workspace_root: &Path,
    paths: &ProjectPaths,
    id: &str,
    target_path: Option<&str>,
) -> Result<ProjectTransferPreview, AppError> {
    let dir = project_dir(workspace_root, id)?;
    if !dir.join(PROJECT_FILE).is_file() {
        return Err(not_found("Project", id));
    }
    let stored = read_project(&dir)?;
    let is_external = stored.is_external;
    let (source, destination) = if is_external {
        let source = project_files_dir_checked(
            workspace_root,
            paths,
            &AiProject {
                target_path: paths.get(id),
                ..stored
            },
        )?;
        (source, Some(dir))
    } else {
        let target = target_path
            .map(str::trim)
            .filter(|target| !target.is_empty())
            .map(PathBuf::from)
            .filter(|target| target.is_dir());
        if let Some(target) = &target {
            check_project_folder(target, workspace_root, &paths.protected_roots)?;
        }
        (dir, target)
    };
    let entries = project_entries(&source, !is_external)?;
    let mut taken_names = Vec::new();
    if let Some(destination) = &destination {
        for entry in &entries {
            if let Some(name) = entry.file_name() {
                if destination.join(name).symlink_metadata().is_ok() {
                    taken_names.push(name.to_string_lossy().into_owned());
                }
            }
        }
    }
    Ok(ProjectTransferPreview {
        files: summarize(&source, &entries)?,
        taken_names,
        is_other_disk: destination.as_deref().is_some_and(|destination| {
            crate::services::platform::filesystem::is_other_disk(&source, destination)
        }),
        shared_folder_count: if is_external {
            shared_folder_count(paths, id, &source)
        } else {
            0
        },
    })
}

/// The other project folders of this device that overlap `folder`.
fn shared_folder_count(paths: &ProjectPaths, id: &str, folder: &Path) -> u32 {
    use crate::services::storage::sync_roots::{comparable_parts, is_nested_parts};
    let folder = comparable_parts(folder);
    let snapshot = paths.device.snapshot();
    let count = snapshot
        .ai_project_paths
        .iter()
        .flat_map(|(workspace_id, projects)| {
            projects
                .iter()
                .map(move |(project_id, path)| (workspace_id, project_id, path))
        })
        .filter(|(workspace_id, project_id, path)| {
            !(workspace_id.as_str() == paths.workspace_id && project_id.as_str() == id)
                && is_nested_parts(&comparable_parts(Path::new(path)), &folder)
        })
        .count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

/// Turns an internal project into an external one with its folder at
/// `target_path`, or an external one into an internal one.
///
/// An internal project always moves its files to the folder. An external
/// one copies the files of its folder on this device into the workspace with
/// `transfer_files`; its folder is then left as it is, or handed to
/// `discard_source` (the trash, in the app), which a folder another project
/// of this device uses refuses. Links leading out of the files, or a name
/// taken in the destination, refuse the conversion before anything is
/// copied; the files are copied before the description is written and a
/// failed copy removes what it copied, so a failure leaves the project as it
/// was. Files of the old place that cannot be removed afterwards are left:
/// the result says so.
pub fn convert_project(
    workspace_root: &Path,
    paths: &ProjectPaths,
    id: &str,
    target_path: Option<&str>,
    transfer_files: bool,
    discard_source: Option<&DiscardFolder<'_>>,
    expected_revision: Option<&str>,
) -> Result<ProjectConversion, AppError> {
    let dir = project_dir(workspace_root, id)?;
    if !dir.join(PROJECT_FILE).is_file() {
        return Err(not_found("Project", id));
    }
    let description_path = dir.join(PROJECT_FILE);
    let original_revision = file_revision(&description_path)?;
    if expected_revision.is_some_and(|expected| expected != original_revision) {
        return Err(AppError::StaleRevision(format!(
            "The project {id} was changed on another device or outside TyCo"
        )));
    }
    let stored = read_project(&dir)?;
    let converted = AiProject {
        is_external: !stored.is_external,
        target_path: if stored.is_external {
            None
        } else {
            target_path.map(str::to_owned)
        },
        ..stored.clone()
    };
    let description = project_file_content(&converted)?;
    let commit = || write_checked(&description_path, &description, Some(&original_revision));

    if converted.is_external {
        let target = checked_target(&converted, workspace_root, paths)?.ok_or_else(|| {
            AppError::InvalidInput("External project requires a target path".into())
        })?;
        let previous_path = paths.get(id);
        let copied = copy_project_files(&dir, Path::new(target), true)?;
        // The path is inactive while the description still says internal.
        if let Err(error) = paths.set(id, Some(target)) {
            remove_copied_files(&copied);
            return Err(error);
        }
        let revision = match commit() {
            Ok(revision) => revision,
            Err(error) => {
                if let Err(rollback) = paths.set(id, previous_path.as_deref()) {
                    log::warn!("Could not restore the device path for project {id}: {rollback}");
                }
                remove_copied_files(&copied);
                return Err(error);
            }
        };
        let is_source_left = !remove_project_files(&dir);
        Ok(ProjectConversion {
            revision,
            is_source_left,
        })
    } else {
        let (source, copied) = if transfer_files {
            let source = project_files_dir_checked(
                workspace_root,
                paths,
                &AiProject {
                    target_path: paths.get(id),
                    ..stored
                },
            )?;
            if discard_source.is_some() && shared_folder_count(paths, id, &source) > 0 {
                return Err(AppError::InvalidInput(
                    "The folder overlaps another project's folder and cannot be moved to the trash"
                        .into(),
                ));
            }
            let copied = copy_project_files(&source, &dir, false)?;
            (Some(source), copied)
        } else {
            (None, Vec::new())
        };
        let revision = match commit() {
            Ok(revision) => revision,
            Err(error) => {
                remove_copied_files(&copied);
                return Err(error);
            }
        };
        // The conversion is committed. An internal project ignores a local path.
        if let Err(error) = paths.set(id, None) {
            log::warn!("Could not clear the inactive device path for project {id}: {error}");
        }
        let mut is_source_left = false;
        if let (Some(source), Some(discard)) = (source, discard_source) {
            if let Err(error) = discard(&source) {
                log::warn!("Could not discard {}: {error}", source.display());
                is_source_left = true;
            }
        }
        Ok(ProjectConversion {
            revision,
            is_source_left,
        })
    }
}

/// The entries of a project folder, excluding TyCo metadata for internal projects.
fn project_entries(dir: &Path, is_internal: bool) -> Result<Vec<PathBuf>, AppError> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !is_internal || entry.file_name() != PROJECT_FILE {
            entries.push(entry.path());
        }
    }
    Ok(entries)
}

/// Copies the files of the project folder `from` into `to`. Refuses before
/// copying anything when a name is taken in `to` or a link leads out of
/// `from`; on a failure removes what it copied.
fn copy_project_files(from: &Path, to: &Path, is_internal: bool) -> Result<Vec<PathBuf>, AppError> {
    let entries = project_entries(from, is_internal)?;
    for entry in &entries {
        let destination = to.join(entry.file_name().unwrap_or_default());
        if destination.symlink_metadata().is_ok() {
            return Err(AppError::AlreadyExists(format!(
                "{} already exists",
                destination.display()
            )));
        }
    }
    check_entry_links(from, &entries)?;
    let mut copied = Vec::new();
    for entry in &entries {
        let destination = to.join(entry.file_name().unwrap_or_default());
        copied.push(destination.clone());
        if let Err(error) = copy_tree(from, entry, &destination) {
            remove_copied_files(&copied);
            return Err(error);
        }
    }
    Ok(copied)
}

fn remove_copied_files(copied: &[PathBuf]) {
    for path in copied {
        if let Err(error) = remove_entry(path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Could not remove {}: {error}", path.display());
            }
        }
    }
}

/// Removes the files of an internal project folder, keeping its description.
/// Goes on past a file it cannot remove; returns whether all are gone.
fn remove_project_files(dir: &Path) -> bool {
    let entries = match project_entries(dir, true) {
        Ok(entries) => entries,
        Err(error) => {
            log::warn!("Could not list {}: {error}", dir.display());
            return false;
        }
    };
    let mut is_clean = true;
    for path in entries {
        let removed = (|| -> Result<(), AppError> {
            if path.symlink_metadata()?.is_dir() {
                crate::services::storage::watcher::remove_tree(&path)
            } else {
                crate::services::storage::user_data::ensure_write_allowed(&path)?;
                remove_entry(&path)?;
                crate::services::storage::watcher::deleted(&path);
                Ok(())
            }
        })();
        if let Err(error) = removed {
            log::warn!("Could not remove {}: {error}", path.display());
            is_clean = false;
        }
    }
    is_clean
}

/// Removes the project and every profile's permissions for it. The files of
/// an external project stay where they are: only its link is removed.
pub fn delete_project(
    workspace_root: &Path,
    paths: &ProjectPaths,
    id: &str,
) -> Result<(), AppError> {
    let dir = project_dir(workspace_root, id)?;
    // the permissions go first: a failure there leaves the project, not
    // profiles pointing to a project that is gone
    for mut profile in list_profiles(workspace_root)? {
        if profile.project_permissions.remove(id).is_some() {
            let expected = profile.revision.clone();
            save_profile(workspace_root, profile, expected.as_deref())?;
        }
    }
    if dir.exists() {
        crate::services::storage::watcher::remove_tree(&dir)?;
    }
    paths.set(id, None)?;
    Ok(())
}
