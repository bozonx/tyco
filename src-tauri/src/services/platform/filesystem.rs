//! Platform-specific durability for descriptor-relative filesystem operations.
use cap_std::fs::{Dir, File, OpenOptions};
use std::io;
use std::path::Path;

pub(crate) fn sync_directory(dir: &Dir) -> io::Result<()> {
    #[cfg(unix)]
    // Directory capabilities can use O_PATH, which cannot be synced. Reopen
    // the same directory for reading without resolving its ambient pathname.
    dir.open(".")?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

/// Do not block opening a FIFO that replaced a validated regular file.
pub(crate) fn open_read(dir: &Dir, path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    dir.open_with(path, &options)
}

/// Whether the ambient `path` leads to the very folder `dir` holds: for an
/// operation that only takes a path, such as moving to the trash, right after
/// the folder was validated through its handle.
pub(crate) fn is_same_dir(dir: &Dir, path: &Path) -> io::Result<bool> {
    #[cfg(unix)]
    {
        use cap_std::fs::MetadataExt as _;
        use std::os::unix::fs::MetadataExt as _;
        let pinned = dir.dir_metadata()?;
        let ambient = std::fs::metadata(path)?;
        Ok(ambient.is_dir() && pinned.dev() == ambient.dev() && pinned.ino() == ambient.ino())
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        use std::os::windows::io::{AsRawHandle as _, RawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
        };
        fn identity(handle: RawHandle) -> io::Result<(u32, u32, u32)> {
            // SAFETY: a plain-data struct the call fills in.
            let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
            // SAFETY: `handle` is an open handle owned by the caller.
            if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok((
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
            ))
        }
        let pinned = dir.try_clone()?.into_std_file();
        let ambient = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)?;
        Ok(identity(pinned.as_raw_handle())? == identity(ambient.as_raw_handle())?)
    }
}

/// Atomically move a single entry between pinned parents, refusing to replace
/// any destination, including one created after the caller's existence check.
pub(crate) fn rename_no_replace(
    source: &Dir,
    source_name: &std::ffi::OsStr,
    destination: &Dir,
    destination_name: &std::ffi::OsStr,
) -> io::Result<()> {
    for name in [source_name, destination_name] {
        let mut components = Path::new(name).components();
        if !matches!(components.next(), Some(std::path::Component::Normal(_)))
            || components.next().is_some()
            || name.as_encoded_bytes().contains(&0)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Expected a single file name",
            ));
        }
    }
    rename_entry_no_replace(source, source_name, destination, destination_name)
}

