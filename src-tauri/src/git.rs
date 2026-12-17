//! Git, through the `git` command (so the user's config, hooks and
//! credentials apply): status for the navigator and the gutter, the HEAD
//! version of a file, stage / unstage / discard, commit, init, pull, push.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde::Serialize;

use crate::text;

/// Run git in `dir`. Never prompts (a credential prompt would hang).
fn git(dir: &Path, args: &[&str]) -> Result<Output, String> {
    Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("PATH", crate::env::path_var())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| format!("Couldn't run git: {e}"))
}

/// Run git and return stdout, or stderr as the error.
pub(crate) fn git_ok(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = git(dir, args)?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let msg = if err.is_empty() {
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        } else {
            err
        };
        Err(msg
            .trim_start_matches("fatal: ")
            .trim_start_matches("error: ")
            .to_string())
    }
}

/// The repository containing `dir`, if any.
pub fn toplevel(dir: &Path) -> Option<PathBuf> {
    git_ok(dir, &["rev-parse", "--show-toplevel"])
        .ok()
        .map(|s| PathBuf::from(s.trim()))
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct GitFile {
    /// Absolute path.
    pub path: PathBuf,
    /// Where a rename / copy came from.
    pub orig: Option<PathBuf>,
    /// Status in the index (staged) and in the working tree, as in
    /// `git status --short`: M A D R C T U, '.' for unchanged, '?' untracked.
    pub index: char,
    pub worktree: char,
}

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct GitStatus {
    pub root: PathBuf,
    /// Branch name; None when detached.
    pub branch: Option<String>,
    /// Short commit id (None before the first commit).
    pub commit: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFile>,
}

/// Parse `git status --porcelain=v2 --branch -z` output.
pub fn parse_status(root: &Path, out: &str) -> GitStatus {
    let mut status = GitStatus {
        root: root.to_path_buf(),
        ..Default::default()
    };
    let mut fields = out.split('\0').peekable();
    let abs = |p: &str| root.join(p);
    while let Some(entry) = fields.next() {
        if entry.is_empty() {
            continue;
        }
        if let Some(header) = entry.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" if value != "(initial)" => {
                    status.commit = Some(value.chars().take(7).collect())
                }
                "branch.head" if value != "(detached)" => status.branch = Some(value.to_string()),
                "branch.upstream" => status.upstream = Some(value.to_string()),
                "branch.ab" => {
                    for part in value.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            status.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            status.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = entry.as_bytes()[0];
        match kind {
            b'1' | b'2' | b'u' => {
                // "1 XY sub mH mI mW hH hI path"; "2 … Xscore path" then origPath;
                // "u XY sub m1 m2 m3 mW h1 h2 h3 path".
                let skip = match kind {
                    b'1' => 8,
                    b'2' => 9,
                    _ => 10,
                };
                let parts: Vec<&str> = entry.splitn(skip + 1, ' ').collect();
                let xy: Vec<char> = parts.get(1).unwrap_or(&"..").chars().collect();
                let path = parts.get(skip).copied().unwrap_or("");
                let orig = if kind == b'2' {
                    fields.next().map(abs)
                } else {
                    None
                };
                let (index, worktree) = if kind == b'u' {
                    ('U', 'U')
                } else {
                    (xy[0], xy[1])
                };
                status.files.push(GitFile {
                    path: abs(path),
                    orig,
                    index,
                    worktree,
                });
            }
            b'?' => status.files.push(GitFile {
                path: abs(&entry[2..]),
                orig: None,
                index: '?',
                worktree: '?',
            }),
            _ => {} // '!' ignored files
        }
    }
    status
}

/// Status of the repository containing `dir`; None if it isn't in one.
#[tauri::command]
pub async fn git_status(dir: PathBuf) -> Result<Option<GitStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(root) = toplevel(&dir) else {
            return Ok(None);
        };
        let out = git_ok(
            &root,
            &[
                "status",
                "--porcelain=v2",
                "--branch",
                "-z",
                "--untracked-files=all",
            ],
        )?;
        Ok(Some(parse_status(&root, &out)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The file's text in HEAD (line endings normalised like the editor's), or
/// None if it isn't committed or isn't text.
#[tauri::command]
pub async fn git_head_text(path: PathBuf) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = path.parent()?;
        let root = toplevel(dir)?;
        let real = std::fs::canonicalize(&path).unwrap_or(path.clone());
        let rel = real.strip_prefix(std::fs::canonicalize(&root).ok()?).ok()?;
        let spec = format!("HEAD:{}", rel.to_string_lossy().replace('\\', "/"));
        let out = git(&root, &["show", &spec]).ok()?;
        if !out.status.success() {
            return None;
        }
        let (text, _) = text::decode(&out.stdout).ok()?;
        Some(text::normalize_line_endings(&text).0)
    })
    .await
    .ok()
    .flatten()
}

