//! Fractal compiler integration: find the compiler, check a buffer with it,
//! and turn its error output into editor diagnostics.
//!
//! The compiler (https://github.com/SteliosKem/Fractal) has no check-only
//! mode, so we compile a temporary copy of the buffer with `-f <file> -o
//! <temp dir>`: nothing is written into the project. Errors stop the
//! pipeline before code generation, so failing checks are quick.
//!
//! Its errors look like this (with ANSI colors, on stdout):
//!
//! ```text
//! Error: Expected ';'
//! main.frc 3:12:  let x = 5
//!                          ^
//! ```
//!
//! where `3` is the 1-based line and `12` the 0-based byte column; the
//! `^~~~` underline gives the length.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

use regex::Regex;
use serde::Serialize;
use tauri::State;

use crate::settings::SettingsStore;

/// A check that takes longer than this is stopped.
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Diagnostic {
    severity: Severity,
    message: String,
    /// 1-based line.
    line: usize,
    /// UTF-16 column and length within the line (what the editor uses).
    col: usize,
    len: usize,
}

#[derive(Serialize)]
pub struct CheckResult {
    /// The compiler that ran, or `None` if there's no usable one (see `problem`).
    compiler: Option<PathBuf>,
    diagnostics: Vec<Diagnostic>,
    /// Why this check produced nothing (e.g. it timed out).
    failure: Option<String>,
    /// Why there's no usable compiler (not found, or doesn't report errors).
    problem: Option<String>,
}

#[derive(Serialize)]
pub struct CompilerInfo {
    path: Option<PathBuf>,
    problem: Option<String>,
}

// ---------- Finding the compiler ----------

pub(crate) fn is_executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    meta.is_file()
}

/// Folders to look in (the login shell's PATH and install folders; see env.rs).
fn search_dirs() -> Vec<PathBuf> {
    crate::env::path_dirs().to_vec()
}

pub(crate) fn expand_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) => PathBuf::from(home).join(rest),
        _ => PathBuf::from(path),
    }
}

/// Executables the `fractalCompiler` setting could mean, in search order: the
/// path it names, or every `name` (default `Fractal`) on the search path.
fn candidates(setting: &str, dirs: &[PathBuf]) -> Vec<PathBuf> {
    let setting = setting.trim();
    let name = if setting.is_empty() {
        "Fractal"
    } else {
        setting
    };
    if name.contains('/') || name.contains('\\') {
        let path = expand_home(name);
        if path.is_dir() {
            // A folder: the compiler inside it, or in its `Fractal` subfolder
            // (so both `build/Fractal` and `build` work for a CMake build).
            return [
                path.join(exe_name("Fractal")),
                path.join("Fractal").join(exe_name("Fractal")),
            ]
            .into_iter()
            .filter(|p| is_executable(p))
            .collect();
        }
        return if is_executable(&path) {
            vec![path]
        } else {
            Vec::new()
        };
    }
    let names: Vec<String> = if cfg!(windows) {
        vec![format!("{name}.exe"), name.to_string()]
    } else {
        vec![name.to_string()]
    };
    let mut found: Vec<PathBuf> = Vec::new();
    for path in dirs
        .iter()
        .flat_map(|dir| names.iter().map(move |n| dir.join(n)))
    {
        if is_executable(&path) && !found.contains(&path) {
            found.push(path);
        }
    }
    found
}

