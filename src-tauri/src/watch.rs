//! Watches the open files for changes made by other programs.
//!
//! We watch each file's parent directory (so atomic "write temp + rename"
//! saves by other editors are seen), coalesce event bursts, and compare a
//! content hash against the last version the editor read or wrote. Our own
//! saves therefore never produce a notification.

use std::collections::{HashMap, HashSet};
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

struct Target {
    /// Canonical parent directory, to match event paths (which may be canonical).
    dir: PathBuf,
    /// What the editor last read from / wrote to disk.
    known: DiskState,
    /// What we last told the frontend about (avoids repeat notifications).
    notified: Option<DiskState>,
}

type Targets = Arc<Mutex<HashMap<PathBuf, Target>>>;

pub struct FileWatcher {
    targets: Targets,
    watcher: Mutex<RecommendedWatcher>,
    watched_dirs: Mutex<HashSet<PathBuf>>,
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

fn canonical_parent(path: &Path) -> Option<PathBuf> {
    let parent = path.parent()?;
    Some(std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf()))
}

impl FileWatcher {
    pub fn new<R: Runtime>(app: AppHandle<R>) -> notify::Result<Self> {
        let (tx, rx) = mpsc::channel();
        let watcher = notify::recommended_watcher(tx)?;
        let targets = Targets::default();
        let thread_targets = targets.clone();
        std::thread::spawn(move || process_events(app, rx, thread_targets));
        Ok(Self {
            targets,
            watcher: Mutex::new(watcher),
            watched_dirs: Mutex::new(HashSet::new()),
        })
    }

    /// Watch exactly `paths`. Files already watched keep their state; new
    /// ones start from what's on disk now.
    pub fn set_paths(&self, paths: Vec<PathBuf>) {
        let dirs: HashSet<PathBuf> = paths
            .iter()
            .filter_map(|p| p.parent())
            .map(Path::to_path_buf)
            .collect();
        {
            let mut watched = self.watched_dirs.lock().unwrap();
            let mut watcher = self.watcher.lock().unwrap();
            for old in watched.difference(&dirs) {
                let _ = watcher.unwatch(old);
            }
            for new in dirs.difference(&watched.clone()) {
                // A folder that's gone can't be watched; its files show as deleted anyway.
                if watcher.watch(new, RecursiveMode::NonRecursive).is_ok() {
                    watched.insert(new.clone());
                }
            }
            watched.retain(|d| dirs.contains(d));
        }

        let mut targets = self.targets.lock().unwrap();
        targets.retain(|p, _| paths.contains(p));
        for path in paths {
            if let std::collections::hash_map::Entry::Vacant(slot) = targets.entry(path) {
                let Some(dir) = canonical_parent(slot.key()) else {
                    continue;
                };
                let known = disk_state(slot.key());
                slot.insert(Target {
                    dir,
                    known,
                    notified: None,
                });
            }
        }
    }

    /// Record that the editor and disk agree on `bytes` for `path` (after a read or write).
    pub fn record(&self, path: &Path, bytes: &[u8]) {
        if let Some(target) = self.targets.lock().unwrap().get_mut(path) {
            target.known = DiskState::Content(hash_bytes(bytes));
            target.notified = None;
        }
    }
}

/// Watched paths an event refers to.
fn affected(targets: &Targets, event: &notify::Result<notify::Event>) -> Vec<PathBuf> {
    let Ok(event) = event else { return Vec::new() };
    let targets = targets.lock().unwrap();
    let mut hits = Vec::new();
    for event_path in &event.paths {
        let Some(name) = event_path.file_name() else {
            continue;
        };
        let mut dir = None; // canonicalized lazily, only if a name matches
        for (path, target) in targets.iter() {
            if path.file_name() == Some(name)
                && dir
                    .get_or_insert_with(|| canonical_parent(event_path))
                    .as_ref()
                    == Some(&target.dir)
            {
                hits.push(path.clone());
            }
        }
    }
    hits
}

fn process_events<R: Runtime>(
    app: AppHandle<R>,
    rx: Receiver<notify::Result<notify::Event>>,
    targets: Targets,
) {
    while let Ok(first) = rx.recv() {
        let mut changed: HashSet<PathBuf> = affected(&targets, &first).into_iter().collect();
        while let Ok(event) = rx.recv_timeout(SETTLE) {
            changed.extend(affected(&targets, &event));
        }

        for path in changed {
            let now = disk_state(&path);
            let kind = {
                let mut targets = targets.lock().unwrap();
                let Some(target) = targets.get_mut(&path) else {
                    continue;
                };
                if target.notified == Some(now)
                    || (target.notified.is_none() && target.known == now)
                {
                    continue;
                }
                target.notified = Some(now);
                match now {
                    DiskState::Missing => ChangeKind::Deleted,
                    _ if target.known == now => ChangeKind::Restored,
                    _ => ChangeKind::Modified,
                }
            };
            let _ = app.emit("file-changed-on-disk", FileChanged { path, kind });
        }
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
        watcher.set_paths(vec![file.clone()]);
        // Let the watcher settle so the setup writes don't count.
        std::thread::sleep(Duration::from_millis(300));
        Fixture {
            _app: app,
            watcher,
            events,
            file,
        }
    }

    fn next_event(f: &Fixture) -> Option<(String, PathBuf)> {
        let payload = f.events.recv_timeout(WAIT).ok()?;
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        Some((v["kind"].as_str()?.to_owned(), v["path"].as_str()?.into()))
    }

    fn next_kind(f: &Fixture) -> Option<String> {
        next_event(f).map(|(kind, _)| kind)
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
    fn watches_several_files_in_different_folders() {
        let f = fixture("multi");
        let other_dir = f.file.parent().unwrap().join("sub");
        std::fs::create_dir_all(&other_dir).unwrap();
        let other = other_dir.join("doc.txt"); // same name, different folder
        std::fs::write(&other, "a").unwrap();
        f.watcher.set_paths(vec![f.file.clone(), other.clone()]);
        std::thread::sleep(Duration::from_millis(300));

        std::fs::write(&other, "b").unwrap();
        assert_eq!(next_event(&f), Some(("modified".into(), other.clone())));
        assert_eq!(
            next_event(&f),
            None,
            "the same-named file elsewhere must not fire"
        );

        // Dropping a file from the set stops its notifications.
        f.watcher.set_paths(vec![f.file.clone()]);
        std::fs::write(&other, "c").unwrap();
        assert_eq!(next_event(&f), None);
    }

    #[test]
    fn unrelated_files_are_ignored() {
        let f = fixture("other");
        std::fs::write(f.file.with_file_name("other.txt"), "x").unwrap();
        assert_eq!(next_kind(&f), None);
    }
}
