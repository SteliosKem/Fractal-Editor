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
    std::env::args_os()
        .skip(1)
        .filter_map(|arg| std::fs::canonicalize(arg).ok())
        .collect()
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
