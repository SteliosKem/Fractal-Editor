//! The debugger: a client for the Debug Adapter Protocol, talking to LLDB's
//! adapter (`lldb-dap`, which comes with Xcode's command line tools) on
//! macOS, and to gdb's (`gdb -i=dap`, gdb 14 or later) on Windows.
//!
//! Rust only carries messages: it starts the adapter, frames requests
//! (`Content-Length` headers over stdin/stdout), matches responses to their
//! requests, and forwards events (stopped, output, exitedâ€¦) to the window as
//! `debug-event`. What to ask and how to show it is in the frontend
//! (src/debug/).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Runtime, State};

/// A request gets no answer after this long: the adapter is stuck.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

type Pending = Arc<Mutex<HashMap<i64, Sender<Value>>>>;

/// One debugging session: the adapter process and its pipes.
pub struct Session {
    child: Child,
    stdin: Mutex<ChildStdin>,
    seq: AtomicI64,
    pending: Pending,
}

impl Session {
    /// Send a request and wait for its response (its full message).
    pub fn request(&self, command: &str, arguments: Value) -> Result<Value, String> {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = channel();
        self.pending.lock().unwrap().insert(seq, tx);
        let message =
            json!({"seq": seq, "type": "request", "command": command, "arguments": arguments});
        write_message(&mut *self.stdin.lock().unwrap(), &message).map_err(|e| {
            self.pending.lock().unwrap().remove(&seq);
            format!("The debugger isn't running: {e}")
        })?;
        let response = rx.recv_timeout(REQUEST_TIMEOUT).map_err(|_| {
            self.pending.lock().unwrap().remove(&seq);
            format!("The debugger didn't answer '{command}'.")
        })?;
        if response["success"].as_bool() == Some(false) {
            let why = response["body"]["error"]["format"]
                .as_str()
                .or(response["message"].as_str())
                .unwrap_or("failed");
            return Err(format!("{command}: {why}"));
        }
        Ok(response)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct Debugger {
    session: Mutex<Option<Arc<Session>>>,
    next_id: Mutex<u64>,
}

impl Debugger {
    fn current(&self) -> Result<Arc<Session>, String> {
        self.session
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "No debugging session.".to_string())
    }
}

/// Write one protocol message: a `Content-Length` header, then the JSON.
fn write_message(out: &mut impl Write, message: &Value) -> std::io::Result<()> {
    let body = message.to_string();
    write!(out, "Content-Length: {}\r\n\r\n{}", body.len(), body)?;
    out.flush()
}

/// Read one protocol message (None at the end of the stream).
fn read_message(input: &mut impl BufRead) -> Option<Value> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if input.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(n) = line.strip_prefix("Content-Length:") {
            length = n.trim().parse::<usize>().ok();
        }
    }
    let mut body = vec![0; length?];
    input.read_exact(&mut body).ok()?;
    serde_json::from_slice(&body).ok()
}

/// The debug adapter to start: a program and its arguments.
#[derive(Debug, Clone)]
pub struct Adapter {
    pub program: PathBuf,
    pub args: Vec<&'static str>,
}

/// The debug adapter. macOS: LLDB's `lldb-dap`, next to Xcode's (or the
/// command line tools') lldb. Windows: gdb (MinGW-w64's, which comes with
/// the gcc that links Fractal programs) in its Debug Adapter Protocol mode
/// (gdb 14 or later); it reads the DWARF the compiler writes with `-g`.
pub fn find_adapter() -> Option<Adapter> {
    if cfg!(windows) {
        return which_in_path("gdb.exe").map(|program| Adapter {
            program,
            // Quiet: no "[New Thread â€¦]" lines among the program's output.
            args: vec![
                "-q",
                "-i=dap",
                "-iex",
                "set print thread-events off",
                "-iex",
                "unset environment PYTHONHOME",
            ],
        });
    }
    let lldb = |program| Adapter {
        program,
        args: Vec::new(),
    };
    for tool in ["lldb-dap", "lldb-vscode"] {
        let found = Command::new("xcrun")
            .args(["-f", tool])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
        if let Some(path) = found.filter(|p| p.is_file()) {
            return Some(lldb(path));
        }
    }
    which_in_path("lldb-dap").map(lldb)
}

