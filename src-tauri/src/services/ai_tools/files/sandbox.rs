use std::ffi::{OsStr, OsString};

use cap_std::fs::Dir;
use std::fs;
use std::path::{Component, Path, PathBuf};

use super::{
    Access, AiFileRoot, Attachments, ConversationFiles, ATTACHMENTS_ROOT, PROFILE_FILES_ROOT,
    PROJECTS_ROOT,
};
use crate::errors::AppError;
use crate::services::ai_tools::sensitive_files::SensitiveFileAccess;
use crate::services::ai_workspace::{self, ProjectAccessMode, ProjectPermission};

/// A path resolved inside one of the roots.
pub(in crate::services::ai_tools) struct Resolved<'a> {
    pub root: &'a AiFileRoot,
    /// The canonical folder of the root.
    pub root_dir: PathBuf,
    /// Where on disk.
    pub path: PathBuf,
    /// The capability used for I/O after validation; paths cannot escape it.
    pub(super) directory: Dir,
}

impl Resolved<'_> {
    /// The path as the model knows it.
    pub fn virtual_path(&self) -> String {
        virtual_path(self.root, &self.root_dir, &self.path)
    }

    pub(super) fn relative_path(&self) -> &Path {
        let relative = self
            .path
            .strip_prefix(&self.root_dir)
            .expect("Resolved paths stay inside their root");
        if relative.as_os_str().is_empty() {
            Path::new(".")
        } else {
            relative
        }
    }

    /// Opens the parent relative to the pinned root, including when it was
    /// replaced by a symlink after resolve. No ambient path is used for I/O.
    pub(super) fn parent(&self, create: bool) -> Result<(Dir, &OsStr), AppError> {
        let relative = self.relative_path();
        let name = relative
            .file_name()
            .ok_or_else(|| AppError::invalid_input("A root folder cannot be changed"))?;
        let parent = relative
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        if create {
            self.directory.create_dir_all(parent)?;
        }
        Ok((self.directory.open_dir(parent)?, name))
    }

    /// Checks, right before an operation that only takes an ambient path,
    /// such as moving to the trash, that the path still leads into the folder
    /// validated through the pinned root: a parent replaced by a link or by
    /// another folder since is refused.
    pub(super) fn ensure_ambient_path(&self) -> Result<(), AppError> {
        let changed = || {
            AppError::invalid_input(format!(
                "{} was moved or replaced during the call: try again",
                self.virtual_path()
            ))
        };
        let (parent, _) = self.parent(false)?;
        let ambient_parent = self.path.parent().ok_or_else(changed)?;
        let canonical = fs::canonicalize(ambient_parent).map_err(|_| changed())?;
        if canonical != ambient_parent || !canonical.starts_with(&self.root_dir) {
            return Err(changed());
        }
        if !crate::services::platform::filesystem::is_same_dir(&parent, ambient_parent)
            .map_err(|_| changed())?
        {
            return Err(changed());
        }
        Ok(())
    }

    pub(super) fn is_root(&self) -> bool {
        self.path == self.root_dir
    }
}

/// The model's path of a file on disk inside the root.
pub(in crate::services::ai_tools) fn virtual_path(
    root: &AiFileRoot,
    root_dir: &Path,
    path: &Path,
) -> String {
    let relative = path.strip_prefix(root_dir).unwrap_or(path);
    let mut text = root.path.clone();
    for component in relative.components() {
        text.push('/');
        text.push_str(&component.as_os_str().to_string_lossy());
    }
    text
}

/// Whether a path inside a root is one of the files Tyco or git own.
pub(in crate::services::ai_tools) fn is_forbidden(root: &AiFileRoot, relative: &Path) -> bool {
    let mut components = relative.components().peekable();
    let mut is_top = true;
    while let Some(component) = components.next() {
        let name = component.as_os_str().to_string_lossy();
        if name.eq_ignore_ascii_case(".git") {
            return true;
        }
        if is_top
            && components.peek().is_none()
            && root.has_project_file
            && name.eq_ignore_ascii_case(ai_workspace::PROJECT_FILE)
        {
            return true;
        }
        is_top = false;
    }
    false
}

