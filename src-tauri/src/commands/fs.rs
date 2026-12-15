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
