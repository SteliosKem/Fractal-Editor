//! Local history: earlier versions of the files edited here, kept outside
//! the project so there's something to go back to between commits.
//!
//! Every save adds a version (and the file as it was before the first one,
//! or before another program's change). Versions live in
//! `<app data>/history/<hash of the path>/`: one text file each, listed in
//! `index.json`. Auto-saves within a minute of each other become one version.
//! Each file keeps its newest versions; old ones go when the app starts.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::settings::SettingsStore;
use crate::text;

const INDEX: &str = "index.json";
/// Versions kept of one file.
const MAX_VERSIONS: usize = 50;
/// Larger texts aren't kept.
const MAX_BYTES: usize = 2 * 1024 * 1024;
/// Versions older than this are dropped at startup.
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Room for all versions of all files; the oldest go first (at startup).
const MAX_TOTAL_BYTES: u64 = 200 * 1024 * 1024;
/// Auto-saves this close to the first of a run replace it.
const MERGE_MS: u64 = 60_000;

/// Why a version was kept.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Saved,
    AutoSaved,
    /// As the file was before a save or another program's change.
    Before,
    /// Find and Replace in a file that wasn't open.
    Replaced,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    /// Its file name (without `.txt`), unique within the file's history.
    id: u64,
    /// Milliseconds since the Unix epoch.
    time: u64,
    source: Source,
    size: u64,
    /// For auto-saves: when the run this one ends started.
    #[serde(default)]
    since: u64,
}

#[derive(Serialize, Deserialize)]
struct Index {
    path: PathBuf,
    /// Oldest first.
    versions: Vec<Version>,
}

pub struct History {
    root: PathBuf,
    /// One change at a time (saves of several files can overlap).
    lock: Mutex<()>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The folder name for a path: FNV-1a, which (unlike the standard hasher)
/// stays the same between builds. Windows' paths ignore case.
fn key(path: &Path) -> String {
    let mut name = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        name = name.replace('/', "\\").to_lowercase();
    }
    let hash = name.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{hash:016x}")
}

fn read_index(dir: &Path) -> Option<Index> {
    serde_json::from_slice(&fs::read(dir.join(INDEX)).ok()?).ok()
}

fn write_index(dir: &Path, index: &Index) -> io::Result<()> {
    let tmp = dir.join("index.json.tmp");
    fs::write(&tmp, serde_json::to_vec(index)?)?;
    fs::rename(tmp, dir.join(INDEX))
}

fn version_file(dir: &Path, id: u64) -> PathBuf {
    dir.join(format!("{id}.txt"))
}