fn rel_paths(paths: &[PathBuf]) -> Vec<&str> {
    paths.iter().filter_map(|p| p.to_str()).collect()
}

fn with_paths<'a>(args: &[&'a str], paths: &'a [PathBuf]) -> Vec<&'a str> {
    let mut all = args.to_vec();
    all.push("--");
    all.extend(rel_paths(paths));
    all
}

fn has_head(root: &Path) -> bool {
    git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok_and(|o| o.status.success())
}

#[tauri::command]
pub async fn git_stage(root: PathBuf, paths: Vec<PathBuf>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_ok(&root, &with_paths(&["add", "--all"], &paths)).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_unstage(root: PathBuf, paths: Vec<PathBuf>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let args: &[&str] = if has_head(&root) {
            &["restore", "--staged"]
        } else {
            &["rm", "--cached", "-r", "--quiet"]
        };
        git_ok(&root, &with_paths(args, &paths)).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Put tracked files back as they are in the index (untracked files are the
/// frontend's to trash).
#[tauri::command]
pub async fn git_discard(root: PathBuf, paths: Vec<PathBuf>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_ok(&root, &with_paths(&["restore", "--worktree"], &paths)).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Commit what's staged. Returns git's one-line summary.
#[tauri::command]
pub async fn git_commit(root: PathBuf, message: String, amend: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["commit", "--quiet", "-m", &message];
        if amend {
            args.push("--amend");
        }
        git_ok(&root, &args)?;
        git_ok(&root, &["log", "-1", "--format=%h %s"]).map(|s| s.trim().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_init(dir: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || git_ok(&dir, &["init", "--quiet"]).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}

/// Pull (fast-forward or rebase per the user's config) or push; returns
/// git's output. A branch without an upstream is pushed to origin and tracked.
#[tauri::command]
pub async fn git_sync(root: PathBuf, action: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = match action.as_str() {
            "pull" => git(&root, &["pull", "--quiet"])?,
            "push" => {
                let upstream = git_ok(
                    &root,
                    &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
                )
                .is_ok();
                if upstream {
                    git(&root, &["push", "--quiet"])?
                } else {
                    git(
                        &root,
                        &["push", "--quiet", "--set-upstream", "origin", "HEAD"],
                    )?
                }
            }
            "fetch" => git(&root, &["fetch", "--quiet"])?,
            other => return Err(format!("Unknown action {other}")),
        };
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if out.status.success() {
            Ok(text.trim().to_string())
        } else {
            Err(text.trim().trim_start_matches("fatal: ").to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fe-git-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir = std::fs::canonicalize(dir).unwrap();
        git_ok(&dir, &["init", "--quiet", "-b", "main"]).unwrap();
        git_ok(&dir, &["config", "user.email", "test@example.com"]).unwrap();
        git_ok(&dir, &["config", "user.name", "Test"]).unwrap();
        git_ok(&dir, &["config", "commit.gpgsign", "false"]).unwrap();
        dir
    }

    #[test]
    fn parses_porcelain_v2() {
        let root = Path::new("/r");
        let out = "# branch.oid abcdef1234567\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
                   1 .M N... 100644 100644 100644 aaa bbb src/a.frc\0\
                   1 A. N... 000000 100644 100644 000 ccc new file.frc\0\
                   2 R. N... 100644 100644 100644 aaa aaa R100 b.frc\0old b.frc\0\
                   u UU N... 100644 100644 100644 100644 a b c conflict.frc\0\
                   ? notes.txt\0! build/x\0";
        let s = parse_status(root, out);
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert_eq!(s.commit.as_deref(), Some("abcdef1"));
        assert_eq!((s.ahead, s.behind), (2, 1));
        assert_eq!(s.upstream.as_deref(), Some("origin/main"));
        let short: Vec<_> = s
            .files
            .iter()
            .map(|f| (f.path.to_string_lossy().into_owned(), f.index, f.worktree))
            .collect();
        assert_eq!(
            short,
            [
                ("/r/src/a.frc".to_string(), '.', 'M'),
                ("/r/new file.frc".to_string(), 'A', '.'),
                ("/r/b.frc".to_string(), 'R', '.'),
                ("/r/conflict.frc".to_string(), 'U', 'U'),
                ("/r/notes.txt".to_string(), '?', '?'),
            ]
        );
        assert_eq!(s.files[2].orig, Some(PathBuf::from("/r/old b.frc")));
    }

    #[test]
    fn status_stage_commit_discard_in_a_real_repo() {
        let dir = repo("flow");
        std::fs::write(dir.join("a.frc"), "one\r\ntwo\n").unwrap();
        tauri::async_runtime::block_on(async {
            let s = git_status(dir.clone()).await.unwrap().unwrap();
            assert_eq!(s.branch.as_deref(), Some("main"));
            assert_eq!(s.commit, None); // no commits yet
            assert_eq!(s.files[0].index, '?');

            git_stage(dir.clone(), vec![dir.join("a.frc")])
                .await
                .unwrap();
            assert_eq!(
                git_status(dir.clone()).await.unwrap().unwrap().files[0].index,
                'A'
            );
            git_unstage(dir.clone(), vec![dir.join("a.frc")])
                .await
                .unwrap(); // before the first commit
            assert_eq!(
                git_status(dir.clone()).await.unwrap().unwrap().files[0].index,
                '?'
            );

            git_stage(dir.clone(), vec![dir.join("a.frc")])
                .await
                .unwrap();
            let summary = git_commit(dir.clone(), "First".into(), false)
                .await
                .unwrap();
            assert!(summary.ends_with(" First"), "{summary}");
            assert!(
                git_status(dir.clone())
                    .await
                    .unwrap()
                    .unwrap()
                    .files
                    .is_empty()
            );

            // HEAD text comes back with LF line endings, like the editor's.
            assert_eq!(
                git_head_text(dir.join("a.frc")).await.as_deref(),
                Some("one\ntwo\n")
            );
            assert_eq!(git_head_text(dir.join("nope.frc")).await, None);

            std::fs::write(dir.join("a.frc"), "changed\n").unwrap();
            assert_eq!(
                git_status(dir.clone()).await.unwrap().unwrap().files[0].worktree,
                'M'
            );
            git_discard(dir.clone(), vec![dir.join("a.frc")])
                .await
                .unwrap();
            assert_eq!(
                std::fs::read_to_string(dir.join("a.frc")).unwrap(),
                "one\r\ntwo\n"
            );

            assert!(
                git_commit(dir.clone(), "Nothing".into(), false)
                    .await
                    .is_err()
            );
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn not_a_repository() {
        let dir = std::env::temp_dir().join(format!("fe-git-none-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // The temp dir might itself sit inside a repo on some machines; only assert when it doesn't.
        if toplevel(&dir).is_none() {
            assert_eq!(
                tauri::async_runtime::block_on(git_status(dir.clone())).unwrap(),
                None
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
