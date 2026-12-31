//! User settings: `settings.json` in the app config directory.
//!
//! The file is created with defaults on first run and edited like any other
//! file (Settings… opens it in a tab). It's watched, so saving it — from the
//! editor or anywhere else — applies the change. Missing keys take defaults,
//! unknown keys are ignored, out-of-range values are clamped.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Runtime, State};

const FILE_NAME: &str = "settings.json";
/// The user's snippets, beside settings.json (read by the page: src/editor/user-snippets.ts).
const SNIPPETS_FILE: &str = "snippets.json";

/// snippets.json as first made: how to write one, and nothing that completes yet.
const SNIPPETS_TEMPLATE: &str = r#"// Your own snippets: type the prefix in the editor and choose it from the
// completions. The body is a string or a list of lines; ${1:name} is a field
// that Tab moves through (fields with the same number change together), $0
// is where the cursor ends. "scope" limits it to languages (e.g. "fractal",
// "cpp, c"); without it, it's offered in every file. Saving applies it.
{
  // "Print a line": {
  //   "prefix": "pl",
  //   "body": ["println(\"${1:text}\");", "$0"],
  //   "description": "println with a field for the text",
  //   "scope": "fractal"
  // }
}
"#;
const SETTLE: Duration = Duration::from_millis(100);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

/// What shows behind the navigator and agent panel on Windows 11 (see backdrop.rs).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum WindowBackdrop {
    /// Tinted by the desktop wallpaper; costs next to nothing.
    #[default]
    Mica,
    /// The windows behind, blurred live; heavier on the GPU.
    Acrylic,
    /// A solid colour.
    None,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticsMode {
    /// Check with the compiler shortly after typing stops.
    #[default]
    WhileTyping,
    OnSave,
    Off,
}

/// When edited files save themselves.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub enum AutoSave {
    #[default]
    Off,
    /// A moment after typing stops.
    AfterDelay,
    /// When the focus leaves the editor, the tab or the window.
    OnFocusChange,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// "system", "light" or "dark".
    pub theme: Theme,
    /// Windows 11: "mica", "acrylic" or "none" behind the side panels.
    pub window_backdrop: WindowBackdrop,
    /// Menu commands' shortcuts the user changed: command id → shortcut
    /// ("CmdOrCtrl+Shift+K"), or "" for none.
    pub key_bindings: std::collections::BTreeMap<String, String>,
    /// Editor font; empty uses the system monospace font (SF Mono on macOS).
    pub font_family: String,
    pub font_size: f64,
    pub line_height: f64,
    pub tab_size: u32,
    /// Indent with spaces (true) or tab characters (false).
    pub insert_spaces: bool,
    pub word_wrap: bool,
    pub line_numbers: bool,
    pub highlight_active_line: bool,
    pub auto_close_brackets: bool,
    pub code_folding: bool,
    pub trim_trailing_whitespace: bool,
    pub insert_final_newline: bool,
    /// Files larger than this (MB) open with expensive features turned off.
    pub large_file_mb: f64,
    /// Fractal compiler: a path, or a name looked up on PATH; empty = "Fractal".
    pub fractal_compiler: String,
    /// When to check Fractal files with the compiler.
    pub fractal_diagnostics: DiagnosticsMode,
    /// Single .frc files (not in a project) use the standard library
    /// (`--std`); projects say so in build_config.json ("Std").
    pub fractal_std_for_files: bool,
    /// Claude Code for the agent panel: a path; empty = look it up.
    pub claude_path: String,
    /// The code overview down the right edge.
    pub minimap: bool,
    /// Vertical lines showing indentation levels.
    pub indent_guides: bool,
    /// Keep the enclosing function / class header visible while scrolling.
    pub sticky_scroll: bool,
    /// Fractal: inferred types and parameter names shown in the code.
    pub inlay_hints: bool,
    /// Fractal: say in the code what costs time in loops (`--performance-notes`).
    pub performance_notes: bool,
    /// Show spaces and tabs: "none", "trailing" or "all".
    pub show_whitespace: WhitespaceMode,
    /// A vertical line at this column (0 = none).
    pub ruler: u32,
    /// Re-indent and tidy the file when saving.
    pub format_on_save: bool,
    /// "off", "afterDelay" or "onFocusChange".
    pub auto_save: AutoSave,
    /// Keep earlier versions of saved files (history.rs).
    pub local_history: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum WhitespaceMode {
    None,
    Trailing,
    All,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: Theme::System,
            window_backdrop: WindowBackdrop::Mica,
            key_bindings: Default::default(),
            font_family: String::new(),
            font_size: 13.0,
            line_height: 1.55,
            tab_size: 4,
            insert_spaces: true,
            word_wrap: false,
            line_numbers: true,
            highlight_active_line: true,
            auto_close_brackets: true,
            code_folding: true,
            trim_trailing_whitespace: false,
            insert_final_newline: false,
            large_file_mb: 5.0,
            fractal_compiler: String::new(),
            fractal_diagnostics: DiagnosticsMode::WhileTyping,
            fractal_std_for_files: true,
            claude_path: String::new(),
            minimap: true,
            indent_guides: true,
            sticky_scroll: true,
            inlay_hints: true,
            performance_notes: false,
            show_whitespace: WhitespaceMode::None,
            ruler: 0,
            format_on_save: false,
            auto_save: AutoSave::Off,
            local_history: true,
        }
    }
}