impl History {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            lock: Mutex::default(),
        }
    }

    fn dir(&self, path: &Path) -> PathBuf {
        self.root.join(key(path))
    }

    /// Keep `text` (with `\n` line endings) as the newest version of `path`,
    /// unless it's what the newest one already is.
    pub fn add(&self, path: &Path, text: &str, source: Source) -> io::Result<()> {
        self.add_at(path, text, source, now_ms())
    }

    fn add_at(&self, path: &Path, text: &str, source: Source, now: u64) -> io::Result<()> {
        if text.len() > MAX_BYTES {
            return Ok(());
        }
        let _guard = self.lock.lock().unwrap();
        let dir = self.dir(path);
        let mut index = read_index(&dir).unwrap_or(Index {
            path: path.to_path_buf(),
            versions: Vec::new(),
        });
        let last = index.versions.last().cloned();
        if let Some(last) = &last
            && last.size == text.len() as u64
            && fs::read(version_file(&dir, last.id)).is_ok_and(|t| t == text.as_bytes())
        {
            return Ok(());
        }
        fs::create_dir_all(&dir)?;
        // Another auto-save of the same run takes the place of the last one.
        let run = last.as_ref().filter(|l| {
            source == Source::AutoSaved
                && l.source == Source::AutoSaved
                && now.saturating_sub(l.since) < MERGE_MS
        });
        let version = Version {
            id: last.as_ref().map_or(1, |l| l.id + 1),
            time: now,
            source,
            size: text.len() as u64,
            since: run.map_or(now, |l| l.since),
        };
        fs::write(version_file(&dir, version.id), text)?;
        let mut dropped = Vec::new();
        if run.is_some() {
            dropped.extend(index.versions.pop());
        }
        index.versions.push(version);
        let extra = index.versions.len().saturating_sub(MAX_VERSIONS);
        dropped.extend(index.versions.drain(..extra));
        write_index(&dir, &index)?;
        for old in dropped {
            let _ = fs::remove_file(version_file(&dir, old.id));
        }
        Ok(())
    }

    /// The versions of `path`, newest first.
    pub fn versions(&self, path: &Path) -> Vec<Version> {
        let mut versions = read_index(&self.dir(path)).map_or(Vec::new(), |i| i.versions);
        versions.reverse();
        versions
    }

    pub fn text(&self, path: &Path, id: u64) -> io::Result<String> {
        fs::read_to_string(version_file(&self.dir(path), id))
    }

    /// `from` (a file or folder) is now `to`: its history follows.
    pub fn moved(&self, from: &Path, to: &Path) {
        let _guard = self.lock.lock().unwrap();
        for dir in self.dirs() {
            let Some(mut index) = read_index(&dir) else {
                continue;
            };
            let Ok(rest) = index.path.strip_prefix(from) else {
                continue;
            };
            let path = if rest.as_os_str().is_empty() {
                to.to_path_buf()
            } else {
                to.join(rest)
            };
            let target = self.dir(&path);
            // A file that was there before keeps its own history.
            if target != dir && target.exists() {
                continue;
            }
            index.path = path;
            if write_index(&dir, &index).is_ok() && target != dir {
                let _ = fs::rename(&dir, &target);
            }
        }
    }

    fn dirs(&self) -> Vec<PathBuf> {
        fs::read_dir(&self.root)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect()
    }

    /// Drop versions that are too old, and the oldest ones beyond the room
    /// there is for all.
    pub fn prune(&self) {
        self.prune_at(now_ms(), MAX_TOTAL_BYTES);
    }

    fn prune_at(&self, now: u64, room: u64) {
        let _guard = self.lock.lock().unwrap();
        let mut indexes: Vec<(PathBuf, Index)> = self
            .dirs()
            .into_iter()
            .filter_map(|dir| read_index(&dir).map(|index| (dir, index)))
            .collect();
        let mut all: Vec<(u64, u64)> = indexes
            .iter()
            .flat_map(|(_, i)| i.versions.iter().map(|v| (v.time, v.size)))
            .collect();
        all.sort_unstable_by_key(|v| std::cmp::Reverse(v.0));
        let mut oldest_kept = now.saturating_sub(MAX_AGE.as_millis() as u64);
        let mut used = 0;
        for (time, size) in all {
            used += size;
            if used > room {
                oldest_kept = oldest_kept.max(time + 1);
                break;
            }
        }
        for (dir, index) in &mut indexes {
            let (keep, drop): (Vec<_>, Vec<_>) = index
                .versions
                .drain(..)
                .partition(|v| v.time >= oldest_kept);
            if drop.is_empty() {
                continue;
            }
            if keep.is_empty() {
                let _ = fs::remove_dir_all(dir);
                continue;
            }
            index.versions = keep;
            if write_index(dir, index).is_ok() {
                for old in drop {
                    let _ = fs::remove_file(version_file(dir, old.id));
                }
            }
        }
    }
}

/// Keep what a save writes, and first what it replaces when that's new
/// here. A failure never gets in the way of the save itself.
pub fn record_save(
    history: &History,
    settings: &SettingsStore,
    path: &Path,
    before: Option<&[u8]>,
    after: &str,
    source: Source,
) {
    if !settings.current().local_history {
        return;
    }
    let before = before
        .and_then(|bytes| text::decode(bytes).ok())
        .map(|(t, _)| text::normalize_line_endings(&t).0);
    let kept = before
        .map_or(Ok(()), |t| history.add(path, &t, Source::Before))
        .and_then(|()| history.add(path, after, source));
    if let Err(e) = kept {
        eprintln!("local history: {}: {e}", path.display());
    }
}

/// The text of an open file that's about to be replaced by the disk's.
#[tauri::command]
pub async fn history_add(
    path: PathBuf,
    text: String,
    history: State<'_, History>,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    if !settings.current().local_history {
        return Ok(());
    }
    history
        .add(&path, &text, Source::Before)
        .map_err(|e| format!("local history: {e}"))
}

#[tauri::command]
pub async fn history_versions(
    path: PathBuf,
    history: State<'_, History>,
) -> Result<Vec<Version>, String> {
    Ok(history.versions(&path))
}

