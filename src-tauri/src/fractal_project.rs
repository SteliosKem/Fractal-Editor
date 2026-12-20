//! Fractal projects: a folder with a `build_config.json` whose `SourcePath`
//! holds the program's `.frc` files. The compiler builds every file there
//! into one program, and definitions are shared between files without
//! imports, so a file can't be checked on its own: a call to a function in
//! another file would be an "undefined name".
//!
//! Checks (and the Compiler Explorer) therefore copy the project's sources,
//! with the editor's unsaved text in place of what's on disk, into a
//! temporary folder and run `Fractal build --json` there (`--check` when the
//! compiler has it, so nothing is assembled or linked). Each diagnostic
//! names its file, so one run gives every file's problems.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::fractal::{
    CHECK_TIMEOUT, CompileOutput, Diagnostic, JsonDocument, Note, Severity, check_flags, locate,
    run_in, usable_compiler, verbose_sections,
};
use crate::settings::SettingsStore;

/// A project is at most this many files for checking (larger ones aren't
/// copied for every keystroke).
const MAX_FILES: usize = 500;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    /// The folder with build_config.json.
    pub root: PathBuf,
    /// Where the sources are (`SourcePath`).
    pub source_dir: PathBuf,
    /// `<SourcePath>/<Name>.frc`: its top-level code is the program.
    pub main_file: PathBuf,
    pub name: String,
    /// Built with the standard library (`"Std": true`).
    pub std: bool,
    /// The whole build_config.json, so a copy keeps every setting (e.g. Std).
    #[serde(skip)]
    config: serde_json::Value,
}

#[derive(Deserialize)]
struct Config {
    #[serde(rename = "Name")]
    name: String,
    #[serde(rename = "SourcePath", default = "default_source")]
    source: String,
    #[serde(rename = "Std", default)]
    std: bool,
}

fn default_source() -> String {
    "src".into()
}

/// The project `path` belongs to: the nearest folder above it with a
/// readable build_config.json whose sources contain `path`. A path may be
/// the project folder itself.
pub fn project_for(path: &Path) -> Option<ProjectInfo> {
    for dir in path.ancestors() {
        let config = dir.join("build_config.json");
        let Ok(text) = std::fs::read_to_string(&config) else {
            continue;
        };
        let raw: serde_json::Value = serde_json::from_str(&text).ok()?;
        let config: Config = serde_json::from_value(raw.clone()).ok()?;
        let source_dir = dir.join(&config.source);
        if path != dir && !path.starts_with(&source_dir) {
            return None; // e.g. a file in build/ or a stray file next to the config
        }
        return Some(ProjectInfo {
            root: dir.to_path_buf(),
            main_file: source_dir.join(format!("{}.frc", config.name)),
            source_dir,
            name: config.name,
            std: config.std,
            config: raw,
        });
    }
    None
}

/// The project's `.frc` files, relative to its source folder, sorted.
fn source_files(source_dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![source_dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let hidden = entry.file_name().to_string_lossy().starts_with('.');
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if hidden {
                continue;
            }
            if kind.is_dir() {
                stack.push(path);
            } else if let (true, Ok(rel)) = (
                kind.is_file() && path.extension() == Some(OsStr::new("frc")),
                path.strip_prefix(source_dir),
            ) {
                out.push(rel.to_path_buf());
            }
            if out.len() > MAX_FILES {
                return out;
            }
        }
    }
    out.sort();
    out
}

#[derive(Deserialize, Debug, Clone)]
pub struct Overlay {
    pub path: PathBuf,
    pub text: String,
}

static RUN_ID: AtomicU64 = AtomicU64::new(0);

/// A temporary copy of a project, removed when dropped.
struct Copy {
    dir: PathBuf,
    /// The same folder as the compiler sees it (symlinks resolved), so the
    /// paths it reports can be matched.
    real: PathBuf,
    /// Each file's text by its path relative to the source folder.
    texts: HashMap<PathBuf, String>,
    source_dir: PathBuf,
}

