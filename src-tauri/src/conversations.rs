//! Saved agent conversations, so they survive a restart.
//!
//! Each conversation is one JSON file in `<app data>/conversations/`:
//! `{ id, workspace, title, updatedAt, data }`, where `data` is the
//! frontend's transcript (opaque here). Claude Code keeps its own copy of the
//! conversation for `--resume`; this is what the panel shows.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tauri::State;

/// Keep at most this many conversations (oldest are removed).
const KEEP: usize = 200;

pub struct Conversations {
    dir: PathBuf,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    id: String,
    workspace: Option<String>,
    title: String,
    updated_at: u64,
    data: Box<RawValue>,
}

/// One entry in the history list (without the transcript).
#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    id: String,
    workspace: Option<String>,
    title: String,
    updated_at: u64,
}

/// Ids name files, so only allow plain characters.
fn valid_id(id: &str) -> Result<(), String> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        Ok(())
    } else {
        Err(format!("Invalid conversation id: {id:?}"))
    }
}

impl Conversations {
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&dir)?;
        Ok(Self { dir })
    }

    fn path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.json"))
    }

    fn summaries(&self) -> Vec<Summary> {
        let Ok(entries) = std::fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut out: Vec<Summary> = entries
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| read_summary(&e.path()))
            .collect();
        out.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
        out
    }

    pub fn list(&self, workspace: Option<&str>) -> Vec<Summary> {
        self.summaries()
            .into_iter()
            .filter(|s| s.workspace.as_deref() == workspace)
            .collect()
    }

    pub fn load(&self, id: &str) -> Result<Option<String>, String> {
        valid_id(id)?;
        match std::fs::read_to_string(self.path(id)) {
            Ok(text) => {
                let stored: Stored = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                Ok(Some(stored.data.get().to_owned()))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn save(
        &self,
        id: &str,
        workspace: Option<String>,
        title: String,
        data: String,
    ) -> Result<(), String> {
        valid_id(id)?;
        let data = RawValue::from_string(data).map_err(|e| format!("Not JSON: {e}"))?;
        let stored = Stored {
            id: id.into(),
            workspace,
            title,
            updated_at: now_ms(),
            data,
        };
        let text = serde_json::to_string(&stored).map_err(|e| e.to_string())?;
        // Write then rename, so a crash never leaves half a file.
        let tmp = self.dir.join(format!(".{id}.tmp"));
        std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, self.path(id)).map_err(|e| e.to_string())?;
        self.prune();
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        valid_id(id)?;
        match std::fs::remove_file(self.path(id)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }

    fn prune(&self) {
        for old in self.summaries().into_iter().skip(KEEP) {
            let _ = std::fs::remove_file(self.path(&old.id));
        }
    }
}

/// Read just the summary fields (the transcript is skipped, not parsed into memory).
fn read_summary(path: &Path) -> Option<Summary> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Head {
        id: String,
        workspace: Option<String>,
        title: String,
        updated_at: u64,
    }
    let text = std::fs::read_to_string(path).ok()?;
    let head: Head = serde_json::from_str(&text).ok()?;
    Some(Summary {
        id: head.id,
        workspace: head.workspace,
        title: head.title,
        updated_at: head.updated_at,
    })
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn conversations_list(
    workspace: Option<String>,
    store: State<'_, Conversations>,
) -> Vec<Summary> {
    store.list(workspace.as_deref())
}

#[tauri::command]
pub fn conversation_load(
    id: String,
    store: State<'_, Conversations>,
) -> Result<Option<String>, String> {
    store.load(&id)
}

#[tauri::command]
pub fn conversation_save(
    id: String,
    workspace: Option<String>,
    title: String,
    data: String,
    store: State<'_, Conversations>,
) -> Result<(), String> {
    store.save(&id, workspace, title, data)
}

#[tauri::command]
pub fn conversation_delete(id: String, store: State<'_, Conversations>) -> Result<(), String> {
    store.delete(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn store() -> Conversations {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "fe-conversations-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        Conversations::new(dir).unwrap()
    }

    #[test]
    fn saves_lists_by_workspace_loads_and_deletes() {
        let s = store();
        s.save(
            "a",
            Some("/p".into()),
            "First".into(),
            r#"{"items":[1]}"#.into(),
        )
        .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        s.save(
            "b",
            Some("/p".into()),
            "Second".into(),
            r#"{"items":[2]}"#.into(),
        )
        .unwrap();
        s.save("c", None, "Elsewhere".into(), "{}".into()).unwrap();

        let titles: Vec<_> = s.list(Some("/p")).into_iter().map(|x| x.title).collect();
        assert_eq!(titles, ["Second", "First"]); // newest first
        assert_eq!(s.list(None).len(), 1);
        assert_eq!(s.load("a").unwrap().as_deref(), Some(r#"{"items":[1]}"#));
        assert_eq!(s.load("zzz").unwrap(), None);

        s.delete("a").unwrap();
        s.delete("a").unwrap(); // already gone: fine
        assert_eq!(s.list(Some("/p")).len(), 1);
        std::fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn rejects_bad_ids_and_non_json() {
        let s = store();
        assert!(s.save("../evil", None, "x".into(), "{}".into()).is_err());
        assert!(s.load("a/b").is_err());
        assert!(s.save("ok", None, "x".into(), "not json".into()).is_err());
        std::fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn keeps_the_newest() {
        let s = store();
        for i in 0..(KEEP + 3) {
            s.save(&format!("c{i}"), None, format!("{i}"), "{}".into())
                .unwrap();
        }
        assert_eq!(s.list(None).len(), KEEP);
        std::fs::remove_dir_all(&s.dir).unwrap();
    }
}