fn exe_name(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// Why an explicit compiler setting doesn't point at a compiler.
fn explain_missing(setting: &str) -> String {
    let path = expand_home(setting);
    let what = if path.is_dir() {
        format!(
            "There's no Fractal executable in the folder “{}”.",
            path.display()
        )
    } else if path.exists() {
        format!("“{}” isn't an executable program.", path.display())
    } else if setting.contains('/') || setting.contains('\\') {
        format!("Nothing exists at “{}”.", path.display())
    } else {
        format!("No program named “{setting}” was found.")
    };
    format!("{what} Choose the compiler in Settings › Fractal.")
}

/// The first candidate, whether or not it works.
#[cfg(test)]
fn find_compiler(setting: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    candidates(setting, dirs).into_iter().next()
}

/// Per compiler binary: its modification time when checked, and the verdict.
type Verified = Mutex<HashMap<PathBuf, (Option<SystemTime>, bool)>>;

/// A file with a certain error, to see whether a compiler reports errors.
const PROBE_SOURCE: &str = "<define>\nfn main(): i32 {\n    return 1\n}\n<!define>\n";
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// Whether `compiler` reports the error in `PROBE_SOURCE`. An outdated build
/// may print nothing at all, which would look like "no issues". Remembered
/// per binary (path + modification time), so it runs once.
fn reports_errors(compiler: &Path) -> bool {
    static VERIFIED: LazyLock<Verified> = LazyLock::new(Default::default);
    let modified = std::fs::metadata(compiler).and_then(|m| m.modified()).ok();
    if let Some(&(when, ok)) = VERIFIED.lock().unwrap().get(compiler)
        && when == modified
    {
        return ok;
    }
    let ok = run_compiler(compiler, PROBE_SOURCE, "probe.frc", PROBE_TIMEOUT)
        .map(|out| {
            parse_output(&out, PROBE_SOURCE)
                .iter()
                .any(|d| d.severity == Severity::Error)
        })
        .unwrap_or(false);
    VERIFIED
        .lock()
        .unwrap()
        .insert(compiler.to_path_buf(), (modified, ok));
    ok
}

/// The compiler to check with, or why there isn't one.
pub fn usable_compiler(setting: &str, dirs: &[PathBuf]) -> Result<PathBuf, String> {
    let found = candidates(setting, dirs);
    if let Some(good) = found.iter().find(|c| reports_errors(c)) {
        return Ok(good.clone());
    }
    Err(match found.first() {
        Some(first) => format!(
            "{} doesn't report errors (it may be outdated). Update it, or choose another compiler in Settings › Fractal.",
            first.display()
        ),
        None if setting.trim().is_empty() => {
            "The Fractal compiler wasn't found. Set its path in Settings › Fractal.".to_string()
        }
        None => explain_missing(setting.trim()),
    })
}

// ---------- Parsing its output ----------

static ANSI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*m").unwrap());
/// `file:line:col:  ` (1-based column, current compilers) or the older
/// `file line:col:  ` (0-based column).
static LOCATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.*?)([: ])(\d+):(\d+):  ").unwrap());

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Turn the compiler's output into diagnostics, positioned in `source`.
pub fn parse_output(output: &str, source: &str) -> Vec<Diagnostic> {
    let clean = ANSI.replace_all(output, "");
    let lines: Vec<&str> = clean.lines().collect();
    let source_lines: Vec<&str> = source.split('\n').collect();
    let mut out = Vec::new();

    for (i, line) in lines.iter().enumerate() {
        let (severity, message) = if let Some(m) = line.strip_prefix("Error: ") {
            (Severity::Error, m)
        } else if let Some(m) = line.strip_prefix("Warning: ") {
            (Severity::Warning, m)
        } else {
            continue;
        };
        let Some(location) = lines.get(i + 1).and_then(|l| LOCATION.captures(l)) else {
            continue; // an error without a position (e.g. a missing file)
        };
        let line_no: usize = location[3].parse().unwrap_or(1).max(1);
        let byte_col: usize = location[4].parse().unwrap_or(0);
        let byte_col = if &location[2] == ":" {
            byte_col.saturating_sub(1)
        } else {
            byte_col
        };
        let underline = lines.get(i + 2).map(|l| l.trim_start()).unwrap_or("");
        let byte_len = underline
            .chars()
            .take_while(|c| *c == '^' || *c == '~')
            .count()
            .max(1);

        let line_no = line_no.min(source_lines.len().max(1));
        let text = source_lines.get(line_no - 1).copied().unwrap_or("");
        let text = text.strip_suffix('\r').unwrap_or(text);
        let start = text.floor_char_boundary(byte_col.min(text.len()));
        let end = text.ceil_char_boundary((start + byte_len).min(text.len()));
        out.push(Diagnostic {
            severity,
            message: message.trim().to_string(),
            line: line_no,
            col: utf16_len(&text[..start]),
            len: utf16_len(&text[start..end]),
        });
    }
    out
}

// ---------- Running it ----------

static CHECK_ID: AtomicU64 = AtomicU64::new(0);