impl Settings {
    fn sanitized(mut self) -> Self {
        let d = Settings::default();
        let finite_or = |v: f64, default: f64| if v.is_finite() { v } else { default };
        self.font_size = finite_or(self.font_size, d.font_size).clamp(8.0, 40.0);
        self.line_height = finite_or(self.line_height, d.line_height).clamp(1.0, 3.0);
        self.tab_size = self.tab_size.clamp(1, 16);
        self.large_file_mb = finite_or(self.large_file_mb, d.large_file_mb).clamp(0.5, 512.0);
        self.ruler = self.ruler.min(400);
        self
    }
}

pub fn parse(text: &str) -> Result<Settings, String> {
    serde_json::from_str::<Settings>(text)
        .map(Settings::sanitized)
        .map_err(|e| format!("settings.json: {e}"))
}

fn default_file() -> String {
    serde_json::to_string_pretty(&Settings::default()).unwrap() + "\n"
}

fn load(path: &Path) -> Result<Settings, String> {
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    parse(&text)
}

pub struct SettingsStore {
    path: PathBuf,
    /// snippets.json (made on first use).
    snippets: PathBuf,
    current: Arc<Mutex<Settings>>,
    /// Error from loading at startup (the file is kept, defaults are used).
    startup_error: Option<String>,
    _watcher: Option<RecommendedWatcher>,
}

#[derive(Serialize)]
pub struct SettingsInfo {
    settings: Settings,
    path: PathBuf,
    error: Option<String>,
}

impl SettingsStore {
    pub fn current(&self) -> Settings {
        self.current.lock().unwrap().clone()
    }

    pub fn new<R: Runtime>(app: AppHandle<R>, dir: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(FILE_NAME);
        if !path.exists() {
            std::fs::write(&path, default_file())?;
        }
        let (settings, startup_error) = match load(&path) {
            Ok(s) => (s, None),
            Err(e) => (Settings::default(), Some(e)),
        };
        let current = Arc::new(Mutex::new(settings));

        let (tx, rx) = mpsc::channel();
        let watcher = notify::recommended_watcher(tx).ok().and_then(|mut w| {
            w.watch(&dir, RecursiveMode::NonRecursive).ok()?;
            Some(w)
        });
        let (thread_path, thread_current) = (path.clone(), current.clone());
        std::thread::spawn(move || {
            while let Ok(first) = rx.recv() {
                let touches = |e: &notify::Result<notify::Event>, name: &str| {
                    e.as_ref().is_ok_and(|e| {
                        e.paths
                            .iter()
                            .any(|p| p.file_name().is_some_and(|n| n == name))
                    })
                };
                let mut relevant = touches(&first, FILE_NAME);
                let mut snippets = touches(&first, SNIPPETS_FILE);
                while let Ok(event) = rx.recv_timeout(SETTLE) {
                    relevant |= touches(&event, FILE_NAME);
                    snippets |= touches(&event, SNIPPETS_FILE);
                }
                if snippets {
                    let _ = app.emit("snippets-changed", ());
                }
                if !relevant {
                    continue;
                }
                match load(&thread_path) {
                    Ok(settings) => {
                        let mut current = thread_current.lock().unwrap();
                        if *current != settings {
                            *current = settings.clone();
                            drop(current);
                            let _ = app.emit("settings-changed", settings);
                        }
                    }
                    // A deleted file isn't an error: keep what we have.
                    Err(_) if !thread_path.exists() => {}
                    Err(e) => {
                        let _ = app.emit("settings-error", e);
                    }
                }
            }
        });

        Ok(Self {
            snippets: dir.join(SNIPPETS_FILE),
            path,
            current,
            startup_error,
            _watcher: watcher,
        })
    }

    /// Merge `patch` into the file (keeping keys we don't know), validate, save.
    fn update(&self, patch: Map<String, Value>) -> Result<Settings, String> {
        let text = std::fs::read_to_string(&self.path).unwrap_or_else(|_| "{}".into());
        let mut doc: Value = serde_json::from_str(&text)
            .map_err(|e| format!("Fix the error in settings.json first ({e})."))?;
        let Value::Object(map) = &mut doc else {
            return Err("settings.json must contain a JSON object.".into());
        };
        map.extend(patch);
        let settings = Settings::deserialize(&doc)
            .map_err(|e| format!("settings: {e}"))?
            .sanitized();
        // Store the sanitized values so the file shows what's in effect.
        let Value::Object(map) = &mut doc else {
            unreachable!()
        };
        if let Value::Object(clean) = serde_json::to_value(&settings).map_err(|e| e.to_string())? {
            for (key, value) in clean {
                if map.contains_key(&key) {
                    map.insert(key, value);
                }
            }
        }
        let out = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())? + "\n";
        std::fs::write(&self.path, out)
            .map_err(|e| format!("write {}: {e}", self.path.display()))?;
        *self.current.lock().unwrap() = settings.clone();
        Ok(settings)
    }
}