#[cfg(unix)]
fn rename_entry_no_replace(
    source: &Dir,
    source_name: &std::ffi::OsStr,
    destination: &Dir,
    destination_name: &std::ffi::OsStr,
) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    let source_name = CString::new(source_name.as_bytes())?;
    let destination_name = CString::new(destination_name.as_bytes())?;
    // SAFETY: both descriptors remain open and both names are NUL-terminated
    // single components. The kernel performs the existence check and rename.
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            source.as_raw_fd(),
            source_name.as_ptr(),
            destination.as_raw_fd(),
            destination_name.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            source.as_raw_fd(),
            source_name.as_ptr(),
            destination.as_raw_fd(),
            destination_name.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn rename_entry_no_replace(
    source: &Dir,
    source_name: &std::ffi::OsStr,
    destination: &Dir,
    destination_name: &std::ffi::OsStr,
) -> io::Result<()> {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{GetFinalPathNameByHandleW, MoveFileExW};

    fn entry_path(dir: &Dir, name: &std::ffi::OsStr) -> io::Result<Vec<u16>> {
        let mut path = vec![0u16; 256];
        loop {
            // SAFETY: the directory handle stays live and the output buffer
            // has the advertised capacity. Windows reports the required size.
            let length = unsafe {
                GetFinalPathNameByHandleW(
                    dir.as_raw_handle(),
                    path.as_mut_ptr(),
                    path.len() as u32,
                    0,
                )
            };
            if length == 0 {
                return Err(io::Error::last_os_error());
            }
            if length as usize >= path.len() {
                path.resize(length as usize + 1, 0);
                continue;
            }
            path.truncate(length as usize);
            if path.last() != Some(&(b'\\' as u16)) {
                path.push(b'\\' as u16);
            }
            path.extend(name.encode_wide());
            path.push(0);
            return Ok(path);
        }
    }
    let source_path = entry_path(source, source_name)?;
    let destination_path = entry_path(destination, destination_name)?;
    // cap-std directory handles exclude FILE_SHARE_DELETE on Windows, pinning
    // both parents while their paths are used. No REPLACE_EXISTING flag is set.
    // SAFETY: both UTF-16 paths are NUL-terminated and both parents remain open.
    let result = unsafe { MoveFileExW(source_path.as_ptr(), destination_path.as_ptr(), 0) };
    if result != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

pub(crate) fn rename_path_no_replace(source: &Path, destination: &Path) -> io::Result<()> {
    let parent = |path: &Path| {
        Dir::open_ambient_dir(
            path.parent().unwrap_or(Path::new(".")),
            cap_std::ambient_authority(),
        )
    };
    fn name(path: &Path) -> io::Result<&std::ffi::OsStr> {
        path.file_name()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Expected a file name"))
    }
    rename_no_replace(
        &parent(source)?,
        name(source)?,
        &parent(destination)?,
        name(destination)?,
    )
}

/// Whether `path` itself is a link to a folder: a symbolic link or, on
/// Windows, a junction, which Rust counts among the symbolic links.
pub(crate) fn is_dir_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
        && std::fs::metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// Whether `first` and `second`, or their closest existing ancestor folders,
/// lie on different filesystems / drives.
pub(crate) fn is_other_disk(first: &Path, second: &Path) -> bool {
    fn existing(path: &Path) -> Option<std::path::PathBuf> {
        let mut current = path;
        loop {
            if current.exists() {
                return Some(current.to_path_buf());
            }
            current = current.parent()?;
        }
    }
    let (Some(first), Some(second)) = (existing(first), existing(second)) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (std::fs::metadata(&first), std::fs::metadata(&second)) {
            (Ok(a), Ok(b)) => a.dev() != b.dev(),
            _ => false,
        }
    }
    #[cfg(windows)]
    {
        let root_of = |path: &Path| {
            std::fs::canonicalize(path)
                .unwrap_or_else(|_| path.to_path_buf())
                .components()
                .find_map(|part| match part {
                    std::path::Component::Prefix(prefix) => Some(
                        prefix
                            .as_os_str()
                            .to_string_lossy()
                            .trim_start_matches(r"\\?\")
                            .to_ascii_lowercase(),
                    ),
                    _ => None,
                })
        };
        match (root_of(&first), root_of(&second)) {
            (Some(a), Some(b)) => a != b,
            _ => false,
        }
    }
}

/// Removes the link `path` itself, never what it leads to. Windows removes
/// a link to a folder, or a junction, as a folder.
pub(crate) fn remove_link(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        if std::fs::symlink_metadata(path)?
            .file_type()
            .is_symlink_dir()
        {
            return std::fs::remove_dir(path);
        }
    }
    std::fs::remove_file(path)
}

/// Makes `link` lead where `source`, a link, leads.
pub(crate) fn copy_link(source: &Path, link: &Path) -> io::Result<()> {
    create_link(
        &std::fs::read_link(source)?,
        link,
        is_dir_link_entry(source)?,
    )
}

/// Whether the link `path` itself is a link to a folder: Windows tells the
/// two kinds apart, Unix by what the link leads to.
fn is_dir_link_entry(path: &Path) -> io::Result<bool> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        Ok(std::fs::symlink_metadata(path)?
            .file_type()
            .is_symlink_dir())
    }
    #[cfg(unix)]
    {
        Ok(std::fs::metadata(path).is_ok_and(|meta| meta.is_dir()))
    }
}

/// Makes `link` lead to `target`, relative to the folder of `link` or
/// absolute; `is_dir` tells a link to a folder.
#[cfg(unix)]
pub(crate) fn create_link(target: &Path, link: &Path, _is_dir: bool) -> io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

/// Makes `link` lead to `target`, relative to the folder of `link` or
/// absolute. A link to a folder that cannot be a symbolic link, which needs
/// a privilege or the developer mode, becomes a junction, which any user may
/// make for a local folder; a junction takes an absolute target.
#[cfg(windows)]
pub(crate) fn create_link(target: &Path, link: &Path, is_dir: bool) -> io::Result<()> {
    /// `ERROR_PRIVILEGE_NOT_HELD`
    const PRIVILEGE_NOT_HELD: i32 = 1314;
    if !is_dir {
        return std::os::windows::fs::symlink_file(target, link);
    }
    match std::os::windows::fs::symlink_dir(target, link) {
        Err(error) if error.raw_os_error() == Some(PRIVILEGE_NOT_HELD) => {
            let absolute = match link.parent() {
                Some(parent) if target.is_relative() => normalize(&parent.join(target)),
                _ => target.to_path_buf(),
            };
            create_junction(&absolute, link)
        }
        result => result,
    }
}

/// `path` with its `.` and `..` parts taken out, without touching the disk.
#[cfg(windows)]
fn normalize(path: &Path) -> std::path::PathBuf {
    use std::path::Component;
    let mut normal = std::path::PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                normal.pop();
            }
            other => normal.push(other.as_os_str()),
        }
    }
    normal
}

