//! File I/O commands. Kept on the Rust side (instead of the fs plugin) so
//! the frontend only gets exactly the operations the editor needs.

use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::history::{self, History, Source};
use crate::settings::SettingsStore;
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

#[allow(clippy::too_many_arguments)] // three are the app's state, not the caller's
#[tauri::command]
pub async fn write_file(
    path: PathBuf,
    contents: String,
    encoding: Encoding,
    line_ending: LineEnding,
    auto: Option<bool>,
    watcher: State<'_, FileWatcher>,
    history: State<'_, History>,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let bytes = text::encode(&text::apply_line_ending(&contents, line_ending), encoding)
        .map_err(|e| format!("Can't save {}: {e}", path.display()))?;

    let before = std::fs::read(&path).ok();
    // Write to a sibling temp file, then rename, so a crash mid-write
    // can't truncate the original.
    let mut tmp = path.clone().into_os_string();
    tmp.push(".fractal-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, &bytes).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    // Record before the rename lands so the watcher recognizes our own save.
    watcher.record(&path, &bytes);
    std::fs::rename(&tmp, &path).map_err(|e| format!("save {}: {e}", path.display()))?;
    let source = if auto == Some(true) {
        Source::AutoSaved
    } else {
        Source::Saved
    };
    history::record_save(
        &history,
        &settings,
        &path,
        before.as_deref(),
        &contents,
        source,
    );
    Ok(())
}

/// A picture for the image viewer or a Markdown preview.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    media_type: &'static str,
    /// Base64.
    data: String,
    size: usize,
}

/// Largest picture shown.
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;

