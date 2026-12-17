//! Paths the OS asked us to open (CLI args, Finder "Open With…").
//!
//! They can arrive before the webview is ready, so they're queued here and
//! the frontend drains the queue on startup and whenever `open-requested`
//! fires.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

#[derive(Default)]
pub struct PendingOpens(Mutex<Vec<PathBuf>>);

#[derive(Serialize)]
pub struct OpenRequest {
    path: PathBuf,
    is_dir: bool,
}

/// Existing paths given on the command line, made absolute.
pub fn paths_from_args() -> Vec<PathBuf> {
    let cwd = std::env::current_dir().unwrap_or_default();
    paths_from(std::env::args_os().skip(1), &cwd)
}

/// Existing paths among `args` (relative ones are taken from `cwd`), made
/// absolute. Flags (`-…`) are skipped.
pub fn paths_from<I, S>(args: I, cwd: &std::path::Path) -> Vec<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: Into<std::ffi::OsString>,
{
    args.into_iter()
        .map(Into::into)
        .filter(|arg| !arg.to_string_lossy().starts_with('-'))
        .filter_map(|arg| std::fs::canonicalize(cwd.join(arg)).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_relative_paths_and_skips_flags_and_missing_files() {
        let dir = std::env::temp_dir().join(format!("fe-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("main.frc"), "").unwrap();
        let found = paths_from(["main.frc", "--flag", "missing.frc"], &dir);
        assert_eq!(
            found,
            vec![std::fs::canonicalize(dir.join("main.frc")).unwrap()]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

pub fn queue<R: Runtime>(app: &AppHandle<R>, paths: impl IntoIterator<Item = PathBuf>) {
    let state = app.state::<PendingOpens>();
    let added = {
        let mut pending = state.0.lock().unwrap();
        let before = pending.len();
        pending.extend(paths);
        pending.len() > before
    };
    if added {
        let _ = app.emit("open-requested", ());
    }
}

/// Paths dropped onto the window from Finder / Explorer: open them like
/// "Open With…" (folders become the workspace, files open in tabs).
#[tauri::command]
pub fn open_dropped<R: Runtime>(app: AppHandle<R>, paths: Vec<PathBuf>) {
    queue(
        &app,
        paths
            .into_iter()
            .filter_map(|p| std::fs::canonicalize(p).ok()),
    );
}

#[tauri::command]
pub fn take_pending_opens(state: State<'_, PendingOpens>) -> Vec<OpenRequest> {
    std::mem::take(&mut *state.0.lock().unwrap())
        .into_iter()
        .map(|path| OpenRequest {
            is_dir: path.is_dir(),
            path,
        })
        .collect()
}
