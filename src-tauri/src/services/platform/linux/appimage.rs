use std::ffi::OsStr;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Relaunch inside the existing AppImage mount. A second launcher inherits
/// the first mount's library path and can keep both mounts in use.
pub(crate) fn restart(env: &tauri::Env) -> std::io::Result<()> {
    let Some(appdir) = env.appdir.as_deref().filter(|_| env.appimage.is_some()) else {
        return Ok(());
    };
    let executable = std::env::current_exe()?;
    if !executable.starts_with(Path::new(appdir)) {
        return Ok(());
    }

    Err(Command::new(executable)
        .args(env.args_os.iter().skip(1))
        .exec())
}

/// System utilities use host libraries. A clipboard owner can outlive Tyco
/// and must not keep the AppImage mount busy after Quit.
pub(crate) fn configure_host_command(command: &mut Command) {
    let Some(appdir) = std::env::var_os("APPDIR") else {
        return;
    };
    let appdir = Path::new(&appdir);
    if let Some(library_path) = std::env::var_os("LD_LIBRARY_PATH") {
        let paths = host_library_paths(appdir, &library_path);
        if paths.is_empty() {
            command.env_remove("LD_LIBRARY_PATH");
        } else if let Ok(host_path) = std::env::join_paths(paths) {
            command.env("LD_LIBRARY_PATH", host_path);
        }
    }
    // Host tools only use the configured standard streams. The AppImage
    // runtime passes a mount directory and a lifetime pipe to the app.
    // Neither may survive exec in a long-lived clipboard owner.
    let descriptors = open_descriptors();
    // SAFETY: after fork this only iterates owned memory and calls syscalls.
    unsafe {
        command.pre_exec(move || {
            if libc::syscall(
                libc::SYS_close_range,
                3u32,
                libc::c_uint::MAX,
                libc::CLOSE_RANGE_CLOEXEC,
            ) != 0
            {
                // Older kernels may lack close_range or CLOEXEC support.
                for &descriptor in &descriptors {
                    libc::fcntl(descriptor, libc::F_SETFD, libc::FD_CLOEXEC);
                }
            }
            Ok(())
        });
    }
}

fn open_descriptors() -> Vec<libc::c_int> {
    let Ok(entries) = std::fs::read_dir("/proc/self/fd") else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let descriptor = entry.file_name().to_str()?.parse::<libc::c_int>().ok()?;
            (descriptor > 2).then_some(descriptor)
        })
        .collect()
}

fn host_library_paths(appdir: &Path, library_path: &OsStr) -> Vec<PathBuf> {
    std::env::split_paths(library_path)
        .filter(|path| !path.starts_with(appdir))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retains_host_paths_while_excluding_the_appimage_mount() {
        let mount = Path::new("/tmp/.mount_TyCo.test");
        let paths = OsStr::new(
            "/tmp/.mount_TyCo.test/usr/lib:/usr/local/lib:/tmp/.mount_TyCo.test-other/lib",
        );
        assert_eq!(
            host_library_paths(mount, paths),
            [
                PathBuf::from("/usr/local/lib"),
                PathBuf::from("/tmp/.mount_TyCo.test-other/lib"),
            ]
        );
    }
}
