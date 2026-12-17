//! The open folder: gitignore-aware listing, a recursive watcher that tells
//! the frontend which directories changed, and a cached file index for
//! Open Quickly and Find in Workspace.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::{Match, WalkBuilder};
use notify::event::{EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime, State};

/// Coalesce bursts (git checkout, npm install) into one refresh.
const SETTLE: Duration = Duration::from_millis(200);
/// Above this many changed directories, tell the frontend to refresh everything.
const MAX_REPORTED_DIRS: usize = 200;
/// Cap on indexed files, so a huge folder can't stall the app.
pub const MAX_INDEXED_FILES: usize = 200_000;

/// Never shown, indexed or searched.
const HIDDEN: &[&str] = &[".git", ".DS_Store"];

#[derive(Default)]
struct Inner {
    root: Option<PathBuf>,
    /// Workspace-relative file paths ('/'-separated); `None` = needs rebuilding.
    files: Option<Arc<Vec<String>>>,
}

#[derive(Default)]
pub struct Workspace {
    inner: Arc<Mutex<Inner>>,
    /// Dropping the watcher ends its event thread.
    watcher: Mutex<Option<RecommendedWatcher>>,
}

#[derive(Serialize, Clone)]
struct WorkspaceChanged {
    /// Directories whose listing may have changed; empty with `all` set.
    dirs: Vec<PathBuf>,
    all: bool,
}

impl Workspace {
    pub fn root(&self) -> Option<PathBuf> {
        self.inner.lock().unwrap().root.clone()
    }

    pub fn set_root<R: Runtime>(
        &self,
        app: AppHandle<R>,
        root: Option<PathBuf>,
    ) -> Result<(), String> {
        *self.watcher.lock().unwrap() = None;
        *self.inner.lock().unwrap() = Inner {
            root: root.clone(),
            files: None,
        };
        let Some(root) = root else { return Ok(()) };

        let (tx, rx) = mpsc::channel();
        let mut watcher = notify::recommended_watcher(tx).map_err(|e| e.to_string())?;
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(|e| format!("watch {}: {e}", root.display()))?;
        *self.watcher.lock().unwrap() = Some(watcher);

        let inner = self.inner.clone();
        let canonical = std::fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
        std::thread::spawn(move || process_events(app, rx, inner, root, canonical));

        // Warm the index so the first Open Quickly is instant.
        let inner = self.inner.clone();
        std::thread::spawn(move || {
            let _ = files(&inner);
        });
        Ok(())
    }

    /// Workspace-relative paths of every non-ignored file (cached).
    pub fn files(&self) -> Option<(PathBuf, Arc<Vec<String>>)> {
        files(&self.inner)
    }
}

fn files(inner: &Mutex<Inner>) -> Option<(PathBuf, Arc<Vec<String>>)> {
    let root = {
        let inner = inner.lock().unwrap();
        let root = inner.root.clone()?;
        if let Some(files) = &inner.files {
            return Some((root, files.clone()));
        }
        root
    };
    // Walk without holding the lock.
    let list = Arc::new(index_files(&root));
    let mut inner = inner.lock().unwrap();
    if inner.root.as_ref() != Some(&root) {
        return None; // workspace changed meanwhile
    }
    inner.files = Some(list.clone());
    Some((root, list))
}

/// A gitignore-respecting walker over the workspace (used by index and search).
pub fn walker(root: &Path) -> ignore::Walk {
    WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|e| !HIDDEN.iter().any(|h| e.file_name() == *h))
        .build()
}

fn index_files(root: &Path) -> Vec<String> {
    let mut files: Vec<String> = walker(root)
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .filter_map(|e| {
            let rel = e.path().strip_prefix(root).ok()?;
            Some(rel.to_string_lossy().replace('\\', "/"))
        })
        .take(MAX_INDEXED_FILES)
        .collect();
    files.sort();
    files
}

fn process_events<R: Runtime>(
    app: AppHandle<R>,
    rx: Receiver<notify::Result<notify::Event>>,
    inner: Arc<Mutex<Inner>>,
    root: PathBuf,
    canonical_root: PathBuf,
) {
    // Event paths may be canonical (/private/var/…); report them under the root we were given.
    let to_root = |p: &Path| -> Option<PathBuf> {
        if let Ok(rel) = p.strip_prefix(&canonical_root) {
            Some(root.join(rel))
        } else if p.starts_with(&root) {
            Some(p.to_path_buf())
        } else {
            None
        }
    };

    while let Ok(first) = rx.recv() {
        let mut dirs = BTreeSet::new();
        let mut all = false;
        // Anything that could change `git status`: edits, and .git itself
        // (index, HEAD, refs) — but not its object store or lock files.
        let mut repo = false;
        let mut collect = |event: notify::Result<notify::Event>| {
            let Ok(event) = event else {
                all = true; // e.g. the OS dropped events: rescan
                return;
            };
            if !matches!(event.kind, EventKind::Access(_)) {
                repo |= event.paths.iter().any(|p| {
                    let s = p.to_string_lossy();
                    !(s.contains("/.git/objects/")
                        || s.ends_with(".lock")
                        || s.contains("/.git/logs/"))
                });
            }
            // Content edits don't change any listing.
            if matches!(
                event.kind,
                EventKind::Access(_)
                    | EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_))
            ) {
                return;
            }
            for path in &event.paths {
                let Some(path) = to_root(path) else { continue };
                if path
                    .components()
                    .any(|c| HIDDEN.iter().any(|h| c.as_os_str() == *h))
                {
                    continue;
                }
                if let Some(parent) = path.parent() {
                    dirs.insert(parent.to_path_buf());
                }
            }
        };
        collect(first);
        while let Ok(event) = rx.recv_timeout(SETTLE) {
            collect(event);
        }
        if repo || all {
            let _ = app.emit("repo-changed", ());
        }
        if dirs.is_empty() && !all {
            continue;
        }

        inner.lock().unwrap().files = None; // rebuilt lazily on next use
        let all = all || dirs.len() > MAX_REPORTED_DIRS;
        let dirs = if all {
            Vec::new()
        } else {
            dirs.into_iter().collect()
        };
        let _ = app.emit("workspace-changed", WorkspaceChanged { dirs, all });
    }
}