/// Where gdb's built-in Python finds its library, when it's in the same
/// MinGW-w64 folder. WinLibs' Python looks for its compiled modules in the
/// folder it was built in, and without them the adapter can't start. (gdb
/// unsets this for the program being debugged: see `find_adapter`.)
fn python_home(gdb: &Path) -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    // winget may put a link to gdb on the PATH.
    let gdb = std::fs::read_link(gdb).unwrap_or_else(|_| gdb.to_path_buf());
    let home = gdb.parent()?.parent()?;
    std::fs::read_dir(home.join("lib"))
        .ok()?
        .filter_map(Result::ok)
        .any(|e| {
            e.file_name().to_string_lossy().starts_with("python3")
                && e.path().join("lib-dynload").is_dir()
        })
        .then(|| home.to_path_buf())
}

/// Why there's no adapter, and how to get one.
fn missing_adapter() -> &'static str {
    if cfg!(windows) {
        "gdb wasn't found. It comes with MinGW-w64, as gcc does (e.g. winget install BrechtSanders.WinLibs.POSIX.UCRT); debugging needs gdb 14 or later."
    } else {
        "LLDB's debug adapter (lldb-dap) wasn't found. Install Xcode or its command line tools (xcode-select --install)."
    }
}

/// `name` in the folders programs are looked up in (see env.rs).
fn which_in_path(name: &str) -> Option<PathBuf> {
    crate::env::path_dirs()
        .into_iter()
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

#[derive(Serialize, Clone)]
struct DebugEvent {
    session: u64,
    /// The protocol event (`stopped`, `output`, â€¦), or `ended` when the
    /// adapter exits.
    event: String,
    body: Value,
}

/// Start the adapter and send `initialize`; returns the session id and the
/// adapter's capabilities. The frontend then sends `launch`, breakpoints and
/// `configurationDone` with `debug_request`.
pub fn start<R: Runtime>(
    app: AppHandle<R>,
    debugger: &Debugger,
    adapter: &Adapter,
) -> Result<(u64, Value), String> {
    // Without a console of its own (env::command): the program being
    // debugged gets none either, and its output comes as `output` events.
    let mut command = crate::env::command(&adapter.program);
    if let Some(home) = python_home(&adapter.program) {
        command.env("PYTHONHOME", home);
    }
    let mut child = command
        .args(&adapter.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Couldn't start {}: {e}", adapter.program.display()))?;
    let adapter_id = if cfg!(windows) { "gdb" } else { "lldb" };
    let stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let id = {
        let mut next = debugger.next_id.lock().unwrap();
        *next += 1;
        *next
    };
    let pending: Pending = Arc::default();
    let session = Arc::new(Session {
        child,
        stdin: Mutex::new(stdin),
        seq: AtomicI64::new(1),
        pending: pending.clone(),
    });

    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Some(message) = read_message(&mut reader) {
            match message["type"].as_str() {
                Some("response") => {
                    let seq = message["request_seq"].as_i64().unwrap_or(-1);
                    if let Some(tx) = pending.lock().unwrap().remove(&seq) {
                        let _ = tx.send(message);
                    }
                }
                Some("event") => {
                    let _ = app.emit(
                        "debug-event",
                        DebugEvent {
                            session: id,
                            event: message["event"].as_str().unwrap_or("").to_string(),
                            body: message["body"].clone(),
                        },
                    );
                }
                // Reverse requests (e.g. runInTerminal) aren't supported.
                _ => {}
            }
        }
        pending.lock().unwrap().clear();
        let _ = app.emit(
            "debug-event",
            DebugEvent {
                session: id,
                event: "ended".into(),
                body: Value::Null,
            },
        );
    });

    let capabilities = session.request(
        "initialize",
        json!({
            "clientID": "fractal-editor",
            "clientName": "Fractal Editor",
            "adapterID": adapter_id,
            "pathFormat": "path",
            "linesStartAt1": true,
            "columnsStartAt1": true,
            "supportsVariableType": true,
            "supportsMemoryReferences": true,
        }),
    )?;
    let previous = debugger.session.lock().unwrap().replace(session);
    drop(previous); // a previous session's adapter is stopped
    Ok((id, capabilities["body"].clone()))
}

