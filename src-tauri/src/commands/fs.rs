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

/// Refuse to load files larger than this into the editor at all.
const MAX_OPEN_BYTES: u64 = 512 * 1024 * 1024;

/// Size in bytes, so the frontend can warn before opening a large file.
#[tauri::command]
pub async fn file_size(path: PathBuf) -> Result<u64, String> {
    std::fs::metadata(&path)
        .map(|m| m.len())
        .map_err(|e| format!("read {}: {e}", path.display()))
}

#[tauri::command]
pub async fn read_file(
    path: PathBuf,
    watcher: State<'_, FileWatcher>,
) -> Result<LoadedFile, String> {
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > MAX_OPEN_BYTES) {
        return Err(format!(
            "{} is too large to open (over {} MB).",
            path.display(),
            MAX_OPEN_BYTES / 1024 / 1024
        ));
    }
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

/// Why `name` can't be used for a new file or folder, if it can't.
pub fn invalid_name(name: &str) -> Option<&'static str> {
    if name.trim().is_empty() {
        Some("A name is required.")
    } else if name == "." || name == ".." {
        Some("That name is reserved.")
    } else if name.contains(['/', '\\', '\0']) {
        Some("Names can't contain slashes.")
    } else {
        None
    }
}

fn create_entry(dir: &std::path::Path, name: &str, folder: bool) -> Result<PathBuf, String> {
    if let Some(problem) = invalid_name(name) {
        return Err(problem.into());
    }
    if !dir.is_dir() {
        return Err(format!("{} is not a folder.", dir.display()));
    }
    let path = dir.join(name);
    let result = if folder {
        std::fs::create_dir(&path)
    } else {
        // create_new: never truncate an existing file.
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map(drop)
    };
    result.map(|_| path).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => format!("“{name}” already exists."),
        _ => format!("Couldn't create “{name}”: {e}"),
    })
}

/// Create an empty file `name` in `dir`; fails if it already exists.
#[tauri::command]
pub async fn create_file(dir: PathBuf, name: String) -> Result<PathBuf, String> {
    create_entry(&dir, &name, false)
}

/// Create folder `name` in `dir`; fails if it already exists.
#[tauri::command]
pub async fn create_folder(dir: PathBuf, name: String) -> Result<PathBuf, String> {
    create_entry(&dir, &name, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("fractal-create-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_files_and_folders() {
        let dir = temp("ok");
        let file = create_entry(&dir, "main.fr", false).unwrap();
        assert!(file.is_file());
        let folder = create_entry(&dir, "lib", true).unwrap();
        assert!(folder.is_dir());
    }

    #[test]
    fn never_overwrites() {
        let dir = temp("exists");
        std::fs::write(dir.join("a.txt"), "keep me").unwrap();
        assert!(
            create_entry(&dir, "a.txt", false)
                .unwrap_err()
                .contains("already exists")
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).unwrap(),
            "keep me"
        );
        assert!(create_entry(&dir, "a.txt", true).is_err());
    }

    #[test]
    fn rejects_bad_names() {
        let dir = temp("bad");
        for name in ["", "  ", ".", "..", "a/b", "..\\x"] {
            assert!(
                create_entry(&dir, name, false).is_err(),
                "{name:?} should be rejected"
            );
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    }
}
