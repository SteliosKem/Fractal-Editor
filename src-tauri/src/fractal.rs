//! Fractal compiler integration: find the compiler, check a buffer with it,
//! turn its errors into editor diagnostics, and show what it generates
//! (the Compiler Explorer).
//!
//! A buffer is checked by compiling a temporary copy with `-f <file> -o
//! <temp dir>` (plus `--check` when the compiler has it, so nothing is
//! assembled or linked): nothing is written into the project. Files of a
//! project are checked with the whole project instead (`fractal_project`).
//!
//! Current compilers take `--json` and print one JSON document on stdout
//! (version, success, and diagnostics with byte ranges, stage and notes).
//! Older ones ignore the flag and print text instead, which is still read:
//!
//! ```text
//! Error: Expected ';'
//! main.frc:3:13:  let x = 5
//!                           ^
//! ```
//!
//! (`file:line:column`, 1-based; older still: `file line:col`, 0-based
//! column). The `^~~~` underline gives the length.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::settings::SettingsStore;

/// A check that takes longer than this is stopped.
pub(crate) const CHECK_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
    /// What costs time in a loop (`--performance-notes`).
    Hint,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Diagnostic {
    pub(crate) severity: Severity,
    pub(crate) message: String,
    /// 1-based line.
    pub(crate) line: usize,
    /// UTF-16 column and length within the line (what the editor uses).
    pub(crate) col: usize,
    pub(crate) len: usize,
    /// The compiler pass that reported it (lexer, parser, analyzer, codegen).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) stage: Option<String>,
    /// The compiler's error code (E0010, W0001); `Fractal explain <code>`
    /// says what it means.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) code: Option<String>,
    /// Related places, e.g. where a name was first defined.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) notes: Vec<Note>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Note {
    pub(crate) message: String,
    pub(crate) line: usize,
    pub(crate) col: usize,
    /// The file it's in, when that's another file of the project.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) path: Option<PathBuf>,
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
    /// Definitions, references and types (compilers with `--symbols`).
    #[serde(skip_serializing_if = "Option::is_none")]
    symbols: Option<crate::fractal_symbols::Symbols>,
}

#[derive(Serialize)]
pub struct CompilerInfo {
    path: Option<PathBuf>,
    problem: Option<String>,
    /// Programs a build runs that aren't on the search path (BUILD_TOOLS).
    missing: Vec<&'static str>,
    /// Whether it runs tests (`Fractal test`, with `--report` for the results).
    tests: bool,
    /// Whether it runs a file with values for its `expects` (`Fractal run <file> [args]`).
    runs_files: bool,
}

/// Whether the compiler has `Fractal run <file>` (Product › Run with Arguments).
fn runs_files(compiler: &Path) -> bool {
    help_text(compiler).contains("run <file>")
}

/// Whether the compiler has `Fractal test` and `--report` (Product › Test).
fn runs_tests(compiler: &Path) -> bool {
    let help = help_text(compiler);
    help.contains("--report") && help.contains("  test")
}

/// What the compiler runs to make an executable (Sequence.cpp): `nasm` to
/// assemble its output, then `gcc` to link it with the C runtime. Checking
/// works without them; building doesn't.
const BUILD_TOOLS: [&str; 2] = ["nasm", "gcc"];

/// The BUILD_TOOLS not found in `dirs`.
fn missing_tools(dirs: &[PathBuf]) -> Vec<&'static str> {
    BUILD_TOOLS
        .into_iter()
        .filter(|tool| {
            !dirs
                .iter()
                .any(|dir| is_executable(&dir.join(exe_name(tool))))
        })
        .collect()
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
pub(crate) fn search_dirs() -> Vec<PathBuf> {
    crate::env::path_dirs()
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
            diagnostics_from(&out, PROBE_SOURCE, "probe.frc")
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
static HEADING: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(Error|Warning)(?:\[([EW]\d+)\])?: (.*)$").unwrap());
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
        // "Error: message", or with a code "Error[E0010]: message".
        let Some(heading) = HEADING.captures(line) else {
            continue;
        };
        let severity = if &heading[1] == "Error" {
            Severity::Error
        } else {
            Severity::Warning
        };
        let code = heading.get(2).map(|c| c.as_str().to_string());
        let message = heading.get(3).map_or("", |m| m.as_str());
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
            stage: None,
            code,
            notes: Vec::new(),
        });
    }
    out
}