/// Whether Windows would open another file than the name says: Win32 drops
/// dots and spaces at the end of a name, so `.git.` opens `.git`, and reads a
/// colon as a stream of a file.
#[cfg(windows)]
fn is_ambiguous_name(name: &str) -> bool {
    name.ends_with(['.', ' ']) || name.contains(':')
}

#[cfg(not(windows))]
fn is_ambiguous_name(_name: &str) -> bool {
    false
}

/// The canonical form of a path whose end may not exist yet: the deepest
/// existing ancestor is resolved, the rest is plain names.
fn canonical_prefix(path: &Path) -> Result<PathBuf, AppError> {
    let mut existing = path.to_path_buf();
    let mut missing: Vec<OsString> = Vec::new();
    loop {
        match fs::canonicalize(&existing) {
            Ok(canonical) => {
                return Ok(missing
                    .iter()
                    .rev()
                    .fold(canonical, |path, name| path.join(name)))
            }
            // there is an entry, but it leads nowhere: a broken link
            Err(_) if fs::symlink_metadata(&existing).is_ok() => {
                return Err(AppError::invalid_input(
                    "The path goes through a broken link",
                ))
            }
            Err(_) => {
                let name = existing
                    .file_name()
                    .ok_or_else(|| AppError::invalid_input("The folder is unavailable"))?
                    .to_os_string();
                missing.push(name);
                if !existing.pop() {
                    return Err(AppError::invalid_input("The folder is unavailable"));
                }
            }
        }
    }
}

impl<'a> ConversationFiles<'a> {
    /// A conversation without a profile: its attachments only.
    pub fn general(attachments: Attachments<'a>) -> Self {
        Self::new(Vec::new(), attachments, Some("A chat without a profile"))
    }

    /// The profile files alone, for a copy the user asks for whatever the
    /// profile's tools are.
    pub fn profile_files(workspace_root: &Path, profile_id: &str) -> Result<Self, AppError> {
        ai_workspace::get_profile(workspace_root, profile_id)?;
        Ok(Self::new(
            vec![profile_files_root(workspace_root, profile_id)?],
            Attachments::none(),
            None,
        ))
    }

    /// The attachments and the profile's roots as they are on disk now: its
    /// files and the projects it has access to, by default all of them.
    pub fn load(
        workspace_root: &Path,
        paths: &ai_workspace::ProjectPaths,
        profile_id: &str,
        attachments: Attachments<'a>,
    ) -> Result<Self, AppError> {
        let profile = ai_workspace::get_profile(workspace_root, profile_id)?;
        let mut roots = vec![profile_files_root(workspace_root, profile_id)?];
        for project in ai_workspace::list_projects(workspace_root, paths)? {
            let permission = profile
                .project_permissions
                .get(&project.id)
                .cloned()
                .unwrap_or_else(ProjectPermission::project_default);
            if permission.read == ProjectAccessMode::Deny
                && permission.write == ProjectAccessMode::Deny
            {
                continue;
            }
            // a project not connected on this device is still named, so that
            // the model is told why it cannot reach it
            let (dir, unavailable) =
                match ai_workspace::project_files_dir_checked(workspace_root, paths, &project) {
                    Ok(dir) => (dir, None),
                    Err(error) => (PathBuf::new(), Some(error.to_string())),
                };
            let instruction_file = unavailable
                .is_none()
                .then(|| instruction_file_of(&dir))
                .flatten();
            roots.push(AiFileRoot {
                path: format!("{PROJECTS_ROOT}/{}", project.id),
                name: Some(project.name.clone()),
                description: project
                    .description
                    .clone()
                    .filter(|text| !text.trim().is_empty()),
                read: permission.read.clone(),
                write: permission.write.clone(),
                delete: permission.effective_delete(),
                dir,
                has_project_file: !project.is_external,
                instruction_file,
                unavailable,
            });
        }
        Ok(Self::new(roots, attachments, None))
    }
}