impl Drop for Copy {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Copy {
    /// Copy `project`'s sources, with `overlays` (unsaved text) in place of
    /// the files on disk. Overlays for files that don't exist yet are added.
    fn make(project: &ProjectInfo, overlays: &[Overlay]) -> Result<Copy, String> {
        let mut files = source_files(&project.source_dir);
        if files.len() > MAX_FILES {
            return Err(format!(
                "The project has more than {MAX_FILES} source files, too many to check while editing."
            ));
        }
        let mut overlay_texts = HashMap::new();
        for o in overlays {
            if let Ok(rel) = o.path.strip_prefix(&project.source_dir) {
                if !files.iter().any(|f| f == rel) {
                    files.push(rel.to_path_buf());
                }
                overlay_texts.insert(rel.to_path_buf(), o.text.clone());
            }
        }
        let id = RUN_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "fractal-editor-project-{}-{id}",
            std::process::id()
        ));
        let src = dir.join("src");
        std::fs::create_dir_all(&src).map_err(|e| e.to_string())?;
        let mut copy = Copy {
            real: dir.canonicalize().unwrap_or_else(|_| dir.clone()),
            dir,
            texts: HashMap::new(),
            source_dir: project.source_dir.clone(),
        };
        // The project's own settings (Std, Architecture, …), with the copy's folders.
        let mut config = project.config.clone();
        if !config.is_object() {
            config = serde_json::json!({ "Name": project.name });
        }
        config["SourcePath"] = "src".into();
        config["BuildPath"] = "build".into();
        std::fs::write(copy.dir.join("build_config.json"), config.to_string())
            .map_err(|e| e.to_string())?;
        for rel in files {
            let text = match overlay_texts.remove(&rel) {
                Some(text) => text,
                None => match std::fs::read(project.source_dir.join(&rel)) {
                    Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                    Err(_) => continue,
                },
            };
            let to = src.join(&rel);
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&to, &text).map_err(|e| e.to_string())?;
            copy.texts.insert(rel, text);
        }
        Ok(copy)
    }

    /// The compiler's `symbols`, with positions in the real project's files.
    fn symbols(&self, stdout: &str) -> Option<crate::fractal_symbols::Symbols> {
        let mut rels: Vec<&PathBuf> = self.texts.keys().collect();
        rels.sort();
        let sources: Vec<crate::fractal_symbols::Source> = rels
            .iter()
            .map(|rel| crate::fractal_symbols::Source {
                path: Some(self.source_dir.join(rel)),
                text: &self.texts[*rel],
            })
            .collect();
        crate::fractal_symbols::read_symbols(stdout, &sources, |file| {
            let (_, rel) = self.source_of(file)?;
            rels.iter().position(|r| **r == rel)
        })
    }

    fn build(&self, compiler: &Path, extra: &[&str]) -> Result<CompileOutput, String> {
        let mut args: Vec<&OsStr> = vec!["build".as_ref(), "--json".as_ref()];
        args.extend(extra.iter().map(OsStr::new));
        run_in(compiler, &self.dir, &args, CHECK_TIMEOUT)
    }

    /// A path the compiler reported, as (real path, path relative to the
    /// source folder) when it's one of the copied sources.
    fn source_of(&self, reported: &str) -> Option<(PathBuf, PathBuf)> {
        let reported = Path::new(reported);
        let rel = [&self.real, &self.dir]
            .iter()
            .find_map(|base| reported.strip_prefix(base.join("src")).ok())
            .map(Path::to_path_buf)
            .or_else(|| {
                // Some report paths relative to where they ran.
                reported
                    .strip_prefix("src")
                    .ok()
                    .map(Path::to_path_buf)
                    .filter(|r| self.texts.contains_key(r))
            })?;
        self.texts
            .contains_key(&rel)
            .then(|| (self.source_dir.join(&rel), rel))
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct FileDiagnostics {
    pub path: PathBuf,
    pub diagnostics: Vec<Diagnostic>,
}

/// A problem that isn't in a source file (e.g. no main file, or the
/// assembler failed).
#[derive(Serialize, Debug, PartialEq)]
pub struct GeneralProblem {
    severity: Severity,
    message: String,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCheckResult {
    compiler: Option<PathBuf>,
    problem: Option<String>,
    failure: Option<String>,
    /// Every source file that was checked (files without problems included,
    /// so the editor can clear them).
    files: Vec<FileDiagnostics>,
    general: Vec<GeneralProblem>,
    success: bool,
    /// Definitions, references and types (compilers with `--symbols`).
    #[serde(skip_serializing_if = "Option::is_none")]
    symbols: Option<crate::fractal_symbols::Symbols>,
}

/// Turn the compiler's JSON into per-file diagnostics (paths in the real
/// project). `None` if stdout isn't its JSON document.
fn read_results(
    copy: &Copy,
    stdout: &str,
) -> Option<(bool, Vec<FileDiagnostics>, Vec<GeneralProblem>)> {
    let doc: JsonDocument = serde_json::from_str(stdout.trim()).ok()?;
    if doc.version != 1 {
        return None;
    }
    let mut by_file: HashMap<PathBuf, Vec<Diagnostic>> = HashMap::new();
    let mut general = Vec::new();
    for d in doc.diagnostics {
        let severity = match d.severity.as_str() {
            "error" => Severity::Error,
            "warning" => Severity::Warning,
            _ => continue,
        };
        let place = d.file.as_deref().and_then(|f| copy.source_of(f));
        let (Some((path, rel)), Some(range)) = (place, d.range.as_ref()) else {
            general.push(GeneralProblem {
                severity,
                message: d.message,
            });
            continue;
        };
        let (line, col, len) = locate(&copy.texts[&rel], range);
        let notes = d
            .notes
            .iter()
            .filter_map(|n| {
                let (note_path, note_rel) = copy.source_of(n.file.as_deref()?)?;
                let (line, col, _) = locate(&copy.texts[&note_rel], n.range.as_ref()?);
                Some(Note {
                    message: n.message.clone(),
                    line,
                    col,
                    path: (note_path != path).then_some(note_path),
                })
            })
            .collect();
        by_file.entry(path).or_default().push(Diagnostic {
            severity,
            message: d.message,
            line,
            col,
            len,
            stage: d.stage,
            notes,
        });
    }
    let mut files: Vec<FileDiagnostics> = copy
        .texts
        .keys()
        .map(|rel| {
            let path = copy.source_dir.join(rel);
            FileDiagnostics {
                diagnostics: by_file.remove(&path).unwrap_or_default(),
                path,
            }
        })
        .collect();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Some((doc.success, files, general))
}

fn check(compiler: &Path, project: &ProjectInfo, overlays: &[Overlay]) -> ProjectCheckResult {
    let base = ProjectCheckResult {
        compiler: Some(compiler.to_path_buf()),
        ..Default::default()
    };
    let copy = match Copy::make(project, overlays) {
        Ok(copy) => copy,
        Err(failure) => {
            return ProjectCheckResult {
                failure: Some(failure),
                ..base
            };
        }
    };
    let flags: Vec<&str> = check_flags(compiler)
        .into_iter()
        .filter(|f| *f != "--json")
        .collect();
    match copy.build(compiler, &flags) {
        Err(failure) => ProjectCheckResult {
            failure: Some(failure),
            ..base
        },
        Ok(output) => match read_results(&copy, &output.stdout) {
            Some((success, files, general)) => ProjectCheckResult {
                success,
                files,
                general,
                symbols: copy.symbols(&output.stdout),
                ..base
            },
            None => ProjectCheckResult {
                failure: Some(
                    "This compiler doesn't report errors as JSON, which checking a project needs. Update it to check whole projects."
                        .into(),
                ),
                ..base
            },
        },
    }
}

/// The project a file or folder belongs to, if any.
#[tauri::command]
pub fn fractal_project(path: PathBuf) -> Option<ProjectInfo> {
    project_for(&path)
}

/// Turns the standard library on or off for a project (`"Std"` in
/// build_config.json; every other setting is kept).
pub fn set_project_std(root: &Path, enabled: bool) -> Result<ProjectInfo, String> {
    let config = root.join("build_config.json");
    let text = std::fs::read_to_string(&config)
        .map_err(|e| format!("Couldn't read {}: {e}", config.display()))?;
    let mut raw: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("{} isn't valid JSON: {e}", config.display()))?;
    let object = raw
        .as_object_mut()
        .ok_or_else(|| format!("{} isn't a JSON object", config.display()))?;
    object.insert("Std".into(), serde_json::Value::Bool(enabled));
    let mut out = serde_json::to_string_pretty(&raw).map_err(|e| e.to_string())?;
    out.push('\n');
    std::fs::write(&config, out)
        .map_err(|e| format!("Couldn't write {}: {e}", config.display()))?;
    project_for(root).ok_or_else(|| format!("{} is no longer a project", root.display()))
}

#[tauri::command]
pub fn fractal_project_set_std(root: PathBuf, enabled: bool) -> Result<ProjectInfo, String> {
    set_project_std(&root, enabled)
}

/// Check a whole project with the compiler, using `overlays` (the editor's
/// unsaved text) in place of the files on disk.
#[tauri::command]
pub async fn check_fractal_project(
    root: PathBuf,
    overlays: Vec<Overlay>,
    settings: State<'_, SettingsStore>,
) -> Result<ProjectCheckResult, String> {
    let setting = settings.current().fractal_compiler;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(project) = project_for(&root) else {
            return ProjectCheckResult {
                failure: Some(format!("{} isn't a Fractal project.", root.display())),
                ..Default::default()
            };
        };
        match usable_compiler(&setting, &crate::fractal::search_dirs()) {
            Ok(compiler) => check(&compiler, &project, &overlays),
            Err(problem) => ProjectCheckResult {
                problem: Some(problem),
                ..Default::default()
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// What the Compiler Explorer shows for a file of a project.
#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectExplore {
    pub success: bool,
    pub asm: Option<String>,
    pub ir: Option<String>,
    pub registers: Option<String>,
    /// The problems in `file`.
    pub diagnostics: Vec<Diagnostic>,
    /// The first error in another file (when `file` has none), e.g.
    /// "square.frc:2: Undefined name 'y'".
    pub elsewhere: Option<String>,
    /// How line markers name `file` (relative to the source folder).
    pub marker_file: String,
}

/// Build `project` (with `overlays`) for the Compiler Explorer, keeping the
/// assembly. `file` is the one being explored.
pub fn explore(
    compiler: &Path,
    project: &ProjectInfo,
    overlays: &[Overlay],
    file: &Path,
    extra: &[&str],
) -> Result<ProjectExplore, String> {
    let copy = Copy::make(project, overlays)?;
    let mut args = vec!["-v"];
    args.extend_from_slice(extra);
    let output = copy.build(compiler, &args)?;
    let asm = std::fs::read(
        copy.dir
            .join("build/intermediate")
            .join(format!("{}.asm", project.name)),
    )
    .ok()
    .map(|b| String::from_utf8_lossy(&b).into_owned());
    let (success, files, general) = read_results(&copy, &output.stdout)
        .ok_or("This compiler doesn't report errors as JSON, which exploring a project needs.")?;
    let (ir, registers) = verbose_sections(&output.stderr);
    let mut diagnostics = Vec::new();
    let mut elsewhere = None;
    for f in files {
        if f.path == file {
            diagnostics = f.diagnostics;
        } else if let (None, Some(d)) = (
            &elsewhere,
            f.diagnostics.iter().find(|d| d.severity == Severity::Error),
        ) {
            let name = marker_name(f.path.strip_prefix(&project.source_dir).unwrap_or(&f.path));
            elsewhere = Some(format!("{name}:{}: {}", d.line, d.message));
        }
    }
    if elsewhere.is_none() && !success {
        elsewhere = general
            .iter()
            .find(|g| g.severity == Severity::Error)
            .map(|g| g.message.clone());
    }
    Ok(ProjectExplore {
        success,
        asm: asm.filter(|_| success),
        ir,
        registers,
        diagnostics,
        elsewhere,
        marker_file: marker_name(file.strip_prefix(&project.source_dir).unwrap_or(file)),
    })
}

/// How the compiler names a file in line markers: relative, with `/`.
pub fn marker_name(rel: &Path) -> String {
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(dir: &Path, files: &[(&str, &str)]) -> ProjectInfo {
        let _ = std::fs::remove_dir_all(dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(
            dir.join("build_config.json"),
            serde_json::json!({
                "Name": "app",
                "SourcePath": "src",
                "BuildPath": "build",
                // The host's: the real-compiler tests link the program.
                "Architecture": crate::project::default_architecture(),
            })
            .to_string(),
        )
        .unwrap();
        for (path, text) in files {
            let p = dir.join("src").join(path);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        project_for(&dir.join("src/app.frc")).unwrap()
    }

    #[test]
    fn turns_the_standard_library_on_keeping_other_settings() {
        let dir = std::env::temp_dir().join("fe-project-set-std");
        let p = project(&dir, &[("app.frc", "")]);
        assert!(!p.std);
        let on = set_project_std(&dir, true).unwrap();
        assert!(on.std);
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("build_config.json")).unwrap())
                .unwrap();
        assert_eq!(saved["Std"], true);
        assert_eq!(
            saved["Architecture"],
            crate::project::default_architecture()
        );
        assert_eq!(saved["BuildPath"], "build");
        assert!(!set_project_std(&dir, false).unwrap().std);
        assert!(set_project_std(&std::env::temp_dir().join("fe-no-such-project"), true).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_the_project_of_a_source_file() {
        let dir = std::env::temp_dir().join("fe-project-for");
        let p = project(&dir, &[("app.frc", ""), ("lib/math.frc", "")]);
        assert_eq!(p.name, "app");
        assert_eq!(p.main_file, dir.join("src/app.frc"));
        assert_eq!(project_for(&dir.join("src/lib/math.frc")), Some(p.clone()));
        assert_eq!(project_for(&dir), Some(p));
        assert_eq!(project_for(&dir.join("build/x.frc")), None);
        assert_eq!(
            project_for(&std::env::temp_dir().join("nowhere/x.frc")),
            None
        );
        let files = source_files(&dir.join("src"));
        assert_eq!(
            files,
            vec![PathBuf::from("app.frc"), PathBuf::from("lib/math.frc")]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_diagnostics_for_every_file_with_overlays_and_cross_file_notes() {
        let dir = std::env::temp_dir().join("fe-project-read");
        let p = project(&dir, &[("app.frc", "on disk"), ("lib/math.frc", "fn f\n")]);
        let copy = Copy::make(
            &p,
            &[
                Overlay {
                    path: dir.join("src/app.frc"),
                    text: "let x = 1;\nf();\n".into(),
                },
                Overlay {
                    path: dir.join("src/new.frc"),
                    text: "x".into(),
                },
                Overlay {
                    path: dir.join("elsewhere.frc"),
                    text: "ignored".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(copy.dir.join("src/app.frc")).unwrap(),
            "let x = 1;\nf();\n"
        );
        assert!(copy.dir.join("src/new.frc").exists());
        assert_eq!(copy.texts.len(), 3);
        let src = copy.real.join("src");
        let json = serde_json::json!({
            "version": 1, "success": false, "errorCount": 2, "warningCount": 0,
            "diagnostics": [
                {"severity": "error", "stage": "analyzer", "message": "Function 'f' is already defined",
                 "file": src.join("app.frc"), "range": {"start": {"offset": 11, "line": 2, "column": 1}, "end": {"offset": 12}},
                 "notes": [{"message": "first defined here", "file": src.join("lib/math.frc"),
                            "range": {"start": {"offset": 3}, "end": {"offset": 4}}}]},
                {"severity": "error", "stage": "build", "message": "nasm failed", "file": null, "range": null}
            ]
        })
        .to_string();
        let (success, files, general) = read_results(&copy, &json).unwrap();
        assert!(!success);
        assert_eq!(files.len(), 3);
        let app = files
            .iter()
            .find(|f| f.path == dir.join("src/app.frc"))
            .unwrap();
        assert_eq!(app.diagnostics.len(), 1);
        let d = &app.diagnostics[0];
        assert_eq!((d.line, d.col, d.len), (2, 0, 1));
        assert_eq!(d.notes[0].path, Some(dir.join("src/lib/math.frc")));
        assert_eq!((d.notes[0].line, d.notes[0].col), (1, 3));
        assert!(
            files
                .iter()
                .filter(|f| f.path != dir.join("src/app.frc"))
                .all(|f| f.diagnostics.is_empty())
        );
        assert_eq!(general[0].message, "nasm failed");
        let copied = copy.dir.clone();
        drop(copy);
        assert!(!copied.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn marker_names_use_slashes() {
        assert_eq!(marker_name(Path::new("lib/math.frc")), "lib/math.frc");
        assert_eq!(marker_name(Path::new("app.frc")), "app.frc");
    }

    /// With the real compiler (FRACTAL_COMPILER): a call into another file
    /// isn't an error, and an error in one file is reported in that file.
    #[test]
    fn checks_a_real_project() {
        let Ok(compiler) = std::env::var("FRACTAL_COMPILER") else {
            return;
        };
        let compiler = PathBuf::from(compiler);
        let dir = std::env::temp_dir().join("fe-project-real");
        let p = project(
            &dir,
            &[
                ("app.frc", "return square(7) - 49;\n"),
                ("square.frc", "expects(x: i32): i32;\nreturn x * x;\n"),
            ],
        );
        let ok = check(&compiler, &p, &[]);
        assert_eq!(ok.failure, None);
        assert!(ok.success, "{:?}", ok.files);
        assert!(ok.files.iter().all(|f| f.diagnostics.is_empty()));
        // A compiler with --symbols: the call in app.frc refers to square.frc's code.
        if crate::fractal::supports_symbols(&compiler) {
            let symbols = serde_json::to_value(ok.symbols.as_ref().unwrap()).unwrap();
            let square = symbols["definitions"]
                .as_array()
                .unwrap()
                .iter()
                .find(|d| d["name"] == "square" && d["kind"] == "file")
                .unwrap();
            assert_eq!(square["signature"], "square(x: i32): i32");
            let app = symbols["files"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["path"].as_str().unwrap().ends_with("app.frc"))
                .unwrap();
            let call = &app["names"][0];
            assert_eq!(
                (call["line"].as_u64(), call["col"].as_u64()),
                (Some(1), Some(7))
            );
            assert_eq!(call["definition"], square["id"]);
            assert_eq!(call["type"], "i32");
        }
        let bad = check(
            &compiler,
            &p,
            &[Overlay {
                path: dir.join("src/square.frc"),
                text: "expects(x: i32): i32;\nreturn y;\n".into(),
            }],
        );
        assert!(!bad.success);
        let square = bad
            .files
            .iter()
            .find(|f| f.path.ends_with("square.frc"))
            .unwrap();
        assert_eq!(square.diagnostics[0].message, "Undefined name 'y'");
        assert_eq!(square.diagnostics[0].line, 2);
        let explored = explore(&compiler, &p, &[], &dir.join("src/square.frc"), &[]).unwrap();
        assert!(explored.success, "{:?}", explored.elsewhere);
        assert!(explored.asm.unwrap().contains("; line 2 square.frc"));
        assert_eq!(explored.marker_file, "square.frc");
        assert!(
            !dir.join("build").exists(),
            "nothing is written into the project"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod std_tests {
    use super::*;

    /// With the real compiler (FRACTAL_COMPILER): a project with "Std": true is
    /// checked with the standard library, and `println` points into std/.
    #[test]
    fn checks_a_project_with_the_standard_library() {
        let Ok(compiler) = std::env::var("FRACTAL_COMPILER") else {
            return;
        };
        let compiler = PathBuf::from(compiler);
        if !crate::fractal::supports_symbols(&compiler) {
            return;
        }
        let dir = std::env::temp_dir().join("fe-project-std");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(
            dir.join("build_config.json"),
            serde_json::json!({
                "Name": "app",
                "SourcePath": "src",
                "BuildPath": "build",
                "Architecture": crate::project::default_architecture(),
                "Std": true,
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(dir.join("src/app.frc"), "println(\"hi\");\n").unwrap();
        let p = project_for(&dir.join("src/app.frc")).unwrap();
        assert!(p.std);
        let result = check(&compiler, &p, &[]);
        assert!(result.success, "{:?} {:?}", result.files, result.general);
        let symbols = serde_json::to_value(result.symbols.unwrap()).unwrap();
        let println = symbols["definitions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["name"] == "println" && d["kind"] == "function")
            .expect("println is defined");
        let path = println["place"]["path"]
            .as_str()
            .expect("println has a place");
        assert!(
            Path::new(path).ends_with(Path::new("std").join("std.frc")),
            "{path}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// With the real compiler: the standard library's files, c.frc first.
    #[test]
    fn reads_the_standard_library() {
        let Ok(compiler) = std::env::var("FRACTAL_COMPILER") else {
            return;
        };
        let files = crate::fractal::std_library_files(&PathBuf::from(compiler));
        assert!(files.len() >= 2, "{files:?}");
        assert!(files[0].path.ends_with("c.frc"));
        assert!(files.iter().any(|f| f.text.contains("fn println(")));
    }
}
