//! Project activity belongs to the device, keyed by the workspace marker ID.
use std::{
    collections::{BTreeMap, HashSet},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use tauri::AppHandle;

use crate::{
    errors::AppError,
    locks::MutexExt,
    services::{atomic_file, clock, storage::app_paths::AppPaths},
};

type Projects = BTreeMap<String, u64>;
type Workspaces = BTreeMap<String, Projects>;

struct Activity {
    path: PathBuf,
    workspaces: Workspaces,
    dirty: bool,
    scheduled: bool,
}

static ACTIVITY: Mutex<Option<Activity>> = Mutex::new(None);

fn load(app: &AppHandle) -> Result<Activity, AppError> {
    let path = AppPaths::resolve(app)?
        .device_dir
        .join("project-activity.json");
    let workspaces = atomic_file::read_or_quarantine(&path, |raw| Ok(serde_json::from_str(raw)?))?
        .unwrap_or_default();
    Ok(Activity {
        path,
        workspaces,
        dirty: false,
        scheduled: false,
    })
}

fn with_activity<T>(
    app: &AppHandle,
    operation: impl FnOnce(&mut Activity) -> T,
) -> Result<T, AppError> {
    let mut state = ACTIVITY.locked();
    if state.is_none() {
        *state = Some(load(app)?);
    }
    Ok(operation(state.as_mut().expect("activity is initialized")))
}

pub(super) fn snapshot(app: &AppHandle) -> Workspaces {
    with_activity(app, |activity| activity.workspaces.clone()).unwrap_or_else(|error| {
        log::warn!("Could not read project activity: {error}");
        Workspaces::new()
    })
}

pub fn record(app: &AppHandle, workspace_id: &str, project_id: &str) {
    update(app, |workspaces| {
        workspaces
            .entry(workspace_id.into())
            .or_default()
            .insert(project_id.into(), clock::now_ms());
        true
    });
}

pub fn forget(app: &AppHandle, workspace_id: &str, project_id: &str) {
    forget_matching(app, workspace_id, |id| id == project_id);
}

pub(super) fn prune_missing(
    app: &AppHandle,
    workspace_id: &str,
    root: &Path,
    projects: &[super::AiProject],
) {
    let listed_ids: HashSet<_> = projects.iter().map(|project| project.id.as_str()).collect();
    forget_matching(app, workspace_id, |id| {
        !listed_ids.contains(id)
            && super::project_dir(root, id).is_ok_and(|path| {
                matches!(path.symlink_metadata(), Err(error) if error.kind() == ErrorKind::NotFound)
            })
    });
}

fn forget_matching(app: &AppHandle, workspace_id: &str, mut matches: impl FnMut(&str) -> bool) {
    update(app, |workspaces| {
        let Some(projects) = workspaces.get_mut(workspace_id) else {
            return false;
        };
        let count = projects.len();
        projects.retain(|id, _| !matches(id));
        let removed = projects.len() != count;
        if projects.is_empty() {
            workspaces.remove(workspace_id);
        }
        removed
    });
}

fn update(app: &AppHandle, change: impl FnOnce(&mut Workspaces) -> bool) {
    let schedule = with_activity(app, |activity| {
        if !change(&mut activity.workspaces) {
            return false;
        }
        activity.dirty = true;
        !std::mem::replace(&mut activity.scheduled, true)
    });
    match schedule {
        Ok(true) => {
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let _ = tauri::async_runtime::spawn_blocking(flush).await;
            });
        }
        Ok(false) => {}
        Err(error) => log::warn!("Could not update project activity: {error}"),
    }
}

pub fn flush() {
    let mut state = ACTIVITY.locked();
    if let Some(activity) = state.as_mut() {
        activity.scheduled = false;
        if activity.dirty {
            match save(&activity.path, &activity.workspaces) {
                Ok(()) => activity.dirty = false,
                Err(error) => log::warn!("Could not save project activity: {error}"),
            }
        }
    }
}

fn save(path: &Path, workspaces: &Workspaces) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        atomic_file::create_private_dir(parent)?;
    }
    atomic_file::write_private(path, &serde_json::to_string(workspaces)?)
}

pub fn touch(app: &AppHandle, id: &str) -> Result<(), AppError> {
    let (workspace_id, project_id) = super::split_ref(id);
    super::with_workspace_of(app, workspace_id, |workspace| {
        let dir = super::operations::project_dir(&workspace.root, project_id)?;
        if !dir.join(super::PROJECT_FILE).is_file() {
            return Err(AppError::invalid_input("Project does not exist"));
        }
        record(app, &workspace.id, project_id);
        Ok(())
    })
}

pub fn open_folder(app: &AppHandle, id: &str) -> Result<(), AppError> {
    let (workspace_id, project_id) = super::split_ref(id);
    super::with_projects(app, workspace_id, |dir, paths| {
        let folder = super::project_folder_on_device(dir, paths, project_id)?;
        crate::services::platform::open_dir(&folder)?;
        record(app, paths.workspace_id, project_id);
        Ok(())
    })
}