impl ConversationFiles<'_> {
    /// The root a path starts with and the rest of it, checked to be plain
    /// names inside the root.
    fn locate(&self, path: &str) -> Result<(&AiFileRoot, PathBuf), AppError> {
        let mut parts = Vec::new();
        for part in path.split(['/', '\\']) {
            match part {
                "" | "." => continue,
                ".." => return Err(AppError::invalid_input("A path may not go up with ..")),
                _ if is_ambiguous_name(part) => {
                    return Err(AppError::invalid_input(format!(
                        "Invalid name {part}: a name may not end with a dot or a space, nor hold a colon"
                    )))
                }
                _ => parts.push(part),
            }
        }
        let (root, rest) = match parts.as_slice() {
            [] => {
                return Err(AppError::invalid_input(
                    "Name a path inside attachments/, workspace/ or projects/<project-id>/",
                ))
            }
            [ATTACHMENTS_ROOT, ..] => {
                return Err(AppError::invalid_input(
                    "attachments/ is read-only: write a copy into workspace/ to change a file",
                ))
            }
            [PROFILE_FILES_ROOT, rest @ ..] => (self.find_root(PROFILE_FILES_ROOT)?, rest),
            [PROJECTS_ROOT, id, rest @ ..] => {
                (self.find_root(&format!("{PROJECTS_ROOT}/{id}"))?, rest)
            }
            _ => {
                return Err(AppError::invalid_input(format!(
                    "Unknown path {path}: paths start with workspace/ or projects/<project-id>/"
                )))
            }
        };
        let relative: PathBuf = rest.iter().collect();
        if !relative
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
        {
            return Err(AppError::invalid_input(format!("Invalid path {path}")));
        }
        Ok((root, relative))
    }

    /// Refuses a path that may hold secrets when the user keeps the tools
    /// out of such files.
    fn ensure_not_denied_sensitive(&self, path: &str, relative: &Path) -> Result<(), AppError> {
        if self.sensitive().access == SensitiveFileAccess::Deny
            && self.sensitive().is_sensitive(relative)
        {
            return Err(AppError::invalid_input(format!(
                "{path} may hold passwords or keys, and the user does not let the file tools open such files"
            )));
        }
        Ok(())
    }

    pub(super) fn is_profile_files_path(&self, path: &str) -> bool {
        self.locate(path)
            .is_ok_and(|(root, _)| root.path == PROFILE_FILES_ROOT)
    }

    fn find_root(&self, path: &str) -> Result<&AiFileRoot, AppError> {
        self.roots
            .iter()
            .find(|root| root.path == path)
            .ok_or_else(|| match self.folders_off {
                Some(reason) => AppError::invalid_input(format!(
                    "{reason}: only attachments/ is available, not {path}"
                )),
                None => AppError::invalid_input(format!("The profile has no access to {path}")),
            })
    }

    /// Where a path is on disk, kept inside its root.
    ///
    /// `follow` resolves a link at the end of the path, for an operation on
    /// what it points to; without it the link itself is moved or deleted.
    pub(in crate::services::ai_tools) fn resolve(
        &self,
        path: &str,
        access: Access,
        follow: bool,
    ) -> Result<Resolved<'_>, AppError> {
        let (root, relative) = self.locate(path)?;
        if let Some(reason) = &root.unavailable {
            return Err(AppError::ProjectUnavailable(reason.clone()));
        }
        if *root.access(access) == ProjectAccessMode::Deny {
            return Err(AppError::invalid_input(format!(
                "The profile may not {} {}",
                match access {
                    Access::Read => "read",
                    Access::Write => "change",
                    Access::Delete => "delete in",
                },
                root.path
            )));
        }
        if is_forbidden(root, &relative) {
            return Err(AppError::invalid_input(format!(
                "{path} is not available to tools"
            )));
        }
        self.ensure_not_denied_sensitive(path, &relative)?;
        let root_dir = fs::canonicalize(&root.dir).map_err(|error| {
            AppError::invalid_input(format!(
                "The folder of {} is unavailable: {error}",
                root.path
            ))
        })?;
        let directory = Dir::open_ambient_dir(&root_dir, cap_std::ambient_authority())?;
        let mut real = match (relative.parent(), relative.file_name()) {
            (Some(parent), Some(name)) => canonical_prefix(&root_dir.join(parent))?.join(name),
            _ => root_dir.clone(),
        };
        match fs::symlink_metadata(&real) {
            Ok(meta) if meta.file_type().is_symlink() => {
                if follow {
                    real = fs::canonicalize(&real)
                        .map_err(|_| AppError::invalid_input(format!("{path} is a broken link")))?;
                }
            }
            // the name as the disk keeps it: another case or a Windows short
            // name such as GIT~1 cannot hide what the checks below look for
            Ok(_) => {
                if let Ok(canonical) = fs::canonicalize(&real) {
                    real = canonical;
                }
            }
            Err(_) => {}
        }
        let inside = real.strip_prefix(&root_dir).map_err(|_| {
            AppError::invalid_input(format!("{path} leads outside of {}", root.path))
        })?;
        if is_forbidden(root, inside) {
            return Err(AppError::invalid_input(format!(
                "{path} is not available to tools"
            )));
        }
        self.ensure_not_denied_sensitive(path, inside)?;
        // the webview asks about a file that may hold secrets by the path the
        // model names, so a link to one is refused: the model names the file
        if self.sensitive().access == SensitiveFileAccess::Ask
            && self.sensitive().is_sensitive(inside)
            && !self.sensitive().is_sensitive(&relative)
        {
            return Err(AppError::invalid_input(format!(
                "{path} is a link to {}, which may hold passwords or keys: name that path to read or change it",
                virtual_path(root, &root_dir, &real)
            )));
        }
        Ok(Resolved {
            root,
            root_dir,
            path: real,
            directory,
        })
    }
}

