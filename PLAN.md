# Fractal Editor — Roadmap

Guiding rules: stay small (no UI framework, add CodeMirror packages one at a
time, check bundle size), keep heavy work (file system, parsing, language
services) in Rust, and keep the webview thin.

## Step 0 — Base project ✅
- Tauri v2 + Vite + vanilla TypeScript, CodeMirror 6 core.
- Single buffer: New / Open / Save / Save As, native dialogs, atomic save.
- Dirty marker in window title, status bar with path and cursor position.
- Minimal capabilities: `core:default`, `core:window:allow-set-title`, `dialog:default`.

## Step 1 — Native shell
- Native app menu (File / Edit / View) via Tauri `Menu`, emitting events to the
  frontend instead of only CodeMirror keybindings.
- Remember window size/position (`tauri-plugin-window-state`).
- Open a file passed on the command line / via "Open With" (file associations).

## Step 2 — Safe editing
- Prompt before discarding unsaved changes (New, Open, window close via
  `onCloseRequested`).
- Detect external changes to the open file (Rust `notify` watcher → event) and
  offer reload.
- Handle encodings and line endings: detect on read, preserve on write;
  refuse or warn on binary files.

## Step 3 — Multiple buffers
- Tab bar; one `EditorState` per tab, swapped into a single `EditorView`
  (cheap, preserves undo history per tab).
- Recent files list; restore open tabs on launch.

## Step 4 — Workspace
- Open a folder; file tree sidebar fed by a Rust `list_dir` command (lazy,
  respects `.gitignore` via the `ignore` crate).
- Quick open (Cmd+P) with fuzzy match, file search done in Rust.
- Project-wide find (Rust `grep`-style search, streamed results).

## Step 5 — Editor polish
- Settings file (JSON/TOML in app config dir): font, size, tab width, theme.
- Light/dark themes via CSS variables.
- Code folding, bracket auto-close, comment toggling, go-to-line.
- Large-file handling (warn above a threshold, disable expensive extensions).

## Step 6 — Custom language: syntax
- Write a Lezer grammar (`src/language/<lang>.grammar`), compiled with
  `@lezer/generator` (Vite plugin or build script).
- `LRLanguage` + `styleTags` + `HighlightStyle`; register by file extension in
  `languageFor()`.
- Indentation and folding rules from the grammar; snippets.

## Step 7 — Custom language: intelligence
- Pick one: (a) a Rust crate for the language's parser/analyzer exposed as Tauri
  commands, or (b) a real Language Server spawned by Tauri and bridged over
  events (reusable by other editors later).
- Diagnostics (`@codemirror/lint`), autocomplete (`@codemirror/autocomplete`),
  hover info, go-to-definition.

## Step 8 — Tooling integration
- Run/build command for the language with an output panel (Rust spawns the
  process, streams stdout/stderr; clickable error locations).
- Optional: integrated formatter on save.

## Step 9 — Ship
- App icon and branding, file associations for the language's extension.
- CI builds for macOS / Windows / Linux, code signing, auto-update
  (`tauri-plugin-updater`).
