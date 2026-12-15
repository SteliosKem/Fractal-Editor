//! File I/O commands. Kept on the Rust side (instead of the fs plugin) so
//! the frontend only gets exactly the operations the editor needs.

use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::text::{self, DecodeError, Encoding, LineEnding};
use crate::watch::FileWatcher;

#[derive(Serialize)]
pub struct LoadedFile {
    /// Contents with line endings normalized to `\n`.
    text: String,
    encoding: Encoding,
    line_ending: LineEnding,
}

#[tauri::command]
pub async fn read_file(
    path: PathBuf,
    watcher: State<'_, FileWatcher>,
) -> Result<LoadedFile, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let (decoded, encoding) = text::decode(&bytes).map_err(|e| match e {
        DecodeError::Binary => format!("{} looks like a binary file.", path.display()),
        DecodeError::InvalidUtf16 => format!("{} is not valid UTF-16.", path.display()),
    })?;
    watcher.record(&path, &bytes);
    let (text, line_ending) = text::normalize_line_endings(&decoded);
    Ok(LoadedFile {
        text,
        encoding,
        line_ending,
    })
}

#[tauri::command]
pub async fn write_file(
    path: PathBuf,
    contents: String,
    encoding: Encoding,
    line_ending: LineEnding,
    watcher: State<'_, FileWatcher>,
) -> Result<(), String> {
    let bytes = text::encode(&text::apply_line_ending(&contents, line_ending), encoding)
        .map_err(|e| format!("Can't save {}: {e}", path.display()))?;

    // Write to a sibling temp file, then rename, so a crash mid-write
    // can't truncate the original.
    let mut tmp = path.clone().into_os_string();
    tmp.push(".fractal-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, &bytes).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    // Record before the rename lands so the watcher recognizes our own save.
    watcher.record(&path, &bytes);
    std::fs::rename(&tmp, &path).map_err(|e| format!("save {}: {e}", path.display()))
}

/// Watch exactly these files (the open tabs) for external changes.
#[tauri::command]
pub fn watch_files(paths: Vec<PathBuf>, watcher: State<'_, FileWatcher>) {
    watcher.set_paths(paths);
}