fn image_type(path: &std::path::Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

#[tauri::command]
pub async fn read_image(path: PathBuf) -> Result<Image, String> {
    use base64::Engine;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let media_type =
        image_type(&path).ok_or_else(|| format!("{name} isn't an image the editor can show."))?;
    let unreadable = |e: std::io::Error| format!("Couldn't read {name}: {e}");
    if std::fs::metadata(&path).map_err(unreadable)?.len() > MAX_IMAGE_BYTES {
        return Err(format!("{name} is too large to show (over 64 MB)."));
    }
    let bytes = std::fs::read(&path).map_err(unreadable)?;
    Ok(Image {
        media_type,
        size: bytes.len(),
        data: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// A web or mail address that's safe as a program's argument.
fn web_address(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    ["http://", "https://", "mailto:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme) && url.len() > scheme.len())
        && !url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '<' | '>' | '\\'))
}

/// Open a link from a preview in the default browser.
#[tauri::command]
pub async fn open_url(url: String) -> Result<(), String> {
    if !web_address(&url) {
        return Err(format!("“{url}” isn't a web address."));
    }
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        // Not `cmd /c start`, which would act on an & in the address.
        let mut command = std::process::Command::new("rundll32");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(&url)
        .status()
        .map(|_| ())
        .map_err(|e| format!("Couldn't open {url}: {e}"))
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

fn rename_entry(path: &std::path::Path, name: &str) -> Result<PathBuf, String> {
    if let Some(problem) = invalid_name(name) {
        return Err(problem.into());
    }
    let (Some(dir), Some(old_name)) = (path.parent(), path.file_name()) else {
        return Err(format!("Can't rename {}.", path.display()));
    };
    let target = dir.join(name);
    if target == path {
        return Ok(target);
    }
    // On case-insensitive file systems "a.txt" → "A.txt" finds itself; allow that.
    let case_only = old_name.to_string_lossy().to_lowercase() == name.to_lowercase();
    if !case_only && target.symlink_metadata().is_ok() {
        return Err(format!("“{name}” already exists."));
    }
    std::fs::rename(path, &target)
        .map(|_| target)
        .map_err(|e| format!("Couldn't rename to “{name}”: {e}"))
}

/// Rename a file or folder in place; resolves to its new path.
#[tauri::command]
pub async fn rename_path(
    path: PathBuf,
    name: String,
    history: State<'_, History>,
) -> Result<PathBuf, String> {
    let to = rename_entry(&path, &name)?;
    history.moved(&path, &to);
    Ok(to)
}

fn move_entry(path: &std::path::Path, dir: &std::path::Path) -> Result<PathBuf, String> {
    let Some(name) = path.file_name() else {
        return Err(format!("Can't move {}.", path.display()));
    };
    let display = name.to_string_lossy();
    if !dir.is_dir() {
        return Err(format!("{} is not a folder.", dir.display()));
    }
    // A folder can't go inside itself (compare real paths, so symlinks can't sneak it in).
    let real = |p: &std::path::Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    if real(dir).starts_with(real(path)) {
        return Err(format!("“{display}” can't be moved into itself."));
    }
    let target = dir.join(name);
    if path.parent() == Some(dir) {
        return Ok(target); // already there
    }
    if target.symlink_metadata().is_ok() {
        return Err(format!("“{display}” already exists in {}.", dir.display()));
    }
    std::fs::rename(path, &target)
        .map(|_| target)
        .map_err(|e| format!("Couldn't move “{display}”: {e}"))
}

/// Move a file or folder into `dir`, keeping its name; resolves to the new path.
#[tauri::command]
pub async fn move_path(
    path: PathBuf,
    dir: PathBuf,
    history: State<'_, History>,
) -> Result<PathBuf, String> {
    let to = move_entry(&path, &dir)?;
    history.moved(&path, &to);
    Ok(to)
}

/// Move a file or folder to the Trash / Recycle Bin.
#[tauri::command]
pub async fn trash_path(path: PathBuf) -> Result<(), String> {
    #[allow(unused_mut)]
    let mut trash = trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        // The default asks Finder via AppleScript, which prompts for automation access.
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        trash.set_delete_method(DeleteMethod::NsFileManager);
    }
    trash
        .delete(&path)
        .map_err(|e| format!("Couldn't move {} to the Trash: {e}", path.display()))
}

/// Show a file or folder in Finder / Explorer / the file manager.
#[tauri::command]
pub async fn reveal_path(path: PathBuf) -> Result<(), String> {
    use std::process::Command;
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg("-R").arg(&path).status();
    #[cfg(target_os = "windows")]
    let result = Command::new("explorer")
        .arg(format!("/select,{}", path.display()))
        .status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let result = Command::new("xdg-open")
        .arg(path.parent().unwrap_or(&path))
        .status();
    result
        .map(|_| ())
        .map_err(|e| format!("Couldn't reveal {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_images_only() {
        let dir = temp("image");
        std::fs::write(dir.join("a.PNG"), [0x89, b'P', b'N', b'G']).unwrap();
        std::fs::write(dir.join("a.txt"), "hi").unwrap();
        let read = |name: &str| tauri::async_runtime::block_on(read_image(dir.join(name)));
        let image = read("a.PNG").unwrap();
        assert_eq!((image.media_type, image.size), ("image/png", 4));
        assert_eq!(image.data, "iVBORw==");
        assert!(read("a.txt").unwrap_err().contains("isn't an image"));
        assert!(read("none.png").unwrap_err().contains("Couldn't read"));
    }

    #[test]
    fn opens_only_web_addresses() {
        for good in [
            "https://example.com/a?b=c&d",
            "HTTP://x.org",
            "mailto:a@b.c",
        ] {
            assert!(web_address(good), "{good}");
        }
        for bad in [
            "https://",
            "file:///C:/Windows/notepad.exe",
            "C:\\Windows\\notepad.exe",
            "javascript:alert(1)",
            "https://a b",
            "https://a\"b",
        ] {
            assert!(!web_address(bad), "{bad}");
        }
    }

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

    #[test]
    fn renames_files_and_folders() {
        let dir = temp("rename");
        std::fs::write(dir.join("a.txt"), "x").unwrap();
        let renamed = rename_entry(&dir.join("a.txt"), "b.txt").unwrap();
        assert_eq!(renamed, dir.join("b.txt"));
        assert_eq!(std::fs::read_to_string(&renamed).unwrap(), "x");
        std::fs::create_dir(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/inner.rs"), "y").unwrap();
        let moved = rename_entry(&dir.join("src"), "lib").unwrap();
        assert!(moved.join("inner.rs").is_file());
    }

    #[test]
    fn rename_never_replaces_another_file() {
        let dir = temp("rename-clash");
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        std::fs::write(dir.join("b.txt"), "b").unwrap();
        assert!(
            rename_entry(&dir.join("a.txt"), "b.txt")
                .unwrap_err()
                .contains("already exists")
        );
        assert_eq!(std::fs::read_to_string(dir.join("b.txt")).unwrap(), "b");
        assert!(rename_entry(&dir.join("a.txt"), "../escape.txt").is_err());
    }

    #[test]
    fn rename_can_change_only_the_case() {
        let dir = temp("rename-case");
        std::fs::write(dir.join("readme.md"), "r").unwrap();
        let renamed = rename_entry(&dir.join("readme.md"), "README.md").unwrap();
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["README.md"]);
        assert_eq!(renamed, dir.join("README.md"));
    }

    #[test]
    fn moves_into_folders() {
        let dir = temp("move");
        std::fs::create_dir_all(dir.join("src/nested")).unwrap();
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        let moved = move_entry(&dir.join("a.txt"), &dir.join("src")).unwrap();
        assert_eq!(moved, dir.join("src/a.txt"));
        assert_eq!(std::fs::read_to_string(&moved).unwrap(), "a");
        // Folders move with their contents.
        let folder = move_entry(&dir.join("src/nested"), &dir).unwrap();
        assert!(folder.is_dir() && !dir.join("src/nested").exists());
    }

    #[test]
    fn move_refuses_into_itself_and_onto_existing() {
        let dir = temp("move-bad");
        std::fs::create_dir_all(dir.join("src/inner")).unwrap();
        std::fs::create_dir_all(dir.join("other")).unwrap();
        std::fs::write(dir.join("a.txt"), "mine").unwrap();
        std::fs::write(dir.join("other/a.txt"), "theirs").unwrap();
        assert!(
            move_entry(&dir.join("src"), &dir.join("src/inner"))
                .unwrap_err()
                .contains("into itself")
        );
        assert!(move_entry(&dir.join("src"), &dir.join("src")).is_err());
        assert!(
            move_entry(&dir.join("a.txt"), &dir.join("other"))
                .unwrap_err()
                .contains("already exists")
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("other/a.txt")).unwrap(),
            "theirs"
        );
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "mine");
    }
}
