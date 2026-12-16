//! The environment for programs we start (compiler, builds, runs).
//!
//! Apps launched from Finder get a minimal PATH (`/usr/bin:/bin:…`), so
//! tools installed with Homebrew etc. — the compiler, and the `nasm` / `gcc`
//! it calls — wouldn't be found. Like VS Code, we ask the user's login shell
//! for its PATH once and use that, plus the usual install folders.

use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

const MARKER: &str = "__FRACTAL_EDITOR_PATH__";
const SHELL_TIMEOUT: Duration = Duration::from_secs(4);

/// PATH from `$SHELL -ilc`, or `None` if it can't be read in time.
fn login_shell_path() -> Option<String> {
    if cfg!(windows) {
        return None;
    }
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

/// Search folders in order: login shell PATH, our own PATH, install folders.
pub fn path_dirs() -> &'static [PathBuf] {
    static DIRS: LazyLock<Vec<PathBuf>> = LazyLock::new(|| {
        let mut dirs: Vec<PathBuf> = Vec::new();
        let login = login_shell_path();
        let own = std::env::var_os("PATH");
        let lists = login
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
    });
    &DIRS
}

/// The PATH value for programs we start.
pub fn path_var() -> std::ffi::OsString {
    std::env::join_paths(path_dirs()).unwrap_or_default()
}

/// Resolve it early (it runs the login shell) so the first build doesn't wait.
pub fn warm_up() {
    std::thread::spawn(|| {
        path_dirs();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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