#[derive(Serialize)]
pub struct Started {
    session: u64,
    capabilities: Value,
}

/// Start a debugging session (the adapter), replacing any current one.
#[tauri::command]
pub async fn debug_start<R: Runtime>(
    app: AppHandle<R>,
    debugger: State<'_, Debugger>,
) -> Result<Started, String> {
    let adapter = find_adapter().ok_or(missing_adapter())?;
    // An async command runs off the main thread, so waiting for `initialize` is fine.
    let (session, capabilities) = start(app, debugger.inner(), &adapter)?;
    Ok(Started {
        session,
        capabilities,
    })
}

/// Send a request to the current session; returns the response's body.
#[tauri::command]
pub async fn debug_request(
    command: String,
    arguments: Value,
    debugger: State<'_, Debugger>,
) -> Result<Value, String> {
    let session = debugger.current()?;
    tauri::async_runtime::spawn_blocking(move || {
        session
            .request(&command, arguments)
            .map(|r| r["body"].clone())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// End the session: ask the adapter to stop the program, then stop it.
#[tauri::command]
pub async fn debug_stop(debugger: State<'_, Debugger>) -> Result<(), String> {
    let Some(session) = debugger.session.lock().unwrap().take() else {
        return Ok(());
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _ = session.request("disconnect", json!({"terminateDebuggee": true}));
        drop(session);
    })
    .await
    .map_err(|e| e.to_string())
}

/// Whether macOS lets this user debug programs (Developer Tools access);
/// without it every launch waits for an administrator's approval.
#[tauri::command]
pub fn debug_permission() -> Option<bool> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let out = Command::new("/usr/sbin/DevToolsSecurity")
        .arg("-status")
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
    Some(text.contains("enabled") && !text.contains("disabled"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_and_reads_messages() {
        let mut out = Vec::new();
        write_message(&mut out, &json!({"seq": 1, "type": "request"})).unwrap();
        write_message(
            &mut out,
            &json!({"seq": 2, "type": "event", "event": "stopped"}),
        )
        .unwrap();
        let text = String::from_utf8(out.clone()).unwrap();
        let first = r#"{"seq":1,"type":"request"}"#;
        assert!(text.starts_with(&format!("Content-Length: {}\r\n\r\n{first}", first.len())));
        let mut reader = BufReader::new(&out[..]);
        assert_eq!(read_message(&mut reader).unwrap()["seq"], 1);
        assert_eq!(read_message(&mut reader).unwrap()["event"], "stopped");
        assert!(read_message(&mut reader).is_none());
    }

    /// With the adapter (lldb-dap, or gdb on Windows): the session starts, answers `initialize` with
    /// its capabilities, and stops cleanly.
    #[test]
    fn talks_to_the_adapter() {
        let Some(adapter) = find_adapter() else {
            return;
        };
        let app = tauri::test::mock_app();
        let debugger = Debugger::default();
        let (_, capabilities) = start(app.handle().clone(), &debugger, &adapter).unwrap();
        assert_eq!(capabilities["supportsConfigurationDoneRequest"], true);
        let session = debugger.current().unwrap();
        let _ = session.request("disconnect", json!({}));
    }
}

#[cfg(test)]
mod real {
    use super::*;
    use std::sync::mpsc::{Receiver, channel};
    use tauri::Listener;

    fn wait_for(events: &Receiver<(String, Value)>, name: &str) -> Value {
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match events.recv_timeout(left) {
                Ok((event, body)) if event == name => return body,
                Ok(_) => continue,
                Err(_) => break,
            }
        }
        panic!("no '{name}' event from the debug adapter");
    }

    /// With the real compiler (FRACTAL_COMPILER) and the adapter (LLDB with
    /// Developer Tools access on macOS, gdb on Windows): a -g program stops
    /// at a breakpoint by source line, and the frame, rbp and memory can be
    /// read as the editor does.
    #[test]
    fn debugs_a_fractal_program() {
        let (Ok(compiler), Some(adapter)) = (std::env::var("FRACTAL_COMPILER"), find_adapter())
        else {
            return;
        };
        if debug_permission() == Some(false) {
            return;
        }
        let dir = std::env::temp_dir().join("fe-debug-real");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("prog.frc");
        std::fs::write(
            &source,
            "let total: i32 = 40;\nlet more: i32 = 2;\ntotal = total + more;\nreturn total;\n",
        )
        .unwrap();
        let status = crate::env::command(&compiler)
            .args([
                "-f",
                source.to_str().unwrap(),
                "-o",
                dir.join("out").to_str().unwrap(),
                "-g",
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let map: Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("out/prog.debug.json")).unwrap(),
        )
        .unwrap();
        let total = map["functions"][0]["variables"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["name"] == "total")
            .unwrap()["offset"]
            .as_i64()
            .unwrap();

        let app = tauri::test::mock_app();
        let (tx, events) = channel();
        let tx = Mutex::new(tx);
        app.listen_any("debug-event", move |e| {
            let event: Value = serde_json::from_str(e.payload()).unwrap();
            let _ = tx.lock().unwrap().send((
                event["event"].as_str().unwrap_or("").to_string(),
                event["body"].clone(),
            ));
        });
        let debugger = Debugger::default();
        start(app.handle().clone(), &debugger, &adapter).unwrap();
        let session = debugger.current().unwrap();

        // As the editor does: launch, then breakpoints and configurationDone after `initialized`.
        let launcher = session.clone();
        let program = dir.join(if cfg!(windows) {
            "out/prog.exe"
        } else {
            "out/prog"
        });
        let cwd = dir.clone();
        let launch = std::thread::spawn(move || {
            launcher.request(
                "launch",
                json!({"program": program, "cwd": cwd, "args": [], "stopOnEntry": false}),
            )
        });
        wait_for(&events, "initialized");
        let set = session
            .request(
                "setBreakpoints",
                json!({"source": {"path": source}, "breakpoints": [{"line": 3}]}),
            )
            .unwrap();
        // gdb sets a breakpoint as pending before the program is loaded,
        // and sends a `breakpoint` event when it resolves it.
        let breakpoint = &set["body"]["breakpoints"][0];
        assert!(
            breakpoint["verified"] == true || breakpoint["reason"] == "pending",
            "{set}"
        );
        session.request("configurationDone", json!({})).unwrap();
        launch.join().unwrap().unwrap();

        let stopped = wait_for(&events, "stopped");
        let thread = stopped["threadId"].as_i64().unwrap();
        let stack = session
            .request("stackTrace", json!({"threadId": thread, "levels": 5}))
            .unwrap();
        let frame = &stack["body"]["stackFrames"][0];
        assert_eq!(frame["line"], 3, "{stack}");
        assert!(
            frame["source"]["path"]
                .as_str()
                .unwrap()
                .ends_with("prog.frc")
        );
        assert!(frame["name"].as_str().unwrap().starts_with("main"));

        let rbp = session
            .request(
                "evaluate",
                json!({"expression": "$rbp", "frameId": frame["id"], "context": "watch"}),
            )
            .unwrap();
        let rbp = rbp["body"]["result"].as_str().unwrap().to_string();
        let at = i64::from_str_radix(
            rbp.trim_start_matches("0x")
                .split_whitespace()
                .next()
                .unwrap(),
            16,
        )
        .unwrap()
            + total;
        let memory = session
            .request(
                "readMemory",
                json!({"memoryReference": format!("0x{at:x}"), "offset": 0, "count": 4}),
            )
            .unwrap();
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(memory["body"]["data"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            i32::from_le_bytes(bytes[..4].try_into().unwrap()),
            40,
            "total before line 3 runs"
        );

        session
            .request("next", json!({"threadId": thread}))
            .unwrap();
        let _ = wait_for(&events, "stopped");
        let memory = session
            .request(
                "readMemory",
                json!({"memoryReference": format!("0x{at:x}"), "offset": 0, "count": 4}),
            )
            .unwrap();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(memory["body"]["data"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            i32::from_le_bytes(bytes[..4].try_into().unwrap()),
            42,
            "total after line 3"
        );

        session
            .request("continue", json!({"threadId": thread}))
            .unwrap();
        let exited = wait_for(&events, "exited");
        assert_eq!(exited["exitCode"], 42);
        let _ = session.request("disconnect", json!({}));
    }
}
