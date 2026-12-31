<p align="center"><img src="src-tauri/icons/app-icon.png" width="128" alt="Fractal Editor"></p>

# Fractal Editor

A minimal, lightweight code editor built with [Tauri v2](https://tauri.app) and
[CodeMirror 6](https://codemirror.net), to be tailored for a custom language.

## Develop

```sh
pnpm install
pnpm tauri dev      # run the app with hot reload
pnpm tauri build    # produce a release bundle
pnpm test           # frontend tests (vitest)
pnpm e2e            # end-to-end: the real UI in WebKit with a mock backend
                    # (first time: pnpm exec playwright install webkit)
cd src-tauri && cargo test   # Rust tests
```

Requires Node 20+, pnpm, and a Rust toolchain.

On macOS, `pnpm tauri dev` goes through `scripts/dev-runner.sh` (set in
`src-tauri/tauri.macos.conf.json`): after each debug build it wraps the binary
in `target/debug/Fractal Editor.app`, and the dev build restarts itself from
there, so the Dock and ⌘-Tab show "Fractal Editor" with the app icon rather
than "fractal-editor" with a generic one.

## Layout

```
src/                 frontend (TypeScript, Vite)
  main.ts            app wiring: toolbar, sidebar, menu events, file actions
  fs.ts              typed wrappers for Rust commands + native dialogs
  editor/buffer.ts   one open document/tab (path, dirty state, save, reload)
  editor/tabbed.ts   the tabs: buffers swapped into one CodeMirror view
  session.ts         open tabs + recent files persistence
  recovery.ts        crash-recovery snapshots
  settings.ts        settings client (applied to editor, theme, fonts)
  settings-window.ts the settings window (settings.html)
  theme.ts           theme + font variables, shared by both windows
  paths.ts           path helpers
  palette.css        Xcode light/dark colors, shared by both windows
  ui/tabs.ts         tab bar
  ui/find.ts         Find navigator (workspace search)
  ui/quickopen.ts    Open Quickly panel
  editor/setup.ts    the CodeMirror extension set
  editor/theme.ts    Xcode-style editor theme and syntax colors
  ui/tree.ts         navigator file tree
  ui/icons.ts        inline SVG icons
  language/          languages by file type (languageFor)
  language/nasm.ts   NASM assembly highlighting (others load lazily)
  language/fractal/  Fractal: Lezer grammar, highlighting, indentation,
                     folding, completion, snippets, symbols, hover, jump;
                     std-library.ts: the compiler's standard library;
                     tests.ts: tests and examples in the gutter
  checker.ts         runs the Fractal compiler and shows its issues
  ui/panel.ts        bottom panel (Console / Terminal tabs)
  ui/console.ts      dev console: errors and warnings by file:line:col
  ui/xterm.ts        xterm.js panes backed by Rust PTYs
  ui/terminal.ts     Terminal (shell) and Output (build / run) panes
  ui/titlebar.ts     Windows: the page's title bar, menu bar and menus
  runner.ts          Build / Run / Stop for Fractal projects and files
  agent/             Claude Code protocol: transcript model, session, Markdown
  ui/agent-panel.ts  the agent panel (chat, tool calls, permission prompts)
  editor/review.ts   inline diff of the agent's edits (accept / reject)
  editor/findbar.ts  the editor's find / replace bar
  ui/fileicons.ts    per-file-type icons
  ui/welcome.ts      welcome screen and the New Project sheet
  git.ts             Git status for the tree, gutter and navigator
  ui/scm.ts          the Source Control navigator
  project-issues.ts  errors / warnings per file for the navigator
  ui/issues.ts       the Issue navigator
  editor/gitgutter.ts  change bars vs HEAD, with peek and revert
  editor/compare.ts  side-by-side comparison with the last commit
  ui/branches.ts     the branch picker (switch / create)
  ui/history.ts      commit history (and per-file history)
  ui/prompt.ts       a one-line question sheet
  ui/palette.ts      the command palette
  ui/docitems.ts     Show Document Items (the file's outline)
  editor/split.ts    the second editor pane (mirrors edits with the buffer)
  editor/extras.ts   minimap, indent guides, whitespace, ruler, sticky scroll
  editor/format.ts   Format Document
  language/fractal/workspace-symbols.ts  symbol index for Open Quickly
  editor/blame.ts    Show Authors (git blame) column
  editor/conflicts.ts  merge-conflict tinting and Accept actions
src-tauri/           backend (Rust)
  src/commands/      #[tauri::command] handlers
  src/menu.rs        native menu, forwarded to the frontend
  src/open.rs        queue of paths the OS asked us to open
  src/workspace.rs   open folder: gitignore-aware listing, watcher, file index
  src/search.rs      Open Quickly fuzzy matching, Find in Workspace
  src/settings.rs    settings.json: defaults, validation, watching
  src/fractal.rs     Fractal compiler: discovery, checking, output parsing
  src/terminal.rs    PTY sessions (shell, builds, programs), streamed out
  src/env.rs         login-shell PATH for the programs we start
  src/agent.rs       finds and runs Claude Code, streams its JSON lines
  src/conversations.rs  saved agent conversations
  src/project.rs     New Project (the `Fractal create` layout)
  src/git.rs         git status / stage / commit / pull / push
  tauri.macos.conf.json  overlay titlebar + vibrancy (macOS only)
  capabilities/      permissions granted to the webview
```

## Shortcuts

| Action  | Shortcut          |
| ------- | ----------------- |
| Command Palette | Cmd/Ctrl+Shift+P |
| New     | Cmd/Ctrl+N        |
| New Project | Cmd/Ctrl+Shift+N |
| Welcome Screen | Cmd/Ctrl+Shift+1 |
| Close Tab | Cmd/Ctrl+W      |
| Close Window | Cmd/Ctrl+Shift+W |
| Next / Previous Tab | Cmd/Ctrl+Shift+] / [ |
| Open    | Cmd/Ctrl+O        |
| Open Folder | Cmd/Ctrl+Alt+O |
| Open Quickly | Cmd/Ctrl+Shift+O or Cmd/Ctrl+P |
| Save    | Cmd/Ctrl+S        |
| Save As | Cmd/Ctrl+Shift+S  |
| Find    | Cmd/Ctrl+F        |
| Find in Workspace | Cmd/Ctrl+Shift+F |
| Find and Replace | Cmd/Ctrl+Alt+F |
| Find and Replace in Workspace | Cmd/Ctrl+Alt+Shift+F |
| Go to Line | Cmd/Ctrl+L     |
| Toggle Comment | Cmd/Ctrl+/ |
| Fold / Unfold | Cmd/Ctrl+Alt+Left / Right |
| Font Size | Cmd/Ctrl+= / Cmd/Ctrl+- |
| Settings | Cmd/Ctrl+, |
| Rename (navigator) | F2 |
| Move to Trash (navigator) | Cmd/Ctrl+Backspace or Delete |
| Jump to Definition | Ctrl+Cmd+J or Cmd-click (F12 / Ctrl-click elsewhere) |
| Find References | Ctrl+Shift+Cmd+F (Shift+F12 elsewhere) |
| Edit All in Scope | Ctrl+Cmd+E |
| Show Document Items | Ctrl+6 |
| Split Editor | Ctrl+Cmd+T |
| Compiler Explorer (assembly / IR of the open file) | Alt+Cmd+E |
| Re-Indent / Format Document | Ctrl+I / Shift+Alt+F |
| Next / Previous Issue | Cmd/Ctrl+' / Cmd/Ctrl+Shift+' |
| Run / Build / Stop | Cmd/Ctrl+R / Cmd/Ctrl+B / Cmd/Ctrl+. |
| Test (tests and examples) | Cmd/Ctrl+U |
| Show Console | Cmd/Ctrl+Shift+Y |
| Show Terminal | Ctrl+` |
| Toggle Navigator | Cmd/Ctrl+0 |
| Show Agent (Claude Code) | Cmd/Ctrl+Alt+0 |
| Project / Source Control / Find / Issue Navigator | Cmd/Ctrl+1 / 2 / 3 / 5 |
| Compare with Last Commit | Cmd/Ctrl+Alt+Shift+Enter |
| Show Authors (blame) | Ctrl+Shift+Cmd+A |

See [PLAN.md](PLAN.md) for the roadmap.

## Settings

Settings… (Cmd/Ctrl+,) opens the settings window. Everything is stored in
`settings.json` in the app config folder (on macOS,
`~/Library/Application Support/com.fractal.editor/`), which you can also edit
directly ("Open settings.json"); changes apply as soon as the file is saved.
Missing keys use defaults; see `src-tauri/src/settings.rs` for every option.

## Releasing

Push a version tag to build installers for every platform:

```sh
# bump "version" in src-tauri/tauri.conf.json and package.json first
git tag v0.2.0 && git push origin v0.2.0
```

The Release workflow (`.github/workflows/release.yml`) builds macOS (Apple
Silicon and Intel), Windows and Linux bundles and attaches them to a **draft**
GitHub release, which you review and publish. Builds are unsigned until the
signing secrets are added (macOS will warn that the app is from an unidentified
developer; right-click › Open the first time).

Local build: `pnpm tauri build` (output in `src-tauri/target/release/bundle/`).
The logo and app icons are generated: edit `scripts/make-logo.py` (the
geometry and colours), then run

```sh
python3 scripts/make-logo.py && node scripts/make-icons.mjs
```

to rewrite `src-tauri/icons/app-icon.svg` (full logo), `app-icon-small.svg`
(the bold glyph used at 16–48 px) and every PNG / `.icns` / `.ico`.