/// Compile `source` (as `file_name`) in a fresh temp folder; returns stdout + stderr.
pub fn run_compiler(
    compiler: &Path,
    source: &str,
    file_name: &str,
    timeout: Duration,
) -> Result<String, String> {
    let id = CHECK_ID.fetch_add(1, Ordering::Relaxed);
    let dir =
        std::env::temp_dir().join(format!("fractal-editor-check-{}-{id}", std::process::id()));
    let out_dir = dir.join("out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let file = dir.join(file_name);
    let result = (|| {
        std::fs::write(&file, source).map_err(|e| e.to_string())?;
        let mut child = Command::new(compiler)
            .env("PATH", crate::env::path_var())
            .arg("-f")
            .arg(&file)
            .arg("-o")
            .arg(&out_dir)
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Couldn't run {}: {e}", compiler.display()))?;

        // Read both pipes on their own threads so a chatty compiler can't block.
        let mut stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let out = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stdout.read_to_string(&mut s);
            s
        });
        let err = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            s
        });

        let deadline = Instant::now() + timeout;
        loop {
            if child.try_wait().map_err(|e| e.to_string())?.is_some() {
                break;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "The Fractal compiler took longer than {}s and was stopped.",
                    timeout.as_secs()
                ));
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        Ok(out.join().unwrap_or_default() + &err.join().unwrap_or_default())
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// A file name for the temporary copy (the compiler names outputs after it).
fn check_file_name(path: Option<&Path>) -> String {
    let stem = path
        .and_then(|p| p.file_stem())
        .map(|s| {
            s.to_string_lossy().replace(
                |c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-',
                "_",
            )
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "untitled".into());
    format!("{stem}.frc")
}

// ---------- Commands ----------

/// Check a Fractal buffer with the compiler (on a temporary copy).
#[tauri::command]
pub async fn check_fractal(
    text: String,
    path: Option<PathBuf>,
    settings: State<'_, SettingsStore>,
) -> Result<CheckResult, String> {
    let setting = settings.current().fractal_compiler;
    tauri::async_runtime::spawn_blocking(move || {
        let compiler = match usable_compiler(&setting, &search_dirs()) {
            Ok(compiler) => compiler,
            Err(problem) => {
                return CheckResult {
                    compiler: None,
                    diagnostics: Vec::new(),
                    failure: None,
                    problem: Some(problem),
                };
            }
        };
        let file_name = check_file_name(path.as_deref());
        match run_compiler(&compiler, &text, &file_name, CHECK_TIMEOUT) {
            Ok(output) => CheckResult {
                diagnostics: parse_output(&output, &text),
                compiler: Some(compiler),
                failure: None,
                problem: None,
            },
            Err(failure) => CheckResult {
                compiler: Some(compiler),
                diagnostics: Vec::new(),
                failure: Some(failure),
                problem: None,
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Where to build a single .frc file (outside the user's folders): a
/// folder per source file in the app's cache.
#[tauri::command]
pub fn fractal_build_dir<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: PathBuf,
) -> Result<PathBuf, String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    use tauri::Manager;
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    let stem = check_file_name(Some(&path))
        .trim_end_matches(".frc")
        .to_string();
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("builds")
        .join(format!("{stem}-{:016x}", hasher.finish()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Which compiler this setting would use, or why none (for the settings window).
#[tauri::command]
pub async fn find_fractal_compiler(setting: String) -> CompilerInfo {
    tauri::async_runtime::spawn_blocking(move || match usable_compiler(&setting, &search_dirs()) {
        Ok(path) => CompilerInfo {
            path: Some(path),
            problem: None,
        },
        Err(problem) => CompilerInfo {
            path: None,
            problem: Some(problem),
        },
    })
    .await
    .unwrap_or(CompilerInfo {
        path: None,
        problem: Some("Couldn't look for the compiler.".into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\x1b[91m\x1b[4mError\x1b[24m: \x1b[0m\x1b[97mExpected ';'\x1b[0m\n\
        main.frc 3:12:      let x = 5\x1b[91mreturn\x1b[0m\n\
        \x20                      ^~~~~\x1b[0m\n\
        \x1b[96m\x1b[4mWarning\x1b[24m: \x1b[0m\x1b[97mUnused expression\x1b[0m\n\
        my file.frc 4:4:      x;\n\
        \x20             ^\n\
        Source file does not exist: \"x\"\n";

    #[test]
    fn parses_errors_and_warnings() {
        let source = "<define>\nfn main(): i32 {\n    let x = 5return 1;\n    x;\n}\n";
        let diagnostics = parse_output(SAMPLE, source);
        assert_eq!(
            diagnostics,
            vec![
                Diagnostic {
                    severity: Severity::Error,
                    message: "Expected ';'".into(),
                    line: 3,
                    col: 12,
                    len: 5
                },
                Diagnostic {
                    severity: Severity::Warning,
                    message: "Unused expression".into(),
                    line: 4,
                    col: 4,
                    len: 1
                },
            ]
        );
    }

    /// Captured from the compiler (Fractal-1 build, July 2026) on a small file.
    const REAL: &str = "\x1b[96m\x1b[4mWarning\x1b[24m: \x1b[0m\x1b[97mUnused expression\x1b[0m\n\
        semantic.frc 4:4:  \x1b[96mx\x1b[0m;\n\
        \x20                  \x1b[96m^\x1b[0m\n\
        \x1b[91m\x1b[4mError\x1b[24m: \x1b[0m\x1b[97mUndefined name 'undefinedName'\x1b[0m\n\
        semantic.frc 5:11:  return \x1b[91mundefinedName\x1b[0m;\n\
        \x20                          \x1b[91m^~~~~~~~~~~~~\x1b[0m\n";

    /// Captured from the compiler (Fractal-1, December 2026): `file:line:col`
    /// with a 1-based column, no colours when stderr isn't a terminal.
    const CURRENT: &str = "Warning: Statements outside <define> are checked but not compiled; put executable code inside fn main()\n\
        x y.frc:10:5:  let top: i32 = 1;\n\
        \x20                  ^~~\n\
        Error: Undefined name 'undefinedName'\n\
        x y.frc:4:18:  let x: i32 = undefinedName;\n\
        \x20                           ^~~~~~~~~~~~~\n\
        Error: Expected ';', found '}'\n\
        x y.frc:7:13:  return 0\n\
        \x20                      ^\n\
        Error: Expected '}' to close the block opened on line 2, found end of file\n\
        x y.frc:11:1:  (end of file)\n\
        3 errors and 1 warning generated.\n";

    #[test]
    fn parses_current_compiler_output() {
        let source = "<define>\nfn main(): i32 {\n    let a: [i32, 3] = [1, 2, 3];\n    let x: i32 = undefinedName;\n\n\n    return 0\n}\n<!define>\nlet top: i32 = 1;\n";
        let d = parse_output(CURRENT, source);
        let at: Vec<_> = d
            .iter()
            .map(|d| (d.severity, d.line, d.col, d.len))
            .collect();
        assert_eq!(
            at,
            vec![
                (Severity::Warning, 10, 4, 3),
                (Severity::Error, 4, 17, 13),
                (Severity::Error, 7, 12, 0),
                (Severity::Error, 11, 0, 0),
            ]
        );
        assert_eq!(d[1].message, "Undefined name 'undefinedName'");
    }

    #[test]
    fn parses_real_compiler_output() {
        let source = "<define>\nfn main(): i32 {\n    let x: i32 = 5;\n    x;\n    return undefinedName;\n}\n<!define>\n";
        assert_eq!(
            parse_output(REAL, source),
            vec![
                Diagnostic {
                    severity: Severity::Warning,
                    message: "Unused expression".into(),
                    line: 4,
                    col: 4,
                    len: 1
                },
                Diagnostic {
                    severity: Severity::Error,
                    message: "Undefined name 'undefinedName'".into(),
                    line: 5,
                    col: 11,
                    len: 13,
                },
            ]
        );
    }

    #[test]
    fn columns_become_utf16_and_are_clamped() {
        let output =
            "Error: Bad\nmain.frc 1:6:  x\n   ^~\nError: Past the end\nmain.frc 99:50:  x\n ^\n";
        // "é" is 2 bytes in UTF-8 but 1 UTF-16 unit, so byte column 6 is UTF-16 column 5.
        let d = parse_output(output, "let é = 1;\nlast");
        assert_eq!((d[0].line, d[0].col, d[0].len), (1, 5, 2));
        assert_eq!((d[1].line, d[1].col, d[1].len), (2, 4, 0));
    }

    #[test]
    fn finds_the_compiler_by_path_or_name() {
        let dir = std::env::temp_dir().join(format!("fractal-find-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join(if cfg!(windows) {
            "Fractal.exe"
        } else {
            "Fractal"
        });
        std::fs::write(&exe, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let dirs = vec![PathBuf::from("/definitely/not/here"), dir.clone()];
        assert_eq!(find_compiler("", &dirs), Some(exe.clone()));
        assert_eq!(find_compiler(exe.to_str().unwrap(), &[]), Some(exe.clone()));
        assert_eq!(find_compiler("NoSuchCompiler", &dirs), None);
        assert_eq!(find_compiler("/no/such/Fractal", &dirs), None);
    }

    #[test]
    fn temp_file_names_are_safe() {
        assert_eq!(
            check_file_name(Some(Path::new("/p/src/my prog.frc"))),
            "my_prog.frc"
        );
        assert_eq!(check_file_name(None), "untitled.frc");
    }

    /// A stand-in compiler: a shell script.
    #[cfg(unix)]
    fn fake_compiler(name: &str, script: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = std::env::temp_dir().join(format!("fractal-fake-{name}-{}", std::process::id()));
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn runs_the_compiler_on_a_temp_copy() {
        // Echo the args, the file's contents and the working folder as the "compiler output".
        let compiler = fake_compiler(
            "echo",
            r#"echo "$1 $4"; cat "$2"; echo; pwd; echo "err" 1>&2"#,
        );
        let out = run_compiler(&compiler, "let x = 1;", "main.frc", CHECK_TIMEOUT).unwrap();
        assert!(out.starts_with("-f "), "{out}");
        assert!(out.contains("let x = 1;"));
        assert!(out.contains("err"));
        // It ran in its own temp folder, which is removed afterwards.
        let dir = out
            .lines()
            .find(|l| l.contains("fractal-editor-check-"))
            .expect("working folder");
        assert!(!Path::new(dir).exists(), "{dir} was left behind");
    }

    /// Prints the error the probe file should produce.
    #[cfg(unix)]
    const REPORTS: &str = r#"echo "Error: Expected ';'"; echo "probe.frc 4:0:  }"; echo "^""#;

    #[cfg(unix)]
    #[test]
    fn skips_compilers_that_dont_report_errors() {
        let base = std::env::temp_dir().join(format!("fractal-usable-{}", std::process::id()));
        let (silent_dir, good_dir) = (base.join("old"), base.join("new"));
        for (dir, script) in [(&silent_dir, "exit 0"), (&good_dir, REPORTS)] {
            std::fs::create_dir_all(dir).unwrap();
            let exe = fake_compiler(
                &format!("usable-{}", dir.file_name().unwrap().to_string_lossy()),
                script,
            );
            std::fs::rename(exe, dir.join("Fractal")).unwrap();
        }

        // Searching skips the silent (outdated) one and uses the next.
        let both = [silent_dir.clone(), good_dir.clone()];
        assert_eq!(usable_compiler("", &both), Ok(good_dir.join("Fractal")));

        // Only the silent one: explain why there's none.
        let err = usable_compiler("", std::slice::from_ref(&silent_dir)).unwrap_err();
        assert!(err.contains("doesn't report errors"), "{err}");

        // An explicit path that's silent is refused too; a good one is used.
        let silent = silent_dir.join("Fractal");
        assert!(usable_compiler(silent.to_str().unwrap(), &[]).is_err());
        let good = good_dir.join("Fractal");
        assert_eq!(usable_compiler(good.to_str().unwrap(), &[]), Ok(good));

        // A folder works: the compiler inside it, or in its Fractal subfolder.
        assert_eq!(
            usable_compiler(good_dir.to_str().unwrap(), &[]),
            Ok(good_dir.join("Fractal"))
        );
        let build = base.join("build");
        std::fs::create_dir_all(build.join("Fractal")).unwrap();
        std::fs::copy(good_dir.join("Fractal"), build.join("Fractal/Fractal")).unwrap();
        assert_eq!(
            usable_compiler(build.to_str().unwrap(), &[]),
            Ok(build.join("Fractal/Fractal"))
        );
        let with_slash = format!("{}/", build.join("Fractal").display());
        assert_eq!(
            usable_compiler(&with_slash, &[]),
            Ok(build.join("Fractal/Fractal"))
        );

        // Clear messages for what's wrong.
        let message = |setting: &str| usable_compiler(setting, &[]).unwrap_err();
        assert!(message("").contains("wasn't found"));
        assert!(message("/no/such/Fractal").contains("Nothing exists at"));
        let empty = base.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert!(message(empty.to_str().unwrap()).contains("no Fractal executable in the folder"));
        let text = base.join("notes.txt");
        std::fs::write(&text, "x").unwrap();
        assert!(message(text.to_str().unwrap()).contains("isn't an executable"));
    }

    #[cfg(unix)]
    #[test]
    fn stops_a_hanging_compiler() {
        let compiler = fake_compiler("hang", "sleep 10");
        let started = Instant::now();
        let err = run_compiler(&compiler, "", "main.frc", Duration::from_millis(300)).unwrap_err();
        assert!(err.contains("was stopped"));
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