/// `mklink /J`: the standard library makes no junctions yet.
#[cfg(windows)]
fn create_junction(target: &Path, link: &Path) -> io::Result<()> {
    // a junction takes a plain absolute path, not a verbatim one
    let verbatim = target.to_string_lossy().into_owned();
    let target: &str = verbatim.strip_prefix(r"\\?\").unwrap_or(&verbatim);
    let mut command = std::process::Command::new("cmd");
    command
        .arg("/C")
        .arg("mklink")
        .arg("/J")
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    super::process::hide_console_window(&mut command);
    let status = command.status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "Could not make a junction {} to {target}",
            link.display()
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::test_support::TestDir;
    use std::ffi::OsStr;
    use std::fs;

    #[test]
    fn a_folder_handle_is_told_from_another_folder() {
        let root = TestDir::new("same-dir");
        fs::create_dir(root.join("first")).unwrap();
        fs::create_dir(root.join("second")).unwrap();
        let first =
            Dir::open_ambient_dir(root.join("first"), cap_std::ambient_authority()).unwrap();
        assert!(is_same_dir(&first, &root.join("first")).unwrap());
        assert!(!is_same_dir(&first, &root.join("second")).unwrap());
        fs::rename(root.join("first"), root.join("moved")).unwrap();
        fs::create_dir(root.join("first")).unwrap();
        assert!(!is_same_dir(&first, &root.join("first")).unwrap());
        assert!(is_same_dir(&first, &root.join("moved")).unwrap());
    }

    #[test]
    fn publication_never_replaces_files_or_directories() {
        let root = TestDir::new("rename-no-replace");
        let dir = Dir::open_ambient_dir(&root, cap_std::ambient_authority()).unwrap();
        fs::write(root.join("source"), "source").unwrap();
        fs::write(root.join("destination"), "concurrent writer").unwrap();
        let result = rename_no_replace(&dir, OsStr::new("source"), &dir, OsStr::new("destination"));
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(
            fs::read_to_string(root.join("destination")).unwrap(),
            "concurrent writer"
        );
        assert_eq!(fs::read_to_string(root.join("source")).unwrap(), "source");
        fs::create_dir(root.join("source-dir")).unwrap();
        fs::create_dir(root.join("destination-dir")).unwrap();
        assert!(rename_no_replace(
            &dir,
            OsStr::new("source-dir"),
            &dir,
            OsStr::new("destination-dir")
        )
        .is_err());
        assert!(root.join("source-dir").is_dir());
    }

    #[test]
    fn competing_moves_preserve_the_losing_source() {
        let root = TestDir::new("rename-no-replace-concurrent");
        fs::write(root.join("first"), "first").unwrap();
        fs::write(root.join("second"), "second").unwrap();
        let barrier = std::sync::Barrier::new(2);
        let results = std::thread::scope(|scope| {
            let run = |name: &str| {
                barrier.wait();
                rename_path_no_replace(&root.join(name), &root.join("winner"))
            };
            let first = scope.spawn(move || run("first"));
            let second = scope.spawn(move || run("second"));
            (first.join().unwrap(), second.join().unwrap())
        });
        assert_ne!(results.0.is_ok(), results.1.is_ok());
        let winner = fs::read_to_string(root.join("winner")).unwrap();
        let loser = if winner == "first" { "second" } else { "first" };
        assert_eq!(fs::read_to_string(root.join(loser)).unwrap(), loser);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_copied_and_removed_without_its_target() {
        let root = TestDir::new("dir-links");
        fs::create_dir(root.join("target")).unwrap();
        fs::write(root.join("target/data"), "kept").unwrap();
        std::os::unix::fs::symlink(root.join("target"), root.join("link")).unwrap();
        assert!(is_dir_link(&root.join("link")));
        assert!(!is_dir_link(&root.join("target")));
        copy_link(&root.join("link"), &root.join("copy")).unwrap();
        assert_eq!(fs::read_to_string(root.join("copy/data")).unwrap(), "kept");
        remove_link(&root.join("link")).unwrap();
        remove_link(&root.join("copy")).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("target/data")).unwrap(),
            "kept"
        );
    }

    #[test]
    fn publication_moves_files_and_folders_to_unoccupied_names() {
        let root = TestDir::new("rename-no-replace-success");
        fs::create_dir(root.join("source")).unwrap();
        fs::write(root.join("source/data"), "source").unwrap();
        rename_path_no_replace(&root.join("source"), &root.join("destination")).unwrap();
        assert!(!root.join("source").exists());
        assert_eq!(
            fs::read_to_string(root.join("destination/data")).unwrap(),
            "source"
        );
    }
}