// ---------- Reading its JSON ----------

#[derive(Deserialize)]
pub(crate) struct JsonDocument {
    pub(crate) version: u32,
    #[serde(default)]
    pub(crate) success: bool,
    #[serde(default)]
    pub(crate) diagnostics: Vec<JsonDiagnostic>,
}

#[derive(Deserialize)]
pub(crate) struct JsonDiagnostic {
    pub(crate) severity: String,
    pub(crate) message: String,
    #[serde(default)]
    pub(crate) stage: Option<String>,
    #[serde(default)]
    pub(crate) code: Option<String>,
    #[serde(default)]
    pub(crate) file: Option<String>,
    #[serde(default)]
    pub(crate) range: Option<JsonRange>,
    #[serde(default)]
    pub(crate) notes: Vec<JsonNote>,
}

#[derive(Deserialize)]
pub(crate) struct JsonNote {
    pub(crate) message: String,
    #[serde(default)]
    pub(crate) file: Option<String>,
    #[serde(default)]
    pub(crate) range: Option<JsonRange>,
}

#[derive(Deserialize)]
pub(crate) struct JsonRange {
    start: JsonPosition,
    end: JsonPosition,
}

#[derive(Deserialize)]
struct JsonPosition {
    /// 0-based byte offset into the file.
    offset: usize,
}

/// Line, UTF-16 column and length of a byte range (clipped to its first line).
pub(crate) fn locate(source: &str, range: &JsonRange) -> (usize, usize, usize) {
    let start = source.floor_char_boundary(range.start.offset.min(source.len()));
    let line_start = source[..start].rfind('\n').map_or(0, |i| i + 1);
    let line_end = source[start..]
        .find('\n')
        .map_or(source.len(), |i| start + i);
    let line_end = if source[..line_end].ends_with('\r') {
        line_end - 1
    } else {
        line_end
    }
    .max(start);
    let end = source.ceil_char_boundary(range.end.offset.clamp(start, line_end));
    let line = source[..start].matches('\n').count() + 1;
    (
        line,
        utf16_len(&source[line_start..start]),
        utf16_len(&source[start..end]),
    )
}

/// Whether a diagnostic's `file` is the one we compiled (`file_name`).
fn is_our_file(file: Option<&str>, file_name: &str) -> bool {
    file.and_then(|f| Path::new(f).file_name())
        .is_some_and(|n| n == file_name)
}

/// The compiler's JSON document (stdout with `--json`), or `None` if stdout
/// isn't one (an older compiler printing text). Only diagnostics located in
/// `file_name` are kept: build-system ones (no file) are about the toolchain.
fn parse_json(stdout: &str, source: &str, file_name: &str) -> Option<(bool, Vec<Diagnostic>)> {
    let doc: JsonDocument = serde_json::from_str(stdout.trim()).ok()?;
    if doc.version != 1 {
        return None;
    }
    let mut out = Vec::new();
    for d in doc.diagnostics {
        let severity = match d.severity.as_str() {
            "error" => Severity::Error,
            "warning" => Severity::Warning,
            "hint" => Severity::Hint,
            _ => continue,
        };
        let Some(range) = d
            .range
            .as_ref()
            .filter(|_| is_our_file(d.file.as_deref(), file_name))
        else {
            continue;
        };
        let (line, col, len) = locate(source, range);
        let notes = d
            .notes
            .iter()
            .filter(|n| is_our_file(n.file.as_deref(), file_name))
            .filter_map(|n| {
                let (line, col, _) = locate(source, n.range.as_ref()?);
                Some(Note {
                    message: n.message.clone(),
                    line,
                    col,
                    path: None,
                })
            })
            .collect();
        out.push(Diagnostic {
            severity,
            message: d.message,
            line,
            col,
            len,
            stage: d.stage,
            code: d.code,
            notes,
        });
    }
    Some((doc.success, out))
}

/// Diagnostics from a compile of `source` as `file_name`: JSON if the
/// compiler printed it, otherwise its text output.
pub fn diagnostics_from(output: &CompileOutput, source: &str, file_name: &str) -> Vec<Diagnostic> {
    match parse_json(&output.stdout, source, file_name) {
        Some((_, diagnostics)) => diagnostics,
        None => parse_output(&format!("{}{}", output.stdout, output.stderr), source),
    }
}

