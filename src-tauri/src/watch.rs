//! Watches the open file for changes made by other programs.
//!
//! We watch the file's parent directory (so atomic "write temp + rename"
//! saves by other editors are seen), coalesce event bursts, and compare a
//! content hash against the last version the editor read or wrote. Our own
//! saves therefore never produce a notification.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};

/// Quiet period used to coalesce a burst of filesystem events into one check.
const SETTLE: Duration = Duration::from_millis(150);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum DiskState {
    Content(u64),
    Missing,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "lowercase")]
enum ChangeKind {
    Modified,
    Deleted,
    /// The file reappeared with the content the editor already has.
    Restored,
}

#[derive(Serialize, Clone)]
struct FileChanged {
    path: PathBuf,
    kind: ChangeKind,
}

#[derive(Default)]
struct Target {
    path: Option<PathBuf>,
    /// What the editor last read from / wrote to disk.
    known: Option<DiskState>,
    /// What we last told the frontend about (avoids repeat notifications).
    notified: Option<DiskState>,
}

pub struct FileWatcher {
    target: Arc<Mutex<Target>>,
    watcher: Mutex<RecommendedWatcher>,
    watched_dir: Mutex<Option<PathBuf>>,
}

pub fn hash_bytes(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

fn disk_state(path: &Path) -> DiskState {
    match std::fs::read(path) {
        Ok(bytes) => DiskState::Content(hash_bytes(&bytes)),
        Err(_) => DiskState::Missing,
    }
}

impl FileWatcher {
    pub fn new<R: Runtime>(app: AppHandle<R>) -> notify::Result<Self> {
        let (tx, rx) = mpsc::channel();
        let watcher = notify::recommended_watcher(tx)?;
        let target = Arc::new(Mutex::new(Target::default()));
        let thread_target = target.clone();
        std::thread::spawn(move || process_events(app, rx, thread_target));
        Ok(Self {
            target,
            watcher: Mutex::new(watcher),
            watched_dir: Mutex::new(None),
        })
    }

    /// Start watching `path` (or stop watching, with `None`).
    pub fn watch(&self, path: Option<PathBuf>) -> notify::Result<()> {
        let dir = path.as_deref().and_then(Path::parent).map(Path::to_path_buf);
        {
            let mut watched = self.watched_dir.lock().unwrap();
            if *watched != dir {
                let mut watcher = self.watcher.lock().unwrap();
                if let Some(old) = watched.take() {
                    let _ = watcher.unwatch(&old);
                }
                if let Some(new) = &dir {
                    watcher.watch(new, RecursiveMode::NonRecursive)?;
                }
                *watched = dir;
            }
        }
        let mut target = self.target.lock().unwrap();
        target.known = path.as_deref().map(disk_state);
        target.notified = None;
        target.path = path;
        Ok(())
    }

    /// Record that the editor and disk agree on `bytes` for `path` (after a read or write).
    pub fn record(&self, path: &Path, bytes: &[u8]) {
        let mut target = self.target.lock().unwrap();
        if target.path.as_deref() == Some(path) {
            target.known = Some(DiskState::Content(hash_bytes(bytes)));
            target.notified = None;
        }
    }
}

fn process_events<R: Runtime>(
    app: AppHandle<R>,
    rx: Receiver<notify::Result<notify::Event>>,
    target: Arc<Mutex<Target>>,
) {
    let concerns_target = |event: &notify::Result<notify::Event>| {
        let Ok(event) = event else { return false };
        let target = target.lock().unwrap();
        let Some(name) = target.path.as_deref().and_then(Path::file_name) else {
            return false;
        };
        event.paths.iter().any(|p| p.file_name() == Some(name))
    };

    while let Ok(first) = rx.recv() {
        let mut relevant = concerns_target(&first);
        while let Ok(event) = rx.recv_timeout(SETTLE) {
            relevant |= concerns_target(&event);
        }
        if !relevant {
            continue;
        }

        let mut target = target.lock().unwrap();
        let Some(path) = target.path.clone() else { continue };
        let now = disk_state(&path);
        if target.notified == Some(now) || (target.notified.is_none() && target.known == Some(now)) {
            continue;
        }
        let kind = match now {
            DiskState::Missing => ChangeKind::Deleted,
            _ if target.known == Some(now) => ChangeKind::Restored,
            _ => ChangeKind::Modified,
        };
        target.notified = Some(now);
        drop(target);
        let _ = app.emit("file-changed-on-disk", FileChanged { path, kind });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::Receiver;
    use tauri::Listener;

    /// Generous: FSEvents can take a moment to deliver.
    const WAIT: Duration = Duration::from_secs(3);

    struct Fixture {
        _app: tauri::App<tauri::test::MockRuntime>,
        watcher: FileWatcher,
        events: Receiver<String>,
        file: PathBuf,
    }

    fn fixture(name: &str) -> Fixture {
        let dir = std::env::temp_dir().join(format!("fractal-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("doc.txt");
        std::fs::write(&file, "one").unwrap();

        let app = tauri::test::mock_app();
        let (tx, events) = mpsc::channel();
        app.listen_any("file-changed-on-disk", move |e| {
            let _ = tx.send(e.payload().to_owned());
        });
        let watcher = FileWatcher::new(app.handle().clone()).unwrap();
        watcher.watch(Some(file.clone())).unwrap();
        // Let the watcher settle so the setup writes don't count.
        std::thread::sleep(Duration::from_millis(300));
        Fixture { _app: app, watcher, events, file }
    }

    fn next_kind(f: &Fixture) -> Option<String> {
        let payload = f.events.recv_timeout(WAIT).ok()?;
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        Some(v["kind"].as_str().unwrap().to_owned())
    }

    #[test]
    fn own_saves_are_ignored() {
        let f = fixture("own");
        f.watcher.record(&f.file, b"two");
        std::fs::write(&f.file, "two").unwrap();
        assert_eq!(next_kind(&f), None);
    }

    #[test]
    fn external_change_delete_and_restore() {
        let f = fixture("ext");

        std::fs::write(&f.file, "changed elsewhere").unwrap();
        assert_eq!(next_kind(&f).as_deref(), Some("modified"));

        std::fs::remove_file(&f.file).unwrap();
        assert_eq!(next_kind(&f).as_deref(), Some("deleted"));

        // Comes back with the content the editor knows: only "restored".
        std::fs::write(&f.file, "one").unwrap();
        assert_eq!(next_kind(&f).as_deref(), Some("restored"));
    }

    #[test]
    fn atomic_rename_saves_by_other_editors_are_seen() {
        let f = fixture("rename");
        let tmp = f.file.with_file_name(".doc.txt.swp");
        std::fs::write(&tmp, "saved by vim").unwrap();
        std::fs::rename(&tmp, &f.file).unwrap();
        assert_eq!(next_kind(&f).as_deref(), Some("modified"));
    }

    #[test]
    fn unrelated_files_are_ignored() {
        let f = fixture("other");
        std::fs::write(f.file.with_file_name("other.txt"), "x").unwrap();
        assert_eq!(next_kind(&f), None);
    }
}
