//! File I/O commands. Kept on the Rust side (instead of the fs plugin) so
//! the frontend only gets exactly the operations the editor needs.

use std::path::PathBuf;

#[tauri::command]
pub async fn read_file(path: PathBuf) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("read {}: {e}", path.display()))
}

#[tauri::command]
pub async fn write_file(path: PathBuf, contents: String) -> Result<(), String> {
    // Write to a sibling temp file, then rename, so a crash mid-write
    // can't truncate the original.
    let mut tmp = path.clone().into_os_string();
    tmp.push(".fractal-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, contents).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("save {}: {e}", path.display()))
}

#[derive(serde::Serialize)]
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
            Some(DirEntry { is_dir: path.is_dir(), name, path })
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}