// ---------- Running it ----------

static CHECK_ID: AtomicU64 = AtomicU64::new(0);

/// What a compile printed.
#[derive(Debug, Default)]
pub struct CompileOutput {
    pub stdout: String,
    pub stderr: String,
    /// It exited with 0.
    pub success: bool,
}

/// Compile `source` (as `file_name`) in a fresh temp folder, asking for JSON
/// diagnostics.
pub fn run_compiler(
    compiler: &Path,
    source: &str,
    file_name: &str,
    timeout: Duration,
) -> Result<CompileOutput, String> {
    run_compiler_with(compiler, source, file_name, timeout, &[])
}

/// `run_compiler` with extra flags (e.g. `--std`).
pub fn run_compiler_with(
    compiler: &Path,
    source: &str,
    file_name: &str,
    timeout: Duration,
    extra: &[&str],
) -> Result<CompileOutput, String> {
    let mut args = check_flags(compiler);
    args.extend_from_slice(extra);
    compile_in_temp(compiler, source, file_name, &args, timeout, |output, _| {
        output
    })
}

/// `--std` for a single file, when the setting asks for it and the compiler has it.
fn std_flag(compiler: &Path, wanted: bool) -> &'static [&'static str] {
    if wanted && help_text(compiler).contains("--std") {
        &["--std"]
    } else {
        &[]
    }
}

/// Compile `source` (as `file_name`) in a fresh temp folder with `-f <file>
/// -o <out> <args>`; `after` sees the output and the out folder before the
/// temp folder is removed.
fn compile_in_temp<T>(
    compiler: &Path,
    source: &str,
    file_name: &str,
    args: &[&str],
    timeout: Duration,
    after: impl FnOnce(CompileOutput, &Path) -> T,
) -> Result<T, String> {
    let id = CHECK_ID.fetch_add(1, Ordering::Relaxed);
    let dir =
        std::env::temp_dir().join(format!("fractal-editor-check-{}-{id}", std::process::id()));
    let out_dir = dir.join("out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let file = dir.join(file_name);
    let result = (|| {
        std::fs::write(&file, source).map_err(|e| e.to_string())?;
        let mut args_all: Vec<&std::ffi::OsStr> = vec![
            "-f".as_ref(),
            file.as_os_str(),
            "-o".as_ref(),
            out_dir.as_os_str(),
        ];
        args_all.extend(args.iter().map(|a| std::ffi::OsStr::new(*a)));
        let output = run_in(compiler, &dir, &args_all, timeout)?;
        Ok(after(output, &out_dir))
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// Run the compiler in `dir` with `args` and collect what it prints
/// (stopping it after `timeout`).
pub(crate) fn run_in(
    compiler: &Path,
    dir: &Path,
    args: &[&std::ffi::OsStr],
    timeout: Duration,
) -> Result<CompileOutput, String> {
    let mut child = crate::env::spawn_retrying(
        crate::env::command(compiler)
            .args(args)
            .current_dir(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )
    .map_err(|e| format!("Couldn't run {}: {e}", compiler.display()))?;

    // Read both pipes on their own threads so a chatty compiler can't block.
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    // Bytes, then lossy text: messages can quote a stray byte of a UTF-8
    // character, which would fail a strict read.
    let out = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    });
    let err = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stderr.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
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
    };
    Ok(CompileOutput {
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
        success: status.success(),
    })
}

/// The compiler's help text (`--help`), remembered per compiler and version:
/// which options it has.
pub(crate) fn help_text(compiler: &Path) -> String {
    type Known = HashMap<PathBuf, (Option<SystemTime>, String)>;
    static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Default::default);
    let modified = std::fs::metadata(compiler).and_then(|m| m.modified()).ok();
    if let Some((_, text)) = KNOWN
        .lock()
        .unwrap()
        .get(compiler)
        .filter(|(when, _)| *when == modified)
    {
        return text.clone();
    }
    let dir = std::env::temp_dir();
    // Printing help is instant; don't hold up a check for long if it hangs.
    let text = run_in(compiler, &dir, &["--help".as_ref()], Duration::from_secs(1))
        .map(|o| o.stdout + &o.stderr)
        .unwrap_or_default();
    KNOWN
        .lock()
        .unwrap()
        .insert(compiler.to_path_buf(), (modified, text.clone()));
    text
}

/// Whether the compiler has `--check` (report problems without assembling
/// or linking).
pub(crate) fn supports_check(compiler: &Path) -> bool {
    help_text(compiler).contains("--check")
}

/// Whether the compiler has `--symbols` (definitions, references and types
/// in its JSON).
pub(crate) fn supports_symbols(compiler: &Path) -> bool {
    help_text(compiler).contains("--symbols")
}

/// `--performance-notes`, if it's wanted and the compiler has it.
pub(crate) fn notes_flag(compiler: &Path, wanted: bool) -> &'static [&'static str] {
    if wanted && help_text(compiler).contains("--performance-notes") {
        &["--performance-notes"]
    } else {
        &[]
    }
}

