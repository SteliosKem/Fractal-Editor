//! Integrated terminal: the user's shell in a pseudo-terminal (portable-pty).
//!
//! Output is streamed to the frontend over a Tauri channel as raw bytes
//! (xterm.js decodes them, so multi-byte characters split across reads are
//! fine); input and resizes come back as commands. Shells are killed when
//! their tab closes and when the app exits.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use portable_pty::{Child, ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Runtime, State};

/// One running shell.
pub struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

impl Session {
    /// Start `program args…` in a new PTY. `on_data` gets everything it
    /// prints; `on_exit` its exit code once it ends (and output is drained).
    pub fn spawn(
        program: &str,
        args: &[&str],
        cwd: &Path,
        size: (u16, u16),
        on_data: impl Fn(Vec<u8>) + Send + 'static,
        on_exit: impl FnOnce(Option<u32>) + Send + 'static,
    ) -> Result<Session, String> {
        let pty = native_pty_system()
            .openpty(PtySize {
                cols: size.0.max(2),
                rows: size.1.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Couldn't open a terminal: {e}"))?;

        let mut cmd = CommandBuilder::new(program);
        cmd.args(args);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "FractalEditor");
        // Tools installed with Homebrew etc. (apps from Finder get a minimal PATH).
        cmd.env("PATH", crate::env::path_var());
        // Apps started from Finder have no locale; shells then mangle UTF-8.
        if std::env::var_os("LANG").is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }

        let mut child: Box<dyn Child + Send + Sync> = pty
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Couldn't start {program}: {e}"))?;
        drop(pty.slave); // the child has its own handle; ours would keep the PTY open
        let killer = child.clone_killer();
        let mut reader = pty.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pty.master.take_writer().map_err(|e| e.to_string())?;

        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => on_data(buf[..n].to_vec()),
                }
            }
            let code = child.wait().ok().map(|status| status.exit_code());
            on_exit(code);
        });

        Ok(Session {
            master: pty.master,
            writer,
            killer,
        })
    }

    pub fn write(&mut self, data: &[u8]) -> std::io::Result<()> {
        self.writer.write_all(data)?;
        self.writer.flush()
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master
            .resize(PtySize {
                cols: cols.max(2),
                rows: rows.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())
    }

    pub fn kill(&mut self) {
        let _ = self.killer.kill();
    }
}

/// The user's shell, started as a login shell so it sets up PATH etc. (Apps
/// launched from Finder otherwise get a minimal PATH.)
fn default_shell() -> (String, Vec<&'static str>) {
    #[cfg(windows)]
    {
        let shell = std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into());
        (shell, vec![])
    }
    #[cfg(not(windows))]
    {
        let fallback = if cfg!(target_os = "macos") {
            "/bin/zsh"
        } else {
            "/bin/bash"
        };
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| fallback.into());
        (shell, vec!["-l"])
    }
}

#[derive(Default)]
pub struct Terminals {
    next_id: AtomicU32,
    sessions: Arc<Mutex<HashMap<u32, Session>>>,
}

impl Terminals {
    /// Kill every shell (app exit).
    pub fn kill_all(&self) {
        for session in self.sessions.lock().unwrap().values_mut() {
            session.kill();
        }
    }
}

#[derive(Serialize, Clone)]
struct TerminalExit {
    id: u32,
    code: Option<u32>,
}

/// Start a shell (or `command`, e.g. a build or the program being run) in
/// `cwd` (default: home). Output goes to `on_data`; when it ends, a
/// `terminal-exit` event is emitted. Returns the terminal's id.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn terminal_spawn<R: Runtime>(
    app: AppHandle<R>,
    cwd: Option<PathBuf>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    command: Option<Vec<String>>,
    terminals: State<'_, Terminals>,
) -> Result<u32, String> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let cwd = cwd
        .filter(|d| d.is_dir())
        .or(home)
        .unwrap_or_else(|| PathBuf::from("/"));
    let (program, args): (String, Vec<String>) = match command {
        Some(command) if !command.is_empty() => (command[0].clone(), command[1..].to_vec()),
        _ => {
            let (shell, args) = default_shell();
            (shell, args.into_iter().map(String::from).collect())
        }
    };
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let id = terminals.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let sessions = terminals.sessions.clone();

    let session = Session::spawn(
        &program,
        &args,
        &cwd,
        (cols, rows),
        move |bytes| {
            let _ = on_data.send(InvokeResponseBody::Raw(bytes));
        },
        move |code| {
            sessions.lock().unwrap().remove(&id);
            let _ = app.emit("terminal-exit", TerminalExit { id, code });
        },
    )?;
    terminals.sessions.lock().unwrap().insert(id, session);
    Ok(id)
}

#[tauri::command]
pub fn terminal_write(
    id: u32,
    data: String,
    terminals: State<'_, Terminals>,
) -> Result<(), String> {
    let mut sessions = terminals.sessions.lock().unwrap();
    let session = sessions.get_mut(&id).ok_or("The terminal has ended.")?;
    session.write(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminal_resize(
    id: u32,
    cols: u16,
    rows: u16,
    terminals: State<'_, Terminals>,
) -> Result<(), String> {
    match terminals.sessions.lock().unwrap().get(&id) {
        Some(session) => session.resize(cols, rows),
        None => Ok(()), // already ended
    }
}

#[tauri::command]
pub fn terminal_kill(id: u32, terminals: State<'_, Terminals>) {
    if let Some(session) = terminals.sessions.lock().unwrap().get_mut(&id) {
        session.kill();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    type Output = Arc<Mutex<Vec<u8>>>;

    /// Start `sh -c script`, collecting output; returns (session, output, exit).
    fn run(script: &str, size: (u16, u16)) -> (Session, Output, mpsc::Receiver<Option<u32>>) {
        let output = Arc::new(Mutex::new(Vec::new()));
        let sink = output.clone();
        let (tx, exit) = mpsc::channel();
        let session = Session::spawn(
            "/bin/sh",
            &["-c", script],
            Path::new("/"),
            size,
            move |bytes| sink.lock().unwrap().extend(bytes),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        (session, output, exit)
    }

    fn wait_for(output: &Arc<Mutex<Vec<u8>>>, needle: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
            if text.contains(needle) || Instant::now() > deadline {
                return text;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn streams_output_and_reports_the_exit_code() {
        let (_session, output, exit) = run("printf 'héllo ✓'; exit 3", (80, 24));
        assert_eq!(exit.recv_timeout(Duration::from_secs(5)).unwrap(), Some(3));
        assert!(wait_for(&output, "héllo ✓").contains("héllo ✓"));
    }

    #[test]
    fn input_reaches_the_shell() {
        let (mut session, output, _exit) = run("read line; echo \"got:$line\"", (80, 24));
        session.write(b"ping\n").unwrap();
        assert!(wait_for(&output, "got:ping").contains("got:ping"));
    }

    #[test]
    fn resizing_is_visible_to_programs() {
        let (mut session, output, _exit) = run("read _; stty size", (80, 24));
        session.resize(100, 30).unwrap();
        session.write(b"\n").unwrap();
        assert!(wait_for(&output, "30 100").contains("30 100"));
    }

    #[test]
    fn kill_ends_the_shell() {
        let (mut session, _output, exit) = run("sleep 30", (80, 24));
        session.kill();
        assert!(exit.recv_timeout(Duration::from_secs(5)).is_ok());
    }

    #[test]
    fn sets_a_terminal_environment() {
        let (_session, output, _exit) = run("echo \"term=$TERM\"", (80, 24));
        assert!(wait_for(&output, "term=xterm-256color").contains("term=xterm-256color"));
    }
}