#[tauri::command]
pub async fn history_text(
    path: PathBuf,
    id: u64,
    history: State<'_, History>,
) -> Result<String, String> {
    history
        .text(&path, id)
        .map_err(|e| format!("This version can't be read: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn history(name: &str) -> History {
        let root = std::env::temp_dir().join(format!("fe-history-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        History::new(root)
    }

    fn texts(h: &History, path: &Path) -> Vec<String> {
        h.versions(path)
            .iter()
            .map(|v| h.text(path, v.id).unwrap())
            .collect()
    }

    #[test]
    fn keeps_versions_newest_first_without_repeats() {
        let h = history("order");
        let path = Path::new("/w/a.frc");
        h.add(path, "one", Source::Before).unwrap();
        h.add(path, "two", Source::Saved).unwrap();
        h.add(path, "two", Source::Saved).unwrap();
        assert_eq!(texts(&h, path), ["two", "one"]);
        assert!(h.versions(Path::new("/w/b.frc")).is_empty());
        let _ = fs::remove_dir_all(&h.root);
    }

    #[test]
    fn a_run_of_auto_saves_is_one_version_a_minute() {
        let h = history("merge");
        let path = Path::new("/w/a.frc");
        h.add_at(path, "start", Source::Before, 0).unwrap();
        for (text, time) in [("a", 1_000), ("ab", 30_000), ("abc", 60_500)] {
            h.add_at(path, text, Source::AutoSaved, time).unwrap();
        }
        assert_eq!(texts(&h, path), ["abc", "start"]);
        h.add_at(path, "abcd", Source::AutoSaved, 62_000).unwrap();
        assert_eq!(texts(&h, path), ["abcd", "abc", "start"]);
        // A save asked for is always its own version.
        h.add_at(path, "x", Source::Saved, 62_100).unwrap();
        h.add_at(path, "xy", Source::AutoSaved, 62_200).unwrap();
        assert_eq!(texts(&h, path).len(), 5);
        let _ = fs::remove_dir_all(&h.root);
    }

    #[test]
    fn limits_the_versions_of_a_file() {
        let h = history("limit");
        let path = Path::new("/w/a.frc");
        for i in 0..MAX_VERSIONS + 5 {
            h.add(path, &i.to_string(), Source::Saved).unwrap();
        }
        let kept = texts(&h, path);
        assert_eq!(kept.len(), MAX_VERSIONS);
        assert_eq!(kept.last().unwrap(), "5");
        // The dropped ones' files are gone too (the index is the other one).
        assert_eq!(fs::read_dir(h.dir(path)).unwrap().count(), MAX_VERSIONS + 1);
        let _ = fs::remove_dir_all(&h.root);
    }

    #[test]
    fn follows_renames_of_files_and_folders() {
        let h = history("move");
        let root = PathBuf::from(if cfg!(windows) { r"C:\w" } else { "/w" });
        let (old, new) = (root.join("old"), root.join("new"));
        h.add(&old.join("a.frc"), "a", Source::Saved).unwrap();
        h.add(&root.join("older.frc"), "o", Source::Saved).unwrap();
        h.moved(&old, &new);
        assert_eq!(texts(&h, &new.join("a.frc")), ["a"]);
        assert!(h.versions(&old.join("a.frc")).is_empty());
        assert_eq!(texts(&h, &root.join("older.frc")), ["o"]);
        h.moved(&root.join("older.frc"), &root.join("b.frc"));
        assert_eq!(texts(&h, &root.join("b.frc")), ["o"]);
        let _ = fs::remove_dir_all(&h.root);
    }

    #[test]
    fn prunes_old_versions_and_beyond_the_room() {
        let h = history("prune");
        let (a, b) = (Path::new("/w/a"), Path::new("/w/b"));
        let day = 24 * 60 * 60 * 1000;
        h.add_at(a, "ancient", Source::Saved, day).unwrap();
        h.add_at(b, "gone", Source::Saved, day).unwrap();
        h.add_at(a, "12345", Source::Saved, 39 * day).unwrap();
        h.add_at(a, "67890", Source::Saved, 40 * day).unwrap();
        h.prune_at(40 * day, 100);
        assert_eq!(texts(&h, a), ["67890", "12345"]);
        assert!(!h.dir(b).exists());
        h.prune_at(40 * day, 7);
        assert_eq!(texts(&h, a), ["67890"]);
        let _ = fs::remove_dir_all(&h.root);
    }
}
