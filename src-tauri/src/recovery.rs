//! Crash recovery: periodic snapshots of unsaved buffers.
//!
//! Each app run owns a session directory under `<app data>/recovery/` and
//! holds an exclusive OS file lock on `<session>/lock` for its lifetime. A
//! clean exit deletes the session directory. On the next launch, any session
//! whose lock can be acquired belonged to a run that died (crash, kill, power
//! loss — the OS drops the lock), so its snapshots are offered for restore.
//! Sessions still locked belong to another running instance and are left alone.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::text::{Encoding, LineEnding};

const LOCK_FILE: &str = "lock";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Snapshot {
    /// Stable id of the buffer this snapshot belongs to.
    id: String,
    /// The file the buffer was editing, if any.
    path: Option<PathBuf>,
    text: String,
    encoding: Encoding,
    line_ending: LineEnding,
    /// Milliseconds since the Unix epoch; set when written.
    #[serde(default)]
    saved_at: u64,
}

#[derive(Serialize)]
pub struct Recovered {
    /// The snapshot file, passed back to `discard_recovered`.
    source: PathBuf,
    snapshot: Snapshot,
}

pub struct Recovery {
    root: PathBuf,
    session: PathBuf,
    /// Held for the life of the process; the OS releases it if we die.
    _lock: File,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Snapshot ids become file names, so only allow a safe alphabet.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

impl Recovery {
    pub fn new(root: PathBuf) -> io::Result<Self> {
        // Unique even for two stores created by one process in the same millisecond.
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let session = root.join(format!("{}-{}-{n}", now_ms(), std::process::id()));
        fs::create_dir_all(&session)?;
        let lock = File::create(session.join(LOCK_FILE))?;
        lock.try_lock().map_err(io::Error::other)?;
        Ok(Self {
            root,
            session,
            _lock: lock,
        })
    }

    pub fn write(&self, mut snapshot: Snapshot) -> io::Result<()> {
        if !valid_id(&snapshot.id) {
            return Err(io::Error::other("invalid snapshot id"));
        }
        snapshot.saved_at = now_ms();
        let target = self.session.join(format!("{}.json", snapshot.id));
        let tmp = target.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec(&snapshot)?)?;
        fs::rename(&tmp, &target)
    }

    pub fn delete(&self, id: &str) -> io::Result<()> {
        if !valid_id(id) {
            return Err(io::Error::other("invalid snapshot id"));
        }
        match fs::remove_file(self.session.join(format!("{id}.json"))) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    /// Session directories left behind by runs that are no longer alive.
    fn dead_sessions(&self) -> Vec<PathBuf> {
        let Ok(entries) = fs::read_dir(&self.root) else {
            return Vec::new();
        };
        entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|dir| dir.is_dir() && *dir != self.session)
            .filter(|dir| match File::open(dir.join(LOCK_FILE)) {
                // Acquiring the lock means its owner is gone (dropped right away).
                Ok(lock) => lock.try_lock().is_ok(),
                // No lock file: the session died while being created.
                Err(_) => true,
            })
            .collect()
    }

    /// Snapshots from dead sessions, newest first. Empty dead sessions are removed.
    pub fn recovered(&self) -> Vec<Recovered> {
        let mut found = Vec::new();
        for dir in self.dead_sessions() {
            let snapshots: Vec<Recovered> = fs::read_dir(&dir)
                .into_iter()
                .flatten()
                .filter_map(Result::ok)
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|ext| ext == "json"))
                .filter_map(|source| {
                    let snapshot = serde_json::from_slice(&fs::read(&source).ok()?).ok()?;
                    Some(Recovered { source, snapshot })
                })
                .collect();
            if snapshots.is_empty() {
                let _ = fs::remove_dir_all(&dir);
            }
            found.extend(snapshots);
        }
        found.sort_by_key(|r| std::cmp::Reverse(r.snapshot.saved_at));
        found
    }

    /// Delete one recovered snapshot (and its session once empty), or all of them.
    pub fn discard(&self, source: Option<&Path>) -> io::Result<()> {
        let Some(source) = source else {
            for dir in self.dead_sessions() {
                fs::remove_dir_all(dir)?;
            }
            return Ok(());
        };
        // Only ever delete snapshot files inside a dead session.
        let dir = source
            .parent()
            .filter(|dir| self.dead_sessions().iter().any(|d| d == dir));
        let Some(dir) = dir else {
            return Err(io::Error::other("not a recovered snapshot"));
        };
        if source.extension().is_none_or(|ext| ext != "json") {
            return Err(io::Error::other("not a recovered snapshot"));
        }
        fs::remove_file(source)?;
        let has_more = fs::read_dir(dir)?
            .filter_map(Result::ok)
            .any(|e| e.path().extension().is_some_and(|ext| ext == "json"));
        if !has_more {
            fs::remove_dir_all(dir)?;
        }
        Ok(())
    }

    /// Remove this session's snapshots (clean exit).
    pub fn cleanup(&self) {
        let _ = fs::remove_dir_all(&self.session);
    }
}

