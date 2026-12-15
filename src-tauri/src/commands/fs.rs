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

#[derive(Serialize)]
pub struct DirEntry {
    name: String,
    path: PathBuf,
    is_dir: bool,
}

/// Names never shown in the file tree.
const HIDDEN: &[&str] = &[".git", ".DS_Store"];

/// One level of a directory, folders first, then case-insensitive by name.
#[tauri::command]
pub async fn list_dir(path: PathBuf) -> Result<Vec<DirEntry>, String> {
    let read = std::fs::read_dir(&path).map_err(|e| format!("list {}: {e}", path.display()))?;
    let mut entries: Vec<DirEntry> = read
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if HIDDEN.contains(&name.as_str()) {
                return None;
            }
            let path = entry.path();
            Some(DirEntry {
                is_dir: path.is_dir(),
                name,
                path,
            })
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}