/// The flags for a check: JSON, and `--check` / `--symbols` when the
/// compiler has them.
pub(crate) fn check_flags(compiler: &Path) -> Vec<&'static str> {
    let mut flags = vec!["--json"];
    if supports_check(compiler) {
        flags.push("--check");
    }
    if supports_symbols(compiler) {
        flags.push("--symbols");
    }
    flags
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
    let current = settings.current();
    let (setting, with_std) = (current.fractal_compiler, current.fractal_std_for_files);
    let with_notes = current.performance_notes;
    tauri::async_runtime::spawn_blocking(move || {
        let compiler = match usable_compiler(&setting, &search_dirs()) {
            Ok(compiler) => compiler,
            Err(problem) => {
                return CheckResult {
                    compiler: None,
                    diagnostics: Vec::new(),
                    failure: None,
                    problem: Some(problem),
                    symbols: None,
                };
            }
        };
        let file_name = check_file_name(path.as_deref());
        let extra = [
            std_flag(&compiler, with_std),
            notes_flag(&compiler, with_notes),
        ]
        .concat();
        match run_compiler_with(&compiler, &text, &file_name, CHECK_TIMEOUT, &extra) {
            Ok(output) => CheckResult {
                diagnostics: diagnostics_from(&output, &text, &file_name),
                symbols: crate::fractal_symbols::read_symbols(
                    &output.stdout,
                    &[crate::fractal_symbols::Source {
                        path: path.clone(),
                        text: &text,
                    }],
                    |f| is_our_file(Some(f), &file_name).then_some(0),
                ),
                compiler: Some(compiler),
                failure: None,
                problem: None,
            },
            Err(failure) => CheckResult {
                compiler: Some(compiler),
                diagnostics: Vec::new(),
                failure: Some(failure),
                problem: None,
                symbols: None,
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Serialize, Default)]
pub struct ExploreResult {
    /// The compiler that ran, or `None` (see `problem`).
    compiler: Option<PathBuf>,
    problem: Option<String>,
    /// Why nothing came back (e.g. it timed out).
    failure: Option<String>,
    /// Whether it compiled.
    success: bool,
    /// The generated NASM assembly.
    asm: Option<String>,
    /// The three-address IR and the register assignment (from `-v`), when the
    /// compiler prints them.
    ir: Option<String>,
    registers: Option<String>,
    diagnostics: Vec<Diagnostic>,
    /// How the compiler's line markers (`; line N <file>`) name this file.
    marker_file: Option<String>,
    /// The first error in another file of the project (when this one has none).
    elsewhere: Option<String>,
}

/// The `-- IR --` and `-- Registers --` sections of a `-v` dump.
pub(crate) fn verbose_sections(dump: &str) -> (Option<String>, Option<String>) {
    let clean = ANSI.replace_all(dump, "");
    let section = |title: &str, ends: &[&str]| -> Option<String> {
        let start = clean.find(title)? + title.len();
        let rest = &clean[start..];
        let end = ends
            .iter()
            .filter_map(|e| rest.find(e))
            .min()
            .unwrap_or(rest.len());
        Some(rest[..end].trim_matches('\n').trim_end().to_string()).filter(|s| !s.is_empty())
    };
    (
        section("-- IR --\n", &["\n-- Registers --", "\nFunction "]),
        section("-- Registers --\n", &["\n\n"]),
    )
}

/// What the compiler does with explored code (the switches in the explorer's bar).
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct ExploreOptions {
    optimize: bool,
    regalloc: bool,
    bounds_checks: bool,
    contracts: bool,
}

impl ExploreOptions {
    /// The flags that turn the unwanted ones off; those a compiler doesn't know are left out.
    fn flags(self, help: &str) -> Vec<&'static str> {
        [
            (self.optimize, "--no-optimize"),
            (self.regalloc, "--no-regalloc"),
            (self.bounds_checks, "--no-bounds-checks"),
            (self.contracts, "--no-contracts"),
        ]
        .into_iter()
        .filter(|(on, flag)| !on && help.contains(flag))
        .map(|(_, flag)| flag)
        .collect()
    }
}

/// Compile a buffer and return what the compiler generates: assembly, IR and
/// register assignment (View › Compiler Explorer).
#[tauri::command]
pub async fn fractal_explore(
    text: String,
    path: Option<PathBuf>,
    options: ExploreOptions,
    overlays: Option<Vec<crate::fractal_project::Overlay>>,
    settings: State<'_, SettingsStore>,
) -> Result<ExploreResult, String> {
    let current = settings.current();
    let (setting, with_std) = (current.fractal_compiler, current.fractal_std_for_files);
    tauri::async_runtime::spawn_blocking(move || {
        let compiler = match usable_compiler(&setting, &search_dirs()) {
            Ok(compiler) => compiler,
            Err(problem) => {
                return ExploreResult {
                    problem: Some(problem),
                    ..Default::default()
                };
            }
        };
        let flags = options.flags(&help_text(&compiler));
        // A file of a project is compiled with the rest of the project.
        let project = path
            .as_deref()
            .and_then(crate::fractal_project::project_for);
        if let (Some(project), Some(file)) = (project, path.as_deref()) {
            let mut overlays = overlays.unwrap_or_default();
            overlays.retain(|o| o.path != file);
            overlays.push(crate::fractal_project::Overlay {
                path: file.to_path_buf(),
                text: text.clone(),
            });
            return match crate::fractal_project::explore(
                &compiler, &project, &overlays, file, &flags,
            ) {
                Ok(e) => ExploreResult {
                    compiler: Some(compiler),
                    success: e.success,
                    asm: e.asm,
                    ir: e.ir,
                    registers: e.registers,
                    diagnostics: e.diagnostics,
                    marker_file: Some(e.marker_file),
                    elsewhere: e.elsewhere,
                    ..Default::default()
                },
                Err(failure) => ExploreResult {
                    compiler: Some(compiler),
                    failure: Some(failure),
                    ..Default::default()
                },
            };
        }
        let file_name = check_file_name(path.as_deref());
        let mut args = vec!["--json", "-v"];
        args.extend(flags);
        args.extend_from_slice(std_flag(&compiler, with_std));
        let stem = file_name.trim_end_matches(".frc").to_string();
        let result = compile_in_temp(
            &compiler,
            &text,
            &file_name,
            &args,
            CHECK_TIMEOUT,
            |output, out_dir| {
                let asm = std::fs::read(out_dir.join(format!("{stem}.asm")))
                    .ok()
                    .map(|b| String::from_utf8_lossy(&b).into_owned());
                (output, asm)
            },
        );
        match result {
            Ok((output, asm)) => {
                let (success, diagnostics) = match parse_json(&output.stdout, &text, &file_name) {
                    Some(parsed) => parsed,
                    None => (
                        asm.is_some(),
                        parse_output(&format!("{}{}", output.stdout, output.stderr), &text),
                    ),
                };
                // With --json the -v dump is on stderr; older compilers print it on stdout.
                let (ir, registers) =
                    verbose_sections(&format!("{}\n{}", output.stderr, output.stdout));
                ExploreResult {
                    compiler: Some(compiler),
                    success,
                    asm: asm.filter(|_| success),
                    ir,
                    registers,
                    diagnostics,
                    marker_file: Some(file_name.clone()),
                    ..Default::default()
                }
            }
            Err(failure) => ExploreResult {
                compiler: Some(compiler),
                failure: Some(failure),
                ..Default::default()
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Where a single .frc file is built (outside the user's folders): a folder
/// per source file in the app's cache.
fn single_file_build_dir<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    path: &Path,
) -> Result<PathBuf, String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    use tauri::Manager;
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    let stem = check_file_name(Some(path))
        .trim_end_matches(".frc")
        .to_string();
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("builds")
        .join(format!("{stem}-{:016x}", hasher.finish())))
}

/// Where to build a single .frc file (created if needed).
#[tauri::command]
pub fn fractal_build_dir<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: PathBuf,
) -> Result<PathBuf, String> {
    let dir = single_file_build_dir(&app, &path)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Product › Clean Build Folder: delete what was built for a project
/// (`root`) or a single file (`file`). Returns the deleted folder, or
/// `None` if nothing was built.
#[tauri::command]
pub fn fractal_clean_build<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: Option<PathBuf>,
    file: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    match (root, file) {
        (Some(root), _) => crate::fractal_project::clean_project(&root),
        (None, Some(file)) => {
            crate::fractal_project::remove_build_dir(&single_file_build_dir(&app, &file)?)
        }
        (None, None) => Err("Nothing to clean: open a project or a Fractal file.".into()),
    }
}

/// Which compiler this setting would use, or why none (for the settings window).
#[tauri::command]
pub async fn find_fractal_compiler(setting: String) -> CompilerInfo {
    tauri::async_runtime::spawn_blocking(move || {
        let dirs = search_dirs();
        let missing = missing_tools(&dirs);
        match usable_compiler(&setting, &dirs) {
            Ok(path) => CompilerInfo {
                tests: runs_tests(&path),
                runs_files: runs_files(&path),
                path: Some(path),
                problem: None,
                missing,
            },
            Err(problem) => CompilerInfo {
                path: None,
                problem: Some(problem),
                missing,
                tests: false,
                runs_files: false,
            },
        }
    })
    .await
    .unwrap_or(CompilerInfo {
        path: None,
        problem: Some("Couldn't look for the compiler.".into()),
        missing: Vec::new(),
        tests: false,
        runs_files: false,
    })
}

/// One file of the standard library.
#[derive(Serialize, Debug)]
pub struct LibraryFile {
    pub path: PathBuf,
    pub text: String,
}

/// The standard library's files: as the compiler lists them
/// (`--std-files`), or, for a compiler without that option, the `std/`
/// folder of the source tree it was built in.
pub fn std_library_files(compiler: &Path) -> Vec<LibraryFile> {
    let listed = crate::env::command(compiler)
        .arg("--std-files")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter(|l| l.ends_with(".frc"))
                .map(PathBuf::from)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let paths = if listed.is_empty() {
        let real = std::fs::canonicalize(compiler).unwrap_or_else(|_| compiler.to_path_buf());
        real.ancestors()
            .skip(1)
            .take(5)
            .map(|dir| dir.join("std"))
            .find(|dir| dir.join("c.frc").is_file() && dir.join("std.frc").is_file())
            .map(|dir| {
                let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.extension().is_some_and(|e| e == "frc"))
                    .collect();
                files.sort();
                files
            })
            .unwrap_or_default()
    } else {
        listed
    };
    paths
        .into_iter()
        .filter_map(|path| {
            let text = std::fs::read_to_string(&path).ok()?;
            Some(LibraryFile { path, text })
        })
        .collect()
}

/// The standard library of the compiler this setting uses (empty without one).
#[tauri::command]
pub async fn fractal_std_library(setting: String) -> Vec<LibraryFile> {
    tauri::async_runtime::spawn_blocking(move || match usable_compiler(&setting, &search_dirs()) {
        Ok(compiler) => std_library_files(&compiler),
        Err(_) => Vec::new(),
    })
    .await
    .unwrap_or_default()
}

/// What an error code means (`Fractal explain <code> --json`).
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Explanation {
    pub(crate) code: String,
    pub(crate) title: String,
    pub(crate) explanation: String,
}

static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[EWew]\d{1,4}$").unwrap());

/// Ask `compiler` what `code` (E0010, W0001) means.
pub fn explain_code(compiler: &Path, code: &str) -> Result<Explanation, String> {
    if !CODE.is_match(code) {
        return Err(format!(
            "'{code}' isn't an error code (like E0010 or W0001)."
        ));
    }
    let out = crate::env::command(compiler)
        .args(["explain", code, "--json"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("Couldn't run the compiler: {e}"))?;
    match serde_json::from_slice::<Explanation>(&out.stdout) {
        Ok(found) if out.status.success() => Ok(found),
        _ if out.stdout.is_empty() || !out.status.success() => Err(format!(
            "The compiler has no explanation for {code} (an older compiler explains no codes)."
        )),
        _ => Err("The compiler's explanation couldn't be read.".into()),
    }
}

/// What an error code means, from the compiler this setting uses.
#[tauri::command]
pub async fn fractal_explain(setting: String, code: String) -> Result<Explanation, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let compiler = usable_compiler(&setting, &search_dirs())?;
        explain_code(&compiler, &code)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explains_only_codes() {
        let err = explain_code(Path::new("no-such-compiler"), "rm -rf").unwrap_err();
        assert!(err.contains("isn't an error code"), "{err}");
    }

    /// With the real compiler (FRACTAL_COMPILER).
    #[test]
    fn explains_a_code_with_the_compiler() {
        let Ok(compiler) = std::env::var("FRACTAL_COMPILER") else {
            return;
        };
        let found = explain_code(Path::new(&compiler), "e10").unwrap();
        assert_eq!(found.code, "E0010");
        assert!(!found.explanation.is_empty());
        assert!(explain_code(Path::new(&compiler), "E9999").is_err());
    }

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
                    len: 5,
                    stage: None,
                    code: None,
                    notes: Vec::new(),
                },
                Diagnostic {
                    severity: Severity::Warning,
                    message: "Unused expression".into(),
                    line: 4,
                    col: 4,
                    len: 1,
                    stage: None,
                    code: None,
                    notes: Vec::new(),
                },
            ]
        );
    }

    #[test]
    fn reads_error_codes_in_text() {
        let output = "Error[E0010]: Undefined name 'y'\n\
            main.frc:2:9:      y;\n\
            \x20                  ^\n\
            Warning[W0001]: Unused expression\n\
            main.frc:2:5:  y;\n\
            \x20              ^\n";
        let diagnostics = parse_output(output, "fn f() {\n    y;\n}\n");
        let codes: Vec<_> = diagnostics.iter().map(|d| d.code.as_deref()).collect();
        assert_eq!(codes, [Some("E0010"), Some("W0001")]);
        assert_eq!(diagnostics[0].message, "Undefined name 'y'");
        assert_eq!(diagnostics[1].severity, Severity::Warning);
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

    /// Captured from the compiler (Fractal-1 with --json, December 2026).
    const JSON_NOTE: &str = r#"{"version": 1, "success": false, "errorCount": 1, "warningCount": 0, "output": null, "diagnostics": [{"severity": "error", "stage": "analyzer", "code": "E0012", "message": "Variable 'x' is already defined in local scope", "file": "/tmp/x/main.frc", "range": {"start": {"line": 4, "column": 9, "offset": 49}, "end": {"line": 4, "column": 10, "offset": 50}}, "sourceLine": "    let x = 2;", "notes": [{"message": "'x' was first defined here", "file": "/tmp/x/main.frc", "range": {"start": {"line": 3, "column": 9, "offset": 34}, "end": {"line": 3, "column": 10, "offset": 35}}, "sourceLine": "    let x = 1;"}]}]}"#;
    const JSON_SOURCE: &str = "<define>\nfn main(): i32 {\n    let x = 1;\n    let x = 2;\n    x;\n    return undefinedName;\n}\n<!define>\n";

    #[test]
    fn reads_json_diagnostics_with_stage_and_notes() {
        let (success, d) = parse_json(JSON_NOTE, JSON_SOURCE, "main.frc").unwrap();
        assert!(!success);
        assert_eq!(
            d,
            vec![Diagnostic {
                severity: Severity::Error,
                message: "Variable 'x' is already defined in local scope".into(),
                line: 4,
                col: 8,
                len: 1,
                stage: Some("analyzer".into()),
                code: Some("E0012".into()),
                notes: vec![Note {
                    message: "'x' was first defined here".into(),
                    line: 3,
                    col: 8,
                    path: None,
                }],
            }]
        );
        // Through diagnostics_from, JSON wins over the text on stderr.
        let output = CompileOutput {
            success: true,
            stdout: JSON_NOTE.into(),
            stderr: "Error: something else\n".into(),
        };
        assert_eq!(diagnostics_from(&output, JSON_SOURCE, "main.frc").len(), 1);
        // Text output (an older compiler) still works.
        let old = CompileOutput {
            success: true,
            stdout: String::new(),
            stderr: CURRENT.into(),
        };
        assert_eq!(diagnostics_from(&old, "x\n", "x y.frc").len(), 4);
    }

    #[test]
    fn json_ranges_become_utf16_and_stay_on_their_line() {
        let source = "let é = 1;\nlet b = 2;\n";
        // Starting in the middle of 'é' (a byte-wise lexer error): floor to the character.
        let range = |s: usize, e: usize| JsonRange {
            start: JsonPosition { offset: s },
            end: JsonPosition { offset: e },
        };
        assert_eq!(locate(source, &range(5, 6)), (1, 4, 1));
        // A range running into the next line is clipped to the first.
        assert_eq!(locate(source, &range(9, 20)), (1, 8, 2));
        // Empty range at the end of the file.
        assert_eq!(locate(source, &range(23, 23)), (3, 0, 0));
        // Second line.
        assert_eq!(locate(source, &range(16, 17)), (2, 4, 1));
    }

    #[test]
    fn json_keeps_only_this_files_located_diagnostics() {
        let doc = r#"{"version":1,"success":false,"diagnostics":[
            {"severity":"error","stage":"build","message":"nasm failed","file":null,"range":null},
            {"severity":"error","stage":"build","message":"bad config","file":"/p/build_config.json","range":{"start":{"offset":0},"end":{"offset":1}}},
            {"severity":"warning","stage":"analyzer","message":"Unused expression","file":"/t/main.frc","range":{"start":{"offset":0},"end":{"offset":1}}}
        ]}"#;
        let (_, d) = parse_json(doc, "x;\n", "main.frc").unwrap();
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].severity, Severity::Warning);
        // Not JSON, or another version: None (read as text instead).
        assert!(parse_json("Error: x", "", "main.frc").is_none());
        assert!(parse_json(r#"{"version":2,"diagnostics":[]}"#, "", "main.frc").is_none());
    }

    #[test]
    fn finds_the_ir_and_registers_in_a_verbose_dump() {
        let dump = "Analysis Completed\n\n-- IR --\nfn add(t0.a:i32):\n    return t0.a\n\n-- Registers --\nfn add: t0.a=rdi\n\nFunction add stack alloc 0:\n    Ret\n";
        let (ir, registers) = verbose_sections(dump);
        assert_eq!(ir.as_deref(), Some("fn add(t0.a:i32):\n    return t0.a"));
        assert_eq!(registers.as_deref(), Some("fn add: t0.a=rdi"));
        assert_eq!(verbose_sections("nothing here"), (None, None));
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
                    len: 1,
                    stage: None,
                    code: None,
                    notes: Vec::new(),
                },
                Diagnostic {
                    severity: Severity::Error,
                    message: "Undefined name 'undefinedName'".into(),
                    line: 5,
                    col: 11,
                    len: 13,
                    stage: None,
                    code: None,
                    notes: Vec::new(),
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
    fn exploring_only_passes_flags_the_compiler_knows() {
        let options = ExploreOptions {
            optimize: false,
            regalloc: true,
            bounds_checks: false,
            contracts: false,
        };
        assert_eq!(
            options.flags("--no-optimize --no-regalloc --no-bounds-checks --no-contracts"),
            ["--no-optimize", "--no-bounds-checks", "--no-contracts"]
        );
        assert_eq!(options.flags("--no-bounds-checks"), ["--no-bounds-checks"]);
    }

    #[test]
    fn performance_notes_are_hints() {
        let source = "let a = 1;\n";
        let json = r#"{"version":1,"success":true,"diagnostics":[
            {"severity":"hint","stage":"codegen","message":"This allocates","file":"/t/main.frc","range":{"start":{"offset":4},"end":{"offset":5}}}]}"#;
        let (_, d) = parse_json(json, source, "main.frc").unwrap();
        assert_eq!(
            (d[0].severity, d[0].line, d[0].col, d[0].len),
            (Severity::Hint, 1, 4, 1)
        );
    }

    #[test]
    fn names_the_build_tools_that_are_missing() {
        let dir = std::env::temp_dir().join(format!("fractal-tools-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = [dir.clone()];
        assert_eq!(missing_tools(&dirs), vec!["nasm", "gcc"]);
        let nasm = dir.join(exe_name("nasm"));
        std::fs::write(&nasm, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&nasm, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(missing_tools(&dirs), vec!["gcc"]);
        std::fs::remove_dir_all(&dir).unwrap();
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
        assert!(out.stderr.contains("err"));
        let out = out.stdout;
        assert!(out.starts_with("-f "), "{out}");
        assert!(out.contains("let x = 1;"));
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