#[tauri::command]
pub fn write_snapshot(snapshot: Snapshot, recovery: State<'_, Recovery>) -> Result<(), String> {
    recovery
        .write(snapshot)
        .map_err(|e| format!("snapshot: {e}"))
}

#[tauri::command]
pub fn delete_snapshot(id: String, recovery: State<'_, Recovery>) -> Result<(), String> {
    recovery.delete(&id).map_err(|e| format!("snapshot: {e}"))
}

#[tauri::command]
pub fn list_recovered(recovery: State<'_, Recovery>) -> Vec<Recovered> {
    recovery.recovered()
}

#[tauri::command]
pub fn discard_recovered(
    source: Option<PathBuf>,
    recovery: State<'_, Recovery>,
) -> Result<(), String> {
    recovery
        .discard(source.as_deref())
        .map_err(|e| format!("recovery: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("fractal-recovery-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn snap(id: &str, text: &str) -> Snapshot {
        Snapshot {
            id: id.into(),
            path: Some("/tmp/a.txt".into()),
            text: text.into(),
            encoding: Encoding::Utf8,
            line_ending: LineEnding::Lf,
            saved_at: 0,
        }
    }

    #[test]
    fn crashed_session_is_recovered() {
        let root = root("crash");
        let crashed = Recovery::new(root.clone()).unwrap();
        crashed.write(snap("buf-1", "unsaved work")).unwrap();
        drop(crashed); // no cleanup(): simulates a crash; the OS lock is released

        let next = Recovery::new(root.clone()).unwrap();
        // Another test spawning a process right now briefly shares our file
        // descriptors (between fork and exec), and with them the dropped
        // session's lock: give that a moment to pass.
        let mut found = next.recovered();
        for _ in 0..50 {
            if !found.is_empty() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
            found = next.recovered();
        }
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].snapshot.text, "unsaved work");
        assert!(found[0].snapshot.saved_at > 0);

        next.discard(Some(&found[0].source)).unwrap();
        assert!(next.recovered().is_empty());
        // The dead session directory is gone too; only ours remains.
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    }

    #[test]
    fn live_session_is_not_recovered() {
        let root = root("live");
        let other = Recovery::new(root.clone()).unwrap();
        other.write(snap("buf-1", "still editing")).unwrap();

        let me = Recovery::new(root).unwrap();
        assert!(me.recovered().is_empty());
        drop(other);
    }

    #[test]
    fn clean_exit_leaves_nothing() {
        let root = root("clean");
        let first = Recovery::new(root.clone()).unwrap();
        first.write(snap("buf-1", "x")).unwrap();
        first.cleanup();
        drop(first);

        assert!(Recovery::new(root).unwrap().recovered().is_empty());
    }

    #[test]
    fn deleted_snapshot_is_not_recovered() {
        let root = root("deleted");
        let first = Recovery::new(root.clone()).unwrap();
        first.write(snap("buf-1", "x")).unwrap();
        first.delete("buf-1").unwrap();
        drop(first);

        assert!(Recovery::new(root).unwrap().recovered().is_empty());
    }

    #[test]
    fn discard_refuses_files_outside_dead_sessions() {
        let root = root("refuse");
        let me = Recovery::new(root).unwrap();
        let outside = std::env::temp_dir().join("fractal-not-a-snapshot.json");
        fs::write(&outside, "{}").unwrap();
        assert!(me.discard(Some(&outside)).is_err());
        assert!(outside.exists());
        let _ = fs::remove_file(outside);
    }

    #[test]
    fn rejects_unsafe_ids() {
        let me = Recovery::new(root("ids")).unwrap();
        assert!(me.write(snap("../escape", "x")).is_err());
        assert!(me.delete("a/b").is_err());
    }
}
