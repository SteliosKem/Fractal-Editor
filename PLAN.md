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
- Windows chrome (custom title bar, Mica / acrylic): done, see "Windows"
  below. Linux keeps the native title bar.
- Rename (F2 or right-click; inline, selects the name without extension,
  case-only renames work, never replaces another file) and Move to Trash
  (⌘⌫ / Delete or right-click; confirms; unsaved tabs inside stay open marked
  deleted, clean ones close). Open tabs, expanded folders and recent files
  follow renames. Native right-click menu: Open, New File/Folder, Reveal in
  Finder, Rename, Move to Trash.
- Drag and drop to move files and folders: drop on a folder, on a file (its
  folder) or empty space (the root); spring-loaded folders, auto-scroll, Esc
  cancels; never into itself or onto an existing name. Tabs follow.
- Drop files / folders from Finder onto the window to open them (folders
  become the workspace), through the same queue as "Open With…".
- Later: drop onto a navigator folder to copy in; duplicate; replace in workspace; keyboard navigation in find results; reveal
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

## Step 6 — Custom language: syntax ✅
Fractal (`.frc`, https://github.com/SteliosKem/Fractal) in `src/language/fractal/`:
- Lezer grammar (`fractal.grammar`, compiled on import by the Vite plugin)
  following the compiler's lexer/parser: `<define> … <!define>` blocks,
  `fn` / `let` / `const` / `class` (with `public` / `private` members),
  `@external` / `@internal` decorators, pointer `(T)` and array `[T, N]` /
  `[T]` types, indexing `a[i]` and array literals,
  `if … =>` / `while … =>` / `loop`, `@` deref and `&` address-of, the
  compiler's operator precedence. Slightly ahead of the compiler where it's
  still growing (`true` / `false` / `null` / `this`, `%`, `^`, compound
  assignment). Error-tolerant: half-typed code keeps its highlighting;
  unterminated strings end at the line break.
- Xcode-style highlighting (definitions vs uses, calls, primitive vs user
  types, decorators, define markers); indentation and folding from the tree
  (definitions stay at the margin inside `<define>`; the define block folds).
- Completion: keywords, primitive types, snippets (`define`, `fn`, `external`,
  `let`, `const`, `if`, `ifelse`, `while`, `loop`, `class`) and names defined
  in the file — not inside strings or comments.
- Tests: grammar on real programs (from the compiler repo, and every program
  in its `Tests/programs` when checked out next to this repo), tree shapes,
  highlighting, indentation, folding, completion.
- Note vs the README: class members are `public let x: i32;` (the parser wants
  a definition after `public` / `private`).

## Step 7 — Custom language: intelligence ✅
- Compiler diagnostics: Rust finds the Fractal compiler (setting, PATH, and
  Homebrew / /usr/local / ~/.local / ~/bin, since Finder-launched apps don't
  get the shell PATH), compiles a temporary copy of the buffer with
  `-f <tmp> -o <tmp>/out` (nothing written to the project; 15 s timeout), and
  parses its `Error:` / `Warning:` output (line, byte column, `^~~~` length →
  UTF-16 ranges). With `--json` (current compilers) it reads the JSON
  document instead: byte ranges (clipped to their first line, floored to a
  character), the stage (shown as "Fractal analyzer" etc.) and notes
  ("'x' was first defined here, line 3", clickable, in both tooltips);
  build-system diagnostics without a location in the file are left to Run.
  Output is read as bytes, then lossy UTF-8 (messages can quote a stray
  byte). Older compilers ignore `--json`: both text formats still work —
  `file:line:col` (1-based) and `file line:col` (0-based). Checked on open, on save and — by default — 0.9 s after
  typing stops; stale results are dropped; background tabs are checked too.
- Shown as underlines, gutter markers, Xcode-style banners at the end of the
  line, error / warning counts in the toolbar (click: issues list), ⌘' / ⇧⌘'
  to jump between issues. Without a compiler: syntax errors from the grammar,
  and "Syntax check only" in the status bar.
- Settings › Fractal: compiler path (shows which one is used), check While
  Typing / On Save / Off.
- Symbols from the syntax tree with Fractal's scoping (block locals from their
  definition on, parameters, class members, globals): Jump to Definition
  (⌘-click with link underline, ⌃⌘J), Quick Help on hover (signature, `//`
  doc comments, kind and line), scope-aware completion and members after
  `.` / `->`.
- Hovering a keyword, built-in type or block tag explains what it does and how
  it works, with an example (src/language/fractal/keywords.ts; the tests
  compile every example and require an entry for each grammar keyword). The
  compiler's language server shows the same texts (Lsp/Keywords.cpp): change
  both together.
- Inheritance (`inherits`, `virtual`, `override`, `super`) is in the grammar;
  inherited members, across files and generic parents, resolve, complete and
  are laid out without the compiler (a test compares with its layouts).
- Doc comments are `///` (the compiler's convention; the standard library
  uses them). The compiler gives each definition's as `doc` in `--symbols`,
  so Quick Help and completion show it for any file and the library; a
  plain `//` block above a definition still counts in the editor.
- Done since: the compiler's `--check` and `--json` are what checks use
  (see fractal.rs `check_flags`); the text formats remain for old compilers.
- Other editors: the compiler now has a language server (`Fractal lsp`:
  diagnostics with codes, definition, references, hover with docs, symbols,
  rename; set-ups for Neovim and Helix in its README). The editor keeps its
  own checks (they do more: inlay hints, call hierarchy, refactorings).
- Packages (`Fractal add <git-url>`, `fetch`, `remove`; build_config.json
  "Packages" + fractal.lock, cloned into packages/): a project check's temp
  copy points "PackagesPath" at the project's own packages folder. Product ›
  Packages… lists, adds, removes and fetches them (`fractal_packages.rs`,
  through the compiler's `Fractal packages --json`), and their definitions
  are in completion and Quick Help before any code uses them (listed again
  when `ProjectInfo.packages`, a stamp of the config, lock and folders,
  changes). A package's own packages come along.
- Rename covers a method's overrides (the compiler's `overrides` link; from
  the syntax tree without a compiler) and every instance of a generic.


