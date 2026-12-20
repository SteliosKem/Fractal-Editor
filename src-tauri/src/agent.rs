//! The coding agent: Claude Code run headless, speaking stream-json.
//!
//! We start `claude -p --input-format stream-json --output-format stream-json`
//! in the workspace and pass JSON lines both ways: every line it prints goes
//! to the frontend over a channel (as a string), and the frontend's lines
//! (user messages, permission answers, interrupts) go to its stdin. The
//! frontend owns the protocol; this module only finds the program, runs it
//! and moves lines.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::Channel;

use crate::fractal::{expand_home, is_executable};
use crate::settings::SettingsStore;

// ---------- Finding Claude Code ----------

/// Folders where Claude Code is commonly installed besides the PATH.
fn extra_locations(home: &Path) -> Vec<PathBuf> {
    vec![
        home.join(".claude/local/claude"),
        home.join(".local/bin/claude"),
        home.join(".npm-global/bin/claude"),
        home.join(".bun/bin/claude"),
    ]
}

/// The copy bundled with the VS Code (or Cursor) extension, newest first.
fn bundled_copies(home: &Path) -> Vec<PathBuf> {
    let mut found: Vec<(Vec<u32>, PathBuf)> = Vec::new();
    for editor in [
        ".vscode/extensions",
        ".cursor/extensions",
        ".vscode-insiders/extensions",
    ] {
        let Ok(dir) = std::fs::read_dir(home.join(editor)) else {
            continue;
        };
        for entry in dir.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(rest) = name.strip_prefix("anthropic.claude-code-") else {
                continue;
            };
            let binary = entry.path().join("resources/native-binary/claude");
            if is_executable(&binary) {
                found.push((version_key(rest), binary));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().map(|(_, p)| p).collect()
}

/// "2.1.347-darwin-arm64" → [2, 1, 347] for ordering.
fn version_key(s: &str) -> Vec<u32> {
    s.split(['.', '-'])
        .map_while(|part| part.parse().ok())
        .collect()
}

/// Where to look, in order: the setting (a file or a folder holding
/// `claude`), then the PATH, the usual install folders, and editor bundles.
fn candidates(setting: &str, dirs: &[PathBuf], home: Option<&Path>) -> Vec<PathBuf> {
    let setting = setting.trim();
    if !setting.is_empty() {
        let path = expand_home(setting);
        return if path.is_dir() {
            vec![path.join("claude")]
        } else {
            vec![path]
        };
    }
    let mut out: Vec<PathBuf> = dirs.iter().map(|d| d.join("claude")).collect();
    if let Some(home) = home {
        out.extend(extra_locations(home));
        out.extend(bundled_copies(home));
    }
    out
}

fn find_claude(setting: &str) -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let list = candidates(setting, &crate::env::path_dirs(), home.as_deref());
    if let Some(found) = list.iter().find(|p| is_executable(p)) {
        return Ok(found.clone());
    }
    Err(if setting.trim().is_empty() {
        "Claude Code isn't installed. Install it with `npm install -g @anthropic-ai/claude-code` \
         (or `brew install claude-code`), then sign in by running `claude` once in the terminal."
            .into()
    } else {
        format!("There's no Claude Code program at {}.", list[0].display())
    })
}

#[derive(Serialize)]
pub struct AgentInfo {
    path: Option<String>,
    problem: Option<String>,
}

/// Which `claude` we'd run, or why there's none.
#[tauri::command]
pub async fn agent_find(setting: String) -> AgentInfo {
    match tauri::async_runtime::spawn_blocking(move || find_claude(&setting)).await {
        Ok(Ok(path)) => AgentInfo {
            path: Some(path.display().to_string()),
            problem: None,
        },
        Ok(Err(problem)) => AgentInfo {
            path: None,
            problem: Some(problem),
        },
        Err(e) => AgentInfo {
            path: None,
            problem: Some(e.to_string()),
        },
    }
}

// ---------- Running it ----------

struct Process {
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
pub struct Agents {
    next_id: AtomicU32,
    running: Arc<Mutex<HashMap<u32, Process>>>,
}

impl Agents {
    /// Stop every agent (app exit).
    pub fn kill_all(&self) {
        for process in self.running.lock().unwrap().values_mut() {
            let _ = process.child.kill();
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentOptions {
    model: Option<String>,
    permission_mode: Option<String>,
    /// Continue an earlier conversation (its session id).
    resume: Option<String>,
    /// Extra instructions added to Claude Code's system prompt.
    append_system_prompt: Option<String>,
}

/// The arguments for a headless, streaming session.
fn arguments(options: &AgentOptions) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Permission prompts come to us as control requests on stdout.
        "--permission-prompt-tool",
        "stdio",
    ]
    .map(String::from)
    .to_vec();
    let mut push = |flag: &str, value: &Option<String>| {
        if let Some(value) = value.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            args.push(flag.into());
            args.push(value.into());
        }
    };
    push("--model", &options.model);
    push("--permission-mode", &options.permission_mode);
    push("--resume", &options.resume);
    push("--append-system-prompt", &options.append_system_prompt);
    args
}

/// Keep the last few stderr lines to explain a failed start.
const STDERR_LINES: usize = 40;

/// Start Claude Code in `cwd`. Each line it prints is sent to `on_line`;
/// when it ends, a final `{"type":"_exit","code":…,"stderr":…}` line is sent.
#[tauri::command]
pub fn agent_start(
    cwd: Option<PathBuf>,
    options: AgentOptions,
    on_line: Channel<String>,
    agents: State<'_, Agents>,
    settings: State<'_, SettingsStore>,
) -> Result<u32, String> {
    let program = find_claude(&settings.current().claude_path)?;
    let cwd = cwd
        .filter(|d| d.is_dir())
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("/"));

    let mut child = Command::new(&program)
        .args(arguments(&options))
        .current_dir(&cwd)
        .env("PATH", crate::env::path_var())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start Claude Code ({}): {e}", program.display()))?;

    let stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let id = agents.next_id.fetch_add(1, Ordering::Relaxed) + 1;

    let tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
    let err_tail = tail.clone();
    let err_thread = std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let mut tail = err_tail.lock().unwrap();
            if tail.len() == STDERR_LINES {
                tail.pop_front();
            }
            tail.push_back(line);
        }
    });

    let running = agents.running.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if !line.trim().is_empty() && on_line.send(line).is_err() {
                break;
            }
        }
        let _ = err_thread.join();
        let code = running
            .lock()
            .unwrap()
            .remove(&id)
            .and_then(|mut p| p.child.wait().ok())
            .and_then(|status| status.code());
        let stderr = tail
            .lock()
            .unwrap()
            .iter()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        let exit = serde_json::json!({ "type": "_exit", "code": code, "stderr": stderr });
        let _ = on_line.send(exit.to_string());
    });

    agents
        .running
        .lock()
        .unwrap()
        .insert(id, Process { child, stdin });
    Ok(id)
}