#[tauri::command]
pub fn get_settings(store: State<'_, SettingsStore>) -> SettingsInfo {
    SettingsInfo {
        settings: store.current.lock().unwrap().clone(),
        path: store.path.clone(),
        error: store.startup_error.clone(),
    }
}

/// Change some settings (e.g. font size from the View menu) and save them.
#[tauri::command]
pub fn update_settings<R: Runtime>(
    app: AppHandle<R>,
    patch: Map<String, Value>,
    store: State<'_, SettingsStore>,
) -> Result<Settings, String> {
    let settings = store.update(patch)?;
    let _ = app.emit("settings-changed", settings.clone());
    Ok(settings)
}

#[derive(Serialize)]
pub struct SnippetsFile {
    path: PathBuf,
    text: String,
}

/// The user's snippets file and its text; `create` makes it (with an
/// example) if there's none yet, else it reads as empty.
#[tauri::command]
pub fn user_snippets(
    create: bool,
    store: State<'_, SettingsStore>,
) -> Result<SnippetsFile, String> {
    let path = store.snippets.clone();
    if !path.exists() {
        if !create {
            return Ok(SnippetsFile {
                path,
                text: "{}".into(),
            });
        }
        std::fs::write(&path, SNIPPETS_TEMPLATE)
            .map_err(|e| format!("Couldn't create {}: {e}", path.display()))?;
    }
    let text = std::fs::read_to_string(&path)
        .map_err(|e| format!("Couldn't read {}: {e}", path.display()))?;
    Ok(SnippetsFile { path, text })
}

/// Label of the settings window (see capabilities/settings.json).
pub const SETTINGS_WINDOW: &str = "settings";

/// Show the settings window, creating it on first use.
#[tauri::command]
pub async fn open_settings_window<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        return window.set_focus().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(
        &app,
        SETTINGS_WINDOW,
        WebviewUrl::App("settings.html".into()),
    )
    .title("Settings")
    .inner_size(660.0, 500.0)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .center()
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_object_is_all_defaults() {
        assert_eq!(parse("{}").unwrap(), Settings::default());
    }

    #[test]
    fn snippets_template_offers_nothing_until_edited() {
        let json: String = SNIPPETS_TEMPLATE
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect();
        assert_eq!(
            serde_json::from_str::<Value>(&json).unwrap(),
            serde_json::json!({})
        );
    }

    #[test]
    fn default_file_roundtrips() {
        assert_eq!(parse(&default_file()).unwrap(), Settings::default());
    }

    #[test]
    fn partial_settings_keep_other_defaults_and_ignore_unknown_keys() {
        let s = parse(r#"{ "theme": "dark", "tabSize": 2, "somethingElse": true }"#).unwrap();
        assert_eq!(s.theme, Theme::Dark);
        assert_eq!(s.tab_size, 2);
        assert_eq!(s.font_size, Settings::default().font_size);
    }

    #[test]
    fn out_of_range_values_are_clamped() {
        let s = parse(r#"{ "fontSize": 200, "tabSize": 0, "lineHeight": 0.1, "largeFileMb": 0 }"#)
            .unwrap();
        assert_eq!(
            (s.font_size, s.tab_size, s.line_height, s.large_file_mb),
            (40.0, 1, 1.0, 0.5)
        );
    }

    #[test]
    fn errors_name_the_problem() {
        assert!(
            parse("{ \"theme\": \"purple\" }")
                .unwrap_err()
                .contains("settings.json")
        );
        assert!(parse("{ not json").is_err());
    }

    #[test]
    fn update_merges_and_keeps_unknown_keys() {
        let dir = std::env::temp_dir().join(format!("fractal-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        std::fs::write(&path, r#"{ "tabSize": 2, "custom": "kept" }"#).unwrap();
        let store = SettingsStore {
            snippets: dir.join(SNIPPETS_FILE),
            path: path.clone(),
            current: Default::default(),
            startup_error: None,
            _watcher: None,
        };

        let mut patch = Map::new();
        patch.insert("fontSize".into(), Value::from(99));
        let s = store.update(patch).unwrap();
        assert_eq!((s.font_size, s.tab_size), (40.0, 2));

        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["custom"], "kept");
        assert_eq!(saved["fontSize"], 40.0); // clamped value written back
    }
}