// ---------- Directory listing ----------

#[derive(Serialize)]
pub struct DirEntry {
    name: String,
    path: PathBuf,
    is_dir: bool,
    /// Matched by a .gitignore (shown dimmed, excluded from search).
    ignored: bool,
}

/// The .gitignore files that apply inside `dir`, deepest first.
fn ignore_matchers(root: &Path, dir: &Path) -> Vec<Gitignore> {
    let Ok(rel) = dir.strip_prefix(root) else {
        return Vec::new();
    };
    let mut ancestors = vec![root.to_path_buf()];
    let mut current = root.to_path_buf();
    for part in rel.components() {
        current.push(part);
        ancestors.push(current.clone());
    }
    ancestors
        .iter()
        .rev()
        .filter_map(|dir| {
            let file = dir.join(".gitignore");
            if !file.is_file() {
                return None;
            }
            let mut builder = GitignoreBuilder::new(dir);
            builder.add(file);
            builder.build().ok()
        })
        .collect()
}

fn is_ignored(matchers: &[Gitignore], path: &Path, is_dir: bool) -> bool {
    for m in matchers {
        match m.matched_path_or_any_parents(path, is_dir) {
            Match::Ignore(_) => return true,
            Match::Whitelist(_) => return false,
            Match::None => {}
        }
    }
    false
}

pub fn list(root: Option<&Path>, path: &Path) -> Result<Vec<DirEntry>, String> {
    let read = std::fs::read_dir(path).map_err(|e| format!("list {}: {e}", path.display()))?;
    let matchers = root.map(|r| ignore_matchers(r, path)).unwrap_or_default();
    let mut entries: Vec<DirEntry> = read
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if HIDDEN.contains(&name.as_str()) {
                return None;
            }
            let path = entry.path();
            let is_dir = path.is_dir();
            let ignored = is_ignored(&matchers, &path, is_dir);
            Some(DirEntry {
                name,
                path,
                is_dir,
                ignored,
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

// ---------- Commands ----------

#[tauri::command]
pub fn set_workspace<R: Runtime>(
    app: AppHandle<R>,
    root: Option<PathBuf>,
    workspace: State<'_, Workspace>,
) -> Result<(), String> {
    workspace.set_root(app, root)
}

/// One level of a directory, folders first, then case-insensitive by name.
#[tauri::command]
pub async fn list_dir(
    path: PathBuf,
    workspace: State<'_, Workspace>,
) -> Result<Vec<DirEntry>, String> {
    list(workspace.root().as_deref(), &path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tree(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("fractal-ws-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for dir in ["src/nested", "target/debug", "node_modules/pkg", ".git"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        for file in [
            "src/main.rs",
            "src/nested/deep.rs",
            "src/nested/keep.log",
            "src/nested/skip.log",
            "target/debug/app",
            "node_modules/pkg/index.js",
            "README.md",
            ".env",
            ".git/HEAD",
        ] {
            fs::write(root.join(file), "x").unwrap();
        }
        fs::write(
            root.join(".gitignore"),
            "target/\nnode_modules\n.env\n*.log\n",
        )
        .unwrap();
        fs::write(root.join("src/nested/.gitignore"), "!keep.log\n").unwrap();
        root
    }

    fn names(entries: &[DirEntry]) -> Vec<(String, bool)> {
        entries
            .iter()
            .map(|e| (e.name.clone(), e.ignored))
            .collect()
    }

    #[test]
    fn listing_flags_ignored_entries_and_hides_git() {
        let root = tree("list");
        let entries = list(Some(&root), &root).unwrap();
        assert_eq!(
            names(&entries),
            [
                ("node_modules".into(), true),
                ("src".into(), false),
                ("target".into(), true),
                (".env".into(), true),
                (".gitignore".into(), false),
                ("README.md".into(), false),
            ]
        );
    }

    #[test]
    fn nested_gitignore_can_whitelist() {
        let root = tree("nested");
        let entries = list(Some(&root), &root.join("src/nested")).unwrap();
        assert_eq!(
            names(&entries),
            [
                (".gitignore".into(), false),
                ("deep.rs".into(), false),
                ("keep.log".into(), false),
                ("skip.log".into(), true),
            ]
        );
    }

    #[test]
    fn children_of_ignored_dirs_are_ignored() {
        let root = tree("parents");
        let entries = list(Some(&root), &root.join("target/debug")).unwrap();
        assert_eq!(names(&entries), [("app".into(), true)]);
    }

    #[test]
    fn index_skips_ignored_and_git() {
        let root = tree("index");
        assert_eq!(
            index_files(&root),
            [
                ".gitignore",
                "README.md",
                "src/main.rs",
                "src/nested/.gitignore",
                "src/nested/deep.rs",
                "src/nested/keep.log"
            ]
        );
    }
}