/// Send one JSON line to the agent's stdin.
#[tauri::command]
pub fn agent_send(id: u32, line: String, agents: State<'_, Agents>) -> Result<(), String> {
    let mut running = agents.running.lock().unwrap();
    let process = running.get_mut(&id).ok_or("Claude Code isn't running.")?;
    let mut bytes = line.into_bytes();
    bytes.push(b'\n');
    process
        .stdin
        .write_all(&bytes)
        .and_then(|_| process.stdin.flush())
        .map_err(|e| format!("Couldn't talk to Claude Code: {e}"))
}

/// Stop an agent (its `_exit` line still arrives).
#[tauri::command]
pub fn agent_stop(id: u32, agents: State<'_, Agents>) {
    if let Some(process) = agents.running.lock().unwrap().get_mut(&id) {
        let _ = process.child.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_bundled_versions() {
        assert!(version_key("2.1.347-darwin-arm64") > version_key("2.1.99-darwin-arm64"));
        assert_eq!(version_key("2.0.1"), vec![2, 0, 1]);
    }

    #[test]
    fn setting_wins_and_folders_mean_the_claude_inside() {
        let dir = std::env::temp_dir();
        assert_eq!(
            candidates(dir.to_str().unwrap(), &[], None),
            vec![dir.join("claude")]
        );
        assert_eq!(
            candidates("/x/claude", &[PathBuf::from("/bin")], None),
            vec![PathBuf::from("/x/claude")]
        );
        assert_eq!(
            candidates("", &[PathBuf::from("/bin")], None)[0],
            PathBuf::from("/bin/claude")
        );
    }

    #[test]
    fn finds_an_editor_bundle() {
        let home = std::env::temp_dir().join(format!("fe-agent-home-{}", std::process::id()));
        for version in ["2.1.9-darwin-arm64", "2.1.10-darwin-arm64"] {
            let bin = home.join(format!(
                ".vscode/extensions/anthropic.claude-code-{version}/resources/native-binary"
            ));
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("claude"), "#!/bin/sh\n").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(
                    bin.join("claude"),
                    std::fs::Permissions::from_mode(0o755),
                )
                .unwrap();
            }
        }
        let found = bundled_copies(&home);
        assert_eq!(found.len(), 2);
        assert!(found[0].to_string_lossy().contains("2.1.10"));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn arguments_skip_empty_options() {
        let args = arguments(&AgentOptions {
            model: Some("opus".into()),
            permission_mode: Some(" ".into()),
            ..Default::default()
        });
        assert!(args.windows(2).any(|w| w == ["--model", "opus"]));
        assert!(!args.iter().any(|a| a == "--permission-mode"));
        assert!(
            args.windows(2)
                .any(|w| w == ["--permission-prompt-tool", "stdio"])
        );
    }

    /// A fake agent (a shell script) echoes stdin lines back; we see them,
    /// then the exit line.
    #[cfg(unix)]
    #[test]
    fn streams_lines_and_reports_exit() {
        use std::sync::mpsc;
        let dir = std::env::temp_dir().join(format!("fe-agent-run-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("claude");
        std::fs::write(&script, "#!/bin/sh\necho '{\"type\":\"system\"}'\nread line\necho \"$line\"\necho oops >&2\nexit 3\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut child = Command::new(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                tx.send(line).unwrap();
            }
        });
        assert_eq!(rx.recv().unwrap(), r#"{"type":"system"}"#);
        stdin.write_all(b"{\"type\":\"user\"}\n").unwrap();
        assert_eq!(rx.recv().unwrap(), r#"{"type":"user"}"#);
        assert_eq!(child.wait().unwrap().code(), Some(3));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
