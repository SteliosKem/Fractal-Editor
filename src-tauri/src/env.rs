//! The environment for programs we start (compiler, builds, runs).
//!
//! Apps launched from Finder get a minimal PATH (`/usr/bin:/bin:…`), so
//! tools installed with Homebrew etc. — the compiler, and the `nasm` / `gcc`
//! it calls — wouldn't be found. Like VS Code, we ask the user's login shell
//! for its PATH once and use that, plus the usual install folders.
//!
//! On Windows the counterpart is the PATH in the registry (see registry_path).

use std::path::PathBuf;
#[cfg(not(windows))]
use std::{
    io::Read,
    process::{Command, Stdio},
    sync::LazyLock,
    time::{Duration, Instant},
};

#[cfg(not(windows))]
const MARKER: &str = "__FRACTAL_EDITOR_PATH__";
#[cfg(not(windows))]
const SHELL_TIMEOUT: Duration = Duration::from_secs(4);

/// PATH from `$SHELL -ilc`, or `None` if it can't be read in time.
#[cfg(not(windows))]
fn login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty())?;
    let mut child = Command::new(shell)
        .args(["-ilc", &format!("printf '{MARKER}%s{MARKER}' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + SHELL_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    let start = out.find(MARKER)? + MARKER.len();
    let end = start + out[start..].find(MARKER)?;
    Some(out[start..end].to_string())
}

/// Common install folders, in case the shell doesn't mention them.
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = ["/opt/homebrew/bin", "/usr/local/bin"]
        .map(PathBuf::from)
        .into();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        dirs.extend([".local/bin", "bin", ".cargo/bin"].map(|d| home.join(d)));
    }
    dirs
}

/// Windows: PATH as it is set now (machine, then user), from the registry.
/// Our own PATH is a copy from when the app started (or from the terminal
/// that started `tauri dev`), so a tool installed since — nasm, gcc — would
/// be missing from it until every parent process restarted. Installers write
/// the registry, so reading it each time sees them at once.
#[cfg(windows)]
fn registry_path() -> Option<String> {
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW,
    };
    use windows::core::{PCWSTR, w};

    /// A string value; REG_EXPAND_SZ comes back with its %VARIABLES% expanded.
    fn read(root: HKEY, key: PCWSTR) -> Option<String> {
        let mut buf: Vec<u16> = Vec::new();
        // The size can change between asking and reading: try again then.
        for _ in 0..3 {
            let mut size = (buf.len() * 2) as u32;
            let data = (!buf.is_empty()).then(|| buf.as_mut_ptr().cast());
            // SAFETY: `data` points to `size` writable bytes (or is None).
            let result = unsafe {
                RegGetValueW(
                    root,
                    key,
                    w!("Path"),
                    RRF_RT_REG_SZ,
                    None,
                    data,
                    Some(&mut size),
                )
            };
            if result.is_ok() && data.is_some() {
                // The string ends at its NUL: when %VARIABLES% were expanded
                // the size reported can be past it.
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                return Some(String::from_utf16_lossy(&buf[..end]));
            }
            if result.is_err() && data.is_none() {
                return None; // no such value
            }
            buf.resize(size as usize / 2 + 64, 0);
        }
        None
    }

    let machine = read(
        HKEY_LOCAL_MACHINE,
        w!(r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
    );
    let user = read(HKEY_CURRENT_USER, w!("Environment"));
    let parts: Vec<String> = machine.into_iter().chain(user).collect();
    (!parts.is_empty()).then(|| parts.join(";"))
}

/// The user's PATH as their system has it: the login shell's (read once, it
/// is slow) or, on Windows, the registry's (read each time, it is quick).
fn system_path() -> Option<String> {
    #[cfg(windows)]
    {
        registry_path()
    }
    #[cfg(not(windows))]
    {
        static LOGIN: LazyLock<Option<String>> = LazyLock::new(login_shell_path);
        LOGIN.clone()
    }
}

/// Search folders in order: the system's PATH, our own PATH, install folders.
pub fn path_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let system = system_path();
    let own = std::env::var_os("PATH");
    let lists = system
        .as_deref()
        .map(std::env::split_paths)
        .into_iter()
        .flatten();
    let own_dirs = own
        .as_deref()
        .map(std::env::split_paths)
        .into_iter()
        .flatten();
    for dir in lists.chain(own_dirs).chain(extra_dirs()) {
        if !dir.as_os_str().is_empty() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

/// The PATH value for programs we start.
pub fn path_var() -> std::ffi::OsString {
    std::env::join_paths(path_dirs()).unwrap_or_default()
}

/// A program we start (compiler, git, gdb, Claude Code): with our PATH, and
/// on Windows without a console window. The release app has none of its own
/// (`windows_subsystem = "windows"`), so each console program would flash one
/// up: the compiler, for one, runs as you type.
pub fn command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let mut command = std::process::Command::new(program);
    command.env("PATH", path_var());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Start `command`. On Linux, starting a program that was just written can
/// fail with "Text file busy" while another process started at that moment
/// still holds the file open for writing: then try again for a moment.
pub fn spawn_retrying(command: &mut std::process::Command) -> std::io::Result<std::process::Child> {
    const ETXTBSY: i32 = 26;
    let mut tries = 0;
    loop {
        match command.spawn() {
            Err(e)
                if cfg!(target_os = "linux") && e.raw_os_error() == Some(ETXTBSY) && tries < 20 =>
            {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            result => return result,
        }
    }
}

/// Resolve it early (it runs the login shell) so the first build doesn't wait.
pub fn warm_up() {
    std::thread::spawn(|| {
        system_path();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn reads_the_registry_path() {
        let path = registry_path().expect("registry PATH");
        // Expanded: %SystemRoot% → C:\Windows.
        assert!(!path.contains("%SystemRoot%"), "{path}");
        assert!(path.to_lowercase().contains(r"\windows\system32"), "{path}");
        // A NUL would stop every program we start (Command refuses it).
        assert!(!path.contains('\0'));
    }

    #[cfg(unix)]
    #[test]
    fn path_includes_our_own_path_and_install_folders() {
        let dirs = path_dirs();
        assert!(dirs.contains(&PathBuf::from("/usr/bin")));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
        let unique: std::collections::HashSet<_> = dirs.iter().collect();
        assert_eq!(unique.len(), dirs.len(), "no duplicates");
    }

    #[cfg(unix)]
    #[test]
    fn reads_the_login_shell_path() {
        // In a normal dev environment SHELL is set and works.
        if std::env::var("SHELL").is_ok() {
            let path = login_shell_path().expect("login shell PATH");
            assert!(path.contains("/usr/bin"), "{path}");
        }
    }
}
