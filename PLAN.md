# Fractal Editor — Roadmap

Guiding rules: stay small (no UI framework, add CodeMirror packages one at a
time, check bundle size), keep heavy work (file system, parsing, language
services) in Rust, and keep the webview thin.

## Step 0 — Base project ✅
- Tauri v2 + Vite + vanilla TypeScript, CodeMirror 6 core.
- Single buffer: New / Open / Save / Save As, native dialogs, atomic save.
- Dirty marker in window title, status bar with path and cursor position.
- Minimal capabilities: `core:default`, `core:window:allow-set-title`, `dialog:default`.

## Step 1 — Native shell ✅
- Native app menu (App / File / Edit / View / Window); custom items emit a
  `menu` event the frontend handles. Quit goes through the unsaved-changes check.
- Remember window size/position (`tauri-plugin-window-state`).
- Open paths from the command line and Finder "Open With…" (`RunEvent::Opened`),
  queued in Rust until the webview drains them.
- Xcode-style chrome: macOS overlay titlebar with repositioned traffic lights,
  translucent `sidebar` vibrancy, custom toolbar with activity pill, jump bar,
  collapsible/resizable navigator (⌘0), Xcode Default light/dark colors and a
  `HighlightStyle` ready for the custom language.
- Basic file tree (lazy `list_dir`), last workspace restored on launch.
- Note: traffic-light position is tuned for macOS 26 (button center = `y − 2`).

## Step 2 — Safe editing ✅
- Save / Don't Save / Cancel before discarding changes (New, Open, close, quit).
- External changes: Rust `notify` watcher on the open file's folder, bursts
  coalesced, content-hash compared so our own saves are ignored. Clean buffers
  reload in place (cursor kept, undoable); edited buffers ask Revert / Keep My
  Version; deleted files show "Deleted on Disk" and count as unsaved.
- Encodings: UTF-8, UTF-8 BOM, UTF-16 LE/BE (BOM), Latin-1 fallback; binary
  files refused. Line endings LF/CRLF/CR detected, normalized for editing,
  restored on save; toggle LF/CRLF from the status bar.
- Crash recovery: unsaved buffers snapshotted every 5 s into a per-run,
  OS-locked session folder (`<app data>/recovery/`), deleted on clean exit.
  On launch, snapshots from dead sessions are offered for restore (applied as
  an undoable edit over the disk version).
- Later: pick an encoding explicitly ("Reopen with Encoding…"); BOM-less UTF-16.

## Step 3 — Multiple buffers ✅
- Xcode-style tab bar: one `EditorState` per tab swapped into a single
  `EditorView` (undo history, selection and scroll kept per tab); click,
  middle-click / × to close, drag to reorder, dot for unsaved; "No Editor"
  when empty. ⌘W closes a tab, ⇧⌘W the window, ⇧⌘] / ⇧⌘[ cycle tabs.
- Closing with several unsaved tabs: Review Changes… / Discard Changes / Cancel.
- Watcher tracks every open file; background tabs reload in place.
- File › Open Recent (native submenu, 10 entries, Clear Menu; missing files
  dropped on use). Open tabs and the active one restored on launch.
- Crash recovery restores every recovered buffer into its own tab.
- Frontend tests: `pnpm test` (vitest + jsdom).
- Later: Xcode "preview" tabs (single-click opens a temporary tab), split
  editors, tab context menu (Close Others, Reveal in Navigator).

## Step 4 — Workspace ✅
- Project navigator: lazy tree from Rust `list_dir`; `.gitignore`d entries
  (nested files and `!` rules included) shown dimmed; live refresh from a
  recursive workspace watcher; ↑/↓/←/→/⏎ keyboard navigation; expanded
  folders remembered per workspace.
- Open Quickly (⇧⌘O or ⌘P): Rust keeps a cached gitignore-aware file index and
  fuzzy-matches with `nucleo-matcher`; empty query shows recent files.
- Find navigator (⇧⌘F / ⌘3): Rust search streamed in batches, cancelled by the
  next search; match case / whole word / regex; results grouped per file;
  click selects the match. Capped at 5,000 matching lines, files > 4 MB skipped.
- New File / New Folder buttons at the bottom of the navigator: inline name
  field in the selected folder, live validation (exists, slashes), never
  overwrites; new files open in a tab.
- Not done: Windows/Linux chrome (Mica, custom window controls) — needs those
  platforms to test; moved to Step 9.
- Rename (F2 or right-click; inline, selects the name without extension,
  case-only renames work, never replaces another file) and Move to Trash
  (⌘⌫ / Delete or right-click; confirms; unsaved tabs inside stay open marked
  deleted, clean ones close). Open tabs, expanded folders and recent files
  follow renames. Native right-click menu: Open, New File/Folder, Reveal in
  Finder, Rename, Move to Trash.
- Later: drag and drop to move files; duplicate; replace in workspace; keyboard navigation in find results; reveal
  the active file in the navigator; on Linux the recursive watcher also
  watches ignored folders (inotify cost on very large trees).

## Step 5 — Editor polish ✅
- `settings.json` in the app config dir (Settings… / ⌘, opens it in a tab):
  theme, font family/size, line height, tab size, spaces vs tabs, word wrap,
  line numbers, active line, auto-close brackets, code folding, trim trailing
  whitespace / final newline on save, large-file threshold. Watched by Rust,
  validated and clamped; edits apply on save (or from any other program).
- Theme: system / light / dark via `data-theme`; also sets the native window
  appearance so the sidebar vibrancy matches.
- Editor menu: Toggle Comment (⌘/, comment syntax by file extension), Shift
  Left/Right, Move Line Up/Down, Fold / Unfold / Fold All / Unfold All
  (indentation folding until a grammar provides folds). View menu: Wrap Lines,
  Increase/Decrease Font Size (⌘= / ⌘-), Actual Size — written to settings.json.
- Large files (default > 5 MB): confirm, then open with highlighting, folding,
  wrapping and match highlighting off; "Large File" in the status bar.
  Files over 512 MB are refused.
- Settings window (⌘,): General / Text Editing / Indentation / Files panes with
  native-style controls and a live font preview; writes settings.json through
  Rust, so every window updates live; "Open settings.json" for the raw file.
  Menu commands go only to the focused window.
- Later: per-language settings; detect indentation (tabs vs
  spaces) from file contents; JSON comments in settings.json.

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
- Windows/Linux window chrome: Mica on Windows, custom window controls if
  decorations are turned off.
- App icon and branding, file associations for the language's extension.
- CI builds for macOS / Windows / Linux, code signing, auto-update
  (`tauri-plugin-updater`).