/// The files of instructions for agents a folder may have, the first found
/// applies. Keep in sync with `lib/chat-tools/project-instructions.ts`.
pub(in crate::services::ai_tools) const INSTRUCTION_FILES: [&str; 2] = ["AGENTS.md", "CLAUDE.md"];

/// The file of instructions at the top of a project's folder, by its name.
fn instruction_file_of(dir: &Path) -> Option<String> {
    INSTRUCTION_FILES
        .iter()
        .find(|name| dir.join(name).is_file())
        .map(|name| (*name).to_string())
}

fn profile_files_root(workspace_root: &Path, profile_id: &str) -> Result<AiFileRoot, AppError> {
    Ok(AiFileRoot {
        path: PROFILE_FILES_ROOT.into(),
        name: None,
        description: None,
        read: ProjectAccessMode::Allow,
        write: ProjectAccessMode::Allow,
        delete: ProjectAccessMode::Allow,
        dir: ai_workspace::profile_files_dir(workspace_root, profile_id)?,
        has_project_file: false,
        instruction_file: None,
        unavailable: None,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::scoped_io;
    use super::*;
    use crate::services::test_support::TestDir;
    use std::os::unix::fs::symlink;

    #[test]
    fn replacing_a_validated_parent_with_an_external_link_cannot_escape() {
        let directory = TestDir::new("sandbox-parent-swap");
        let profile_dir = directory.join(PROFILE_FILES_ROOT);
        let outside = directory.join("outside");
        fs::create_dir_all(profile_dir.join("nested")).unwrap();
        fs::create_dir(&outside).unwrap();
        let files = ConversationFiles::from_roots(vec![AiFileRoot::for_test(
            PROFILE_FILES_ROOT,
            &profile_dir,
            ProjectAccessMode::Allow,
            ProjectAccessMode::Allow,
            false,
        )]);
        let target = files
            .resolve("workspace/nested/file.txt", Access::Write, true)
            .unwrap();
        fs::rename(profile_dir.join("nested"), profile_dir.join("held")).unwrap();
        symlink(&outside, profile_dir.join("nested")).unwrap();
        assert!(target.parent(true).is_err());
        assert!(!outside.join("file.txt").exists());
    }

    #[test]
    fn an_open_parent_stays_pinned_after_its_path_is_replaced() {
        let directory = TestDir::new("sandbox-pinned-parent");
        let profile_dir = directory.join(PROFILE_FILES_ROOT);
        let outside = directory.join("outside");
        fs::create_dir_all(profile_dir.join("nested")).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("file.txt"), "outside").unwrap();
        let files = ConversationFiles::from_roots(vec![AiFileRoot::for_test(
            PROFILE_FILES_ROOT,
            &profile_dir,
            ProjectAccessMode::Allow,
            ProjectAccessMode::Allow,
            false,
        )]);
        let target = files
            .resolve("workspace/nested/file.txt", Access::Write, true)
            .unwrap();
        let (parent, name) = target.parent(true).unwrap();
        fs::rename(profile_dir.join("nested"), profile_dir.join("held")).unwrap();
        symlink(&outside, profile_dir.join("nested")).unwrap();
        scoped_io::write_file(&parent, name, b"inside", true).unwrap();
        assert_eq!(
            fs::read_to_string(outside.join("file.txt")).unwrap(),
            "outside"
        );
        assert_eq!(
            fs::read_to_string(profile_dir.join("held/file.txt")).unwrap(),
            "inside"
        );
    }

    #[test]
    fn a_parent_replaced_before_the_trash_is_refused() {
        let directory = TestDir::new("sandbox-trash-swap");
        let profile_dir = directory.join(PROFILE_FILES_ROOT);
        let outside = directory.join("outside");
        fs::create_dir_all(profile_dir.join("nested")).unwrap();
        fs::write(profile_dir.join("nested/file.txt"), "inside").unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("file.txt"), "outside").unwrap();
        let files = ConversationFiles::from_roots(vec![AiFileRoot::for_test(
            PROFILE_FILES_ROOT,
            &profile_dir,
            ProjectAccessMode::Allow,
            ProjectAccessMode::Allow,
            false,
        )]);
        let target = files
            .resolve("workspace/nested/file.txt", Access::Delete, false)
            .unwrap();
        target.ensure_ambient_path().unwrap();

        // a link in place of the parent
        fs::rename(profile_dir.join("nested"), profile_dir.join("held")).unwrap();
        symlink(&outside, profile_dir.join("nested")).unwrap();
        assert!(target.ensure_ambient_path().is_err());
        assert_eq!(
            fs::read_to_string(outside.join("file.txt")).unwrap(),
            "outside"
        );
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use crate::services::test_support::TestDir;

    #[test]
    fn names_windows_would_open_as_another_file_are_refused() {
        let directory = TestDir::new("sandbox-windows-names");
        let project = directory.join("project");
        fs::create_dir_all(project.join(".git")).unwrap();
        fs::write(project.join("project.json"), "{}").unwrap();
        let files = ConversationFiles::from_roots(vec![AiFileRoot::for_test(
            "projects/p",
            &project,
            ProjectAccessMode::Allow,
            ProjectAccessMode::Allow,
            true,
        )]);
        for path in [
            "projects/p/.git.",
            "projects/p/.git ",
            "projects/p/project.json.",
            "projects/p/project.json:stream",
            "projects/p/.git./config",
        ] {
            assert!(
                files.resolve(path, Access::Delete, false).is_err(),
                "{path}"
            );
        }
        // another case of an existing name is the name itself
        assert!(files
            .resolve("projects/p/.GIT", Access::Delete, false)
            .is_err());
    }
}