## Compiler Explorer ✅
- View › Compiler Explorer (⌥⌘E): a pane in the split's place (they
  replace each other; same divider and width) showing what the open .frc
  file compiles to — Assembly (the .asm the compiler writes) or IR (the
  `-v` dump's IR, with each function's register assignment as a comment
  under its header). Rebuilt 0.7 s after typing stops, in a temp folder
  (`fractal_explore`: `--json -v`, plus `--no-regalloc` /
  `--no-bounds-checks` from the Registers / Bounds Checks toggles,
  remembered).
- Line by line, from the compiler's `; line N` markers (it writes one in
  the IR and the assembly wherever the source line changes): the
  instructions for the cursor's line are highlighted (a loop's line has
  two chunks: condition and jump back), the rest of its function lightly;
  clicking an instruction puts the cursor on its source line. Without
  markers (older compilers), per function: labels in the assembly,
  `fn name(` in the IR; clicking goes to the definition.
- When the file doesn't compile: the first error in a bar, and the last
  version that compiled stays, dimmed.
- Next: highlight the source lines for the instructions under the mouse;
  a diff between two option sets (e.g. with and without register
  allocation).
## Bottom panel: Console and Terminal ✅
- Resizable bottom area (Xcode's debug area) with Console and Terminal tabs;
  ⇧⌘Y / ⌃` or the status-bar button; open state, tab and height remembered.
- Console: every error and warning in the open files as
  `file:line:col: error: message` (copyable), live with the checker;
  click a line to select the problem; Errors / Warnings filters; header says
  which compiler checked and when, or why there's none; badge with the count.
- Terminal: the login shell in a real PTY (portable-pty) rendered with
  xterm.js, started in the workspace folder; output streamed as raw bytes
  over a Tauri channel; themed like the editor; restart button, and any key
  restarts after the shell exits. Editor menu commands (⌘Z, ⌘/ …) don't touch
  the editor while typing in the terminal. Shells are killed on exit.
- Later: several terminals; run the compiler's output (`Fractal build`) in it
  (Step 8); clickable file:line links in terminal output.

## Step 8 — Tooling integration ✅
- Product menu: Run (⌘R), Build (⌘B), Stop (⌘.); ▶ / ■ in the toolbar.
- Target: a workspace with `build_config.json` builds as a project
  (`Fractal build`, program at `<BuildPath>/intermediate/<Name>`); otherwise
  the active `.frc` file (`Fractal -f <file> -o <app cache>/builds/…`, so the
  source folder stays clean). Edited Fractal files are saved first.
- Output tab: the compiler's colored output and the program, each in a real
  PTY (programs can read input); `file line:col` locations are clickable and
  jump to the code; toolbar shows Building… / Build Succeeded / Build Failed
  / Running … / Finished · exit code N / Stopped.
- Programs we start get the login shell's PATH (read once, like VS Code), so
  Homebrew's `nasm` etc. are found when the app is launched from Finder —
  also used for compiler checks.
- Verified with the real compiler: builds and runs (`return 42` → exit 42).
- Product › Clean Build Folder (⇧⌘K, as in Xcode; it takes CodeMirror's
  Delete Line shortcut): deletes `<BuildPath>/intermediate` (the only folder
  the compiler writes; a BuildPath outside the project is refused) or a single
  file's folder in the app's cache.
- Product › Build Settings…: a project's architecture (x86_64-intel-win /
  x86_64-intel-mac, with a note when the program won't run on this computer)
  and standard library, saved in build_config.json keeping its other keys;
  single files: the standard library setting. A malformed build_config.json
  makes Build say so instead of failing silently.

## Polish: file icons and run buttons ✅
- Per-type file icons (navigator, tabs, jump bar, Open Quickly, Find): a
  snowflake badge (the logo) for `.frc`, coloured labels for common languages,
  pictures for images and text; open folders show as open. Labels turn white
  on a selected row.
- Run is green and Stop red (grey when disabled).

## Agent panel: Claude Code 🚧
- Right-hand panel (⌥⌘0, ✦ in the toolbar), resizable, remembers width and
  whether it was open.
- Runs Claude Code headless in the workspace (`claude -p --input-format
  stream-json --output-format stream-json --permission-prompt-tool stdio`),
  with the user's own Claude login. Found on PATH, in the usual install
  folders, or inside the VS Code extension; Settings › Agent can point at it.
- Chat: streamed Markdown replies, tool calls as rows (Read / Edit with a
  diff / Run with output / Search / tasks / plans), Allow / Always Allow /
  Deny for anything Claude Code asks about; Stop (Esc) interrupts the turn;
  New Conversation. Permission mode (Ask First / Accept Edits / Plan Only /
  Auto) and model can change mid-conversation.
- Context: the open file and selection go with each message (chip, can be
  switched off); edited files are saved first so Claude reads what's on
  screen; Claude's edits show up through the file watcher.
- The system prompt tells Claude about Fractal: the compiler's path and
  how to build and run files and projects.
- Fractal skill (kept out of this public repo): `~/.claude/skills/fractal/`
  (SKILL.md: syntax that differs from C/Rust, what isn't implemented yet and
  what to write instead, build / run / error format; reference.md: types,
  operators, rules and the compiler's error messages with fixes;
  examples.md: three programs that compile and run). Claude Code loads it in
  every session on this Mac, the agent panel included. Every sample in it
  was compiled with the December 2026 compiler. To ship it with the editor
  instead: bundle it as a plugin folder (`.claude-plugin/plugin.json` +
  `skills/fractal/`) and pass `--plugin-dir` when starting the agent.
- Its tests (also private): `~/.claude/skill-tests/fractal/`.
  `check-samples.mjs` checks about 35 claims (what compiles, what doesn't)
  and every program in the skill against the compiler; `run-evals.mjs` runs
  Claude Code on 7 tasks (with the editor's agent instructions) and grades
  the program it writes, optionally against a no-skill baseline.
- Fix with Claude: on an issue banner's tooltip, CodeMirror's underline
  tooltip (a lint action), and a ✦ button on hover in the Issue navigator
  and Console. Sends "Fix the error on line N of <file>: <message>" (several
  issues on a line go together) with an excerpt of ±6 lines, the line
  marked, from the open buffer (unsaved text included); for a closed file,
  just the location. Opens the panel; while Claude is busy the message
  waits in the input.
- If Claude Code exits, the next message resumes the same conversation.
- Conversations are saved (app data `conversations/`, newest 200) per
  folder and come back at launch and when switching folders; the 🕘 list
  switches between them and deletes them. The next message resumes Claude
  Code's own session (`--resume`); if Claude Code has since deleted it
  (after ~30 days), the panel says so and carries on in a new session.
- Claude's edits show in the editor as an inline diff (@codemirror/merge)
  against the file's text from before (Claude Code reports it with each
  Edit / Write): removed lines in red above the new ones, Accept / Reject
  on each change, and a review bar with ‹ › and Accept All / Reject All;
  edited files open in a tab marked ✦. Further edits to the same file join
  the same review. Rejecting is an ordinary undoable edit (the file shows
  as Edited until saved).
- Claude's questions (AskUserQuestion, a permission request like any
  tool's): each question with its options (one, or any number), a field
  for an answer of one's own, Skip / Send; the answers go back as the
  tool's input (`answers`: question → label(s)) and stay in the
  transcript.
- @-mentions: `@` in the message lists the workspace's files (recent ones
  before anything is typed); choosing one writes `@relative/path` (quoted
  with spaces), which Claude Code reads into the message itself.
- Images: attach button, paste, or drop image files on the panel (PNG,
  JPEG, GIF, WebP up to 5 MB, ten a message); thumbnails over the field
  and in the conversation; sent as image content blocks.
- Slash commands: `/` at the start lists the commands Claude Code reported
  at its last start in this folder (built-ins, the project's
  .claude/commands, skills; a few built-ins before it has ever started);
  Claude Code runs them headless.
- All four checked against Claude Code 2.1.353 (questions answered, a
  mention read without a tool, an image described, a project command run)
  and covered by the e2e.
- Next: descriptions for every command (the SDK's `initialize` control
  request lists them).

## Welcome screen and New Project ✅
- File › New Project… (⇧⌘N): name + location (remembered; default
  ~/Documents, with a free "MyProject…" name suggested). Makes the same
  layout as `Fractal create`: build_config.json, src/<Name>.frc (a
  hello-world that builds and runs with the real compiler), build/, and a
  .gitignore; then opens the folder and the main file.
- Welcome screen (Window › Welcome, ⇧⌘1, and at launch when no files are
  restored — a restored folder stays open behind it): Create New Project / Open Existing Project / Open File, recent
  projects (missing ones are dropped), "Show at launch" checkbox.
- Later: project templates (library, multi-file), `git init` option.

## Other languages ✅
- NASM assembly (.asm, .nasm, .inc — what the compiler emits) built in:
  instructions, registers, labels (with or without `:`), directives,
  size keywords, `%` macros, NASM number forms, strings, `;` comments.
- GNU assembly (.s) and ~100 other languages from @codemirror/language-data
  (Rust, C/C++, Python, JS/TS, JSON, Markdown, HTML/CSS, YAML, TOML, shell,
  Go, Swift, SQL, Dockerfile, CMake, …), each loaded on first use so
  startup stays fast; dotfiles like .zshrc / .gitignore are matched too.
- Later: indentation/folding rules for assembly; an x86 instruction
  reference on hover.

## Find and Replace; title-row navigator buttons ✅
- Find navigator: a Replace field (⇧⌥⌘F, or the ▸ beside the search
  field) with a live preview (old text struck through, new text after it),
  Replace All (asks first), and Replace per file / per line on hover.
  Regex mode expands `$1` / `${name}`. Open files change in the editor
  (undoable, unsaved); other files are rewritten keeping their encoding and
  line endings. Searches read open files' unsaved text.
- Find and Replace in the current file: ⌥⌘F. The editor's find bar (⌘F)
  is custom (src/editor/findbar.ts): search field with "3 of 12" count,
  ‹ ›, Aa / ab / .* toggles, Done, and a Replace row (Replace / All);
  ⏎ next, ⇧⏎ previous, ⌘⏎ replace all, Esc closes.
- The Project / Find buttons sit in the title row next to the navigator
  toggle; in full screen (no traffic lights) the group moves to the left
  edge.

## Git ✅ (first round)
- Runs the user's `git` (their config, hooks, credentials; never prompts).
  Status uses `--porcelain=v2` and `GIT_OPTIONAL_LOCKS=0`, so refreshing
  never writes to `.git`. Refreshes on file / `.git` changes (the workspace
  watcher emits `repo-changed`), window focus and after every action.
- Navigator: coloured names and M / A / D / U / R / ! letters; folders with
  changes get a dot. Status bar: branch and ↑ahead ↓behind. ⌘2 tab with a
  count of changed files.
- Change bars beside the line numbers, compared with HEAD: green added,
  blue changed, red wedge for deleted lines; click one to see the old text
  and Revert it (undoable).
- Source Control navigator (⌘2): Staged / Changes groups, Stage / Unstage /
  Discard per file and per group (discarding new files moves them to the
  Trash), commit box (⌘⏎, Amend; nothing staged → offer to stage all),
  Pull / Push (an unpublished branch is pushed to origin and tracked),
  Initialize Repository.
- Side-by-side comparison with the last commit (⌥⇧⌘↩, clicking a file
  in Source Control, or Compare in a change bar's popup): read-only HEAD
  on the left, the working copy on the right (it edits the open file), →
  copies a change back from the commit, ‹ › between changes, Esc / Done.
- With no folder open, Git follows the open file's repository.
- New Project can make the project a Git repository with a first commit
  (on by default); if the commit can't be made (no user.name / email),
  the repository is still created and the reason is shown.
- Branches: a picker (Source Control › Switch Branch… / New Branch…, or
  click the branch in the status bar or Source Control) lists local and
  remote branches with their last commit and ↑↓; ⏎ switches, a new name
  creates it from the current commit. A remote-only branch is checked out
  as a local branch tracking it. Unsaved edits are saved first (asks);
  git's own refusal (e.g. changes that would be overwritten) is shown.
- Source Control menu: Commit… (⌥⌘C), Pull, Push, Fetch, Switch Branch…,
  New Branch…, Compare with Last Commit.
- Stash: Source Control › Stash Changes… (or the Changes group's button)
  asks for an optional message and whether to include new files; a
  Stashes group lists them with Apply / Pop / Drop (Drop asks).
- History: Source Control has Changes | History. Commits newest first
  (100 at a time, more on scroll) with branch / tag badges, author and
  date; click one for its files, click a file for that commit's change
  side by side (both sides read-only). Show File History filters to the
  open file, following renames.
- Blame (Editor › Show Authors, ⌃⇧⌘A): a column with the author and age
  of each group of lines (a bar that fades with age), the commit message on
  hover, and that commit's change on click. Blames the editor's text, so
  unsaved lines read "Not committed yet"; follows edits and tab switches.
- Merge conflicts: conflict blocks (diff3 too) are tinted — current blue,
  incoming green — with a bar: Accept Current / Accept Incoming / Accept
  Both / Compare. Source Control shows a Merge Conflicts group (Mark
  Resolved stages, warning if markers remain) and a banner for a merge /
  rebase / cherry-pick / revert in progress with Abort (asks) and Continue
  (after the conflicts; never opens an editor). A merge's prepared message
  fills the commit box.
- Deleting / renaming branches: from the branch picker (hover a local
  branch: pencil / trash, or F2 / ⌘⌫ on the selected one) and Source
  Control › Rename Branch… (the current branch). Deleting asks; a branch
  whose commits aren't merged anywhere asks again before forcing. The
  current branch can be renamed but not deleted. Local branches only.
- Tags: listed in the branch picker (choosing one checks it out), with
  Push (to origin) and Delete; Source Control › New Tag… tags the current
  commit and History's Tag… a past one — lightweight, or annotated with a
  message.
- Past commits: opening a commit in History shows Check Out (not on a
  branch), Branch… (start a branch there), Tag… and Copy. While not on a
  branch, Source Control says so, with Back to <previous branch> and
  Create Branch Here.
- Starting a merge / rebase: Source Control › Merge into Current Branch… /
  Rebase Current Branch… open the branch picker to choose the other branch
  (or tag); hovering a branch in the picker offers both too. Asks first
  (rebase explains it rewrites commits), saves unsaved edits, never opens a
  text editor. A clean result is summarised (fast-forward / merged /
  rebased / already up to date); stopping on conflicts hands over to the
  conflict helpers and the Continue / Abort banner. git's refusals (e.g.
  local changes in the way) are shown and nothing starts.
- Cherry-pick / revert: History has a Branch selector. Viewing another
  branch, an opened commit offers Cherry-Pick (onto your branch); viewing
  yours, Revert (a new commit undoing it). Merge commits use their first
  parent. Conflicts go to the conflict helpers and the banner.
- Next: deleting branches and tags on the remote, interactive rebase.

## Command palette ✅
- View › Command Palette… (⇧⌘P): every command in the app menu, read from
  the live menu (so nothing gets out of date), with its menu and shortcut.
  Fuzzy matching prefers word starts ("fiw" → Find in Workspace) and also
  searches menu names ("source pull" → Source Control › Pull); recently
  used commands come first; disabled ones are dimmed.

## Fractal code navigation ✅
- Find References (⌃⇧⌘F; Shift+F12 elsewhere): every use of the symbol at
  the cursor, listed in the Find navigator — resolved with the language's
  scoping (shadowing locals, parameters, class members), not by text.
- Edit All in Scope (⌃⌘E): a cursor on every reference; type to rename.
  Rename Symbol…: asks for the name, refuses invalid names, keywords and
  clashes with something visible there; one undoable edit.
- Outline: the jump bar shows where the cursor is (class › function);
  Show Document Items (⌃6, or click the jump bar) lists the file's
  definitions with kind badges, filterable, ⏎ to jump.
- Workspace symbols: Open Quickly also finds functions, classes, methods,
  fields and globals in every .frc file (open files use unsaved text);
  selecting one opens it at the definition.
- Limits: references and rename are per file (Fractal has no imports to
  follow yet); a member reached through `.` / `->` resolves to the first
  class with that member (no types yet).

## Editing extras ✅
- Split editor (View › Split Editor, ⌃⌘T): a second pane on the right with
  any open file (a picker in its header), the same one included; edits are
  mirrored both ways through the buffer, so saving / dirty state / checks
  stay in one place. Menu editor commands act on the pane typed in last.
  Drag the divider; its width is remembered.
- Minimap (characters, viewport shaded), indentation guides (the current
  block highlighted), visible whitespace (hidden / at line ends / all), a
  column ruler, and sticky scroll (up to three enclosing headers, from the
  language's folding, so it works beyond Fractal; click one to go there).
  All are settings (Text Editing pane).
- Re-Indent (⌃I) and Format Document (⇧⌥F): re-indents by the language's
  rules, trims trailing whitespace, keeps at most one blank line in a row,
  ends with one newline. Optional format on save (Files pane).
- Fractal files are also respaced first (language/fractal/format.ts): one
  space around binary operators, `=` and `=>`, after `,` and `:`, around
  braces; none inside `()` `[]` `<T>`, before a call's `(`, around `.` `->`
  `::`, or after a unary operator. Line breaks, comments (and their
  alignment) and strings stay; a file with a syntax error is only
  re-indented. Checked on the compiler's tests and std: same tokens, and
  formatting twice changes nothing.
- Later: more than two panes / vertical splits; breaking long lines.
- **User snippets** (User Snippets…, beside Settings): snippets.json next
  to settings.json, in VS Code's format (prefix, body as a string or lines,
  description, optional scope by language name; comments and trailing
  commas allowed), made with a commented example the first time. Offered
  as completions in every editor, `$1` / `${1:name}` / `$0` as fields;
  saving applies it (the settings watcher), a broken snippet is reported
  and the rest still work.
- **Key bindings** (Settings › Key Bindings): every menu command with its
  shortcut; click one and press the new keys (Backspace: none, Esc: keep),
  Reset, clashes marked. Kept as `keyBindings` in settings.json; Rust
  applies them to the menu at startup and on every change (checked with the
  menu's own accelerator parser), so the native menu, the drawn Windows
  menu and the command palette follow. Editor-only keys (CodeMirror's)
  aren't in it yet.

## Issues in the navigator ✅
- Each .frc file with problems gets a count badge (red: errors, yellow:
  warnings only; its name turns red with errors); folders and the project
  show totals. Hover for "2 errors, 1 warning".
- Open files use their live checks; the project's other .frc files are
  checked in the background (up to 300; one at a time; only when their text
  changed; again when files change on disk). Off when checking is off;
  without a compiler, syntax errors are counted.
- Issue navigator (⌘5, the ⚠ tab with the project's error count): every
  error and warning in the project, grouped by file — closed files too —
  with Errors / Warnings filters; click one to open the file there.
- The toolbar's issue count covers the whole project when a folder is open
  (the current file otherwise); clicking it shows the Issue navigator.
- **Error codes:** the compiler gives every error and warning a code
  (`E0010`, `W0001`; `Error[E0010]:` in text, `"code"` in JSON). An issue's
  tooltip shows it after the stage (`Fractal analyzer · E0010`) with an
  Explain E0010 button, and the Issue navigator shows it beside the message;
  both open a sheet with `Fractal explain <code> --json`'s title and
  explanation (an older compiler: a sheet saying it explains no codes).

## Fractal projects, classes and objects ✅
Follows the compiler's multi-file projects, classes, methods and object
literals (December 2026).
- **Project checks:** a file of a project (a folder with build_config.json)
  is checked with the whole project: its sources are copied to a temp folder
  with every open file's unsaved text and built there (`Fractal build --json
  --check` when the compiler has `--check`: nothing assembled or linked). One
  check updates every open file, the navigator and the Issue navigator; a
  note in another file links there; problems outside the sources (no main
  file…) show on build_config.json. Files outside a project are still
  checked on their own (also with `--check`).
- **Compiler Explorer in a project:** compiles the whole project, keeps only
  the line markers for the current file (`; line N <file>`), finds methods
  (`Class.method`) and the file's top-level code (`main`, or the function
  named after the file); an error in another file is named in the note.
- **Grammar:** `<external> … <!external>`, `expects(…): T;`, members
  without `let` / `fn` (`public x: i32 = 0;`, `public f(): T { … }`) and
  object literals (`Vec { x: 1 }`); highlighting, folding and indentation.
- **Navigation from the syntax:** the type of an expression (declared types,
  object literals, calls' return types, `this`, `@p`, `a[i]`, fields) picks
  the class for `a.b` / `p->b` and object literal fields; bare member names
  in methods; `expects` parameters. Completion after `.` / `->` lists that
  class's members (private ones only inside it).
- **Across files:** a project's other files' definitions (and each non-main
  file's code as a function) are known to Jump to Definition (opens the
  file), Quick Help (with the file) and completion.
- **Class layouts** in Quick Help: size, alignment and each field's offset,
  by the compiler's rules (64-bit scalars and pointers 8 bytes, other
  scalars 4).
- **Navigator:** the main file is marked MAIN; a new .frc file in a project
  starts with an `expects` line. New Project writes the current style (top-
  level code, `<external>`).
- **Symbols from the compiler** (`--symbols`, when the compiler has it):
  each check also brings every definition, reference and name type. They're
  kept per buffer (following edits; an edited name drops out until the next
  check). Quick Help shows the compiler's description and types (and its
  class layouts); Jump to Definition uses what the name resolves to, in this
  file or another; Find References and Rename cover every file of the
  project (closed files are opened with the change, unsaved). Renaming a
  file's code (`square()`, the top-level code of square.frc) renames the file
  first — refused if the name is taken — then its calls; the main file is
  named after the project, so it says so instead; member completion uses the
  compiler's type of the name before `.` / `->`. Without it, the syntax-based
  navigation above.
  Class names in type annotations (`let p: (Vec)`, parameter, field and
  return types) are references too, so Rename and Find References include
  them.
- **Edit All in Scope across files** (⌃⌘E): with the compiler's symbols, the
  name's uses in this file are selected as before, and every other file's
  uses are linked (outlined) and follow as you type; files that aren't open
  are opened behind the current one, unsaved. It ends on moving off the
  name, Escape (after any completion list), or when the names stop matching;
  a name that isn't valid yet (e.g. mid-typing `x)`) isn't copied. Without
  compiler symbols, or for a name used in one file, it's this file only.
- **Inlay hints** (language/fractal/inlay.ts; a Text Editing setting, on by
  default): the compiler's type after a `let` / `const` written without one
  (`let total: i64 = …`) and parameter names before call arguments
  (`add(a: 1, b: 2)`, methods too). Left out where the code already says
  it: `Point { … }`, an argument that is a variable or field of that name,
  a lone argument the function's name ends with (`printValue(m)`), `_`
  parameters. Only the visible lines; an edited name loses its hint until
  the next check.
- **Call Hierarchy** (⌃⇧⌘H, Windows/Linux Shift+Alt+H; language/fractal/calls.ts,
  ui/call-hierarchy.ts): in the Find navigator, the callers of the function
  at the cursor (or the one it's in): functions, methods (`Counter.bump`),
  tests and a file's own code, each with its calls; Callees turns it
  around. Rows expand to the next level (recursion is marked, not
  expanded); clicking one shows the call. The compiler says what a name
  refers to, the syntax says which uses are calls (`f(…)`, `x.f(…)`,
  `f::<T>(…)`) and which function they're in. Every file of the last check
  is read once (open ones as edited), so expanding is immediate.
- **Refactor** (Editor › Refactor; Refactor… ⌃⇧R pops up what applies at the
  cursor; language/fractal/refactor.ts). Each explains why when it can't run.
  - Extract to Variable: the selected expression becomes `let name = …;`
    just before its statement. Not where it would run at another time
    (right of and/or, a while condition, a branch without { }), nor an
    assigned-to place, an address taken, or a called function's name.
  - Extract to Function: whole statements become `fn name(…)` after the
    function they're in (a file's code: into its last <define> block, or a
    new one). Variables from before become parameters, with the compiler's
    types; one variable used after it is returned (`let t = name(x, y);`).
    Not if it returns, breaks out of an outer loop, changes or takes the
    address of an outer variable, uses `this` or a type parameter.
  - Inline Variable: every use gets the value (parenthesized where needed)
    and the declaration goes. Not if the variable is changed, its value
    calls a function and is used more than once, or an input changes first.
  - Add Type Annotation: `let x = …` → `let x: T = …` from the check.
  - Tested against the real compiler: each refactored program builds and
    returns the same result.
- Next: rename a file function with its file.

## Enums, match, casts and the new operators ✅
Follows the compiler's booleans / operators, enums, casts / match and
value-carrying variants (December 2026).
- **Grammar:** `enum` (values, `= n`, variants carrying a type, trailing
  comma), `match` (arms of constants or bare variant names, `else`), casts
  `i32(x)`, `% | << >>` and every compound assignment, with the compiler's
  precedence (bitwise above comparisons). `match x {` is read as a match,
  not an object literal, like the compiler.
- **Navigation:** enums and their variants in the outline; `Color.Red`, a
  bare `Red` in a match arm and `Red` in `x.extract(Red)` resolve to the
  variant (jump, Quick Help, references); types of enum values, `extract`
  and casts; enum layouts (a tag and room for the largest value) in Quick
  Help — from the compiler's symbols when it has them.
- **Completion:** variants after `Color.`, the unhandled variants first at
  the start of a match arm, the value-carrying variants in `x.extract(`,
  `extract` after a value of such an enum; `match` and `enum` snippets.
- **Fixes:** "Add Missing Arms" on the compiler's "This match doesn't handle
  …" warning (before `else`, or inline for a one-line match); the issue
  banner shows the compiler's fixes next to Fix with Claude. A hint on
  `x.extract(V)` outside an arm for `V` of a match on `x` (exit code 102 if
  it's another variant).

## Standard library ✅
Follows the compiler's `std/` (`--std`, `"Std": true`, `...` for C).
- **Grammar:** `...` as the last parameter of a C declaration; `std/c.frc`
  and `std/std.frc` parse cleanly.
- **Project checks** keep the whole build_config.json (Std included) in
  their copy, so library names aren't "undefined".
- **Single files** check, run and explore with `--std` (Settings › Fractal ›
  Standard library, on by default; the compiler's default for `-f` is off).
- **Navigation:** the compiler's symbols for library definitions get their
  place in std/ (read from disk), so Jump to Definition opens std/std.frc
  and Quick Help shows its signature; library functions, classes and enums
  are offered in completion.
- **New Project** writes `"Std": true` and a `println` hello world, like
  `Fractal create`.
- **The library everywhere** (December 2026): the editor reads the
  compiler's library (`Fractal --std-files`, or the `std/` folder next to an
  older compiler) and parses it like the project's files (`std-library.ts`).
  - Completion offers its functions, classes and enums with their doc
    comments and file; `x.` on a `List<i64>` lists List's public members with
    `T` filled in (`push(value: i64)`). The project's own definitions win over
    the library's of the same name.
  - Quick Help shows a library definition's doc comment and file.
  - Where the library is off (a project without `"Std": true`, or single
    files with the setting off), its names are still offered, marked
    "· standard library". Choosing one, or a check reporting
    `Undefined name 'println'` / `Unknown type 'List'` for a library name,
    shows a bar above the editor: Add to Project (writes `"Std": true`,
    keeping the other settings) / Not Now (this session) / Don't Ask Again
    (this project). Product › Standard Library… adds or removes it any time.
  - Fix: long files' definitions past the first parsed part were missing
    from the project's symbols (the state kept its first, partial tree).
- Next: open library files read-only.

## Bytes, floats, generics, constructors ✅
Follows the compiler's language-types branch (merged into
compiler-hardening) and `init()` / `destroy()`.
- **Grammar:** generic definitions (`class Box<T>`, `enum Option<T>`,
  `fn largest<T>`), generic types (`Box<i64>`, nested `Box<Box<i32>>` with
  `>>`), `Name::<T>` in expressions and object literals; floats and `'c'`
  already parsed.
- **Navigation:** `T` jumps to (and renames with) its type parameter;
  members of `Box<i64>` come from the template `Box`; `largest::<i64>(…)`
  and `Option::<str>.None` resolve like their plain forms.
- **Sizes:** class layouts and the debugger use the compiler's real sizes
  (i8/u8 1, i16/u16 2, f32/bool 4, f64 8); the debugger shows floats, and a
  u8 as its character too.
- **Constructors and destructors:** `init` / `destroy` snippets; `P(args)`
  resolves to the class (compiler symbols too).

## Debugger ✅
- **Compiler (`-g`):** NASM `%line` directives after each line marker (so
  `nasm -g -F dwarf` writes a DWARF line table), no register allocation and
  every parameter stored, and `<name>.debug.json`: each function's variables
  (type, declaration line, `[rbp + offset]`, size, whether the slot holds
  the value's address) and the globals.
- **Editor:** Product › Debug (⌥⌘R) builds with `-g` and runs the program
  under LLDB's debug adapter (`lldb-dap`, Debug Adapter Protocol; Rust only
  frames messages). Breakpoints in a gutter (click, ⌘\; kept per file,
  follow edits; shown faded where LLDB couldn't place them); the line
  stopped on in green; the Debug tab with Continue / Pause (⌃⌘Y), Step
  Over / Into / Out (F6 / F7 / F8), Stop (⌘.), the call stack (click a frame)
  and the frame's variables, decoded from memory with the debug map and the
  compiler's class / enum layouts (objects, arrays, array parameters,
  strings, enums, value-carrying variants, pointers expand). Program output
  goes to Output.
- **Tested against the real adapter** (with FRACTAL_COMPILER set; on macOS, Developer
  Tools access on): a Rust test drives the adapter through a session (breakpoint
  by line, stack, rbp, memory, step, exit code), and a vitest runs the
  editor's own DebugSession and value decoding on a real program (objects,
  floats, characters, enums with values, strings, arrays, stepping into a
  function and its pointer parameter, the caller's frame).
- **Line tables come from the compiler**, not NASM: NASM's Mach-O DWARF
  records every file in the .asm's folder and, past a few hundred lines,
  leaves the table unterminated (LLDB then places no breakpoint at all). With
  `-g` on macOS the compiler writes `__debug_line` / `__debug_info` /
  `__debug_abbrev` itself, so breakpoints use the real source paths.
- Frames named after a loop's label (`main.While1`) are shown as their
  function; variables declared on the line being stopped at are hidden
  (not set yet).
- **Windows: gdb** (MinGW-w64's, which comes with the gcc that links
  programs; gdb 14+ for `gdb -i=dap`), started without a console like every
  tool the editor runs (`env::command`, `CREATE_NO_WINDOW`), with thread
  messages off. NASM's win64 output only has CodeView and no `secrel`
  relocations, so with `-g` the compiler writes the DWARF as GNU assembler
  (`<stem>.debug.s`, `.secrel32` against exported `..@fractal_line_N`
  labels) and gcc links it in; plus `.pdata` / `.xdata` unwind info, without
  which gdb can't walk the stack. The unit says C (gdb skips no prologue in
  assembly) and marks `prologue_end`, so stepping into a function stops
  after its parameters are stored. The session takes gdb's ways: events
  before `launch` (`initialized` comes early), breakpoints `pending` until
  the program loads then resolved by `breakpoint` events (still pending
  then: shown faded), `C:/` paths, and its own messages kept out of Output.
  The same Rust test and vitest pass against gdb 18 on Windows.
- **Watches, globals, conditions, logpoints:** the Variables view has a
  Globals group (addresses from `&symbol`, cached per session) and a Watch
  section (Debug › Add Watch…, or the box at the end; kept between runs).
  Expressions (debug/expressions.ts) are read by the editor, not the
  debugger: names, `.f` `->f` `[i]` `@p`, literals, arithmetic, comparisons,
  `and` / `or` / `not`. Right-click a breakpoint for a condition (stops only
  when true; an invalid one stops and says why) or a log message
  (`{expr}` filled in, written to Output, never stops). Kept with the
  breakpoints.
- A stop (or picking a frame) reads the frame's variables, globals and
  watches before showing any of it, so the view never shows one frame with
  the previous one's values.
- **Setting values:** double-click a number, bool or plain enum in the
  Variables view (watches too: `p->x`), type the new value (`-3`, `0xff`,
  `'A'` for a u8, `1.5`, `true`, `Red` / `Color.Red`), Enter. It's
  checked against the type (a value that doesn't fit says its range),
  written with DAP `writeMemory` (gdb and recent lldb-dap; others say they
  can't), and the frame is read again. The view doesn't redraw while a
  value is being edited.
- **Hit counts:** each breakpoint counts its hits in the session (only
  those where its condition holds); a stop says "breakpoint, hit 3 times".
  Right-click › Ignore Before Stopping… goes on the first N hits (as
  Xcode's "Ignore N times"); kept with the breakpoint and in its tooltip.
- Verified against gdb on Windows (real-debugger test: ignored hits, then
  `i` and a global set and used by the program).

## Windows: title bar and menus ✅
The window has no frame on Windows (`tauri.windows.conf.json`:
`decorations: false`, with the system shadow), so the page draws it
(`src/ui/titlebar.ts`):
- **Title bar** (32px): the app icon, a menu bar, the window's title, and
  minimize / maximize-restore / close (close goes through close requested,
  so unsaved changes are asked about). Double-clicking empty space
  maximizes; it's a drag region.
- **Menus** are the native menu's, drawn by the page: Rust builds the same
  menu but doesn't attach it (`DetachedMenu`), and `menu_tree` describes
  it. Submenus (Open Recent), disabled items, shortcuts written the Windows
  way (Ctrl+Shift+F); ↑ ↓ → ← Enter Escape, Alt+letter and F10 / Alt alone.
- **Shortcuts** are bound by the page (no native menu): by key position, so
  Ctrl+Shift+] works on any layout. Cut / Copy / Paste / Select All stay
  the browser's (and the terminal's).
- **Context menus** (the navigator's) use the same dropdowns.
- Segoe UI Variable / Cascadia Mono, thin scrollbars.
- **Checked on a real Windows 11 machine** (1440p at 100%): the frame stays
  off (the window-state plugin no longer restores it), menus and window
  buttons work.
- **Window background** (Settings › General, `windowBackdrop`): Mica (the
  default: tinted by the wallpaper, sampled once, nearly free), Acrylic (the
  windows behind blurred live, with a darkening tint; it keeps the GPU busy,
  games notice) or None. Applied by `backdrop.rs` through DWM, at startup
  and on change; the page goes transparent only if Windows accepted it
  (before 11 22H2 it stays solid). The navigator, agent panel and title bar
  show it, as vibrancy does on macOS.
- **Sharp at 100% scaling:** WebView2 draws text over a transparent page
  without ClearType, so the editor column is its own opaque layer (its
  divider a solid border inside it, not a shadow outside); the navigator's
  text stays greyscale. On 1x displays (`html.lowdpi`) icons are drawn at
  16px with 1px strokes, on whole pixels. Separators are fainter on Windows.
- **Building:** the compiler runs `nasm -f win64` then `gcc` (MinGW-w64,
  e.g. WinLibs) to link. Before building, the editor checks both are on
  PATH and says how to install what's missing (also in Settings › Fractal).
  PATH comes from the registry each time, so tools installed while the app
  runs are found without restarting it.
- **Build and run verified** on Windows: a project, a single file with
  `--std`, a CRLF source, `-g`, paths with spaces; the compiler's own suite
  (411 tests, e2e programs included) passes. Fixed on the way, in the
  compiler: CRLF sources failed to lex; `-g` with the standard library
  failed in `nasm -F cv8` (library files were named as if beside the
  program).
- Git: paths from `git status` / commit lists use `\` on Windows (files in
  subfolders had no status in the tree); the Rust tests pass on Windows.

## Next (beyond Git)
- ✅ **Auto-save** (src/autosave.ts; Settings › Files, off by default): a second
  after typing stops, or when the focus leaves. As typed: no formatting or
  trimming. Not untitled files, ones deleted on disk, settings.json or
  snippets.json. A failed save isn't retried until the text changes.
- ✅ **Local history** (src-tauri/src/history.rs, on by default): each save, and
  what a save, Replace All or another program replaced, under
  `<app data>/history`. 50 versions a file, 30 days, 200 MB in all; auto-saves
  within a minute are one version. Follows renames. File › Local History…
  compares a version with the text now and restores it (as an edit).
- ✅ **Image tabs** (src/ui/image-view.ts): fit, zoom, actual size; reloads when
  the file changes. Never edited or saved.
- ✅ **Preview** (View › Preview, ⇧⌘V; src/ui/preview.ts): Markdown and SVG beside
  the editor, following text and scrolling. Web images show as links (nothing
  is fetched by itself); HTML in Markdown shows as text.
- ✅ **Find in Workspace**: files to include / exclude (.gitignore patterns), and
  the arrow keys, ← → and ⏎ in the results.
- ✅ **Tests** (Product › Test, ⌘U; src/language/fractal/tests.ts): the
  compiler's `test "name" { ... }` (in `<define>`; `test` is a keyword
  only before a string, an `@extend` in the grammar) and `Fractal test`,
  which runs each test in its own process. The run is shown in the Output
  tab like a build, with `--report <file>` writing the JSON results beside
  it (`<build dir>/test-report.json`). A diamond in the gutter next to each
  `test "name"` runs that test alone (`--filter name --exact`), then turns
  green or red; hover a red one for what it printed. Results are kept per
  file and come back when the file is reopened. Needs a compiler with
  `Fractal test` and `--report` (`CompilerInfo.tests`).
- ✅ **The language additions of December 2026**: `for`, ranges, `defer`,
  `$"…{x:.2}"`, function values and types, slices, `?`, `operator` methods,
  methods with type parameters, named and default arguments, `where`, units,
  arms that name a value (`Num(v) =>`), `example`.
  - Grammar: the new words are keywords only where the compiler reads them as
    such, so `in`, `where`, `defer`, `operator` and `example` stay usable as
    names. The tests parse the compiler's `Tests/programs` and `Tests/features`.
  - Loop variables, arm bindings, function values' parameters and named
    arguments work with jump, references, rename, completion and Quick Help.
    Types follow loops, slices, `$"…"`, function values and operator methods.
  - Completion: a call's parameters by name (arguments.ts), formats after
    `{x:`, snippets for the new statements. Hints stop at a named argument.
  - Refactoring refuses what would change the meaning: moving `?` or `defer` to
    another function, or a value out of a `defer`, a function value or `where`.
  - **Examples** have diamonds in the gutter too: a click checks one, and a
    failed one says "Got 4, expected 5".
  - **Product › Run with Arguments…**: values for a program's command line. A
    file with `expects` is run with `Fractal run <file> …`; Run asks for them.
  - **Performance notes** (Product, or Settings › Fractal; off at first): what
    the compiler couldn't move out of a loop, and why (`--performance-notes`),
    as quiet blue notes that don't count as problems.
  - Compiler Explorer: Optimize and Contracts switches. With Optimize on, a
    small function is part of its callers and has no code of its own.
  - Keyword explanations are the same text as the compiler's
    `Lsp/Keywords.cpp`: change both together.
- ✅ Fixed on the way: the gutter's test diamonds had no width in WebKit, so they
  couldn't be seen; recent LLDBs refuse expressions in code marked as
  assembly, so the debugger showed no globals (session.ts sets the language).
- Files: preview tabs; the history of deleted files; highlighted code in the
  preview.
- App: multiple windows, themes, LSP for other languages, extensions.

## Step 9 — Ship 🚧
- ✅ App icon: the Fractal project's logo (an ice-blue Koch snowflake on a
  dark tile), rebuilt from geometry by `scripts/make-logo.py` so all six
  arms are identical and mirror-symmetric, plus a bold snowflake glyph for
  16–48 px where the outline's teeth would blur. `scripts/make-icons.mjs`
  renders every PNG, icon.icns and icon.ico from the two SVGs. The welcome
  screen uses the same SVG; `.frc` files get a small snowflake badge.
- ✅ Bundle metadata (developer-tools category, descriptions, copyright,
  homepage, macOS 11+) and a `.frc` file association: Finder / Explorer
  "Open With" lists Fractal Editor, double-clicked files open in it.
- ✅ Windows / Linux: a second launch (e.g. opening a file) hands its paths
  to the running app (tauri-plugin-single-instance); macOS does this itself.
- ✅ GitHub Actions: CI on main, native-shell and pull requests (types, unit tests, build, rustfmt, clippy, Rust
  tests on macOS + Linux + Windows, e2e on macOS + Windows: the e2e press
  ControlOrMeta for the platform's shortcuts; E2E_ONLY=<text> runs matching
  checks only) and a release workflow that builds
  macOS (Apple Silicon + Intel), Windows and Linux installers for `v*` tags
  into a draft release.
- ✅ `tauri dev` on macOS runs from a generated "Fractal Editor.app" wrapper
  (scripts/dev-runner.sh + a re-exec in main.rs), so the Dock shows the right
  name and icon during development too; icon changes trigger a rebuild.
- ✅ Verified locally: `pnpm tauri build --bundles app` → a 6.9 MB app with
  the icon and the `.frc` document type in Info.plist.
- Waiting on accounts / keys: macOS signing + notarization (Apple Developer
  ID), auto-update (`tauri-plugin-updater` needs a signing key pair and an
  update URL), Windows code signing.
- ✅ Windows: custom title bar and Mica / acrylic, tuned on a real machine
  (see "Windows"). Linux uses the native title bar.
- Not tried yet: installing a Windows release build (`pnpm tauri build`):
  the `.frc` association, a second launch handing over its file.
