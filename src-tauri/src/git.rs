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

/// A path git printed (relative to `root`, always with `/`) as a path on disk.
/// On Windows the `/`s become `\`: `C:\repo\src/a.frc` would match none of
/// the paths the tree and the tabs hold (`C:\repo\src\a.frc`).
fn git_path(root: &Path, relative: &str) -> PathBuf {
    if std::path::MAIN_SEPARATOR == '/' {
        root.join(relative)
    } else {
        root.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR))
    }
}

/// Parse `git status --porcelain=v2 --branch -z` output.
pub fn parse_status(root: &Path, out: &str) -> GitStatus {
    let mut status = GitStatus {
        root: root.to_path_buf(),
        ..Default::default()
    };
    let mut fields = out.split('\0').peekable();
    let abs = |p: &str| git_path(root, p);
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

// ---------- Branches ----------

#[derive(Serialize, Debug, PartialEq)]
pub struct Branch {
    /// "main", or "origin/feature" for a remote branch.
    pub name: String,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// The upstream branch was deleted on the remote.
    pub gone: bool,
    /// Last commit: Unix time and subject line.
    pub date: i64,
    pub subject: String,
}

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct Branches {
    pub current: Option<String>,
    pub local: Vec<Branch>,
    /// Remote branches (without the remotes' HEAD pointers).
    pub remote: Vec<Branch>,
}

/// Parse `git for-each-ref` output (fields separated by NUL, one ref per line).
pub fn parse_branches(out: &str, current: Option<String>) -> Branches {
    let mut branches = Branches {
        current,
        ..Default::default()
    };
    for line in out.lines() {
        let f: Vec<&str> = line.split('\0').collect();
        if f.len() < 5 {
            continue;
        }
        let (refname, upstream, track, date, subject) = (f[0], f[1], f[2], f[3], f[4]);
        let number = |key: &str| {
            track
                .split(", ")
                .find_map(|p| {
                    p.trim_matches(['[', ']'])
                        .strip_prefix(key)
                        .map(|n| n.trim().parse().unwrap_or(0))
                })
                .unwrap_or(0)
        };
        let mut branch = Branch {
            name: String::new(),
            upstream: (!upstream.is_empty()).then(|| upstream.to_string()),
            ahead: number("ahead"),
            behind: number("behind"),
            gone: track.contains("gone"),
            date: date.parse().unwrap_or(0),
            subject: subject.to_string(),
        };
        if let Some(name) = refname.strip_prefix("refs/heads/") {
            branch.name = name.to_string();
            branches.local.push(branch);
        } else if let Some(name) = refname.strip_prefix("refs/remotes/") {
            if name.ends_with("/HEAD") {
                continue;
            }
            branch.name = name.to_string();
            branch.upstream = None;
            branches.remote.push(branch);
        }
    }
    // Most recently used first.
    branches.local.sort_by_key(|b| std::cmp::Reverse(b.date));
    branches.remote.sort_by_key(|b| std::cmp::Reverse(b.date));
    branches
}

#[tauri::command]
pub async fn git_branches(root: PathBuf) -> Result<Branches, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = git_ok(
            &root,
            &[
                "for-each-ref",
                "--format=%(refname)%00%(upstream:short)%00%(upstream:track)%00%(committerdate:unix)%00%(subject)",
                "refs/heads",
                "refs/remotes",
            ],
        )?;
        let current = git_ok(&root, &["branch", "--show-current"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        Ok(parse_branches(&out, current))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Switch to a branch: a local one, or a remote one ("origin/feature"),
/// which gets a local branch tracking it.
#[tauri::command]
pub async fn git_switch(root: PathBuf, name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let local = git(
            &root,
            &[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{name}"),
            ],
        )?
        .status
        .success();
        if local {
            return git_ok(&root, &["switch", "--quiet", &name]).map(|_| ());
        }
        let remote = git(
            &root,
            &[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/remotes/{name}"),
            ],
        )?
        .status
        .success();
        if remote {
            return git_ok(&root, &["switch", "--quiet", "--track", &name]).map(|_| ());
        }
        Err(format!("There's no branch named “{name}”."))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Create a branch (from `start`, default the current commit) and switch to it.
#[tauri::command]
pub async fn git_create_branch(
    root: PathBuf,
    name: String,
    start: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = name.trim();
        if git_ok(&root, &["check-ref-format", "--branch", name]).is_err() {
            return Err(format!("“{name}” isn't a valid branch name."));
        }
        let mut args = vec!["switch", "--quiet", "--create", name];
        if let Some(start) = start.as_deref().filter(|s| !s.is_empty()) {
            args.push(start);
        }
        git_ok(&root, &args).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Delete a local branch. Without `force`, git refuses one whose commits
/// aren't merged anywhere ("not fully merged"); the app then asks.
#[tauri::command]
pub async fn git_delete_branch(root: PathBuf, name: String, force: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let flag = if force { "-D" } else { "-d" };
        git_ok(&root, &["branch", flag, "--", &name]).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Rename a local branch (its upstream setting moves with it).
#[tauri::command]
pub async fn git_rename_branch(root: PathBuf, from: String, to: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let to = to.trim();
        if git_ok(&root, &["check-ref-format", "--branch", to]).is_err() {
            return Err(format!("“{to}” isn't a valid branch name."));
        }
        git_ok(&root, &["branch", "-m", &from, to]).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- Tags and past commits ----------

#[derive(Serialize, Debug, PartialEq)]
pub struct Tag {
    pub name: String,
    /// The commit it points at (short hash).
    pub commit: String,
    /// Annotated tags have a message (and their own date / author).
    pub annotated: bool,
    pub message: String,
    pub date: i64,
}

pub fn parse_tags(out: &str) -> Vec<Tag> {
    let mut tags: Vec<Tag> = out
        .lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split('\0').collect();
            if f.len() < 6 {
                return None;
            }
            let annotated = f[1] == "tag";
            Some(Tag {
                name: f[0].to_string(),
                commit: if annotated { f[3] } else { f[2] }.to_string(),
                annotated,
                message: if annotated {
                    f[5].to_string()
                } else {
                    String::new()
                },
                date: f[4].parse().unwrap_or(0),
            })
        })
        .collect();
    tags.sort_by_key(|t| std::cmp::Reverse(t.date));
    tags
}

#[tauri::command]
pub async fn git_tags(root: PathBuf) -> Result<Vec<Tag>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = git_ok(
            &root,
            &[
                "for-each-ref",
                "refs/tags",
                "--format=%(refname:short)%00%(objecttype)%00%(objectname:short)%00%(*objectname:short)%00%(creatordate:unix)%00%(contents:subject)",
            ],
        )?;
        Ok(parse_tags(&out))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Tag `rev` (default HEAD): annotated with a message, lightweight without.
#[tauri::command]
pub async fn git_create_tag(
    root: PathBuf,
    name: String,
    rev: Option<String>,
    message: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = name.trim();
        if name.is_empty()
            || git_ok(&root, &["check-ref-format", &format!("refs/tags/{name}")]).is_err()
        {
            return Err(format!("“{name}” isn't a valid tag name."));
        }
        let rev = rev
            .filter(|r| !r.is_empty())
            .unwrap_or_else(|| "HEAD".into());
        let message = message
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty());
        let mut args = vec!["tag"];
        if let Some(m) = &message {
            args.extend(["--annotate", "--message", m]);
        }
        args.extend([name, &rev]);
        git_ok(&root, &args).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_delete_tag(root: PathBuf, name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_ok(&root, &["tag", "--delete", &name]).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Send one tag to origin.
#[tauri::command]
pub async fn git_push_tag(root: PathBuf, name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_ok(
            &root,
            &["push", "--quiet", "origin", &format!("refs/tags/{name}")],
        )
        .map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Look at a past commit (or tag): the working tree becomes that version,
/// not on any branch ("detached HEAD").
#[tauri::command]
pub async fn git_checkout_detached(root: PathBuf, rev: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_ok(&root, &["switch", "--quiet", "--detach", &rev]).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The branch that was checked out before (for "Back to …"), if any.
#[tauri::command]
pub async fn git_previous_branch(root: PathBuf) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = git_ok(&root, &["rev-parse", "--abbrev-ref", "@{-1}"]).ok()?;
        let name = name.trim();
        // A previous detached checkout reads as a hash; only offer branches.
        let is_branch = git(
            &root,
            &[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{name}"),
            ],
        )
        .ok()?
        .status
        .success();
        is_branch.then(|| name.to_string())
    })
    .await
    .ok()
    .flatten()
}

// ---------- Starting a merge or rebase ----------

#[derive(Serialize, Debug, PartialEq)]
pub struct Integration {
    /// It stopped on conflicts (now resolved in the app, then Continue / Abort).
    pub conflicts: bool,
    /// git's one-line account ("Fast-forward", "Already up to date.", …).
    pub summary: String,
}

/// Run a merge / rebase. Stopping on conflicts is an outcome, not an error;
/// anything else git refuses (e.g. local changes in the way) is an error.
fn integrate(root: &Path, args: &[&str], kind: &str) -> Result<Integration, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(root)
        .env("PATH", crate::env::path_var())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true") // never stop for a message
        .output()
        .map_err(|e| format!("Couldn't run git: {e}"))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    // Progress lines end in \r ("Rebasing (1/1)\rSuccessfully rebased…").
    let summary = text
        .split(['\n', '\r'])
        .map(str::trim)
        .find(|l| {
            l.starts_with("Fast-forward")
                || l.starts_with("Already up to date")
                || l.starts_with("Merge made by")
                || l.starts_with("Successfully rebased")
                || l.starts_with("Current branch")
                || l.starts_with('[') // "[main abc1234] Subject" after a cherry-pick / revert
        })
        .unwrap_or("")
        .to_string();
    if out.status.success() {
        return Ok(Integration {
            conflicts: false,
            summary,
        });
    }
    let dir = git_dir(root);
    let in_progress = dir.is_some_and(|d| match kind {
        "merge" => d.join("MERGE_HEAD").exists(),
        "cherry-pick" => d.join("CHERRY_PICK_HEAD").exists(),
        "revert" => d.join("REVERT_HEAD").exists(),
        _ => d.join("rebase-merge").exists() || d.join("rebase-apply").exists(),
    });
    if in_progress {
        Ok(Integration {
            conflicts: true,
            summary,
        })
    } else {
        Err(text
            .trim()
            .trim_start_matches("fatal: ")
            .trim_start_matches("error: ")
            .to_string())
    }
}

/// Merge `branch` (or tag / commit) into the current branch.
#[tauri::command]
pub async fn git_merge(root: PathBuf, branch: String, no_ff: bool) -> Result<Integration, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["merge", "--no-edit"];
        if no_ff {
            args.push("--no-ff");
        }
        args.push(&branch);
        integrate(&root, &args, "merge")
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Rebase the current branch onto `onto`.
#[tauri::command]
pub async fn git_rebase(root: PathBuf, onto: String) -> Result<Integration, String> {
    tauri::async_runtime::spawn_blocking(move || integrate(&root, &["rebase", &onto], "rebase"))
        .await
        .map_err(|e| e.to_string())?
}

/// Copy a commit onto the current branch. A merge commit is picked against
/// its first parent.
#[tauri::command]
pub async fn git_cherry_pick(
    root: PathBuf,
    hash: String,
    merge: bool,
) -> Result<Integration, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["cherry-pick"];
        if merge {
            args.extend(["-m", "1"]);
        }
        args.push(&hash);
        integrate(&root, &args, "cherry-pick")
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Add a commit that undoes `hash` (against its first parent for a merge).
#[tauri::command]
pub async fn git_revert(root: PathBuf, hash: String, merge: bool) -> Result<Integration, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["revert", "--no-edit"];
        if merge {
            args.extend(["-m", "1"]);
        }
        args.push(&hash);
        integrate(&root, &args, "revert")
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- Stash ----------

#[derive(Serialize, Debug, PartialEq)]
pub struct Stash {
    /// 0 for the newest (stash@{0}).
    pub index: u32,
    pub message: String,
    pub date: i64,
}

pub fn parse_stashes(out: &str) -> Vec<Stash> {
    out.lines()
        .filter_map(|line| {
            let mut f = line.split('\0');
            let reflog = f.next()?; // stash@{3}
            let index = reflog
                .strip_prefix("stash@{")?
                .strip_suffix('}')?
                .parse()
                .ok()?;
            let message = f.next().unwrap_or("").to_string();
            let date = f.next().and_then(|d| d.parse().ok()).unwrap_or(0);
            Some(Stash {
                index,
                message,
                date,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn git_stashes(root: PathBuf) -> Result<Vec<Stash>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_ok(&root, &["stash", "list", "--format=%gd%x00%gs%x00%ct"])
            .map(|out| parse_stashes(&out))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stash the working tree (and new files, with `untracked`).
#[tauri::command]
pub async fn git_stash_push(root: PathBuf, message: String, untracked: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["stash", "push", "--quiet"];
        if untracked {
            args.push("--include-untracked");
        }
        let message = message.trim().to_string();
        if !message.is_empty() {
            args.extend(["--message", &message]);
        }
        git_ok(&root, &args).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// apply / pop / drop one stash.
#[tauri::command]
pub async fn git_stash_action(root: PathBuf, action: String, index: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = format!("stash@{{{index}}}");
        match action.as_str() {
            "apply" | "pop" | "drop" => {
                git_ok(&root, &["stash", &action, "--quiet", &name]).map(|_| ())
            }
            other => Err(format!("Unknown stash action {other}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- History ----------

#[derive(Serialize, Debug, PartialEq)]
pub struct Commit {
    pub hash: String,
    pub short: String,
    pub subject: String,
    pub body: String,
    pub author: String,
    pub email: String,
    pub date: i64,
    /// Branches / tags pointing here ("HEAD -> main", "origin/main", "tag: v1").
    pub refs: Vec<String>,
    pub parents: Vec<String>,
}

const RECORD: char = '\u{1e}';
const FIELD: char = '\u{1f}';

pub fn parse_log(out: &str) -> Vec<Commit> {
    out.split(RECORD)
        .filter_map(|record| {
            let record = record.trim_start_matches('\n');
            if record.is_empty() {
                return None;
            }
            let f: Vec<&str> = record.split(FIELD).collect();
            if f.len() < 9 {
                return None;
            }
            Some(Commit {
                hash: f[0].into(),
                short: f[1].into(),
                subject: f[2].into(),
                body: f[3].trim().into(),
                author: f[4].into(),
                email: f[5].into(),
                date: f[6].parse().unwrap_or(0),
                refs: f[7]
                    .split(", ")
                    .filter(|r| !r.is_empty())
                    .map(String::from)
                    .collect(),
                // The last field also carries the newline that ends the record.
                parents: f[8].split_whitespace().map(String::from).collect(),
            })
        })
        .collect()
}

/// A page of history (newest first), for the repository or one file
/// (following renames).
#[tauri::command]
pub async fn git_log(
    root: PathBuf,
    skip: u32,
    limit: u32,
    path: Option<PathBuf>,
    rev: Option<String>,
) -> Result<Vec<Commit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !has_head(&root) {
            return Ok(Vec::new());
        }
        let format = "--format=%x1e%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%ct%x1f%D%x1f%P";
        let skip = format!("--skip={skip}");
        let limit = format!("--max-count={limit}");
        let mut args = vec!["log", format, &skip, &limit];
        let rev = rev.filter(|r| !r.is_empty());
        if let Some(rev) = &rev {
            args.push(rev);
        }
        let path_str;
        if let Some(path) = &path {
            path_str = path.to_string_lossy().into_owned();
            args.extend(["--follow", "--", &path_str]);
        }
        git_ok(&root, &args).map(|out| parse_log(&out))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Debug, PartialEq)]
pub struct CommitFile {
    /// Absolute path (the new one for a rename).
    pub path: PathBuf,
    pub orig: Option<PathBuf>,
    /// A added, M modified, D deleted, R renamed, C copied, T type change.
    pub status: char,
}

pub fn parse_name_status(root: &Path, out: &str) -> Vec<CommitFile> {
    let mut fields = out.split('\0').filter(|f| !f.is_empty());
    let mut files = Vec::new();
    while let Some(code) = fields.next() {
        let status = code.chars().next().unwrap_or('M');
        if status == 'R' || status == 'C' {
            let (Some(from), Some(to)) = (fields.next(), fields.next()) else {
                break;
            };
            files.push(CommitFile {
                path: git_path(root, to),
                orig: Some(git_path(root, from)),
                status,
            });
        } else if let Some(path) = fields.next() {
            files.push(CommitFile {
                path: git_path(root, path),
                orig: None,
                status,
            });
        }
    }
    files
}

/// The files a commit changed (compared with its first parent).
#[tauri::command]
pub async fn git_commit_files(root: PathBuf, hash: String) -> Result<Vec<CommitFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = git_ok(
            &root,
            &[
                "show",
                "--format=",
                "--name-status",
                "-z",
                "-M",
                "--first-parent",
                "--no-color",
                &hash,
            ],
        )?;
        Ok(parse_name_status(&root, &out))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A file's text at a revision (None if it didn't exist there or isn't text).
#[tauri::command]
pub async fn git_file_at(root: PathBuf, rev: String, path: PathBuf) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let rel = path
            .strip_prefix(&root)
            .ok()?
            .to_string_lossy()
            .replace('\\', "/");
        let out = git(&root, &["show", &format!("{rev}:{rel}")]).ok()?;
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

// ---------- Blame ----------

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct BlameLine {
    /// "0000000…" for lines that aren't committed yet.
    pub hash: String,
    pub author: String,
    pub date: i64,
    pub summary: String,
}

/// Parse `git blame --porcelain`: one entry per line of the file, in order.
pub fn parse_blame(out: &str) -> Vec<BlameLine> {
    use std::collections::HashMap;
    let mut commits: HashMap<String, BlameLine> = HashMap::new();
    let mut lines = Vec::new();
    let mut current: Option<String> = None;
    for line in out.lines() {
        if let Some(_content) = line.strip_prefix('\t') {
            if let Some(hash) = current.take() {
                lines.push(commits.get(&hash).cloned().unwrap_or(BlameLine {
                    hash,
                    author: String::new(),
                    date: 0,
                    summary: String::new(),
                }));
            }
            continue;
        }
        let mut parts = line.splitn(2, ' ');
        let key = parts.next().unwrap_or("");
        let value = parts.next().unwrap_or("");
        if key.len() == 40 && key.chars().all(|c| c.is_ascii_hexdigit()) {
            current = Some(key.to_string());
            commits.entry(key.to_string()).or_insert_with(|| BlameLine {
                hash: key.to_string(),
                author: String::new(),
                date: 0,
                summary: String::new(),
            });
            continue;
        }
        let Some(hash) = &current else { continue };
        let entry = commits.get_mut(hash).unwrap();
        match key {
            "author" => entry.author = value.to_string(),
            "author-time" => entry.date = value.parse().unwrap_or(0),
            "summary" => entry.summary = value.to_string(),
            _ => {}
        }
    }
    lines
}

/// Who last changed each line of `path`. With `contents`, blame that text
/// (the editor's, unsaved edits included) instead of the file on disk.
#[tauri::command]
pub async fn git_blame(path: PathBuf, contents: Option<String>) -> Result<Vec<BlameLine>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = path.parent().ok_or("No folder")?;
        let root = toplevel(dir).ok_or("This file isn't in a Git repository.")?;
        let real = std::fs::canonicalize(&path).unwrap_or(path.clone());
        let root_real = std::fs::canonicalize(&root).unwrap_or(root.clone());
        let rel = real
            .strip_prefix(&root_real)
            .map_err(|_| "Outside the repository.")?;
        let rel = rel.to_string_lossy().into_owned();
        let mut cmd = Command::new("git");
        cmd.args(["blame", "--porcelain"])
            .current_dir(&root)
            .env("PATH", crate::env::path_var())
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        if contents.is_some() {
            cmd.args(["--contents", "-"])
                .stdin(std::process::Stdio::piped());
        }
        cmd.args(["--", &rel]);
        let mut child = cmd.spawn().map_err(|e| format!("Couldn't run git: {e}"))?;
        if let Some(text) = contents {
            use std::io::Write;
            let mut stdin = child.stdin.take().unwrap();
            std::thread::spawn(move || {
                let _ = stdin.write_all(text.as_bytes());
            });
        }
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(
                if err.contains("no such path") || err.contains("no such ref") {
                    "This file isn't committed yet.".into()
                } else {
                    err.trim().trim_start_matches("fatal: ").to_string()
                },
            );
        }
        Ok(parse_blame(&String::from_utf8_lossy(&out.stdout)))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- Merges, rebases, cherry-picks in progress ----------

#[derive(Serialize, Debug, PartialEq)]
pub struct Operation {
    /// "merge", "rebase", "cherry-pick" or "revert".
    pub kind: String,
    /// What's coming in (branch / commit), when git says.
    pub incoming: Option<String>,
    /// The prepared commit message (MERGE_MSG), comments removed.
    pub message: Option<String>,
}

fn git_dir(root: &Path) -> Option<PathBuf> {
    let dir = git_ok(root, &["rev-parse", "--absolute-git-dir"]).ok()?;
    Some(PathBuf::from(dir.trim()))
}

/// The operation in progress in the repository, if any.
#[tauri::command]
pub async fn git_operation(root: PathBuf) -> Option<Operation> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = git_dir(&root)?;
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).ok();
        let message = read("MERGE_MSG").map(|m| {
            m.lines()
                .filter(|l| !l.starts_with('#'))
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_string()
        });
        let kind = if dir.join("rebase-merge").exists() || dir.join("rebase-apply").exists() {
            "rebase"
        } else if dir.join("MERGE_HEAD").exists() {
            "merge"
        } else if dir.join("CHERRY_PICK_HEAD").exists() {
            "cherry-pick"
        } else if dir.join("REVERT_HEAD").exists() {
            "revert"
        } else {
            return None;
        };
        let incoming = match kind {
            "merge" => message
                .as_deref()
                .and_then(|m| m.lines().next())
                .and_then(|l| l.split('\'').nth(1))
                .map(String::from),
            "rebase" => read("rebase-merge/onto").map(|o| o.trim().chars().take(7).collect()),
            _ => None,
        };
        Some(Operation {
            kind: kind.into(),
            incoming,
            message,
        })
    })
    .await
    .ok()
    .flatten()
}

/// Abort or continue the operation in progress. Continuing never opens an
/// editor (git's prepared message is used).
#[tauri::command]
pub async fn git_operation_action(
    root: PathBuf,
    kind: String,
    action: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !["merge", "rebase", "cherry-pick", "revert"].contains(&kind.as_str())
            || !["abort", "continue"].contains(&action.as_str())
        {
            return Err("Unknown operation".into());
        }
        let flag = format!("--{action}");
        let out = Command::new("git")
            .args([kind.as_str(), flag.as_str()])
            .current_dir(&root)
            .env("PATH", crate::env::path_var())
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .output()
            .map_err(|e| format!("Couldn't run git: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stderr),
                String::from_utf8_lossy(&out.stdout)
            );
            Err(text
                .trim()
                .trim_start_matches("fatal: ")
                .trim_start_matches("error: ")
                .to_string())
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
        // Git for Windows turns this on system-wide: checkouts would write
        // CRLF, and the tests check the exact bytes git restores.
        git_ok(&dir, &["config", "core.autocrlf", "false"]).unwrap();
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
        // As strings: Path equality would accept `/r\src/a.frc` on Windows,
        // where the tree, holding `/r\src\a.frc`, compares text.
        let short: Vec<_> = s
            .files
            .iter()
            .map(|f| (f.path.to_string_lossy().into_owned(), f.index, f.worktree))
            .collect();
        let at = |parts: &[&str]| {
            let path = parts
                .iter()
                .fold(root.to_path_buf(), |p, part| p.join(part));
            path.to_string_lossy().into_owned()
        };
        assert_eq!(
            short,
            [
                (at(&["src", "a.frc"]), '.', 'M'),
                (at(&["new file.frc"]), 'A', '.'),
                (at(&["b.frc"]), 'R', '.'),
                (at(&["conflict.frc"]), 'U', 'U'),
                (at(&["notes.txt"]), '?', '?'),
            ]
        );
        assert_eq!(s.files[2].orig, Some(root.join("old b.frc")));
    }

    #[test]
    fn commit_files_use_the_platform_separator() {
        let root = Path::new("/r");
        let files = parse_name_status(root, "M\0src/a.frc\0R100\0old/b.frc\0new/b.frc\0");
        let text = |p: &Path| p.to_string_lossy().into_owned();
        let sep = std::path::MAIN_SEPARATOR;
        assert_eq!(text(&files[0].path), format!("/r{sep}src{sep}a.frc"));
        assert_eq!(text(&files[1].path), format!("/r{sep}new{sep}b.frc"));
        assert_eq!(
            text(files[1].orig.as_ref().unwrap()),
            format!("/r{sep}old{sep}b.frc")
        );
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

    #[test]
    fn parses_branches() {
        let out = "refs/heads/main\x00origin/main\x00[ahead 2, behind 1]\x00200\x00Second\n\
                   refs/heads/old\x00origin/old\x00[gone]\x00100\x00First\n\
                   refs/heads/new\x00\x00\x00300\x00Third\n\
                   refs/remotes/origin/HEAD\x00\x00\x00200\x00Second\n\
                   refs/remotes/origin/main\x00\x00\x00200\x00Second\n\
                   refs/remotes/origin/feature\x00\x00\x00250\x00Feature\n";
        let b = parse_branches(out, Some("main".into()));
        assert_eq!(
            b.local.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(),
            ["new", "main", "old"]
        );
        let main = &b.local[1];
        assert_eq!(
            (main.ahead, main.behind, main.upstream.as_deref()),
            (2, 1, Some("origin/main"))
        );
        assert!(b.local[2].gone);
        assert_eq!(
            b.remote.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(),
            ["origin/feature", "origin/main"]
        );
    }

    #[test]
    fn creates_and_switches_branches() {
        let dir = repo("branches");
        std::fs::write(dir.join("a.frc"), "one\n").unwrap();
        git_ok(&dir, &["add", "."]).unwrap();
        git_ok(&dir, &["commit", "--quiet", "-m", "First"]).unwrap();
        tauri::async_runtime::block_on(async {
            git_create_branch(dir.clone(), "feature/x".into(), None)
                .await
                .unwrap();
            assert_eq!(
                git_branches(dir.clone()).await.unwrap().current.as_deref(),
                Some("feature/x")
            );
            assert!(
                git_create_branch(dir.clone(), "bad name..".into(), None)
                    .await
                    .unwrap_err()
                    .contains("valid")
            );
            assert!(
                git_create_branch(dir.clone(), "feature/x".into(), None)
                    .await
                    .is_err()
            ); // exists

            // Switching with conflicting local changes: git refuses and says why.
            std::fs::write(dir.join("a.frc"), "two\n").unwrap();
            git_ok(&dir, &["commit", "--quiet", "-am", "Second"]).unwrap();
            std::fs::write(dir.join("a.frc"), "three\n").unwrap();
            let err = git_switch(dir.clone(), "main".into()).await.unwrap_err();
            assert!(err.contains("overwritten"), "{err}");
            git_ok(&dir, &["checkout", "--quiet", "--", "a.frc"]).unwrap();

            git_switch(dir.clone(), "main".into()).await.unwrap();
            let b = git_branches(dir.clone()).await.unwrap();
            assert_eq!(b.current.as_deref(), Some("main"));
            assert_eq!(b.local.len(), 2);
            assert!(
                git_switch(dir.clone(), "nope".into())
                    .await
                    .unwrap_err()
                    .contains("no branch")
            );
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parses_stashes_logs_and_name_status() {
        let stashes = parse_stashes(
            "stash@{0}\x00On main: wip\x00300\nstash@{1}\x00WIP on main: abc First\x00200\n",
        );
        assert_eq!(stashes.len(), 2);
        assert_eq!(
            (
                stashes[1].index,
                stashes[1].message.as_str(),
                stashes[1].date
            ),
            (1, "WIP on main: abc First", 200)
        );

        let log = "\u{1e}h1\u{1f}a1\u{1f}Second\u{1f}\u{1f}Ann\u{1f}ann@x\u{1f}200\u{1f}HEAD -> main, origin/main\u{1f}h0\n\
                   \u{1e}h0\u{1f}a0\u{1f}First\u{1f}Body line\n\u{1f}Bob\u{1f}bob@x\u{1f}100\u{1f}\u{1f}\n";
        let commits = parse_log(log);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].refs, ["HEAD -> main", "origin/main"]);
        assert_eq!(commits[0].parents, ["h0"]);
        assert_eq!(commits[1].body, "Body line");
        assert!(commits[1].parents.is_empty() && commits[1].refs.is_empty());

        let files = parse_name_status(
            Path::new("/r"),
            "M\x00a.frc\x00R100\x00old.frc\x00new.frc\x00D\x00gone.frc\x00",
        );
        assert_eq!(files.len(), 3);
        assert_eq!(
            (files[1].status, files[1].orig.clone()),
            ('R', Some(PathBuf::from("/r/old.frc")))
        );
        assert_eq!(files[2].path, PathBuf::from("/r/gone.frc"));
    }

    #[test]
    fn stash_and_history_in_a_real_repo() {
        let dir = repo("stash");
        std::fs::write(dir.join("a.frc"), "one\n").unwrap();
        git_ok(&dir, &["add", "."]).unwrap();
        git_ok(&dir, &["commit", "--quiet", "-m", "First"]).unwrap();
        std::fs::write(dir.join("a.frc"), "two\n").unwrap();
        git_ok(&dir, &["commit", "--quiet", "-am", "Second"]).unwrap();
        tauri::async_runtime::block_on(async {
            // History: newest first, paged, per file, with changed files and old text.
            let log = git_log(dir.clone(), 0, 10, None, None).await.unwrap();
            assert_eq!(
                log.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(),
                ["Second", "First"]
            );
            assert_eq!(
                git_log(dir.clone(), 1, 10, None, None).await.unwrap().len(),
                1
            );
            assert_eq!(
                git_log(dir.clone(), 0, 10, Some(dir.join("a.frc")), None)
                    .await
                    .unwrap()
                    .len(),
                2
            );
            let files = git_commit_files(dir.clone(), log[0].hash.clone())
                .await
                .unwrap();
            assert_eq!((files.len(), files[0].status), (1, 'M'));
            let parent = format!("{}^", log[0].hash);
            assert_eq!(
                git_file_at(dir.clone(), parent, dir.join("a.frc"))
                    .await
                    .as_deref(),
                Some("one\n")
            );

            // Stash: push (with a new file), list, pop.
            std::fs::write(dir.join("a.frc"), "three\n").unwrap();
            std::fs::write(dir.join("new.frc"), "new\n").unwrap();
            git_stash_push(dir.clone(), "wip".into(), true)
                .await
                .unwrap();
            assert_eq!(std::fs::read_to_string(dir.join("a.frc")).unwrap(), "two\n");
            assert!(!dir.join("new.frc").exists());
            let stashes = git_stashes(dir.clone()).await.unwrap();
            assert_eq!(stashes.len(), 1);
            assert!(
                stashes[0].message.ends_with("wip"),
                "{}",
                stashes[0].message
            );
            git_stash_action(dir.clone(), "pop".into(), 0)
                .await
                .unwrap();
            assert_eq!(
                std::fs::read_to_string(dir.join("a.frc")).unwrap(),
                "three\n"
            );
            assert!(dir.join("new.frc").exists());
            assert!(git_stashes(dir.clone()).await.unwrap().is_empty());
            assert!(
                git_stash_action(dir.clone(), "pop".into(), 0)
                    .await
                    .is_err()
            ); // nothing left
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn blame_and_a_merge_conflict_in_a_real_repo() {
        let dir = repo("blame");
        std::fs::write(dir.join("a.frc"), "one\ntwo\n").unwrap();
        git_ok(&dir, &["add", "."]).unwrap();
        git_ok(&dir, &["commit", "--quiet", "-m", "First"]).unwrap();
        tauri::async_runtime::block_on(async {
            // Blame the editor's text: an unsaved third line isn't committed yet.
            let blame = git_blame(dir.join("a.frc"), Some("one\ntwo\nthree\n".into()))
                .await
                .unwrap();
            assert_eq!(blame.len(), 3);
            assert_eq!(
                (blame[0].summary.as_str(), blame[0].author.as_str()),
                ("First", "Test")
            );
            assert!(blame[0].date > 0);
            assert!(blame[2].hash.starts_with("0000000"));
            assert_eq!(git_blame(dir.join("a.frc"), None).await.unwrap().len(), 2);

            // A conflict: both branches change line 1.
            git_ok(&dir, &["switch", "--quiet", "-c", "other"]).unwrap();
            std::fs::write(dir.join("a.frc"), "theirs\ntwo\n").unwrap();
            git_ok(&dir, &["commit", "--quiet", "-am", "Theirs"]).unwrap();
            git_ok(&dir, &["switch", "--quiet", "main"]).unwrap();
            std::fs::write(dir.join("a.frc"), "ours\ntwo\n").unwrap();
            git_ok(&dir, &["commit", "--quiet", "-am", "Ours"]).unwrap();
            assert!(git_ok(&dir, &["merge", "--quiet", "other"]).is_err());

            let op = git_operation(dir.clone()).await.unwrap();
            assert_eq!(op.kind, "merge");
            assert_eq!(op.incoming.as_deref(), Some("other"));
            assert!(
                op.message
                    .as_deref()
                    .unwrap()
                    .starts_with("Merge branch 'other'")
            );
            let status = git_status(dir.clone()).await.unwrap().unwrap();
            assert_eq!(
                (status.files[0].index, status.files[0].worktree),
                ('U', 'U')
            );
            assert!(
                std::fs::read_to_string(dir.join("a.frc"))
                    .unwrap()
                    .contains("<<<<<<< HEAD")
            );

            // Resolve, stage, continue (no editor opens).
            std::fs::write(dir.join("a.frc"), "both\ntwo\n").unwrap();
            git_stage(dir.clone(), vec![dir.join("a.frc")])
                .await
                .unwrap();
            git_operation_action(dir.clone(), "merge".into(), "continue".into())
                .await
                .unwrap();
            assert_eq!(git_operation(dir.clone()).await, None);
            assert!(
                git_ok(&dir, &["log", "-1", "--format=%s"])
                    .unwrap()
                    .starts_with("Merge branch 'other'")
            );
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn deletes_and_renames_branches() {
        let dir = repo("delete");
        std::fs::write(dir.join("a.frc"), "one\n").unwrap();
        git_ok(&dir, &["add", "."]).unwrap();
        git_ok(&dir, &["commit", "--quiet", "-m", "First"]).unwrap();
        tauri::async_runtime::block_on(async {
            git_create_branch(dir.clone(), "merged".into(), None)
                .await
                .unwrap();
            git_switch(dir.clone(), "main".into()).await.unwrap();
            git_delete_branch(dir.clone(), "merged".into(), false)
                .await
                .unwrap();

            // A branch with its own commit: refused without force, deleted with it.
            git_create_branch(dir.clone(), "work".into(), None)
                .await
                .unwrap();
            std::fs::write(dir.join("a.frc"), "two\n").unwrap();
            git_ok(&dir, &["commit", "--quiet", "-am", "Work"]).unwrap();
            git_switch(dir.clone(), "main".into()).await.unwrap();
            let err = git_delete_branch(dir.clone(), "work".into(), false)
                .await
                .unwrap_err();
            assert!(err.contains("not fully merged"), "{err}");
            git_delete_branch(dir.clone(), "work".into(), true)
                .await
                .unwrap();

            // The current branch can't be deleted; it can be renamed.
            assert!(
                git_delete_branch(dir.clone(), "main".into(), true)
                    .await
                    .is_err()
            );
            git_rename_branch(dir.clone(), "main".into(), "trunk".into())
                .await
                .unwrap();
            assert_eq!(
                git_branches(dir.clone()).await.unwrap().current.as_deref(),
                Some("trunk")
            );
            assert!(
                git_rename_branch(dir.clone(), "trunk".into(), "bad..name".into())
                    .await
                    .unwrap_err()
                    .contains("valid")
            );
            let names: Vec<_> = git_branches(dir.clone())
                .await
                .unwrap()
                .local
                .into_iter()
                .map(|b| b.name)
                .collect();
            assert_eq!(names, ["trunk"]);
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn tags_and_past_commits_in_a_real_repo() {
        let dir = repo("tags");
        std::fs::write(dir.join("a.frc"), "one\n").unwrap();
        git_ok(&dir, &["add", "."]).unwrap();
        git_ok(&dir, &["commit", "--quiet", "-m", "First"]).unwrap();
        let first = git_ok(&dir, &["rev-parse", "--short", "HEAD"])
            .unwrap()
            .trim()
            .to_string();
        std::fs::write(dir.join("a.frc"), "two\n").unwrap();
        git_ok(&dir, &["commit", "--quiet", "-am", "Second"]).unwrap();
        tauri::async_runtime::block_on(async {
            git_create_tag(dir.clone(), "v1".into(), Some(first.clone()), None)
                .await
                .unwrap();
            git_create_tag(dir.clone(), "v2".into(), None, Some("Release two".into()))
                .await
                .unwrap();
            assert!(
                git_create_tag(dir.clone(), "bad tag".into(), None, None)
                    .await
                    .unwrap_err()
                    .contains("valid")
            );
            assert!(
                git_create_tag(dir.clone(), "v1".into(), None, None)
                    .await
                    .is_err()
            ); // exists
            let tags = git_tags(dir.clone()).await.unwrap();
            let v1 = tags.iter().find(|t| t.name == "v1").unwrap();
            let v2 = tags.iter().find(|t| t.name == "v2").unwrap();
            assert_eq!((v1.commit.as_str(), v1.annotated), (first.as_str(), false));
            assert_eq!((v2.annotated, v2.message.as_str()), (true, "Release two"));
            assert_ne!(v2.commit, first);

            // Check out the tagged past commit: not on a branch; then back.
            git_checkout_detached(dir.clone(), "v1".into())
                .await
                .unwrap();
            let status = git_status(dir.clone()).await.unwrap().unwrap();
            assert_eq!(status.branch, None);
            assert_eq!(status.commit.as_deref(), Some(&first[..7]));
            assert_eq!(std::fs::read_to_string(dir.join("a.frc")).unwrap(), "one\n");
            assert_eq!(
                git_previous_branch(dir.clone()).await.as_deref(),
                Some("main")
            );
            git_switch(dir.clone(), "main".into()).await.unwrap();
            assert_eq!(std::fs::read_to_string(dir.join("a.frc")).unwrap(), "two\n");

            git_delete_tag(dir.clone(), "v1".into()).await.unwrap();
            assert_eq!(git_tags(dir.clone()).await.unwrap().len(), 1);
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn starts_merges_and_rebases_in_a_real_repo() {
        let dir = repo("integrate");
        let write = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        write("a.frc", "one\n");
        git_ok(&dir, &["add", "."]).unwrap();
        git_ok(&dir, &["commit", "--quiet", "-m", "First"]).unwrap();
        tauri::async_runtime::block_on(async {
            // Fast-forward merge, then "already up to date".
            git_create_branch(dir.clone(), "ff".into(), None)
                .await
                .unwrap();
            write("b.frc", "b\n");
            git_ok(&dir, &["add", "."]).unwrap();
            git_ok(&dir, &["commit", "--quiet", "-m", "B"]).unwrap();
            git_switch(dir.clone(), "main".into()).await.unwrap();
            let r = git_merge(dir.clone(), "ff".into(), false).await.unwrap();
            assert_eq!((r.conflicts, r.summary.as_str()), (false, "Fast-forward"));
            let r = git_merge(dir.clone(), "ff".into(), false).await.unwrap();
            assert!(r.summary.starts_with("Already up to date"), "{}", r.summary);
            assert!(git_merge(dir.clone(), "nope".into(), false).await.is_err());

            // Diverged branches: a rebase that replays cleanly.
            git_create_branch(dir.clone(), "side".into(), None)
                .await
                .unwrap();
            write("c.frc", "c\n");
            git_ok(&dir, &["add", "."]).unwrap();
            git_ok(&dir, &["commit", "--quiet", "-m", "C"]).unwrap();
            git_switch(dir.clone(), "main".into()).await.unwrap();
            write("d.frc", "d\n");
            git_ok(&dir, &["add", "."]).unwrap();
            git_ok(&dir, &["commit", "--quiet", "-m", "D"]).unwrap();
            git_switch(dir.clone(), "side".into()).await.unwrap();
            let r = git_rebase(dir.clone(), "main".into()).await.unwrap();
            assert!(
                !r.conflicts && r.summary.starts_with("Successfully rebased"),
                "{}",
                r.summary
            );
            assert!(dir.join("d.frc").exists());

            // A merge that conflicts stops with the merge in progress.
            git_switch(dir.clone(), "main".into()).await.unwrap();
            write("a.frc", "main\n");
            git_ok(&dir, &["commit", "--quiet", "-am", "Main edit"]).unwrap();
            git_switch(dir.clone(), "side".into()).await.unwrap();
            write("a.frc", "side\n");
            git_ok(&dir, &["commit", "--quiet", "-am", "Side edit"]).unwrap();
            let r = git_merge(dir.clone(), "main".into(), false).await.unwrap();
            assert!(r.conflicts);
            assert_eq!(git_operation(dir.clone()).await.unwrap().kind, "merge");
            git_operation_action(dir.clone(), "merge".into(), "abort".into())
                .await
                .unwrap();

            // The same as a rebase: stops on conflicts, rebase in progress.
            let r = git_rebase(dir.clone(), "main".into()).await.unwrap();
            assert!(r.conflicts);
            assert_eq!(git_operation(dir.clone()).await.unwrap().kind, "rebase");
            git_operation_action(dir.clone(), "rebase".into(), "abort".into())
                .await
                .unwrap();
            assert_eq!(git_operation(dir.clone()).await, None);

            // Local changes in the way: an error, nothing started.
            write("a.frc", "uncommitted\n");
            let err = git_merge(dir.clone(), "main".into(), false)
                .await
                .unwrap_err();
            assert!(
                err.contains("overwritten") || err.contains("commit your changes"),
                "{err}"
            );
            assert_eq!(git_operation(dir.clone()).await, None);
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cherry_picks_and_reverts_in_a_real_repo() {
        let dir = repo("pick");
        let write = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        write("a.frc", "one\n");
        git_ok(&dir, &["add", "."]).unwrap();
        git_ok(&dir, &["commit", "--quiet", "-m", "First"]).unwrap();
        tauri::async_runtime::block_on(async {
            git_create_branch(dir.clone(), "side".into(), None)
                .await
                .unwrap();
            write("b.frc", "b\n");
            git_ok(&dir, &["add", "."]).unwrap();
            git_ok(&dir, &["commit", "--quiet", "-m", "Add b"]).unwrap();
            git_switch(dir.clone(), "main".into()).await.unwrap();

            // Another branch's history; pick its commit onto main.
            let side = git_log(dir.clone(), 0, 10, None, Some("side".into()))
                .await
                .unwrap();
            assert_eq!(side[0].subject, "Add b");
            let r = git_cherry_pick(dir.clone(), side[0].hash.clone(), false)
                .await
                .unwrap();
            assert!(!r.conflicts);
            assert!(dir.join("b.frc").exists());
            let head = git_log(dir.clone(), 0, 1, None, None).await.unwrap();
            assert_eq!(head[0].subject, "Add b");

            // Revert it: a new commit that undoes it.
            let r = git_revert(dir.clone(), head[0].hash.clone(), false)
                .await
                .unwrap();
            assert!(!r.conflicts);
            assert!(!dir.join("b.frc").exists());
            assert!(
                git_log(dir.clone(), 0, 1, None, None).await.unwrap()[0]
                    .subject
                    .starts_with("Revert \"Add b\"")
            );

            // A pick that conflicts leaves a cherry-pick in progress.
            git_switch(dir.clone(), "side".into()).await.unwrap();
            write("a.frc", "side\n");
            git_ok(&dir, &["commit", "--quiet", "-am", "Side edit"]).unwrap();
            let pick = git_log(dir.clone(), 0, 1, None, None).await.unwrap()[0]
                .hash
                .clone();
            git_switch(dir.clone(), "main".into()).await.unwrap();
            write("a.frc", "main\n");
            git_ok(&dir, &["commit", "--quiet", "-am", "Main edit"]).unwrap();
            let r = git_cherry_pick(dir.clone(), pick, false).await.unwrap();
            assert!(r.conflicts);
            assert_eq!(
                git_operation(dir.clone()).await.unwrap().kind,
                "cherry-pick"
            );
            git_operation_action(dir.clone(), "cherry-pick".into(), "abort".into())
                .await
                .unwrap();
            assert_eq!(git_operation(dir.clone()).await, None);
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
