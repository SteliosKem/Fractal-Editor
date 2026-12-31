import {
  indentLess,
  indentMore,
  moveLineDown,
  moveLineUp,
  redo,
  selectAll,
  toggleComment,
  undo,
} from "@codemirror/commands";
import { foldAll, foldCode, syntaxTree, unfoldAll, unfoldCode } from "@codemirror/language";
import { forEachDiagnostic, nextDiagnostic, previousDiagnostic } from "@codemirror/lint";
import { FractalChecker, inProject, isFractalFile, setExplainCode, setOpenLocation, type ProjectInfo } from "./checker";
import { showExplanation } from "./ui/explain";
import { ARCHITECTURES, buildSettings } from "./ui/build-settings";
import { BottomPanel } from "./ui/panel";
import { DevConsole, collectIssues, type ConsoleStatus } from "./ui/console";
import { OutputView, TerminalView } from "./ui/terminal";
import { Runner, splitArguments, type BuildTarget, type ReportedTest, type TestChoice } from "./runner";
import { onRunTest, setTestResultsEffect, testKey, testResultsField, testsIn, type TestState } from "./language/fractal/tests";
import { EditorView } from "@codemirror/view";
import { EditorSelection, type Text } from "@codemirror/state";
import { linkedNames, setLinkedNames } from "./editor/linked-names";
import {
  breakpointAt,
  breakpointLines,
  breakpointsOf,
  onBreakpointMenu,
  onBreakpointsChanged,
  setBreakpointOptionsEffect,
  toggleBreakpointEffect,
  type BreakpointLine,
  type BreakpointOptions,
  setBreakpointsEffect,
  setExecutionLine,
  setUnverifiedEffect,
  toggleBreakpoint,
} from "./debug/breakpoints";
import { DebugSession, type DebugEvent } from "./debug/session";
import { checkExpression } from "./debug/expressions";
import type { DebugMap, Layout, TypeSource } from "./debug/values";
import { DebugPanel } from "./ui/debug-panel";
import { indentSelection } from "@codemirror/commands";
import { formatChange } from "./editor/format";
import { SplitPane } from "./editor/split";
import { ProjectIssues } from "./project-issues";
import { IssueNavigator } from "./ui/issues";
import { baseExtensions, configExtensions } from "./editor/setup";
import { parseSnippets, setUserSnippets } from "./editor/user-snippets";
import { languageFor } from "./language";
import type { Command } from "@codemirror/view";
import {
  compilerNameAt,
  compilerReferencesIn,
  sameName,
  compilerRun,
  editAllInScope,
  jumpToDefinition,
  setOpenDefinition,
  setProjectSymbols,
  type CompilerDefinition,
} from "./language/fractal";
import { KEYWORDS, outline, outlinePath, references, renameProblem, renameReferences, symbolAt, type OutlineItem } from "./language/fractal/symbols";
import { WorkspaceSymbols } from "./language/fractal/workspace-symbols";
import { definitionAround, incomingCalls, labelOf, outgoingCalls, type CallFile } from "./language/fractal/calls";
import { compilerNamesIn } from "./language/fractal/compiler-symbols";
import { CallHierarchyView } from "./ui/call-hierarchy";
import {
  addTypeAnnotation,
  extractFunction,
  extractFunctionTarget,
  extractVariable,
  extractVariableTarget,
  inlineVariable,
  refactoringsAt,
  type Outcome,
} from "./language/fractal/refactor";
import { DocumentItems } from "./ui/docitems";
import { fuzzyScore } from "./ui/palette";
import { findNext, findPrevious, gotoLine, openSearchPanel } from "@codemirror/search";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { message } from "@tauri-apps/plugin-dialog";
import { baseName, type Buffer } from "./editor/buffer";
import { TabbedEditor } from "./editor/tabbed";
import {
  encodingLabel,
  fileSize,
  pickFileToOpen,
  pickFolder,
  createFile,
  writeFile,
  createFolder,
  readFile,
  movePath,
  renamePath,
  revealPath,
  trashPath,
  setWorkspace,
  takePendingOpens,
  listDir,
  type DirEntry,
  type DiskChange,
  type WorkspaceChange,
} from "./fs";
import { Menu } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { TitleBar, showMenu, type MenuEntry } from "./ui/titlebar";
import { AutoSaver } from "./autosave";
import { ImageView, isImageFile } from "./ui/image-view";
import { isPreviewable, PreviewPane } from "./ui/preview";
import { showLocalHistory } from "./ui/local-history";
import { discardRecovered, listRecovered, startSnapshots } from "./recovery";
import {
  addRecent,
  addRecentFolder,
  clearRecent,
  forgetRecent,
  loadSession,
  moveRecent,
  recentFiles,
  removeRecent,
  saveSession,
  syncRecentMenu,
} from "./session";
import { defaultSettings, updateSettings, watchSettings, type Settings } from "./settings";
import { applyAppearance } from "./theme";
import { FileTree } from "./ui/tree";
import { isWithin, relativeTo } from "./paths";
import { FindNavigator, type MatchLocation, type ReplaceRequest, type ReplaceTarget } from "./ui/find";
import { QuickOpen, kindBadge, type QuickOpenItem } from "./ui/quickopen";
import { TabBar } from "./ui/tabs";
import { icon, icons } from "./ui/icons";
import { fileIcon } from "./ui/fileicons";
import { AgentPanel, type EditorContext } from "./ui/agent-panel";
import { CompilerExplorer, type ExploreResult } from "./ui/explorer";
import { fixPrompt, setFixHandler, type FixIssue } from "./agent/fix";
import { NewProjectSheet, WelcomeScreen } from "./ui/welcome";
import { openFindReplace } from "./editor/findbar";
import { GitState } from "./git";
import { SourceControlView } from "./ui/scm";
import { setGitBase } from "./editor/gitgutter";
import { CompareView } from "./editor/compare";
import { BranchPicker, branchNameFrom, type PickerMode } from "./ui/branches";
import { prompt } from "./ui/prompt";
import { CommandPalette } from "./ui/palette";
import { ProjectPackages, type Package } from "./language/fractal/packages";
import { packagesSheet } from "./ui/packages";
import { StdLibrary, missingLibraryNames, setLibraryHooks } from "./language/fractal/std-library";
import type { Commit, CommitFile } from "./ui/history";
import { isBlameShown, setBlame, type BlameLine } from "./editor/blame";
import {
  acceptAll,
  endReview,
  isReviewing,
  nextChange,
  pendingChanges,
  previousChange,
  rejectAll,
  startReview,
} from "./editor/review";

const isMac = navigator.userAgent.includes("Mac");
document.documentElement.classList.toggle("mac", isMac);
/** Windows: no window frame or native menu; the page draws the title bar and menus. */
const isWindows = navigator.userAgent.includes("Windows");
document.documentElement.classList.toggle("windows", isWindows);
// A 1x display (most Windows monitors at 100%): icons drawn for Retina blur
// there unless they sit on whole pixels (see html.lowdpi in styles.css).
const lowDpi = matchMedia("(resolution < 1.5dppx)");
const syncDpi = () => document.documentElement.classList.toggle("lowdpi", lowDpi.matches);
syncDpi();
lowDpi.addEventListener("change", syncDpi);
/**
 * Windows 11: put the chosen backdrop (Mica / acrylic / none) behind the window
 * (src-tauri/src/backdrop.rs) and let it show through as macOS's vibrancy
 * does; acrylic also gets a darkening tint. Stays solid where it can't be applied.
 */
let appliedBackdrop: Settings["windowBackdrop"] | null = null;
function applyBackdrop(kind: Settings["windowBackdrop"]) {
  if (!isWindows || kind === appliedBackdrop) return;
  appliedBackdrop = kind;
  void invoke<boolean>("set_window_backdrop", { kind })
    .then((on) => {
      if (appliedBackdrop !== kind) return; // changed again meanwhile
      const root = document.documentElement.classList;
      root.toggle("backdrop", on);
      root.toggle("acrylic", on && kind === "acrylic");
    })
    .catch(() => {});
}
/** Windows' title bar: the menu bar and window buttons (null elsewhere: the native ones are used). */
let titleBar: TitleBar | null = null;

const $ = (id: string) => document.getElementById(id)!;
const appWindow = getCurrentWindow();

/** Full screen hides the traffic lights; the title-row buttons move left (CSS). */
async function syncFullscreen() {
  const full = await appWindow.isFullscreen().catch(() => false);
  document.documentElement.classList.toggle("fullscreen", full);
}
void syncFullscreen();
void appWindow.onResized(() => void syncFullscreen());
const ui = {
  app: $("app"),
  main: $("main"),
  projectName: $("project-name"),
  projectSubtitle: $("project-subtitle"),
  activityName: $("activity-name"),
  activityStatus: $("activity-status"),
  jumpbar: $("jumpbar"),
  statusPos: $("status-pos"),
  statusLarge: $("status-large"),
  statusChecker: $("status-checker"),
  activityIssues: $("activity-issues"),
  runButton: $("run-button") as HTMLButtonElement,
  debugButton: $("debug-button") as HTMLButtonElement,
  stopButton: $("stop-button") as HTMLButtonElement,
  statusEncoding: $("status-encoding"),
  statusLineEnding: $("status-line-ending"),
  toggleSidebar: $("toggle-sidebar"),
  resizer: $("sidebar-resizer"),
  newFile: $("new-file") as HTMLButtonElement,
  newFolder: $("new-folder") as HTMLButtonElement,
};

/** Show errors from any async action in a native dialog instead of losing them. */
async function guard(action: () => unknown) {
  try {
    await action();
  } catch (err) {
    await message(String(err), { title: "Fractal Editor", kind: "error" });
  }
}

// ---------- Editor, tabs, navigator ----------

/** Set once the Git section below has run (refresh runs before that). */
let gitReady = false;
/** Set once the agent panel exists (refresh runs before that). */
let agentContextChanged = () => {};
/** Set once the Compiler Explorer exists (refresh can run before that). */
let explorerSync = () => {};
/** Set once the preview pane exists (likewise). */
let previewSync = () => {};
const imageView = new ImageView($("image-view"));
/** Edit All in Scope across files: follow edits in the buffer being typed in, and notice when it ends. */
let linkedEdited: (buffer: Buffer) => void = () => {};
/** Set once the debugger exists: a reopened file gets its breakpoints back. */
let restoreBreakpoints: (buffer: Buffer) => void = () => {};
/** Set once the debugger exists (refresh runs before that). */
let isDebugging = () => false;
let linkedCheck = () => {};
const editor = new TabbedEditor($("editor"), {
  changed: refresh,
  pathChanged: (buffer) => buffer.path && addRecent(buffer.path),
  bufferEvent: (buffer, event) => {
    checker.handle(buffer, event);
    if (event === "edited") {
      linkedEdited(buffer);
      autoSaver.edited();
    }
    if (event === "opened") {
      restoreBreakpoints(buffer);
      restoreTestResults(buffer);
    }
  },
});
/** settings.json and snippets.json: applied as soon as they're saved. */
const configFiles = new Set<string>();
const autoSaver: AutoSaver = new AutoSaver(editor, {
  settings: () => settings,
  excluded: (path) => configFiles.has(path),
  paused: () => resolvingConflict,
});
$("editors").addEventListener("focusout", (e) => {
  // Not when moving inside a pane (its find bar), nor to the completion list.
  if (!$("editors").contains(e.relatedTarget as Node | null)) autoSaver.focusLeft();
});
/** The compiler's std/: completion, Quick Help and member lists for its definitions. */
const stdLibrary = new StdLibrary();
/** The open project's packages: the same for theirs. */
const projectPackages = new ProjectPackages();
/** Projects of files outside the open folder, as far as looked up. */
const knownProjects = new Map<string, ProjectInfo | null>();
const checker = new FractalChecker(
  editor,
  () => settings,
  refresh,
  (project, result) => {
    projectIssues.projectChecked(project, result);
    refreshProjectSymbols();
  },
  (messages, project) => {
    const names = missingLibraryNames(messages, stdLibrary);
    if (names.length && !(project ? project.std : settings.fractalStdForFiles)) offerLibrary(names, project);
  },
);
/** The Fractal project the open folder is (build_config.json), if it is one. */
let workspaceProject: ProjectInfo | null = null;
async function lookUpWorkspaceProject() {
  checker.forgetProjects();
  knownProjects.clear();
  const root = tree.rootPath;
  const found = root ? await checker.projectOf(root) : null;
  if (root === tree.rootPath) workspaceProject = found;
  void projectPackages.load(workspaceProject, settings.fractalCompiler);
}
const panel = new BottomPanel($("bottom-panel"));
const terminal = new TerminalView($("terminal"), () => tree.rootPath);
const output = new OutputView($("output"));
panel.onChange((tab, visible) => {
  if (visible && tab === "terminal") terminal.show();
  if (visible && tab === "output") output.show();
});
$("output-clear").addEventListener("click", () => output.clear());

const runner = new Runner({
  editor,
  output,
  workspace: () => tree.rootPath,
  settings: () => settings,
  reveal: async (path, line, col) => {
    await openPath(path);
    const buffer = editor.find(path);
    if (!buffer || editor.active !== buffer) return;
    const l = buffer.state.doc.line(Math.min(Math.max(line, 1), buffer.state.doc.lines));
    const at = Math.min(l.from + col, l.to);
    editor.select(at, at);
  },
  showOutput: () => panel.show("output"),
  debug: (target, map) => debugProgram(target.executable, target.cwd, map as DebugMap | null),
  changed: () => refresh(),
  testsRunning: (target, only) => showTestsRunning(target, only),
  testsFinished: (target, only, tests) => showTestResults(target, only, tests),
});

// ---------- Test results in the gutter (Product › Test) ----------

/** Windows paths: either slash, any case. */
const pathKey = (path: string) => (isWindows ? path.replace(/\//g, "\\").toLowerCase() : path);
/** The last results of each file's tests (by path key), for files opened later. */
const testResults = new Map<string, Map<string, TestState>>();

/** The open Fractal files a test run covers: the project's, or the one file. */
function testBuffers(target: BuildTarget) {
  return editor.buffers.filter(
    (b) =>
      isFractalFile(b.path) &&
      (target.kind === "project" ? isWithin(b.path!, target.cwd) : pathKey(b.path!) === pathKey(target.args[1] ?? "")),
  );
}

function setTestStates(buffer: Buffer, results: Map<string, TestState>) {
  if (!buffer.path) return;
  const finished = new Map([...results].filter(([, s]) => s !== "running"));
  if (finished.size) testResults.set(pathKey(buffer.path), finished);
  else testResults.delete(pathKey(buffer.path));
  buffer.dispatch({ effects: setTestResultsEffect.of({ results, replace: true }) });
}

function showTestsRunning(target: BuildTarget, only: TestChoice | null) {
  for (const buffer of testBuffers(target)) {
    const running = testsIn(buffer.state).filter((t) => only === null || testKey(t) === testKey(only));
    if (!running.length) continue;
    const next = new Map(only === null ? [] : buffer.state.field(testResultsField, false) ?? []);
    for (const t of running) next.set(testKey(t), "running");
    buffer.dispatch({ effects: setTestResultsEffect.of({ results: next, replace: true }) });
  }
}

/** `tests`: the report's list, or null if the run said nothing (stopped, didn't build). */
function showTestResults(target: BuildTarget, only: TestChoice | null, tests: ReportedTest[] | null) {
  for (const buffer of testBuffers(target)) {
    const current = buffer.state.field(testResultsField, false);
    if (!current) continue;
    // Only this run's tests change (a run of every test forgets the old results).
    const next = new Map(tests && only === null ? [] : [...current].filter(([, s]) => s !== "running"));
    for (const t of tests ?? []) {
      if (t.status === "notRun" || !t.file || pathKey(t.file) !== pathKey(buffer.path!)) continue;
      next.set(testKey(t), { status: t.status, exitCode: t.exitCode, milliseconds: t.milliseconds, output: t.output, got: t.got, expected: t.expected });
    }
    setTestStates(buffer, next);
  }
}

function restoreTestResults(buffer: Buffer) {
  const results = buffer.path ? testResults.get(pathKey(buffer.path)) : undefined;
  if (results && buffer.state.field(testResultsField, false)) {
    buffer.dispatch({ effects: setTestResultsEffect.of({ results, replace: true }) });
  }
}

onRunTest((name, example) => void guard(() => runner.test({ name, example })));

// ---------- Running with arguments (Product › Run with Arguments) ----------

/** The last arguments of each program (by file or project), offered again. */
const lastArguments = new Map<string, string>();

/** The `expects` a single file starts with, as written (`(name: str, n: i32 = 2)`); null without one. */
function expectsOf(target: BuildTarget): string | null {
  if (target.kind !== "file") return null;
  const state = editor.active?.state;
  const clause = state && syntaxTree(state).topNode.getChild("ExpectsClause")?.getChild("ParamList");
  return clause ? state.sliceDoc(clause.from, clause.to) : null;
}

/** Product › Run: a file whose `expects` needs values asks for them. */
async function runProgram() {
  const target = await runner.findTarget();
  if (typeof target !== "string" && expectsOf(target) !== null) return runWithArguments();
  return runner.build(true);
}

async function runWithArguments() {
  const target = await runner.findTarget();
  if (typeof target === "string") return runner.build(true); // says what's missing
  const expects = expectsOf(target);
  const key = target.kind === "file" ? target.args[1] : target.cwd;
  let value = "";
  if (expects === null || !/^\(\s*\)$/.test(expects)) {
    const answer = await prompt({
      title: expects ? `Run ${target.name} with ${expects}` : `Run ${target.name} with Arguments`,
      placeholder: expects ? 'Values in order, or --name value; "quotes" keep spaces' : 'Separated by spaces; "quotes" keep them',
      value: lastArguments.get(key) ?? "",
      confirm: "Run",
    });
    if (!answer) return;
    value = answer.value;
    lastArguments.set(key, value);
  }
  return runner.runWith(splitArguments(value), expects !== null);
}

$("terminal-restart").addEventListener("click", () => void terminal.restart().then(() => terminal.focus()));
const devConsole = new DevConsole($("console"), document.querySelectorAll<HTMLButtonElement>(".panel-filter"), (issue) => {
  if (!editor.buffers.includes(issue.buffer)) return;
  editor.activate(issue.buffer);
  editor.select(issue.from, issue.to);
});
const tabBar = new TabBar($("tabbar"), editor, (buffer) => void guard(() => editor.close(buffer)));
const tree: FileTree = new FileTree($("navigator"), {
  openFile: (path) => void guard(() => openPath(path)),
  openFolder: () => void guard(openFolderDialog),
  create: (kind, dir, name) => (kind === "file" ? createProjectFile(dir, name) : createFolder(dir, name)),
  rename: renameEntry,
  move: moveEntry,
  remove: trashEntry,
  contextMenu: (entry) => void guard(() => showTreeMenu(entry)),
  error: (text) => void message(text, { title: "Fractal Editor", kind: "error" }),
  decorate: (path, isDir) => git.decoration(path, isDir),
  issues: (path, isDir) => (gitReady ? projectIssues.count(path, isDir) : null),
  mainFile: (path) => path === workspaceProject?.mainFile,
});
const find = new FindNavigator(
  $("find-navigator"),
  (location) => void guard(() => openMatch(location)),
  (request) => replaceInWorkspace(request),
  () => Object.fromEntries(editor.buffers.filter((b) => b.path && b.hasEdits).map((b) => [b.path!, b.state.doc.toString()])),
);
const quickOpen = new QuickOpen(
  $("quick-open"),
  (path, line, col) =>
    void guard(async () => {
      if (line === undefined) return openPath(path);
      await openMatch({ path, line, col: col ?? 0, colEnd: col ?? 0 });
      editor.view.dispatch({ effects: EditorView.scrollIntoView(editor.view.state.selection.main.head, { y: "center" }) });
    }),
  quickOpenSuggestions,
  (query) => symbolMatches(query),
);

// ---------- Split editor (View › Split Editor, ⌃⌘T) ----------

const split = new SplitPane($("split-body"), {
  extensions: (buffer) => [baseExtensions(), configExtensions(settings, buffer.large), languageFor(buffer.path)],
  changed: () => renderSplitBar(),
});
/** Where editor commands from the menu go: the pane typed in last. */
let lastPane: "main" | "split" = "main";
$("editors").addEventListener("focusin", (e) => {
  lastPane = $("split-pane").contains(e.target as Node) ? "split" : "main";
});

function runEditor(command: Command) {
  if (lastPane === "split" && split.view) {
    split.view.focus();
    command(split.view);
  } else {
    editor.run(command);
  }
}

function toggleSplit() {
  if (split.isOpen) return closeSplit();
  const buffer = editor.active;
  if (!buffer || buffer.image) return;
  explorer.toggle(false);
  preview.toggle(false);
  $("split-pane").hidden = false;
  $("split-resizer").hidden = false;
  split.show(buffer);
  split.view?.focus();
}

function closeSplit() {
  split.close();
  $("split-pane").hidden = true;
  $("split-resizer").hidden = !explorer.isOpen && !preview.isOpen;
  lastPane = "main";
  editor.view.focus();
}

/** The split's file menu (any open tab) and edited dot; closes if its file was closed. */
let splitKey = "";
function renderSplitBar() {
  if (!split.isOpen) return;
  if (split.buffer && !editor.buffers.includes(split.buffer)) {
    if (editor.active && !editor.active.image) split.show(editor.active);
    else return closeSplit();
  }
  const key = editor.buffers.map((b) => `${b.id}:${b.name}`).join("|") + `>${split.buffer?.id}:${split.buffer?.dirty}`;
  if (key === splitKey) return;
  splitKey = key;
  const select = $("split-file") as HTMLSelectElement;
  select.replaceChildren(
    ...editor.buffers.filter((b) => !b.image).map((b) => {
      const o = document.createElement("option");
      o.value = b.id;
      o.textContent = b.name;
      return o;
    }),
  );
  select.value = split.buffer?.id ?? "";
  $("split-dirty").hidden = !split.buffer?.dirty;
}
$("split-file").addEventListener("change", (e) => {
  const buffer = editor.buffers.find((b) => b.id === (e.target as HTMLSelectElement).value);
  if (buffer) {
    split.show(buffer);
    split.view?.focus();
  }
});
$("split-close").innerHTML = icons.close;
$("split-close").addEventListener("click", () => closeSplit());
{
  // Drag the divider; the width is remembered.
  const resizer = $("split-resizer");
  const setWidth = (px: number) => {
    const total = $("editors").getBoundingClientRect().width;
    const width = Math.round(Math.min(Math.max(px, 220), total - 220));
    $("editors").style.setProperty("--split-width", `${width}px`);
    return width;
  };
  const saved = Number(localStorage.getItem("splitWidth"));
  if (saved) $("editors").style.setProperty("--split-width", `${saved}px`);
  resizer.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    const right = $("editors").getBoundingClientRect().right;
    const move = (ev: PointerEvent) => localStorage.setItem("splitWidth", String(setWidth(right - ev.clientX)));
    const up = () => {
      resizer.removeEventListener("pointermove", move);
      resizer.removeEventListener("pointerup", up);
    };
    resizer.addEventListener("pointermove", move);
    resizer.addEventListener("pointerup", up);
  });
}

// ---------- Compiler Explorer (View › Compiler Explorer, ⌥⌘E) ----------

const explorer = new CompilerExplorer({
  active: () => editor.active,
  explore: (text, path, options) =>
    invoke<ExploreResult>("fractal_explore", {
      text,
      path,
      options,
      // A project is compiled whole, with the other open files' unsaved text.
      overlays: editor.buffers
        .filter((b) => b.path && b.path !== path && isFractalFile(b.path))
        .map((b) => ({ path: b.path, text: b.state.doc.toString() })),
    }),
  fileFunction: (path) => {
    const project = workspaceProject;
    if (!path || !project || !inProject(project, path) || path === project.mainFile) return "main";
    return path.slice(path.lastIndexOf("/") + 1).replace(/\.frc$/i, "");
  },
  reveal: (buffer, pos) => {
    if (editor.active !== buffer) return;
    editor.select(pos, pos);
    editor.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    editor.view.focus();
  },
  visibilityChanged: (open) => {
    if (open && split.isOpen) closeSplit();
    if (open) preview.toggle(false);
    $("split-resizer").hidden = !open && !split.isOpen && !preview.isOpen;
    if (!open) editor.view.focus();
  },
});
explorerSync = () => explorer.sync();

// ---------- Preview (View › Preview, ⇧⌘V) ----------

const preview: PreviewPane = new PreviewPane({
  active: () => editor.active,
  isOpen: (buffer) => editor.buffers.includes(buffer),
  openFile: (path) => void guard(() => openPath(path)),
  openUrl: (url) => void guard(() => invoke("open_url", { url })),
  visibilityChanged: (open) => {
    if (open && split.isOpen) closeSplit();
    if (open) explorer.toggle(false);
    $("split-resizer").hidden = !open && !split.isOpen && !explorer.isOpen;
    if (!open) editor.view.focus();
  },
});
previewSync = () => preview.sync();
editor.view.scrollDOM.addEventListener("scroll", () => {
  const { scrollTop, scrollHeight, clientHeight } = editor.view.scrollDOM;
  if (scrollHeight > clientHeight) preview.scrollTo(editor.active, scrollTop / (scrollHeight - clientHeight));
});

async function togglePreview() {
  if (!preview.isOpen && !isPreviewable(editor.active?.path)) {
    await message("Open a Markdown (.md) or SVG file to preview it.", { title: "Preview", kind: "info" });
    return;
  }
  preview.toggle();
}

// ---------- Fractal symbols: workspace index, outline, references, rename ----------

const workspaceSymbols = new WorkspaceSymbols(
  async (path) => (await readFile(path).catch(() => null))?.text ?? null,
  (path) => editor.find(path)?.state.doc.toString() ?? null,
  (path) => path === workspaceProject?.mainFile,
);
// A project's files see each other's definitions (jump, hover, completion),
// and every file sees the standard library's (marked as the library's).
setProjectSymbols(() => {
  const project = workspaceProject;
  const own = project ? workspaceSymbols.snapshot().filter((s) => inProject(project, s.path)) : [];
  return [...own, ...(project ? projectPackages.all() : []), ...stdLibrary.all()];
});
let symbolsTimer: number | undefined;
/** Re-read the project's definitions soon (after checks and changes on disk). */
function refreshProjectSymbols() {
  window.clearTimeout(symbolsTimer);
  symbolsTimer = window.setTimeout(() => void workspaceSymbols.all(), 300);
}
setOpenDefinition((path, line, col) => void guard(() => openMatch({ path, line, col, colEnd: col })));
setOpenLocation((path, line, col) => void guard(() => openMatch({ path, line, col, colEnd: col })));
setExplainCode((code) => void showExplanation(code, settings.fractalCompiler));
/** One read of the workspace per Open Quickly session (not per keystroke). */
let symbolSnapshot: { at: number; symbols: ReturnType<WorkspaceSymbols["all"]> } | null = null;

async function symbolMatches(query: string): Promise<QuickOpenItem[]> {
  if (!symbolSnapshot || Date.now() - symbolSnapshot.at > 3000) symbolSnapshot = { at: Date.now(), symbols: workspaceSymbols.all() };
  const all = await symbolSnapshot.symbols;
  const root = tree.rootPath;
  return all
    .map((s) => ({ s, m: fuzzyScore(query, s.name) }))
    .filter((x): x is { s: (typeof all)[number]; m: { score: number; positions: number[] } } => !!x.m)
    .sort((a, b) => b.m.score - a.m.score || a.s.name.length - b.s.name.length)
    .slice(0, 25)
    .map(({ s, m }) => ({
      path: s.path,
      relative: relativeTo(s.path, root) ?? baseName(s.path),
      indices: m.positions,
      symbol: { name: s.name, kind: s.kind, detail: s.detail, container: s.container, line: s.line, col: s.col },
    }));
}

/** Outlines are cached per document version. */
const outlines = new WeakMap<object, OutlineItem[]>();
function outlineOf(buffer: Buffer): OutlineItem[] {
  if (!buffer.path || !/\.frc$/i.test(buffer.path)) return [];
  const doc = buffer.state.doc;
  let items = outlines.get(doc);
  if (!items) {
    items = outline(buffer.state);
    outlines.set(doc, items);
  }
  return items;
}

const docItems = new DocumentItems(document.body);

/** Show Document Items (⌃6 / clicking the jump bar): the file's symbols to jump to. */
function showDocumentItems() {
  const buffer = editor.active;
  if (!buffer) return;
  const items = outlineOf(buffer);
  const here = outlinePath(items, buffer.state.selection.main.head);
  const box = ui.jumpbar.getBoundingClientRect();
  const el = document.getElementById("doc-items")!;
  el.style.left = `${box.left + 8}px`;
  el.style.top = `${box.bottom + 2}px`;
  docItems.show(items, here[here.length - 1] ?? null, (item) => {
    editor.activate(buffer);
    editor.select(item.from, item.to);
    editor.view.dispatch({ effects: EditorView.scrollIntoView(item.from, { y: "center" }) });
    editor.view.focus();
  });
}
ui.jumpbar.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest(".crumb")) showDocumentItems();
});

/** The Fractal symbol at the cursor, or a reason there isn't one. */
async function symbolAtCursor(action: string) {
  const buffer = editor.active;
  if (!buffer?.path || !/\.frc$/i.test(buffer.path)) {
    await message(`${action} works in Fractal (.frc) files.`, { title: action, kind: "info" });
    return null;
  }
  const found = symbolAt(buffer.state, buffer.state.selection.main.head);
  if (!found) {
    await message("Put the cursor on a name (a function, class, variable or parameter) first.", { title: action, kind: "info" });
    return null;
  }
  return { buffer, symbol: found.symbol };
}

/** A place a name is used: 1-based line, 0-based column, length. */
interface Use {
  line: number;
  col: number;
  len: number;
}

/**
 * What the compiler says the name at the cursor is, and every place in the
 * project that is it or uses it (from the last check; open files at their
 * current positions). Null without compiler symbols for that name. With
 * `overrides`, a method's uses include those of the methods it overrides
 * and that override it (to rename them together).
 */
function compilerUsesAtCursor(overrides = false): { definition: CompilerDefinition; uses: Map<string, Use[]>; library: string | null } | null {
  const buffer = editor.active;
  if (!buffer || !isFractalFile(buffer.path)) return null;
  const definition = compilerNameAt(buffer.state, buffer.state.selection.main.head)?.definition;
  const { run } = compilerRun(buffer.state);
  if (!definition || !run) return null;
  const ids = sameName(run, definition, overrides);
  const uses = new Map<string, Use[]>();
  const add = (path: string, use: Use) => {
    const list = uses.get(path) ?? [];
    if (!list.some((u) => u.line === use.line && u.col === use.col)) uses.set(path, [...list, use]);
  };
  const open = new Set<string>();
  for (const b of editor.buffers) {
    if (!b.path || compilerRun(b.state).run !== run) continue;
    open.add(b.path);
    for (const n of compilerReferencesIn(b.state, definition, overrides)) {
      const line = b.state.doc.lineAt(n.from);
      add(b.path, { line: line.number, col: n.from - line.from, len: n.to - n.from });
    }
  }
  for (const file of run.files) {
    if (!file.path || open.has(file.path)) continue;
    for (const n of file.names) if (n.definition !== undefined && ids.has(n.definition)) add(file.path, n);
  }
  const checked = new Set(run.files.map((f) => f.path));
  let library: string | null = null;
  for (const id of ids) {
    const own = run.definitions[id]?.place;
    if (!own?.path) continue;
    // Defined outside the checked files: in the standard library or a package.
    if (!checked.has(own.path)) library = own.path;
    if (!open.has(own.path)) add(own.path, own);
  }
  for (const list of uses.values()) list.sort((a, b) => a.line - b.line || a.col - b.col);
  return { definition, uses, library };
}

// ---------- Edit All in Scope across files ----------

/** The buffer being typed in, the buffers that follow it, and the name they all have now. */
let linkedSession: { source: Buffer; others: Buffer[]; text: string } | null = null;

/**
 * Edit All in Scope (⌃⌘E). With the compiler's symbols, every use of the
 * name in the project: this file's are selected as usual, and as you type
 * the other files' follow (files that aren't open are opened behind this
 * one, unsaved). Moving off the name or Escape ends it. Without them, this
 * file only.
 */
async function editAllInScopeAcrossFiles() {
  const buffer = editor.active;
  const compiler = lastPane === "split" ? null : compilerUsesAtCursor(true);
  const definition = compiler?.definition;
  const otherPaths = compiler ? [...compiler.uses.keys()].filter((p) => p !== buffer?.path) : [];
  if (!buffer?.path || !compiler || !definition || compiler.library || !otherPaths.length || definition.kind === "file" || definition.external) {
    return runEditor(editAllInScope);
  }
  endLinkedEdit();
  const rangesIn = (doc: Text, list: Use[]) =>
    list.flatMap((u) => {
      if (u.line > doc.lines) return [];
      const from = doc.line(u.line).from + u.col;
      return doc.sliceString(from, from + u.len) === definition.name ? [{ from, to: from + u.len }] : [];
    });
  const others: Buffer[] = [];
  for (const path of otherPaths) {
    let other = editor.find(path);
    if (!other) {
      const file = await readFile(path).catch(() => null);
      if (!file) continue;
      other = editor.open(path, file, false, false);
    }
    const ranges = rangesIn(other.state.doc, compiler.uses.get(path)!);
    if (!ranges.length) continue;
    other.dispatch({ effects: setLinkedNames.of({ ranges, source: false }) });
    others.push(other);
  }
  if (editor.active !== buffer) editor.activate(buffer);
  const ranges = rangesIn(buffer.state.doc, compiler.uses.get(buffer.path) ?? []);
  if (!ranges.length) return runEditor(editAllInScope);
  const head = buffer.state.selection.main.head;
  const main = Math.max(0, ranges.findIndex((r) => head >= r.from && head <= r.to));
  editor.view.dispatch({
    selection: EditorSelection.create(ranges.map((r) => EditorSelection.range(r.from, r.to)), main),
    effects: setLinkedNames.of({ ranges, source: true }),
    userEvent: "select.scope",
  });
  linkedSession = { source: buffer, others, text: definition.name };
  const files = others.length + 1;
  buffer.note = `Editing “${definition.name}” in ${files} files`;
  editor.view.focus();
  refresh();
}

/** Stop following: the names keep what they have now. */
function endLinkedEdit() {
  const session = linkedSession;
  if (!session) return;
  linkedSession = null;
  for (const b of [session.source, ...session.others]) {
    if (editor.buffers.includes(b) && linkedNames(b.state)) b.dispatch({ effects: setLinkedNames.of(null) });
  }
}

linkedEdited = (buffer) => {
  const session = linkedSession;
  if (!session || buffer !== session.source) return;
  const value = linkedNames(buffer.state);
  if (!value) return endLinkedEdit();
  const texts = value.ranges.map((r) => buffer.state.sliceDoc(r.from, r.to));
  const text = texts[0];
  if (!texts.every((t) => t === text)) return endLinkedEdit(); // they no longer match: stop
  // Mirror names (and the empty one, while retyping); wait out anything else.
  if (text === session.text || !(text === "" || /^[A-Za-z_][A-Za-z0-9_]*$/.test(text))) return;
  session.text = text;
  for (const other of session.others) {
    const linked = editor.buffers.includes(other) ? linkedNames(other.state) : null;
    if (!linked) continue;
    other.dispatch({ changes: linked.ranges.map((r) => ({ from: r.from, to: r.to, insert: text })), userEvent: "input.linked" });
  }
};

linkedCheck = () => {
  const session = linkedSession;
  if (!session) return;
  // Ended in the source (moved off the name, Escape), or its tab closed.
  if (!editor.buffers.includes(session.source) || !linkedNames(session.source.state)) endLinkedEdit();
};

/** Find References with the compiler's symbols: every file of the project. */
async function showCompilerReferences(definition: CompilerDefinition, uses: Map<string, Use[]>) {
  const root = tree.rootPath;
  const results = [];
  let count = 0;
  for (const [path, list] of [...uses].sort(([a], [b]) => a.localeCompare(b))) {
    const doc = editor.find(path)?.state.doc.toString() ?? (await readFile(path).catch(() => null))?.text;
    if (doc === undefined || doc === null) continue;
    const lines = doc.split("\n");
    const byLine = new Map<number, [number, number][]>();
    for (const u of list) byLine.set(u.line, [...(byLine.get(u.line) ?? []), [u.col, u.col + u.len]]);
    count += list.length;
    results.push({
      path,
      relative: relativeTo(path, root) ?? baseName(path),
      lines: [...byLine].map(([line, ranges]) => ({ line, text: lines[line - 1] ?? "", ranges })),
    });
  }
  showPane("find");
  ui.app.classList.remove("sidebar-hidden");
  find.showResults(`${count} ${count === 1 ? "reference" : "references"} to ${definition.name}`, results);
}

/** Rename with the compiler's symbols: every file of the project (closed ones are opened, unsaved). */
async function renameWithCompiler(definition: CompilerDefinition, uses: Map<string, Use[]>, library: string | null) {
  if (definition.kind === "file") return renameFileFunction(definition, uses);
  if (definition.external || !definition.place) {
    await message(`“${definition.name}” is defined outside the project's sources (a C function).`, { title: "Can't rename", kind: "info" });
    return;
  }
  if (library) {
    await message(`“${definition.name}” is defined in a library (${baseName(library)}), not in this project.`, { title: "Can't rename", kind: "info" });
    return;
  }
  const answer = await prompt({ title: `Rename ${definition.kind} “${definition.name}”`, value: definition.name, confirm: "Rename" });
  const name = answer?.value.trim();
  if (!name || name === definition.name) return;
  if (!(await usableName(name))) return;
  await renameUses(definition.name, name, uses);
}

/** Whether `name` can be a Fractal name (says why not). */
async function usableName(name: string) {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !KEYWORDS.has(name)) return true;
  await message(`“${name}” can't be a name: use letters, digits and _, not a keyword.`, { title: "Can't rename", kind: "warning" });
  return false;
}

/**
 * A file's top-level code is a function named after the file (square.frc →
 * square()): renaming it renames the file, then its calls. The project's
 * main file is named after the project, so it isn't renamed here.
 */
async function renameFileFunction(definition: CompilerDefinition, uses: Map<string, Use[]>) {
  const path = definition.place?.path;
  if (!path) return;
  const project = await checker.projectOf(path);
  if (project?.mainFile === path) {
    await message(`${baseName(path)} is the program's main file: it's named after the project (“Name” in build_config.json).`, {
      title: "Can't rename",
      kind: "info",
    });
    return;
  }
  const answer = await prompt({ title: `Rename “${definition.name}” and ${baseName(path)}`, value: definition.name, confirm: "Rename" });
  const name = answer?.value.trim();
  if (!name || name === definition.name || !(await usableName(name))) return;
  const to = await renameEntry(path, `${name}.frc`);
  // The file's own place isn't a use: nothing in it spells its name.
  const calls = new Map([...uses].map(([p, list]) => [p === path ? to : p, p === path ? list.filter((u) => !(u.line === definition.place!.line && u.col === definition.place!.col)) : list]));
  await renameUses(definition.name, name, calls);
  output.line(`Renamed ${baseName(path)} to ${name}.frc.`);
}

/** Replace `from` with `name` at each use (opening files as needed). */
async function renameUses(from: string, name: string, uses: Map<string, Use[]>) {
  const start = editor.active;
  let skipped = 0;
  for (const [path, list] of uses) {
    if (!editor.find(path)) await openPath(path);
    const buffer = editor.find(path);
    if (!buffer) continue;
    const doc = buffer.state.doc;
    const changes = list.flatMap((u) => {
      if (u.line > doc.lines) return [];
      const at = doc.line(u.line).from + u.col;
      // The file changed since the check: leave this one alone.
      if (doc.sliceString(at, at + u.len) !== from) return (skipped++, []);
      return [{ from: at, to: at + u.len, insert: name }];
    });
    if (changes.length) buffer.dispatch({ changes, userEvent: "input.rename" });
  }
  if (start && editor.buffers.includes(start)) editor.activate(start);
  if (skipped) {
    await message(`${skipped} ${skipped === 1 ? "place was" : "places were"} left alone: the text there changed since the last check.`, {
      title: "Rename",
      kind: "warning",
    });
  }
}

/** Find References (⌃⇧⌘F): every use of the symbol at the cursor, in the Find navigator. */
async function findReferences() {
  const compiler = compilerUsesAtCursor();
  if (compiler) return showCompilerReferences(compiler.definition, compiler.uses);
  const found = await symbolAtCursor("Find References");
  if (!found) return;
  const { buffer, symbol } = found;
  const state = buffer.state;
  const refs = references(state, symbol);
  const byLine = new Map<number, [number, number][]>();
  for (const r of refs) {
    const line = state.doc.lineAt(r.from);
    const list = byLine.get(line.number) ?? [];
    list.push([r.from - line.from, r.to - line.from]);
    byLine.set(line.number, list);
  }
  const root = tree.rootPath;
  const path = buffer.path!;
  showPane("find");
  ui.app.classList.remove("sidebar-hidden");
  find.showResults(`${refs.length} ${refs.length === 1 ? "reference" : "references"} to ${symbol.name}`, [
    {
      path,
      relative: relativeTo(path, root) ?? buffer.name,
      lines: [...byLine].map(([line, ranges]) => ({ line, text: state.doc.line(line).text, ranges })),
    },
  ]);
}

/**
 * Call Hierarchy: who calls the function at the cursor (or the one the
 * cursor is in), and what it calls, from the last check, in the Find
 * navigator. Every file of the check is read once up front (open files as
 * they are now), so expanding the tree is immediate.
 */
async function callHierarchy() {
  const buffer = editor.active;
  const title = "Call Hierarchy";
  if (!buffer?.path || !isFractalFile(buffer.path)) {
    await message(`${title} works in Fractal (.frc) files.`, { title, kind: "info" });
    return;
  }
  const { run } = compilerRun(buffer.state);
  if (!run) {
    await message("Call Hierarchy uses the compiler's symbols: check the file first (with a compiler that has --symbols).", { title, kind: "info" });
    return;
  }
  const files = new Map<string, CallFile>();
  for (const b of editor.buffers) {
    if (b.path && compilerRun(b.state).run === run) files.set(b.path, { text: b.state.doc.toString(), names: compilerNamesIn(b.state) });
  }
  for (const file of run.files) {
    if (!file.path || files.has(file.path)) continue;
    const text = (await readFile(file.path).catch(() => null))?.text;
    if (text !== undefined && text !== null) files.set(file.path, { text, names: file.names });
  }
  const head = buffer.state.selection.main.head;
  const named = compilerNameAt(buffer.state, head)?.definition;
  const definition = named && CALLABLE_KINDS.has(named.kind) ? named : definitionAround(run, buffer.path, files.get(buffer.path)!, head);
  if (!definition) {
    await message("Put the cursor on a function, method or test, or inside one.", { title, kind: "info" });
    return;
  }
  const view = new CallHierarchyView(
    {
      calls: (d, direction) => (direction === "incoming" ? incomingCalls : outgoingCalls)(run, files, d),
      open: (path, site) => void guard(() => openMatch({ path, line: site.line, col: site.col, colEnd: site.col + site.len })),
    },
    definition,
    labelOf(definition),
    "incoming",
    (text) => find.setSummary(text),
  );
  showPane("find");
  ui.app.classList.remove("sidebar-hidden");
  find.showView("", view.el);
  view.show("incoming");
  view.el.querySelector<HTMLElement>(".call-tree")?.focus();
}
const CALLABLE_KINDS = new Set(["function", "method", "file", "test"]);

// ---------- Refactor ----------

type RefactorId = "extract-variable" | "extract-function" | "inline-variable" | "add-type-annotation";
const REFACTOR_TITLES: Record<RefactorId, string> = {
  "extract-variable": "Extract to Variable",
  "extract-function": "Extract to Function",
  "inline-variable": "Inline Variable",
  "add-type-annotation": "Add Type Annotation",
};

/**
 * Run a refactoring (language/fractal/refactor.ts) on the selection: the
 * extracts ask for a name first. One undoable edit; a reason if it can't run.
 */
async function runRefactoring(id: RefactorId) {
  const title = REFACTOR_TITLES[id];
  const buffer = editor.active;
  if (!buffer?.path || !isFractalFile(buffer.path)) {
    await message(`${title} works in Fractal (.frc) files.`, { title, kind: "info" });
    return;
  }
  const state = buffer.state;
  const { from, to, head } = state.selection.main;
  let outcome: Outcome;
  if (id === "extract-variable" || id === "extract-function") {
    const target = (id === "extract-variable" ? extractVariableTarget : extractFunctionTarget)(state, from, to);
    if ("problem" in target) {
      await message(target.problem, { title, kind: "info" });
      return;
    }
    const answer = await prompt({ title, value: target.suggestion, placeholder: "Name", confirm: "Extract" });
    const name = answer?.value.trim();
    if (!name) return;
    if (buffer.state.doc !== state.doc) return; // edited meanwhile: start again
    outcome = (id === "extract-variable" ? extractVariable : extractFunction)(state, from, to, name);
  } else {
    outcome = (id === "inline-variable" ? inlineVariable : addTypeAnnotation)(state, head);
  }
  if ("problem" in outcome) {
    await message(outcome.problem, { title, kind: "info" });
    return;
  }
  if (editor.active !== buffer) editor.activate(buffer);
  buffer.dispatch({
    changes: outcome.changes,
    selection: outcome.select ? EditorSelection.single(outcome.select.from, outcome.select.to) : undefined,
    userEvent: "input.refactor",
    scrollIntoView: true,
  });
  editor.view.focus();
}

/** Refactor… (⌃⇧R): the refactorings that can run here, at the cursor. */
async function refactorMenu() {
  const buffer = editor.active;
  if (!buffer?.path || !isFractalFile(buffer.path)) {
    await message("Refactoring works in Fractal (.frc) files.", { title: "Refactor", kind: "info" });
    return;
  }
  const { from, to, head } = buffer.state.selection.main;
  const items: PopupItem[] = refactoringsAt(buffer.state, from, to).map((id) => ({
    text: REFACTOR_TITLES[id] + (id.startsWith("extract") ? "…" : ""),
    action: () => void guard(() => runRefactoring(id)),
  }));
  if (from === to && compilerNameAt(buffer.state, head)?.definition) items.push({ text: "Rename Symbol…", action: () => void guard(() => renameSymbol()) });
  if (!items.length) {
    const why = from === to ? "Select an expression or whole statements to extract, or put the cursor on a variable." : "Select one whole expression, or whole statements in one block.";
    await message(`Nothing to refactor here. ${why}`, { title: "Refactor", kind: "info" });
    return;
  }
  const caret = editor.view.coordsAtPos(head);
  await popupMenu(items, caret ? { x: caret.left, y: caret.bottom + 2 } : undefined);
}

/** Rename Symbol…: ask for the new name, check it, change every reference (one undoable edit). */
async function renameSymbol() {
  const compiler = compilerUsesAtCursor(true);
  if (compiler) return renameWithCompiler(compiler.definition, compiler.uses, compiler.library);
  const found = await symbolAtCursor("Rename Symbol");
  if (!found) return;
  const { buffer, symbol } = found;
  const answer = await prompt({ title: `Rename ${symbol.kind} “${symbol.name}”`, value: symbol.name, confirm: "Rename" });
  const name = answer?.value.trim();
  if (!name || name === symbol.name || !editor.buffers.includes(buffer)) return;
  const problem = renameProblem(buffer.state, symbol, name);
  if (problem) {
    await message(problem, { title: "Can't rename", kind: "warning" });
    return;
  }
  const refs = renameReferences(buffer.state, symbol);
  buffer.dispatch({ changes: refs.map((r) => ({ from: r.from, to: r.to, insert: name })), userEvent: "input.rename" });
}

const agent = new AgentPanel({
  workspace: () => tree.rootPath,
  systemPrompt: agentSystemPrompt,
  context: editorContext,
  beforeSend: saveEditedFiles,
  open: (path, line) =>
    void guard(async () => {
      await openPath(path);
      const buffer = editor.find(path);
      if (!line || !buffer || editor.active !== buffer) return;
      const l = buffer.state.doc.line(Math.min(Math.max(line, 1), buffer.state.doc.lines));
      editor.select(l.from, l.from);
    }),
  openSettings: () => void invoke("open_settings_window"),
  claudePath: () => settings.claudePath,
  fileEdited: (path, original) => void guard(() => reviewAgentEdit(path, original)),
  fileSuggestions: quickOpenSuggestions,
  visibilityChanged: (visible) => {
    $("toggle-agent").classList.toggle("active", visible);
    $("toggle-agent").title = `${visible ? "Hide" : "Show"} Agent (⌥⌘0)`;
  },
});
agentContextChanged = () => agent.updateContext();

/** A path as Claude should see it: relative to the open folder when inside it. */
function workspaceRelative(path: string): string {
  const root = tree.rootPath;
  return relativeTo(path, root) ?? path;
}

/**
 * "Fix with Claude": send the issues on `line` of a file to the agent, with
 * an excerpt of the file when it's open (unsaved text included).
 */
function askClaudeToFix(path: string | null, line: number, buffer = path ? editor.find(path) : undefined) {
  let issues: FixIssue[] = [];
  if (buffer) {
    const l = buffer.state.doc.line(Math.min(Math.max(line, 1), buffer.state.doc.lines));
    forEachDiagnostic(buffer.state, (d, from) => {
      if (from >= l.from && from <= l.to) issues.push({ severity: d.severity, message: d.message });
    });
  }
  if (!issues.length && path) {
    issues = (projectIssues.all().find((f) => f.path === path)?.issues ?? [])
      .filter((i) => i.line === line)
      .map((i) => ({ severity: i.severity, message: i.message }));
  }
  if (!issues.length) return;
  const rank = { error: 0, warning: 1, info: 2, hint: 3 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
  const { text, context } = fixPrompt({
    file: path ? workspaceRelative(path) : "the open, unsaved file",
    line,
    issues,
    text: buffer?.state.doc.toString(),
  });
  void agent.ask(text, context);
}

devConsole.fix = (issue) => askClaudeToFix(issue.buffer.path, issue.line, issue.buffer);

setFixHandler((view, pos) => {
  const buffer = view === split.view ? split.buffer : editor.active;
  if (!buffer) return;
  askClaudeToFix(buffer.path, view.state.doc.lineAt(pos).number, buffer);
});
$("toggle-agent").innerHTML = icons.sparkle;

// ---------- Welcome screen and New Project ----------

const newProject = new NewProjectSheet({
  pickFolder,
  created: async ({ folder, mainFile, gitProblem }) => {
    await openWorkspace(folder);
    await openPath(mainFile);
    if (gitProblem) await message(gitProblem, { title: "Git", kind: "warning" });
  },
});
const welcome = new WelcomeScreen({
  newProject: () => void guard(() => newProject.show()),
  openFolder: () => void guard(openFolderDialog),
  openFile: () => void guard(openFileDialog),
  openRecent: async (path) => {
    await listDir(path); // fails if the folder is gone
    await openWorkspace(path);
  },
});

// ---------- Reviewing Claude's edits ----------

/** Show Claude's edit to `path` as an inline diff against `original`. */
async function reviewAgentEdit(path: string, original: string | null) {
  const focused = document.activeElement as HTMLElement | null;
  let buffer = editor.find(path);
  if (buffer?.hasEdits) return; // the user typed meanwhile: the disk-change prompt decides
  if (buffer) {
    buffer.reloadFromDisk(await readFile(path)); // don't wait for the watcher
    editor.activate(buffer);
  } else {
    await openPath(path);
    buffer = editor.find(path);
  }
  if (!buffer || buffer.large) return;
  startReview(buffer, original ?? "", reviewSettled);
  reviewSettled();
  focused?.focus(); // keep typing to Claude if that's where you were
}

/** End reviews with nothing left to decide; update the bar and tabs. */
function reviewSettled() {
  for (const buffer of editor.buffers) {
    if (isReviewing(buffer.state) && pendingChanges(buffer.state) === 0) endReview(buffer);
  }
  refresh();
}

function renderReviewBar(buffer: Buffer | null) {
  const count = buffer ? pendingChanges(buffer.state) : 0;
  const bar = $("review-bar");
  bar.hidden = !buffer || !isReviewing(buffer.state);
  if (bar.hidden) return;
  $("review-text").textContent = `Claude changed this file · ${count} ${count === 1 ? "change" : "changes"} to review`;
}

$("review-bar").querySelector(".review-mark")!.innerHTML = icons.sparkle;
$("review-prev").innerHTML = icons.chevron;
$("review-next").innerHTML = icons.chevron;
$("review-prev").addEventListener("click", () => previousChange(editor.view) && editor.view.focus());
$("review-next").addEventListener("click", () => nextChange(editor.view) && editor.view.focus());
$("review-accept-all").addEventListener("click", () => {
  if (editor.active) acceptAll(editor.active);
  reviewSettled();
});
$("review-reject-all").addEventListener("click", () => {
  if (editor.active) rejectAll(editor.active);
  reviewSettled();
});
$("toggle-agent").addEventListener("click", () => agent.toggle());

/** What Claude Code should know about this editor and the Fractal toolchain. */
function agentSystemPrompt(): string {
  const compiler = checker.status.compiler;
  return [
    "You are running inside Fractal Editor, a code editor made for the Fractal programming language",
    "(statically typed, compiles to x86-64 NASM assembly; sources end in .frc; https://github.com/SteliosKem/Fractal).",
    compiler
      ? `The Fractal compiler is at ${compiler}.`
      : "The Fractal compiler was not found; if you need it, ask the user where it is.",
    "Compile and run one file with `<compiler> -f <file.frc> -o <output folder>` (the program is <output folder>/<file name without .frc>).",
    "A folder with a build_config.json is a project: build it with `<compiler> build` run from that folder.",
    "The compiler prints errors to stderr as `Error: message` followed by `file:line:column` (1-based).",
    "The user sees your file edits in the editor as you make them. Keep changes focused on what they ask.",
  ].join(" ");
}

/** The open file and selection, for the agent (relative to the workspace). */
function editorContext(): EditorContext | null {
  const buffer = editor.active;
  if (!buffer?.path) return null;
  const root = tree.rootPath;
  const rel = relativeTo(buffer.path, root) ?? buffer.path;
  const sel = buffer.state.selection.main;
  const doc = buffer.state.doc;
  if (sel.empty) {
    return { label: baseName(buffer.path), text: `<editor-context>The user has ${rel} open in the editor (cursor on line ${doc.lineAt(sel.head).number}).</editor-context>` };
  }
  const from = doc.lineAt(sel.from).number;
  const to = doc.lineAt(sel.to).number;
  const selected = doc.sliceString(sel.from, Math.min(sel.to, sel.from + 8000));
  return {
    label: `${baseName(buffer.path)}:${from}${to !== from ? `-${to}` : ""}`,
    text: `<editor-context>The user has ${rel} open with lines ${from}-${to} selected:\n\`\`\`\n${selected}\n\`\`\`</editor-context>`,
  };
}

/** Save edited files (with a path) so Claude Code reads what's on screen. */
async function saveEditedFiles() {
  for (const buffer of editor.buffers) {
    if (buffer.path && buffer.hasEdits) await buffer.save().catch(() => false);
  }
}

let lastTitle = "";
/** Set once startup has restored tabs, so the half-restored state isn't saved. */
let sessionReady = false;

function refresh() {
  linkedCheck();
  agentContextChanged();
  explorerSync();
  previewSync();
  if (sessionReady) autoSaver.sync();
  if (gitReady) {
    syncProjectIssues();
    renderSplitBar();
    gitBasesForNewTabs();
    syncGitWithEditor();
    syncBlame();
  }
  const buffer = editor.active;
  renderReviewBar(buffer);
  const workspace = tree.rootPath;
  ui.main.classList.toggle("no-editor", !buffer);
  ui.main.classList.toggle("image", !!buffer?.image);
  imageView.show(buffer?.image ? buffer.path : null, buffer?.revision);
  ui.newFile.disabled = ui.newFolder.disabled = !workspace;

  const title = buffer ? `${buffer.name}${buffer.dirty ? " — Edited" : ""}` : "Fractal Editor";
  if (title !== lastTitle) {
    lastTitle = title;
    void appWindow.setTitle(title); // used by Mission Control / Window menu
    titleBar?.setTitle(title === "Fractal Editor" ? title : `${title} — Fractal Editor`);
  }

  ui.projectName.textContent = workspace ? baseName(workspace) : "Fractal Editor";
  ui.projectSubtitle.textContent = buffer?.name ?? "No Editor";
  ui.activityName.textContent = buffer?.name ?? "Fractal Editor";
  // A build or run in progress (or its result) takes the status, like Xcode.
  ui.activityStatus.className = runner.state === "idle" ? "" : runner.state;
  ui.runButton.disabled = false;
  ui.stopButton.disabled = !runner.busy && !isDebugging();
  ui.activityStatus.textContent = runner.state !== "idle"
    ? runner.message
    : !buffer
    ? "Ready"
    : buffer.missingOnDisk
      ? "Deleted on Disk"
      : buffer.hasEdits
        ? "Edited"
        : (buffer.note ?? "Ready");

  ui.statusLarge.hidden = !buffer?.large;
  renderIssues(buffer);
  renderConsole();
  if (buffer) {
    const head = buffer.state.selection.main.head;
    const line = buffer.state.doc.lineAt(head);
    ui.statusPos.textContent = `Line: ${line.number}  Col: ${head - line.from + 1}`;
    ui.statusEncoding.textContent = encodingLabel[buffer.encoding];
    ui.statusLineEnding.textContent = buffer.lineEnding.toUpperCase();
  }

  tabBar.render();
  renderJumpbar(workspace, buffer);
  tree.setActive(buffer?.path ?? null);

  if (sessionReady) {
    saveSession({
      tabs: editor.buffers.flatMap((b) => (b.path ? [b.path] : [])),
      active: buffer?.path ?? null,
    });
  }
}

/** Issue counts in the activity pill, and the checker's state in the status bar. */
let lastIssues = "";
function renderIssues(buffer: Buffer | null) {
  let errors = 0;
  let warnings = 0;
  const project = gitReady && !!tree.rootPath;
  if (project) {
    ({ errors, warnings } = projectIssues.totals()); // the whole project, like Xcode
  } else if (buffer) {
    forEachDiagnostic(buffer.state, (d) => {
      if (d.severity === "error") errors++;
      else if (d.severity === "warning") warnings++;
    });
  }
  const fractal = buffer !== null && isFractalFile(buffer.path);
  const { compiler, failure, problem } = checker.status;
  const checkerNote =
    !fractal || settings.fractalDiagnostics === "off"
      ? ""
      : failure
        ? "Check failed"
        : compiler === null
          ? problem?.includes("doesn't report errors")
            ? "Compiler outdated · syntax errors only"
            : "No compiler · syntax errors only"
          : "";
  const key = `${errors}|${warnings}|${checkerNote}|${failure}|${problem}`;
  if (key === lastIssues) return;
  lastIssues = key;

  ui.activityIssues.hidden = errors + warnings === 0;
  ui.activityIssues.title = project ? "Issues in the project — show the Issue navigator (⌘5)" : "Issues in this file — show the Issue navigator (⌘5)";
  ui.activityIssues.replaceChildren();
  for (const [count, kind] of [[errors, "error"], [warnings, "warning"]] as const) {
    if (!count) continue;
    const item = document.createElement("span");
    item.className = "count";
    item.append(icon(kind, `issue-icon ${kind}`), String(count));
    ui.activityIssues.append(item);
  }
  ui.statusChecker.hidden = !checkerNote;
  ui.statusChecker.textContent = checkerNote;
  ui.statusChecker.title = failure ?? problem ?? "";
}

/** The console: issues in every open file, and what checked them. */
function renderConsole() {
  const fractalOpen = editor.buffers.some((b) => isFractalFile(b.path));
  const { compiler, failure, problem, checkedAt } = checker.status;
  let status: ConsoleStatus | null = null;
  if (!fractalOpen) status = { text: "Open a Fractal (.frc) file to check it.", warning: false };
  else if (settings.fractalDiagnostics === "off") status = { text: "Checking is off (Settings › Fractal).", warning: false };
  else if (failure) status = { text: failure, warning: true };
  else if (problem) status = { text: `${problem} Showing syntax errors only.`, warning: true };
  else if (compiler && checkedAt) {
    status = { text: `Checked with ${compiler} at ${checkedAt.toLocaleTimeString()}`, warning: false };
  }
  devConsole.update(collectIssues(editor.buffers), status);

  const { errors, warnings } = devConsole.counts;
  const badge = $("console-badge");
  badge.hidden = errors + warnings === 0;
  badge.textContent = String(errors + warnings);
  badge.classList.toggle("warning", errors === 0);
}

/** Xcode-style breadcrumb: workspace › folders › file. */
let lastCrumbs = "";
function renderJumpbar(workspace: string | null, buffer: Buffer | null) {
  const symbolPath = buffer ? outlinePath(outlineOf(buffer), buffer.state.selection.main.head) : [];
  const key = `${workspace}|${buffer?.id}|${buffer?.path}|${symbolPath.map((s) => s.name).join(".")}`;
  if (key === lastCrumbs) return;
  lastCrumbs = key;

  ui.jumpbar.replaceChildren();
  if (!buffer) return;
  const path = buffer.path;
  const parts =
    path && workspace && path.startsWith(workspace)
      ? [baseName(workspace), ...path.slice(workspace.length).split(/[\\/]/).filter(Boolean)]
      : [buffer.name];

  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    if (i > 0) {
      const sep = icon("chevron");
      sep.className = "sep";
      ui.jumpbar.append(sep);
    }
    const crumb = document.createElement("span");
    crumb.className = "crumb";
    const label = document.createElement("span");
    label.textContent = part;
    crumb.append(fileIcon(part, !last), label);
    ui.jumpbar.append(crumb);
  });
  // Where the cursor is: class › function (click for Document Items).
  for (const item of symbolPath) {
    const sep = icon("chevron");
    sep.className = "sep";
    const crumb = document.createElement("span");
    crumb.className = "crumb symbol";
    const label = document.createElement("span");
    label.textContent = item.name;
    crumb.append(kindBadge(item.kind), label);
    ui.jumpbar.append(sep, crumb);
  }
}

// ---------- The standard library ----------

/** The project `path` belongs to, if known yet (looked up in the background otherwise). */
function projectNow(path: string | null): ProjectInfo | null {
  if (!path) return null;
  if (workspaceProject && inProject(workspaceProject, path)) return workspaceProject;
  if (!knownProjects.has(path)) {
    knownProjects.set(path, null);
    void checker.projectOf(path).then((p) => knownProjects.set(path, p));
  }
  return knownProjects.get(path) ?? null;
}

/** Whether `path` is built with the standard library (its project's "Std", or the single-file setting). */
function libraryOn(path: string | null): boolean {
  const project = projectNow(path);
  return project ? project.std : settings.fractalStdForFiles;
}

setLibraryHooks({
  active: () => libraryOn(editor.active?.path ?? null),
  used: (name) => offerLibrary([name], projectNow(editor.active?.path ?? null)),
});

/** Where "don't ask again" is kept: per project root, or "files" for single files. */
const NEVER_ASK_KEY = "stdLibrary.neverAsk";
const dismissedLibraryOffers = new Set<string>();
const neverAsk = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(NEVER_ASK_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};

const noticeBar = {
  el: $("notice-bar"),
  text: $("notice-text"),
  primary: $("notice-primary") as HTMLButtonElement,
  later: $("notice-later") as HTMLButtonElement,
  never: $("notice-never") as HTMLButtonElement,
  key: null as string | null,
};

const listNames = (names: string[]) => {
  const shown = names.slice(0, 3).map((n) => `‘${n}’`);
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}${more}`;
};

/**
 * The code uses names from the standard library, which isn't on for it: a
 * bar above the editor offers to add the library to the project (or turn it
 * on for single files). Asked once per project and session unless chosen.
 */
function offerLibrary(names: string[], project: ProjectInfo | null) {
  const key = project?.root ?? "files";
  if (dismissedLibraryOffers.has(key) || neverAsk().includes(key)) return;
  if (noticeBar.key === key && !noticeBar.el.hidden) return;
  noticeBar.key = key;
  const these = names.length === 1 ? "is" : "are";
  noticeBar.text.textContent = project
    ? `${listNames(names)} ${these} in the standard library, which ${project.name} isn't built with.`
    : `${listNames(names)} ${these} in the standard library, which single files aren't built with.`;
  noticeBar.primary.textContent = project ? "Add to Project" : "Use for Single Files";
  noticeBar.el.hidden = false;
}

function hideLibraryOffer() {
  noticeBar.el.hidden = true;
  noticeBar.key = null;
}

/** build_config.json changed: forget what we knew about projects and check again. */
function projectConfigured(updated: ProjectInfo, said: string) {
  if (workspaceProject?.root === updated.root) workspaceProject = updated;
  checker.forgetProjects();
  knownProjects.clear();
  output.line(said);
  checker.recheckAll();
  if (gitReady) projectIssues.scanSoon(0);
}

/** Product › Build Settings: a project's architecture and standard library (single files: the library). */
async function editBuildSettings() {
  const path = editor.active?.path ?? tree.rootPath;
  const project = path ? await checker.projectOf(path) : null;
  const host = isWindows ? "x86_64-intel-win" : "x86_64-intel-mac";
  const choice = await buildSettings({
    project: project?.name ?? null,
    architecture: project?.architecture ?? host,
    std: project ? project.std : settings.fractalStdForFiles,
    buildDir: project?.buildDir ?? "The app's cache (outside your folders)",
    host,
  });
  if (!choice) return;
  if (!project) {
    if (choice.std !== settings.fractalStdForFiles) await setLibrary(null, choice.std);
    return;
  }
  const architecture = choice.architecture !== project.architecture ? choice.architecture : null;
  const std = choice.std !== project.std ? choice.std : null;
  if (architecture === null && std === null) return;
  const updated = await invoke<ProjectInfo>("fractal_project_configure", { root: project.root, architecture, std });
  const label = ARCHITECTURES.find((a) => a.value === updated.architecture)?.label ?? updated.architecture;
  const changes = [
    ...(architecture !== null ? [`builds for ${label}`] : []),
    ...(std !== null ? [updated.std ? "uses the standard library" : "doesn't use the standard library"] : []),
  ];
  projectConfigured(updated, `${updated.name} now ${changes.join(" and ")} (build_config.json).`);
  if (std !== null) hideLibraryOffer();
  refresh();
}

/** Product › Packages: other people's Fractal code from git, for the active file's project. */
async function managePackages() {
  const path = editor.active?.path ?? tree.rootPath;
  const project = path ? await checker.projectOf(path) : null;
  if (!project) {
    await message("Packages belong to a project (a folder with a build_config.json). File › New Project makes one.", { title: "Packages", kind: "info" });
    return;
  }
  const { root, name } = project;
  await packagesSheet({
    project: name,
    list: () => invoke<Package[]>("fractal_packages", { root, setting: settings.fractalCompiler }),
    change: async (action, what, rev) => {
      const said = await invoke<string>("fractal_packages_change", { root, setting: settings.fractalCompiler, action, what: what ?? null, rev: rev ?? null });
      checker.forgetProjects();
      const updated = await checker.projectOf(root);
      if (updated) projectConfigured(updated, said);
      await projectPackages.load(workspaceProject, settings.fractalCompiler);
      return said;
    },
  });
  editor.view.focus();
}

/** Turn the standard library on or off: in build_config.json for a project, else the single-file setting. */
async function setLibrary(project: ProjectInfo | null, enabled: boolean) {
  if (project) {
    const updated = await invoke<ProjectInfo>("fractal_project_set_std", { root: project.root, enabled });
    projectConfigured(updated, `${enabled ? "Added the standard library to" : "Removed the standard library from"} ${updated.name} (build_config.json).`);
  } else {
    await updateSettings({ fractalStdForFiles: enabled }); // rechecks when applied
  }
  refresh();
}

noticeBar.primary.addEventListener("click", () => {
  const key = noticeBar.key;
  hideLibraryOffer();
  const project = key && key !== "files" ? (workspaceProject?.root === key ? workspaceProject : [...knownProjects.values()].find((p) => p?.root === key) ?? null) : null;
  if (key !== "files" && !project) return;
  void guard(() => setLibrary(project, true));
});
noticeBar.later.addEventListener("click", () => {
  if (noticeBar.key) dismissedLibraryOffers.add(noticeBar.key);
  hideLibraryOffer();
});
noticeBar.never.addEventListener("click", () => {
  if (noticeBar.key) localStorage.setItem(NEVER_ASK_KEY, JSON.stringify([...new Set([...neverAsk(), noticeBar.key])]));
  hideLibraryOffer();
});

/** Product › Standard Library…: add it to (or remove it from) the active file's project. */
async function chooseLibrary() {
  const path = editor.active?.path ?? tree.rootPath;
  const project = path ? await checker.projectOf(path) : null;
  const on = project ? project.std : settings.fractalStdForFiles;
  const what = project ? project.name : "Single files (outside a project)";
  const choice = await message(
    on
      ? `${what} ${project ? "is" : "are"} built with the standard library: println, List, Map, StringBuilder and the rest of std/.`
      : `${what} ${project ? "isn't" : "aren't"} built with the standard library. With it, println, List, Map, StringBuilder and the rest of std/ can be used${project ? " (\"Std\": true in build_config.json)" : ""}.`,
    {
      title: "Standard Library",
      kind: "info",
      buttons: { ok: on ? (project ? "Remove from Project" : "Turn Off") : project ? "Add to Project" : "Turn On", cancel: "Cancel" },
    },
  );
  if (choice === "Cancel" || choice === "No") return;
  hideLibraryOffer();
  dismissedLibraryOffers.delete(project?.root ?? "files");
  await setLibrary(project, !on);
}

// ---------- Settings ----------

let settings: Settings = defaultSettings;
let previousClaudePath = "";

function applySettings(next: Settings) {
  const compilerChanged = next.fractalCompiler !== settings.fractalCompiler;
  const recheck =
    next.fractalCompiler !== settings.fractalCompiler ||
    next.fractalDiagnostics !== settings.fractalDiagnostics ||
    next.performanceNotes !== settings.performanceNotes ||
    next.fractalStdForFiles !== settings.fractalStdForFiles;
  const bindingsChanged = JSON.stringify(next.keyBindings) !== JSON.stringify(settings.keyBindings);
  settings = next;
  applyAppearance(next);
  applyBackdrop(next.windowBackdrop);
  // Rust has given the menu the new shortcuts; the drawn menu (Windows) reads them again.
  if (bindingsChanged) void titleBar?.load();
  editor.applySettings(next);
  if (gitReady && split.isOpen) split.reconfigure();
  const font = next.fontFamily ? `${next.fontFamily}, monospace` : undefined;
  terminal.applyTheme(font, next.fontSize);
  output.applyTheme(font, next.fontSize);
  if (next.claudePath !== previousClaudePath) {
    previousClaudePath = next.claudePath;
    agent.recheck();
  }
  if (compilerChanged || !stdLibrary.all().length) {
    void stdLibrary.load(next.fractalCompiler).then(refreshProjectSymbols);
    void projectPackages.load(workspaceProject, next.fractalCompiler);
  }
  if (next.fractalStdForFiles && noticeBar.key === "files") hideLibraryOffer();
  if (recheck) {
    if (gitReady) projectIssues.scanSoon(0);
    checker.status = { compiler: undefined, failure: null, problem: null, checkedAt: null };
    checker.recheckAll();
  }
}

const changeSettings = (patch: Partial<Settings>) => guard(() => updateSettings(patch));

// ---------- File actions ----------

const opening = new Set<string>();
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const isLarge = (bytes: number) => bytes > settings.largeFileMb * 1024 * 1024;

/** Ask before opening a file above the large-file threshold. */
async function confirmLargeFile(path: string, bytes: number) {
  const choice = await message(
    `"${baseName(path)}" is ${megabytes(bytes)} MB.\n\nTo keep editing responsive, syntax highlighting, folding, line wrapping and match highlighting will be turned off for this file.`,
    { title: "Large File", kind: "warning", buttons: { ok: "Open", cancel: "Cancel" } },
  );
  return choice === "Open" || choice === "Ok";
}

/** Show `path` in a tab: switch to it if already open, otherwise load it. */
/**
 * A new file; in a Fractal project a new .frc file starts as a file function
 * (its code is callable as the file's name), with an `expects` line to fill in.
 */
async function createProjectFile(dir: string, name: string) {
  const path = await createFile(dir, name);
  const project = workspaceProject;
  const stem = name.replace(/\.frc$/i, "");
  if (project && inProject(project, path) && path !== project.mainFile && /^[A-Za-z_]\w*$/.test(stem)) {
    const template =
      `// ${name}: its code is a function, ${stem}(…), callable from every file of the project.\n` +
      `// Its parameters and return type (or delete the line: no parameters, no result):\n` +
      `expects(): i32;\n\n<define>\n<!define>\n\nreturn 0;\n`;
    await writeFile(path, template, "utf8", "lf").catch(() => undefined);
  }
  return path;
}

async function openPath(path: string) {
  const existing = editor.find(path);
  if (existing) return editor.activate(existing);
  if (opening.has(path)) return; // e.g. a double click while the first read is in flight
  opening.add(path);
  try {
    const bytes = await fileSize(path);
    if (isImageFile(path)) {
      editor.openImage(path);
      addRecent(path);
      welcome.hide();
      return;
    }
    const large = isLarge(bytes);
    if (large && !(await confirmLargeFile(path, bytes))) return;
    editor.open(path, await readFile(path), large);
    addRecent(path);
    welcome.hide();
  } finally {
    opening.delete(path);
  }
}

async function openRecent(path: string) {
  try {
    await openPath(path);
  } catch (err) {
    removeRecent(path); // moved or deleted: drop it from the menu
    throw err;
  }
}

async function openFileDialog() {
  const path = await pickFileToOpen();
  if (path) await openPath(path);
}

async function openWorkspace(path: string | null) {
  const changed = path !== tree.rootPath;
  if (path) {
    addRecentFolder(path);
    welcome.hide();
  }
  await setWorkspace(path);
  await tree.setRoot(path);
  if (changed) await lookUpWorkspaceProject();
  if (changed) refreshProjectSymbols();
  if (changed) void git.refresh();
  if (changed) projectIssues.scanSoon(0);
  if (changed) await agent.workspaceChanged();
  find.clear();
  if (path) localStorage.setItem("workspace", path);
  else localStorage.removeItem("workspace");
  lastCrumbs = "";
  refresh();
}

async function openFolderDialog() {
  const path = await pickFolder();
  if (path) await openWorkspace(path);
}

// ---------- Navigator: rename, delete, context menu ----------

async function renameEntry(path: string, name: string) {
  const to = await renamePath(path, name);
  editor.pathMoved(path, to);
  moveRecent(path, to);
  return to;
}

/** Drag and drop in the navigator. */
async function moveEntry(path: string, dir: string) {
  const to = await movePath(path, dir);
  editor.pathMoved(path, to);
  moveRecent(path, to);
  return to;
}

/** Confirm, then move to the Trash. Unsaved tabs inside stay open (marked deleted). */
async function trashEntry(entry: DirEntry): Promise<boolean> {
  const unsaved = editor.buffers.filter((b) => b.path && isWithin(b.path, entry.path) && b.hasEdits);
  const details = [
    entry.is_dir ? "The folder and everything in it will be moved to the Trash." : "",
    unsaved.length
      ? `${unsaved.length === 1 ? `"${unsaved[0].name}" has` : `${unsaved.length} open files have`} unsaved changes; ${unsaved.length === 1 ? "it stays" : "they stay"} open so you can save ${unsaved.length === 1 ? "it" : "them"} elsewhere.`
      : "",
  ].filter(Boolean);
  const choice = await message(
    [`Move “${entry.name}” to the Trash?`, ...details].join("\n\n"),
    { title: "Move to Trash", kind: "warning", buttons: { ok: "Move to Trash", cancel: "Cancel" } },
  );
  if (choice !== "Move to Trash" && choice !== "Ok") return false;
  await trashPath(entry.path);
  editor.pathDeleted(entry.path);
  forgetRecent(entry.path);
  return true;
}

type PopupItem = { text: string; action: () => void } | { item: "Separator" };

/** A right-click menu: the page's own on Windows (like the menu bar's), else the native one. */
async function popupMenu(items: PopupItem[], at?: { x: number; y: number }) {
  if (isWindows) {
    const entries: MenuEntry[] = items.map((i) => ("item" in i ? { kind: "separator" } : { kind: "item", title: i.text, run: i.action }));
    showMenu(entries, at?.x ?? lastContextMenu.x, at?.y ?? lastContextMenu.y);
    return;
  }
  const menu = await Menu.new({ items });
  await menu.popup(at ? new LogicalPosition(at.x, at.y) : undefined);
}

/** Native right-click menu for a navigator row (`null`: empty space = the root). */
async function showTreeMenu(entry: DirEntry | null) {
  const root = tree.rootPath;
  if (!root) return;
  const path = entry?.path ?? root;
  const isDir = entry?.is_dir ?? true;
  const dir = isDir ? path : path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
  const separator = { item: "Separator" as const };

  const items = [
    ...(isDir ? [] : [{ text: "Open", action: () => void guard(() => openPath(path)) }, separator]),
    { text: "New File…", action: () => void guard(() => tree.startCreate("file", dir)) },
    { text: "New Folder…", action: () => void guard(() => tree.startCreate("folder", dir)) },
    ...(isDir ? [] : [{ text: "Local History…", action: () => void guard(() => localHistory(path)) }]),
    separator,
    { text: isMac ? "Reveal in Finder" : "Show in File Manager", action: () => void guard(() => revealPath(path)) },
    ...(path === root
      ? []
      : [
          separator,
          { text: "Rename…", action: () => tree.startRename(path) },
          { text: "Move to Trash", action: () => void guard(() => tree.deletePath(path)) },
        ]),
  ];
  await popupMenu(items);
}

/** Where the last right-click was (a page-drawn context menu opens there). */
const lastContextMenu = { x: 0, y: 0 };
document.addEventListener(
  "contextmenu",
  (e) => {
    lastContextMenu.x = e.clientX;
    lastContextMenu.y = e.clientY;
  },
  true,
);

/** Open a Find in Workspace result and select the match. */
/**
 * Replace for the Find navigator. Files open in a tab are changed in the
 * editor (undoable; they show as Edited until saved); the rest are
 * rewritten on disk. Replace All asks first. Returns true if anything ran.
 */
async function replaceInWorkspace(request: ReplaceRequest): Promise<boolean> {
  const { targets, options, replacement } = request;
  const files = targets.length;
  if (request.scope === "all") {
    const closed = targets.filter((t) => !editor.find(t.path)).length;
    const what = `${request.results} ${request.results === 1 ? "result" : "results"} in ${files} ${files === 1 ? "file" : "files"}`;
    const choice = await message(
      `Replace ${what} with “${replacement}”?` +
        (closed ? `\n\n${closed} of these ${closed === 1 ? "file isn't" : "files aren't"} open and will be saved directly; this can't be undone with ⌘Z.` : ""),
      { title: "Replace All", kind: "warning", buttons: { ok: "Replace", cancel: "Cancel" } },
    );
    if (choice !== "Replace" && choice !== "Ok") return false;
  }
  const searchOptions = { query: options.query, case_sensitive: options.case_sensitive, whole_word: options.whole_word, regex: options.regex };
  const replaceOptions = { ...searchOptions, replacement };
  const onDisk: ReplaceTarget[] = [];
  let count = 0;
  for (const target of targets) {
    const buffer = editor.find(target.path);
    if (!buffer) {
      onDisk.push(target);
      continue;
    }
    const result = await invoke<{ text: string; count: number }>("replace_in_text", {
      text: buffer.state.doc.toString(),
      options: replaceOptions,
      lines: target.lines ?? null,
    });
    if (result.count) buffer.setText(result.text);
    count += result.count;
  }
  if (onDisk.length) {
    const done = await invoke<{ path: string; count: number; error: string | null }[]>("replace_in_files", {
      files: onDisk.map((t) => ({ path: t.path, lines: t.lines ?? null })),
      options: replaceOptions,
    });
    count += done.reduce((n, d) => n + d.count, 0);
    const failed = done.filter((d) => d.error);
    if (failed.length) {
      await message(failed.map((d) => `${baseName(d.path)}: ${d.error}`).join("\n"), {
        title: "Some files couldn't be changed",
        kind: "error",
      });
    }
  }
  refresh();
  return count > 0 || onDisk.length > 0;
}

async function openMatch({ path, line, col, colEnd }: MatchLocation) {
  await openPath(path);
  const buffer = editor.find(path);
  if (!buffer || editor.active !== buffer) return;
  const doc = buffer.state.doc;
  const l = doc.line(Math.min(line, doc.lines));
  editor.select(Math.min(l.from + col, l.to), Math.min(l.from + colEnd, l.to));
}

/** Open Quickly with an empty query: recent files, shown relative to the workspace. */
function quickOpenSuggestions(): QuickOpenItem[] {
  const root = tree.rootPath;
  return recentFiles().map((path) => ({
    path,
    relative: relativeTo(path, root) ?? path,
    indices: [],
  }));
}

/** Drain paths the OS asked us to open. Folders become the workspace. */
async function handleOpenRequests() {
  const requests = await takePendingOpens();
  const folder = requests.filter((r) => r.is_dir).pop();
  if (folder) await openWorkspace(folder.path);
  for (const file of requests.filter((r) => !r.is_dir)) await openPath(file.path);
}

/** React to another program changing an open file (Xcode-style). */
let resolvingConflict = false;
async function onDiskChange({ path, kind }: DiskChange) {
  const buffer = editor.find(path);
  if (!buffer) return;
  if (kind === "deleted") return buffer.setMissingOnDisk(true);
  if (kind === "restored") return buffer.setMissingOnDisk(false);
  if (buffer.image) return buffer.reloadImage();
  if (resolvingConflict) return;

  // No local edits: just pick up the new version (even in a background tab).
  // What was there stays in the local history.
  const keep = () => invoke("history_add", { path, text: buffer.state.doc.toString() }).catch((err) => console.warn(err));
  if (!buffer.hasEdits) {
    await keep();
    return buffer.reloadFromDisk(await readFile(path));
  }

  resolvingConflict = true;
  try {
    editor.activate(buffer);
    const choice = await message(
      `"${buffer.name}" has been modified by another application.\n\nDo you want to keep your version or revert to the version on disk?`,
      { title: "File Changed on Disk", kind: "warning", buttons: { ok: "Revert", cancel: "Keep My Version" } },
    );
    if ((choice === "Revert" || choice === "Ok") && editor.buffers.includes(buffer)) {
      await keep();
      buffer.reloadFromDisk(await readFile(path));
    }
  } finally {
    resolvingConflict = false;
  }
}

// ---------- Sidebar ----------

ui.toggleSidebar.innerHTML = icons.sidebar;
document.querySelector("#quick-open .qo-icon")!.innerHTML = icons.search;

type Pane = "project" | "git" | "find" | "issues";
const navTabs = [...document.querySelectorAll<HTMLButtonElement>(".nav-tab")];
const NAV_ICONS = { project: "folderOutline", git: "branch", find: "search", issues: "warning" } as const;
for (const tab of navTabs) tab.prepend(icon(NAV_ICONS[tab.dataset.pane as Pane]));

function showPane(pane: Pane) {
  for (const el of document.querySelectorAll<HTMLElement>(".nav-pane")) el.hidden = el.dataset.pane !== pane;
  for (const tab of navTabs) tab.classList.toggle("active", tab.dataset.pane === pane);
  localStorage.setItem("navigatorPane", pane);
}

/** Show a navigator pane, opening the sidebar if needed, and focus it. */
function focusPane(pane: Pane) {
  ui.app.classList.remove("sidebar-hidden");
  localStorage.setItem("sidebarHidden", "false");
  showPane(pane);
  if (pane === "project") tree.focus();
  else if (pane === "git") scm.focus();
  else if (pane === "issues") issueNavigator.focus();
  else {
    // Pre-fill with the editor's selection if it's a short single line.
    const state = editor.active?.state;
    const sel = state?.sliceDoc(state.selection.main.from, state.selection.main.to) ?? "";
    find.focus(sel && !sel.includes("\n") && sel.length < 200 ? sel : undefined);
  }
}

for (const tab of navTabs) tab.addEventListener("click", () => showPane(tab.dataset.pane as Pane));

ui.newFile.append(icon("newFile"));
ui.newFolder.append(icon("newFolder"));
ui.newFile.addEventListener("click", () => void guard(() => tree.startCreate("file")));
ui.newFolder.addEventListener("click", () => void guard(() => tree.startCreate("folder")));

function toggleSidebar() {
  const hidden = ui.app.classList.toggle("sidebar-hidden");
  localStorage.setItem("sidebarHidden", String(hidden));
}

function setSidebarWidth(px: number) {
  const width = Math.round(Math.min(Math.max(px, 200), 480));
  ui.app.style.setProperty("--sidebar-width", `${width}px`);
  return width;
}

ui.toggleSidebar.addEventListener("click", toggleSidebar);

ui.resizer.addEventListener("pointerdown", (down) => {
  ui.resizer.setPointerCapture(down.pointerId);
  ui.app.classList.add("resizing");
  const move = (e: PointerEvent) => localStorage.setItem("sidebarWidth", String(setSidebarWidth(e.clientX)));
  ui.resizer.addEventListener("pointermove", move);
  ui.resizer.addEventListener(
    "pointerup",
    () => {
      ui.resizer.removeEventListener("pointermove", move);
      ui.app.classList.remove("resizing");
    },
    { once: true },
  );
});

// ---------- Native menu ----------

const withActive = (fn: (buffer: Buffer) => unknown) => () => editor.active && fn(editor.active);

const menuActions: Record<string, () => unknown> = {
  new: () => editor.newUntitled(),
  open: openFileDialog,
  "open-folder": openFolderDialog,
  "clear-recent": clearRecent,
  save: withActive((b) => b.save()),
  "save-as": withActive((b) => b.saveAs()),
  "local-history": () => localHistory(),
  "close-tab": withActive((b) => editor.close(b)),
  "close-window": () => appWindow.close(), // goes through onCloseRequested below
  quit: () => appWindow.close(),
  undo: () => runEditor(undo),
  redo: () => runEditor(redo),
  find: () => runEditor(openSearchPanel),
  "find-replace": () => runEditor(openFindReplace),
  "replace-in-workspace": () => {
    focusPane("find");
    find.focusReplace();
  },
  "find-next": () => runEditor(findNext),
  "find-previous": () => runEditor(findPrevious),
  "goto-line": () => runEditor(gotoLine),
  settings: () => invoke("open_settings_window"),
  "user-snippets": () =>
    void guard(async () => {
      const file = await invoke<{ path: string; text: string }>("user_snippets", { create: true });
      await openPath(file.path);
    }),
  "toggle-comment": () => runEditor(toggleComment),
  "shift-left": () => runEditor(indentLess),
  "shift-right": () => runEditor(indentMore),
  "move-line-up": () => runEditor(moveLineUp),
  "move-line-down": () => runEditor(moveLineDown),
  fold: () => runEditor(foldCode),
  unfold: () => runEditor(unfoldCode),
  "fold-all": () => runEditor(foldAll),
  "unfold-all": () => runEditor(unfoldAll),
  "toggle-word-wrap": () => changeSettings({ wordWrap: !settings.wordWrap }),
  "font-bigger": () => changeSettings({ fontSize: settings.fontSize + 1 }),
  "font-smaller": () => changeSettings({ fontSize: settings.fontSize - 1 }),
  "font-reset": () => changeSettings({ fontSize: defaultSettings.fontSize }),
  "jump-to-definition": () => runEditor(jumpToDefinition),
  "edit-all-in-scope": () => void guard(editAllInScopeAcrossFiles),
  "re-indent": () => runEditor(indentSelection),
  "toggle-split": () => toggleSplit(),
  "toggle-explorer": () => explorer.toggle(),
  "toggle-preview": () => togglePreview(),
  "format-document": () =>
    runEditor((view) => {
      const change = formatChange(view.state);
      if (change) view.dispatch(change);
      return true;
    }),
  "find-references": () => findReferences(),
  "call-hierarchy": () => callHierarchy(),
  "rename-symbol": () => renameSymbol(),
  refactor: () => refactorMenu(),
  "extract-variable": () => runRefactoring("extract-variable"),
  "extract-function": () => runRefactoring("extract-function"),
  "inline-variable": () => runRefactoring("inline-variable"),
  "add-type-annotation": () => runRefactoring("add-type-annotation"),
  "document-items": () => showDocumentItems(),
  "next-issue": () => runEditor(nextDiagnostic),
  "previous-issue": () => runEditor(previousDiagnostic),
  build: () => runner.build(false),
  "clean-build": () => runner.clean(),
  "build-settings": () => editBuildSettings(),
  test: () => runner.test(),
  run: () => runProgram(),
  "run-arguments": () => runWithArguments(),
  "performance-notes": () => changeSettings({ performanceNotes: !settings.performanceNotes }),
  debug: () => runner.debug(),
  "standard-library": () => chooseLibrary(),
  packages: () => managePackages(),
  stop: () => (debugSession.active ? debugSession.terminate() : runner.stop()),
  "debug-continue": () => (debugSession.state === "running" ? debugSession.pause() : debugSession.continue()),
  "debug-step-over": () => debugSession.stepOver(),
  "debug-step-into": () => debugSession.stepInto(),
  "debug-step-out": () => debugSession.stepOut(),
  "toggle-breakpoint": () => runEditor(toggleBreakpoint),
  "clear-breakpoints": () => clearBreakpoints(),
  "add-watch": () => addWatch(),
  "toggle-console": () => panel.toggle("console"),
  "toggle-terminal": () => panel.toggle("terminal"),
  "toggle-sidebar": toggleSidebar,
  "show-project-navigator": () => focusPane("project"),
  "show-find-navigator": () => focusPane("find"),
  "show-source-control": () => focusPane("git"),
  "show-issue-navigator": () => focusPane("issues"),
  compare: () => compareWithHead(),
  "switch-branch": () => pickBranch(),
  "new-branch": () => pickBranch(true),
  "rename-branch": () => renameBranch(),
  "new-tag": () => createTag(),
  "command-palette": () => palette.show(),
  "git-merge": () => pickBranch("merge"),
  "git-rebase": () => pickBranch("rebase"),
  "git-commit": () => focusPane("git"),
  "git-pull": () => scm.sync("pull"),
  "git-push": () => scm.sync("push"),
  "git-fetch": () => scm.sync("fetch"),
  "git-stash": () => scm.stash(),
  "git-history": () => showHistory(false),
  "git-file-history": () => showHistory(true),
  "toggle-blame": () => toggleBlame(),
  "find-in-workspace": () => focusPane("find"),
  "open-quickly": () => quickOpen.show(),
  "next-tab": () => editor.cycle(1),
  "previous-tab": () => editor.cycle(-1),
  "toggle-agent": () => agent.toggle(),
  "new-project": () => newProject.show(),
  welcome: () => welcome.show(),
  // Windows' page-drawn menu: what the system's Edit and Window items do elsewhere.
  cut: () => document.execCommand("cut"),
  copy: () => document.execCommand("copy"),
  paste: () => pasteText(),
  "select-all": () => {
    if (editor.view.hasFocus) selectAll(editor.view);
    else document.execCommand("selectAll");
  },
  minimize: () => appWindow.minimize(),
  maximize: () => appWindow.toggleMaximize(),
};

/** Edit › Paste from the page's menu: the clipboard's text where the focus is. */
async function pasteText() {
  const text = await navigator.clipboard.readText();
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    active.setRangeText(text, active.selectionStart ?? 0, active.selectionEnd ?? 0, "end");
    active.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  const view = editor.view;
  view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input.paste" });
  view.focus();
}

/** Menu commands that act on the editor's text. */
const EDITOR_COMMANDS = new Set([
  "undo", "redo", "find", "find-next", "find-previous", "goto-line", "toggle-comment", "shift-left",
  "shift-right", "move-line-up", "move-line-down", "fold", "unfold", "fold-all", "unfold-all",
  "jump-to-definition", "next-issue", "previous-issue", "find-replace", "edit-all-in-scope", "re-indent",
  "format-document",
]);

void listen<string>("menu", (e) => runMenuCommand(e.payload));

/** A menu choice: from the native menu (`menu` event) or the page's (Windows' title bar). */
function runMenuCommand(id: string) {
  // ⌘Z etc. while typing in the terminal belong to the terminal, not the editor.
  if (EDITOR_COMMANDS.has(id) && $("bottom-panel").contains(document.activeElement)) return;
  // …and in the agent's message field, to the field.
  if (EDITOR_COMMANDS.has(id) && $("agent-panel").contains(document.activeElement)) {
    if (id === "undo" || id === "redo") document.execCommand(id);
    return;
  }
  if (id.startsWith("recent:")) return void guard(() => openRecent(id.slice("recent:".length)));
  void guard(() => menuActions[id]?.());
}

if (isWindows) titleBar = new TitleBar($("titlebar"), runMenuCommand);

// ---------- Command palette (⇧⌘P) ----------

const palette = new CommandPalette((id) => {
  // Editor commands act on the editor, which the palette's field had focus from.
  if (EDITOR_COMMANDS.has(id)) editor.view.focus();
  void guard(() => menuActions[id]?.());
});
void listen("open-requested", () => void guard(handleOpenRequests));
// The settings window's "Open settings.json" button.
void listen<string>("open-file", (e) => {
  void appWindow.setFocus();
  void guard(() => openPath(e.payload));
});
void listen<DiskChange>("file-changed-on-disk", (e) => void guard(() => onDiskChange(e.payload)));
void listen<WorkspaceChange>("workspace-changed", (e) => {
  void tree.refresh(e.payload.all ? "all" : e.payload.dirs);
});

// ---------- Git ----------

/** Where Git looks: the open folder, or else the open file's folder. */
function gitDir(): string | null {
  const file = editor.active?.path;
  return tree.rootPath ?? (file ? file.slice(0, Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"))) || "/" : null);
}

const git: GitState = new GitState(
  gitDir,
  () => {
    tree.redecorate();
    scm.render();
    renderGitStatus();
    void updateGitBases();
  },
);
const scm = new SourceControlView(git, {
  workspace: gitDir,
  open: (path) => void guard(() => openPath(path)),
  compare: (path) => void guard(() => compareWithHead(path)),
  compareCommit: (commit, file) => void guard(() => compareCommit(commit, file)),
  checkoutCommit: (commit) => void guard(() => checkoutRevision(commit.hash, commit.short)),
  branchFrom: (commit) => void guard(() => branchFromCommit(commit)),
  tagCommit: (commit) => void guard(() => createTag(commit.hash, commit.short)),
  cherryPick: (commit) => void guard(() => applyCommit("cherry-pick", commit)),
  revertCommit: (commit) => void guard(() => applyCommit("revert", commit)),
  newBranch: () => void guard(() => pickBranch(true)),
  switchTo: (name) => void guard(() => branchActions.switchTo(name)),
  confirm: async (text, title, yes) => {
    const choice = await message(text, { title, kind: "warning", buttons: { ok: yes, cancel: "Cancel" } });
    return choice === yes || choice === "Ok";
  },
  error: (text) => void message(text, { title: "Git", kind: "error" }),
  trash: (path) => trashPath(path),
  saveAll: async () => {
    await saveEditedFiles();
    return true;
  },
  hasConflictMarkers: async (path) => {
    const open = editor.find(path);
    const text = open ? open.state.doc.toString() : (await readFile(path).catch(() => null))?.text ?? "";
    return /^<<<<<<< /m.test(text) && /^>>>>>>> /m.test(text);
  },
});

/** Branch (and ahead / behind) in the status bar; change count on the navigator tab. */
function renderGitStatus() {
  const status = git.status;
  const item = $("status-git");
  item.hidden = !status;
  const badge = document.querySelector<HTMLElement>('.nav-tab[data-pane="git"] .nav-badge')!;
  badge.hidden = !status?.files.length;
  badge.textContent = String(status?.files.length ?? "");
  if (!status) return;
  const sync = `${status.ahead ? ` ↑${status.ahead}` : ""}${status.behind ? ` ↓${status.behind}` : ""}`;
  item.replaceChildren(icon("branch"), `${status.branch ?? status.commit ?? "detached"}${sync}`);
  item.title = `Source Control (⌘2)${status.upstream ? ` — tracking ${status.upstream}` : ""}`;
}
$("status-git").addEventListener("click", () => void guard(() => pickBranch()));
$("git-branch").addEventListener("click", () => void guard(() => pickBranch()));

/** Compare each open file with its last commit (the change bars). */
const gitBased = new WeakSet<Buffer>();
async function updateGitBases(only?: Buffer[]) {
  for (const buffer of only ?? editor.buffers) {
    gitBased.add(buffer);
    const path = buffer.path;
    const file = path ? git.file(path) : undefined;
    const tracked = !!path && !buffer.image && git.inRepo(path) && file?.index !== "?" && file?.index !== "A";
    const base = tracked && !buffer.large ? await invoke<string | null>("git_head_text", { path }) : null;
    if (editor.buffers.includes(buffer) && buffer.path === path) setGitBase(buffer, base);
  }
}
/** New tabs get their change bars when they first show up. */
function gitBasesForNewTabs() {
  const fresh = editor.buffers.filter((b) => !gitBased.has(b));
  if (fresh.length && git.status) void updateGitBases(fresh);
}

// ---------- Branches ----------

/** Unsaved edits would be lost to (or block) a branch switch: offer to save them first. */
async function saveBeforeSwitching(): Promise<boolean> {
  const edited = editor.buffers.filter((b) => b.path && b.hasEdits);
  if (!edited.length) return true;
  const names = edited.length === 1 ? `“${edited[0].name}” has` : `${edited.length} files have`;
  const choice = await message(`${names} unsaved changes. Save before switching branches?`, {
    title: "Switch Branch",
    kind: "warning",
    buttons: { ok: "Save and Switch", cancel: "Cancel" },
  });
  if (choice !== "Save and Switch" && choice !== "Ok") return false;
  await saveEditedFiles();
  return true;
}

const branchActions = {
  root: () => git.status?.root ?? null,
  switchTo: async (name: string) => {
    const root = git.status?.root;
    if (!root || !(await saveBeforeSwitching())) return;
    try {
      await invoke("git_switch", { root, name });
    } catch (err) {
      await message(String(err), { title: `Couldn't switch to ${name}`, kind: "error" });
    }
    await git.refresh();
  },
  merge: (name: string) => integrate("merge", name),
  rebase: (name: string) => integrate("rebase", name),
  rename: (name: string) => renameBranch(name),
  remove: (name: string) => deleteBranch(name),
  checkoutTag: (name: string) => checkoutRevision(name, name),
  deleteTag: (name: string) => deleteTag(name),
  pushTag: (name: string) => pushTag(name),
  create: async (name: string) => {
    const root = git.status?.root;
    if (!root || !(await saveBeforeSwitching())) return;
    try {
      await invoke("git_create_branch", { root, name, start: null });
    } catch (err) {
      await message(String(err), { title: "Couldn't create the branch", kind: "error" });
    }
    await git.refresh();
  },
};
const branchPicker = new BranchPicker(branchActions);

// ---------- Tags and past commits ----------

/** Look at a past commit or tag (not on a branch). */
async function checkoutRevision(rev: string, label: string) {
  const root = git.status?.root;
  if (!root) return;
  const choice = await message(
    `Check out ${label}?\n\nYou'll see the project as it was then, not on any branch. To keep working from there, create a branch; to come back, switch to a branch.`,
    { title: "Check Out", kind: "info", buttons: { ok: "Check Out", cancel: "Cancel" } },
  );
  if (choice !== "Check Out" && choice !== "Ok") return;
  if (!(await saveBeforeSwitching())) return;
  try {
    await invoke("git_checkout_detached", { root, rev });
  } catch (err) {
    await message(String(err), { title: `Couldn't check out ${label}`, kind: "error" });
  }
  await git.refresh();
}

async function branchFromCommit(commit: Commit) {
  const root = git.status?.root;
  if (!root) return;
  const answer = await prompt({ title: `New Branch from ${commit.short}`, placeholder: "Branch name", confirm: "Create Branch" });
  const name = answer ? branchNameFrom(answer.value) : "";
  if (!name || !(await saveBeforeSwitching())) return;
  try {
    await invoke("git_create_branch", { root, name, start: commit.hash });
  } catch (err) {
    await message(String(err), { title: "Couldn't create the branch", kind: "error" });
  }
  await git.refresh();
}

/** Tag a commit (default the current one); a message makes it an annotated tag. */
async function createTag(rev: string | null = null, label = "the current commit") {
  await git.refresh();
  const root = git.status?.root;
  if (!root) {
    await message("Open a folder that's a Git repository to tag it.", { title: "New Tag", kind: "info" });
    return;
  }
  const answer = await prompt({
    title: `Tag ${label}`,
    placeholder: "Tag name, e.g. v1.0",
    confirm: "Create Tag",
    checkbox: { label: "Add a message (annotated tag)", checked: false },
  });
  const name = answer?.value.trim();
  if (!name) return;
  let msg: string | null = null;
  if (answer!.checked) {
    const m = await prompt({ title: `Message for ${name}`, placeholder: "e.g. First release", confirm: "Create Tag" });
    if (!m) return;
    msg = m.value;
  }
  try {
    await invoke("git_create_tag", { root, name, rev, message: msg });
  } catch (err) {
    await message(String(err), { title: "Couldn't create the tag", kind: "error" });
  }
  await git.refresh();
  if (scm.history) void scm.history.show();
}

async function deleteTag(name: string) {
  const root = git.status?.root;
  if (!root) return;
  const choice = await message(`Delete the tag “${name}”?\n\nOnly this copy is deleted; a copy already pushed stays on the remote.`, {
    title: "Delete Tag",
    kind: "warning",
    buttons: { ok: "Delete", cancel: "Cancel" },
  });
  if (choice !== "Delete" && choice !== "Ok") return;
  await invoke("git_delete_tag", { root, name }).catch((e) => message(String(e), { title: "Couldn't delete the tag", kind: "error" }));
  await git.refresh();
}

async function pushTag(name: string) {
  const root = git.status?.root;
  if (!root) return;
  try {
    await invoke("git_push_tag", { root, name });
    await message(`Pushed “${name}” to origin.`, { title: "Push Tag", kind: "info" });
  } catch (err) {
    await message(String(err), { title: `Couldn't push ${name}`, kind: "error" });
  }
}

/** Rename a branch (default: the current one). */
async function renameBranch(name = git.status?.branch ?? null) {
  const root = git.status?.root;
  if (!root || !name) return;
  const answer = await prompt({ title: `Rename Branch “${name}”`, value: name, confirm: "Rename" });
  const to = answer ? branchNameFrom(answer.value) : "";
  if (!to || to === name) return;
  try {
    await invoke("git_rename_branch", { root, from: name, to });
  } catch (err) {
    await message(String(err), { title: "Couldn't rename the branch", kind: "error" });
  }
  await git.refresh();
}

/** Delete a local branch: asks, and asks again if its commits aren't merged anywhere. */
async function deleteBranch(name: string) {
  const root = git.status?.root;
  if (!root) return;
  const ask = (text: string, yes: string) =>
    message(text, { title: "Delete Branch", kind: "warning", buttons: { ok: yes, cancel: "Cancel" } }).then(
      (c) => c === yes || c === "Ok",
    );
  if (!(await ask(`Delete the branch “${name}”?`, "Delete"))) return;
  try {
    await invoke("git_delete_branch", { root, name, force: false });
  } catch (err) {
    if (!/not fully merged/i.test(String(err))) {
      await message(String(err), { title: "Couldn't delete the branch", kind: "error" });
    } else if (
      await ask(
        `“${name}” has commits that aren't in any other branch. Delete it anyway?\n\nThose commits will be lost (git can still recover them for a while with reflog).`,
        "Delete Anyway",
      )
    ) {
      await invoke("git_delete_branch", { root, name, force: true }).catch((e) =>
        message(String(e), { title: "Couldn't delete the branch", kind: "error" }),
      );
    }
  }
  await git.refresh();
}

/** Cherry-pick a commit onto the current branch, or revert it there. */
async function applyCommit(kind: "cherry-pick" | "revert", commit: Commit) {
  const root = git.status?.root;
  const current = git.status?.branch;
  if (!root) return;
  if (!current) {
    await message(`Switch to a branch first: you're not on one.`, { title: kind === "revert" ? "Revert" : "Cherry-Pick", kind: "info" });
    return;
  }
  const verb = kind === "revert" ? "Revert" : "Cherry-Pick";
  const question =
    kind === "revert"
      ? `Revert “${commit.subject}” (${commit.short})?\n\nThis adds a new commit to ${current} that undoes its changes; the original stays in the history.`
      : `Cherry-pick “${commit.subject}” (${commit.short}) onto ${current}?\n\nThis copies its changes into a new commit on ${current}.`;
  const choice = await message(question, { title: verb, kind: "info", buttons: { ok: verb, cancel: "Cancel" } });
  if (choice !== verb && choice !== "Ok") return;
  if (!(await saveBeforeSwitching())) return;
  let result: { conflicts: boolean; summary: string };
  try {
    result = await invoke(kind === "revert" ? "git_revert" : "git_cherry_pick", {
      root,
      hash: commit.hash,
      merge: commit.parents.length > 1,
    });
  } catch (err) {
    await message(String(err), { title: `Couldn't ${kind} ${commit.short}`, kind: "error" });
    await git.refresh();
    return;
  }
  await git.refresh();
  focusPane("git");
  scm.setMode("changes");
  scm.flash(
    result.conflicts
      ? `The ${kind} stopped on conflicts. Resolve them in the editor, mark them resolved, then Continue.`
      : kind === "revert"
        ? `Reverted ${commit.short} on ${current}.`
        : `Cherry-picked ${commit.short} onto ${current}.`,
  );
}

/** Open the branch picker (or say why not): to switch, create, or pick what to merge / rebase onto. */
async function pickBranch(mode: boolean | PickerMode = "switch") {
  await git.refresh();
  if (!git.status) {
    await message("Open a folder that's a Git repository to work with branches.", { title: "Branches", kind: "info" });
    return;
  }
  const m: PickerMode = mode === true ? "create" : mode === false ? "switch" : mode;
  if ((m === "merge" || m === "rebase") && !git.status.branch) {
    await message(`Switch to a branch first: you're not on one, so there's nothing to ${m} into.`, {
      title: m === "merge" ? "Merge" : "Rebase",
      kind: "info",
    });
    return;
  }
  await branchPicker.show(m);
}

/**
 * Merge `name` into the current branch, or rebase the current branch onto
 * it. Asks first; conflicts land in Source Control (banner + conflicts).
 */
async function integrate(kind: "merge" | "rebase", name: string) {
  const root = git.status?.root;
  const current = git.status?.branch;
  if (!root || !current) return;
  const question =
    kind === "merge"
      ? `Merge “${name}” into “${current}”?`
      : `Rebase “${current}” onto “${name}”?\n\nYour commits on ${current} that aren't on ${name} are replayed on top of it, so they get new hashes. Avoid rebasing commits you've already pushed and shared.`;
  const verb = kind === "merge" ? "Merge" : "Rebase";
  const choice = await message(question, { title: verb, kind: "info", buttons: { ok: verb, cancel: "Cancel" } });
  if (choice !== verb && choice !== "Ok") return;
  if (!(await saveBeforeSwitching())) return;
  let result: { conflicts: boolean; summary: string };
  try {
    result =
      kind === "merge"
        ? await invoke("git_merge", { root, branch: name, noFf: false })
        : await invoke("git_rebase", { root, onto: name });
  } catch (err) {
    await message(String(err), { title: `Couldn't ${kind} ${name}`, kind: "error" });
    await git.refresh();
    return;
  }
  await git.refresh();
  focusPane("git");
  scm.setMode("changes");
  if (result.conflicts) {
    scm.flash(`The ${kind} stopped on conflicts. Resolve them in the editor, mark them resolved, then Continue.`);
  } else if (/^Already up to date|^Current branch .* is up to date/.test(result.summary)) {
    scm.flash(`${current} is already up to date with ${name}.`);
  } else if (kind === "merge") {
    scm.flash(result.summary === "Fast-forward" ? `Fast-forwarded ${current} to ${name}.` : `Merged ${name} into ${current}.`);
  } else {
    scm.flash(`Rebased ${current} onto ${name}.`);
  }
}

// ---------- Side-by-side comparison ----------

const compare = new CompareView($("compare"), {
  settings: () => settings,
  closed: () => {
    editor.view.focus();
    refresh();
  },
});

/** Compare a file (default: the active one) with its last commit, side by side. */
async function compareWithHead(path = editor.active?.path) {
  if (!path) return;
  await openPath(path);
  const buffer = editor.find(path);
  if (!buffer) return;
  if (buffer.image) {
    await message("Images can't be compared.", { title: "Compare", kind: "info" });
    return;
  }
  await git.refresh();
  if (!git.inRepo(path)) {
    await message(`“${buffer.name}” isn't in a Git repository.`, { title: "Compare", kind: "info" });
    return;
  }
  const base = await invoke<string | null>("git_head_text", { path });
  compare.open(buffer, base ?? "", {
    left: base === null ? "Not in the last commit" : `${buffer.name} — Last Commit`,
    right: `${buffer.name} — Working Copy`,
  });
}
/** Earlier versions of a file (default: the active one), beside the text now. */
async function localHistory(path = editor.active?.path) {
  if (!path) return;
  await openPath(path);
  const buffer = editor.find(path);
  if (buffer && !buffer.image) await showLocalHistory(buffer, compare);
}
window.addEventListener("git-compare", () => void guard(() => compareWithHead()));

/** A file before and after a past commit, side by side (both read-only). */
async function compareCommit(commit: Commit, file: CommitFile) {
  const root = git.status?.root;
  if (!root) return;
  const at = async (rev: string, path: string) =>
    (await invoke<string | null>("git_file_at", { root, rev, path }).catch(() => null)) ?? "";
  const parent = commit.parents[0];
  const before = file.status === "A" || !parent ? "" : await at(parent, file.orig ?? file.path);
  const after = file.status === "D" ? "" : await at(commit.hash, file.path);
  const name = baseName(file.path);
  compare.openTexts(
    file.path,
    before,
    after,
    {
      left: file.status === "A" ? `${name} — new in ${commit.short}` : `${name} — before ${commit.short}`,
      right: file.status === "D" ? `${name} — deleted in ${commit.short}` : `${name} — ${commit.short}`,
    },
    editor.active,
  );
}

// ---------- Blame (Editor › Show Authors) ----------

let blameOn = false;
let blamedDoc: unknown = null;
let blameTimer: number | undefined;

/** Blame the active file (the editor's text, unsaved lines included). */
async function updateBlame(explicit = false) {
  const buffer = editor.active;
  if (!blameOn || !buffer?.path || buffer.large || buffer.image) return;
  blamedDoc = buffer.state.doc;
  try {
    const lines = await invoke<BlameLine[]>("git_blame", {
      path: buffer.path,
      contents: buffer.hasEdits ? buffer.state.doc.toString() : null,
    });
    if (editor.buffers.includes(buffer) && blameOn) setBlame(buffer, lines);
  } catch (err) {
    setBlame(buffer, null);
    // Say why only when asked for (not on every tab switch to, say, a new file).
    if (explicit) {
      blameOn = false;
      await message(String(err), { title: "Show Authors", kind: "info" });
    }
  }
}

function toggleBlame() {
  blameOn = !blameOn;
  if (blameOn) void updateBlame(true);
  else for (const b of editor.buffers) setBlame(b, null);
}

/** Follow edits and tab switches while blame is on. */
function syncBlame() {
  const buffer = editor.active;
  if (!blameOn || !buffer || buffer.state.doc === blamedDoc) return;
  window.clearTimeout(blameTimer);
  const fresh = !isBlameShown(buffer);
  blameTimer = window.setTimeout(() => void updateBlame(), fresh ? 0 : 600);
}

window.addEventListener("blame-open", (e) => {
  const info = (e as CustomEvent<BlameLine>).detail;
  const path = editor.active?.path;
  if (!path) return;
  const commit = { hash: info.hash, short: info.hash.slice(0, 7), subject: info.summary, body: "", author: info.author, email: "", date: info.date, refs: [], parents: [`${info.hash}^`] };
  void guard(() => compareCommit(commit, { path, orig: null, status: "M" }));
});

window.addEventListener("conflict-compare", (e) => {
  const d = (e as CustomEvent<{ ours: string; theirs: string; oursLabel: string; theirsLabel: string }>).detail;
  const path = editor.active?.path ?? "conflict.txt";
  compare.openTexts(path, d.ours, d.theirs, { left: `Current (${d.oursLabel})`, right: `Incoming (${d.theirsLabel})` }, editor.active);
});

/** Source Control › Show History (all) / Show File History (the open file). */
async function showHistory(file: boolean) {
  await git.refresh();
  if (!git.status) {
    await message("Open a folder that's a Git repository to see its history.", { title: "History", kind: "info" });
    return;
  }
  focusPane("git");
  scm.setMode("history");
  await scm.history.show(file ? (editor.active?.path ?? null) : null);
}

/** Follow the editor: close when another tab shows, pick up outside changes. */
let lastGitDir: string | null = null;
function syncGitWithEditor() {
  if (compare.isOpen && compare.shownOver !== editor.active) compare.close(false);
  else compare.syncFromBuffer();
  // Without a folder, Git follows the open file's repository.
  const dir = gitDir();
  if (dir !== lastGitDir) {
    lastGitDir = dir;
    git.refreshSoon(0);
  }
}

// ---------- Debugger ----------

/** Breakpoints by file (1-based lines and options), kept for closed files too. */
const breakpointStore = new Map<string, BreakpointLine[]>(
  (JSON.parse(localStorage.getItem("breakpoints") ?? "[]") as [string, (number | BreakpointLine)[]][]).map(([path, list]) => [
    path,
    list.map((b) => (typeof b === "number" ? { line: b } : b)), // before options: bare line numbers
  ]),
);
const saveBreakpoints = () =>
  localStorage.setItem("breakpoints", JSON.stringify([...breakpointStore].filter(([, lines]) => lines.length)));

onBreakpointsChanged((state) => {
  // The listener runs inside the update: find the buffer once it has settled.
  queueMicrotask(() => {
    const buffer = editor.buffers.find((b) => b.state === state) ?? (editor.view.state === state ? editor.active : null);
    if (!buffer?.path) return;
    breakpointStore.set(buffer.path, breakpointsOf(state));
    saveBreakpoints();
    void debugSession.updateBreakpoints(buffer.path, breakpointLines(state));
  });
});

restoreBreakpoints = (buffer) => {
  const saved = buffer.path ? breakpointStore.get(buffer.path) : undefined;
  if (!saved?.length) return;
  const doc = buffer.state.doc;
  buffer.dispatch({
    effects: setBreakpointsEffect.of(saved.filter((b) => b.line <= doc.lines).map(({ line, ...options }) => ({ from: doc.line(line).from, ...options }))),
  });
};

/** A breakpoint's options, by the debugger's path (any case and slash on Windows). */
function breakpointOptionsAt(path: string, line: number) {
  const key = pathKey(path);
  const buffer = editor.buffers.find((b) => b.path && pathKey(b.path) === key);
  const list = buffer ? breakpointsOf(buffer.state) : ([...breakpointStore].find(([p]) => pathKey(p) === key)?.[1] ?? []);
  return list.find((b) => b.line === line) ?? null;
}

/** Right-click in the breakpoint gutter: add or edit a breakpoint there. */
onBreakpointMenu((view, pos) => {
  const existing = breakpointAt(view.state, pos);
  const set = (options: BreakpointOptions) => view.dispatch({ effects: setBreakpointOptionsEffect.of({ from: pos, ...options }) });
  const askIgnore = async () => {
    const answer = await prompt({
      title: "Ignore how many times before stopping?",
      placeholder: "0 stops every time",
      value: String(existing?.ignore ?? ""),
      confirm: "Set",
    });
    if (!answer) return;
    const text = answer.value.trim();
    if (text && !/^\d+$/.test(text)) {
      await message(`“${text}” isn't a count: a whole number, like 3.`, { title: "Breakpoint", kind: "warning" });
      return;
    }
    set({ ...existing, ignore: text ? Number(text) : 0 });
  };
  const ask = async (kind: "condition" | "log") => {
    const answer = await prompt(
      kind === "condition"
        ? { title: "Stop only when", placeholder: "i == 3, p->x > 0 and done, name == \"x\"", value: existing?.condition ?? "", confirm: "Set Condition" }
        : { title: "Log message (doesn't stop)", placeholder: "i is {i}, p.x is {p.x}", value: existing?.log ?? "", confirm: "Set Logpoint" },
    );
    if (!answer) return;
    const problem = kind === "condition" && answer.value.trim() ? checkExpression(answer.value) : null;
    if (problem) {
      await message(`The condition isn't valid: ${problem}.`, { title: "Breakpoint", kind: "warning" });
      return;
    }
    set({ ...existing, [kind]: answer.value });
  };
  const items = existing
    ? [
        { text: existing.condition ? "Edit Condition…" : "Add Condition…", action: () => void guard(() => ask("condition")) },
        { text: existing.log ? "Edit Log Message…" : "Make Logpoint…", action: () => void guard(() => ask("log")) },
        { text: existing.ignore ? `Ignore ${existing.ignore}× Before Stopping…` : "Ignore Before Stopping…", action: () => void guard(() => askIgnore()) },
        ...(existing.condition || existing.log || existing.ignore
          ? [{ text: "Make Plain Breakpoint", action: () => set({}) }]
          : []),
        { item: "Separator" as const },
        { text: "Remove Breakpoint", action: () => view.dispatch({ effects: toggleBreakpointEffect.of(pos) }) },
      ]
    : [
        { text: "Add Breakpoint", action: () => view.dispatch({ effects: toggleBreakpointEffect.of(pos) }) },
        { text: "Add Conditional Breakpoint…", action: () => void guard(() => ask("condition")) },
        { text: "Add Logpoint…", action: () => void guard(() => ask("log")) },
      ];
  void popupMenu(items);
});

/** Debug › Add Watch…: the selection, or what's typed. */
async function addWatch() {
  const view = editor.view;
  const selected = view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to).trim();
  const answer = await prompt({ title: "Add Watch", placeholder: "p->x, values[i], count * 2", value: selected.includes("\n") ? "" : selected, confirm: "Add" });
  if (!answer?.value.trim()) return;
  const problem = checkExpression(answer.value);
  if (problem) {
    await message(`The expression isn't valid: ${problem}.`, { title: "Add Watch", kind: "warning" });
    return;
  }
  panel.show("debug");
  debugPanel.addWatch(answer.value);
}
for (const buffer of editor.buffers) restoreBreakpoints(buffer);

function clearBreakpoints() {
  for (const buffer of editor.buffers) {
    if (breakpointLines(buffer.state).length) buffer.dispatch({ effects: setBreakpointsEffect.of([]) });
  }
  for (const path of breakpointStore.keys()) void debugSession.updateBreakpoints(path, []);
  breakpointStore.clear();
  saveBreakpoints();
}

/** The program's classes and enums, from the compiler's symbols (last check). */
function debugTypes(): TypeSource {
  const run = checker.lastSymbols ?? (editor.active ? compilerRun(editor.active.state).run : null);
  const definitions = run?.definitions ?? [];
  const layout = (kind: string, name: string): Layout | null =>
    (definitions.find((d) => d.kind === kind && d.name === name)?.layout as Layout | undefined) ?? null;
  return {
    classLayout: (name) => layout("class", name),
    enumLayout: (name) => layout("enum", name),
    enumVariants: (name) => {
      if (!definitions.some((d) => d.kind === "enum" && d.name === name)) return null;
      return definitions
        .filter((d) => d.kind === "enumerator" && d.container === name)
        .map((d) => {
          // "Num(i32) = 0" / "Red = 0"
          const m = /^\w+(?:\((.*)\))?\s*=\s*(-?\d+)$/.exec(d.signature ?? "");
          return { name: d.name, value: m ? Number(m[2]) : 0, carries: m?.[1] ?? null };
        });
    },
  };
}

/** Where the execution point is shown now. */
let executionBuffer: Buffer | null = null;

const debugSession = new DebugSession({
  start: () => invoke("debug_start"),
  request: (command, args) => invoke("debug_request", { command, arguments: args }),
  stop: () => invoke("debug_stop"),
  listen: (handler) => listen<DebugEvent>("debug-event", (e) => handler(e.payload)),
  breakpoints: () => {
    const all = new Map([...breakpointStore].map(([path, list]) => [path, list.map((b) => b.line)]));
    for (const b of editor.buffers) if (b.path && isFractalFile(b.path)) all.set(b.path, breakpointLines(b.state));
    return new Map([...all].filter(([, lines]) => lines.length));
  },
  setUnverified: (path, lines) => {
    const buffer = editor.find(path);
    if (buffer) buffer.dispatch({ effects: setUnverifiedEffect.of(lines) });
  },
  showExecution: (path, line) => {
    if (executionBuffer && editor.buffers.includes(executionBuffer)) executionBuffer.dispatch({ effects: setExecutionLine.of(null) });
    executionBuffer = null;
    if (!path || !line) return;
    void guard(async () => {
      await openMatch({ path, line, col: 0, colEnd: 0 });
      const buffer = editor.find(path);
      if (!buffer) return;
      executionBuffer = buffer;
      buffer.dispatch({ effects: [setExecutionLine.of(line), EditorView.scrollIntoView(buffer.state.doc.line(Math.min(line, buffer.state.doc.lines)).from, { y: "center" })] });
    });
  },
  output: (text, kind) => {
    const normalized = text.replace(/\r?\n/g, "\r\n");
    output.write(kind === "stderr" ? `\x1b[31m${normalized}\x1b[0m` : kind === "info" ? `\x1b[2m${normalized}\x1b[0m` : normalized);
  },
  types: debugTypes,
  breakpointOptions: (path, line) => breakpointOptionsAt(path, line),
  changed: () => {
    debugPanel.render();
    const badge = $("debug-badge");
    badge.hidden = debugSession.state !== "stopped";
    badge.textContent = "●";
    refresh();
  },
});
const debugPanel = new DebugPanel(
  debugSession,
  (watches) => localStorage.setItem("watches", JSON.stringify(watches)),
  (problem) => void message(problem, { title: "Can't set the value", kind: "warning" }),
);
void debugSession.setWatches(JSON.parse(localStorage.getItem("watches") ?? "[]") as string[]);
isDebugging = () => debugSession.active;

/** Run a debug build in the debugger; resolves when the session ends. */
async function debugProgram(program: string, cwd: string, map: DebugMap | null) {
  const allowed = await invoke<boolean | null>("debug_permission").catch(() => null);
  if (allowed === false) {
    output.line(
      "\x1b[33mmacOS asks an administrator to approve debugging each time (Developer Tools access is off). To allow it for your account, run: sudo DevToolsSecurity -enable\x1b[0m",
    );
  }
  panel.show("debug");
  const ended = debugSession.ended();
  await debugSession.launch(program, cwd, map);
  await ended;
}

// ---------- Errors and warnings per file, in the navigator ----------

const projectIssues = new ProjectIssues({
  root: () => tree.rootPath,
  buffers: () => editor.buffers,
  settings: () => settings,
  read: async (path) => (await readFile(path).catch(() => null))?.text ?? null,
  project: () => workspaceProject,
  checkProject: (project) => checker.checkProjectSoon(project),
  changed: () => {
    tree.redecorate();
    issueNavigator.render();
    renderProjectIssueCount();
    lastIssues = ""; // the toolbar count includes the whole project
    refresh();
  },
});

const issueNavigator = new IssueNavigator({
  issues: () => projectIssues.all(),
  root: () => tree.rootPath,
  note: () =>
    !tree.rootPath && !editor.buffers.some((b) => isFractalFile(b.path))
      ? "Open a folder or a Fractal file to see its issues."
      : settings.fractalDiagnostics === "off"
        ? "Checking is off (Settings › Fractal)."
        : null,
  open: (path, line, col) => void guard(() => openMatch({ path, line, col, colEnd: col })),
  explain: (code) => void showExplanation(code, settings.fractalCompiler),
  fix: (path, line) => askClaudeToFix(path, line),
});

/** The total on the Issue navigator's tab. */
function renderProjectIssueCount() {
  const { errors, warnings } = projectIssues.totals();
  const badge = document.querySelector<HTMLElement>(".nav-badge.issues")!;
  badge.hidden = errors + warnings === 0;
  badge.textContent = String(errors || warnings);
  badge.classList.toggle("warnings-only", !errors);
}
/** Which files are open: when it changes, closed files need a background check. */
let openSet = "";
function syncProjectIssues() {
  projectIssues.update();
  const now = editor.buffers.map((b) => b.path).join("\n");
  if (now !== openSet) {
    openSet = now;
    projectIssues.scanSoon();
  }
}

gitReady = true;
void listen("repo-changed", () => {
  git.refreshSoon(300);
  // Files changed on disk (build_config.json may have too).
  void lookUpWorkspaceProject().then(() => projectIssues.scanSoon());
  refreshProjectSymbols();
  if (blameOn) {
    blamedDoc = null; // a commit changes the authors
    syncBlame();
  }
});
window.addEventListener("focus", () => git.refreshSoon(0));

// Files and folders dragged in from Finder open like "Open With…".
const dropOverlay = $("drop-overlay");
// Images dropped on the agent panel go with the next message instead.
let dragPaths: string[] = [];
void getCurrentWebview().onDragDropEvent((e) => {
  const drag = e.payload;
  if (drag.type === "enter") dragPaths = drag.paths;
  const toAgent =
    (drag.type === "enter" || drag.type === "over" || drag.type === "drop") &&
    dragPaths.length > 0 &&
    dragPaths.every((p) => /\.(png|jpe?g|gif|webp)$/i.test(p)) &&
    agent.contains(drag.position.x / devicePixelRatio, drag.position.y / devicePixelRatio);
  agent.setDropTarget(toAgent && drag.type !== "drop");
  dropOverlay.hidden = toAgent || !(drag.type === "enter" || drag.type === "over");
  if (drag.type === "drop" && toAgent) {
    void appWindow.setFocus();
    void agent.attachPaths(drag.paths);
  } else if (drag.type === "drop" && drag.paths.length) {
    void appWindow.setFocus();
    void guard(() => invoke("open_dropped", { paths: drag.paths }));
  }
});

// ⌘P also opens Open Quickly (the menu item owns ⇧⌘O, as in Xcode).
document.addEventListener(
  "keydown",
  (e) => {
    if ((isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      if (quickOpen.visible) quickOpen.hide();
      else quickOpen.show();
    }
  },
  { capture: true },
);

ui.statusLineEnding.addEventListener("click", () => editor.active?.toggleLineEnding());
ui.statusChecker.addEventListener("click", () => void invoke("open_settings_window"));
ui.activityIssues.addEventListener("click", () => focusPane("issues"));
ui.runButton.append(icon("play"));
ui.debugButton.append(icon("bug"));
ui.stopButton.append(icon("stop"));
ui.runButton.addEventListener("click", () => void guard(() => runProgram()));
ui.debugButton.addEventListener("click", () => void guard(() => runner.debug()));
ui.stopButton.addEventListener("click", () => void guard(() => (debugSession.active ? debugSession.terminate() : runner.stop())));

const togglePanelButton = $("toggle-panel");
togglePanelButton.append(icon("panel"), "Console");
togglePanelButton.addEventListener("click", () => panel.toggle());
panel.onChange((_, visible) => togglePanelButton.classList.toggle("on", visible));

void appWindow.onCloseRequested(async (event) => {
  try {
    if (!(await editor.confirmCloseAll())) return event.preventDefault();
    await agent.shutdown(); // save the conversation and stop Claude Code
  } catch (err) {
    // e.g. a save failed: keep the window open and say why.
    event.preventDefault();
    await message(String(err), { title: "Fractal Editor", kind: "error" });
  }
});

// ---------- Crash recovery ----------

/** Offer to restore unsaved changes left by a run that didn't exit cleanly. */
async function offerRecovery() {
  const recovered = await listRecovered();
  if (recovered.length === 0) return;

  const names = recovered.map((r) => baseName(r.snapshot.path));
  const what =
    names.length === 1
      ? `"${names[0]}" had unsaved changes`
      : `${names.length} documents had unsaved changes:\n\n${names.map((n) => `• ${n}`).join("\n")}`;
  const choice = await message(`Fractal Editor quit unexpectedly while ${what}\n\nDo you want to restore them?`, {
    title: "Restore Unsaved Changes",
    kind: "warning",
    buttons: { ok: "Restore", cancel: "Don't Restore" },
  });
  if (choice !== "Restore" && choice !== "Ok") return discardRecovered(null);

  // Oldest first, so the most recently edited document ends up in front.
  for (const { source, snapshot } of [...recovered].reverse()) {
    const path = snapshot.path;
    let buffer = path ? editor.find(path) : undefined;
    let missing = false;
    if (buffer) {
      editor.activate(buffer);
    } else if (path) {
      const disk = await readFile(path).catch(() => null);
      missing = disk === null;
      buffer = editor.open(path, disk, isLarge(snapshot.text.length));
    } else {
      buffer = editor.newUntitled();
    }
    buffer.restore(snapshot, missing);
    await discardRecovered(source);
  }
}

// ---------- Startup ----------

/** Reopen last session's tabs; files that are gone are skipped quietly. */
async function restoreSession() {
  const session = loadSession();
  for (const path of session.tabs) {
    if (isImageFile(path)) {
      if ((await fileSize(path).catch(() => null)) !== null) editor.openImage(path);
      continue;
    }
    const file = await readFile(path).catch(() => null);
    if (file) editor.open(path, file, isLarge(file.text.length));
  }
  const active = session.active ? editor.find(session.active) : undefined;
  if (active) editor.activate(active);
}

async function start() {
  ui.app.classList.toggle("sidebar-hidden", localStorage.getItem("sidebarHidden") === "true");
  showPane(localStorage.getItem("navigatorPane") === "find" ? "find" : "project");
  setSidebarWidth(Number(localStorage.getItem("sidebarWidth")) || 260);
  syncRecentMenu();
  applyAppearance(settings);
  configFiles.add(
    await watchSettings(applySettings, (error) => void message(error, { title: "Settings", kind: "error" })),
  );
  // The user's snippets (snippets.json), now and whenever it's saved.
  const loadSnippets = async (report: boolean) => {
    const file = await invoke<{ path: string; text: string }>("user_snippets", { create: false }).catch(() => null);
    if (!file) return;
    configFiles.add(file.path);
    const { snippets, error } = parseSnippets(file.text);
    setUserSnippets(snippets);
    if (error && report) void message(error, { title: "User Snippets", kind: "error" });
  };
  void loadSnippets(false);
  void listen("snippets-changed", () => void loadSnippets(true));
  refresh();

  const workspace = localStorage.getItem("workspace");
  if (workspace) {
    // The folder may have moved or been deleted since last launch.
    await openWorkspace(workspace).catch(() => openWorkspace(null));
  }
  // Without a folder, bring back the last folder-less conversation.
  if (!tree.rootPath) await agent.workspaceChanged();
  agent.restoreVisibility();
  await restoreSession();
  await guard(offerRecovery);
  // Files/folders passed by the OS open on top of the restored session.
  await guard(handleOpenRequests);

  sessionReady = true;
  refresh();
  startSnapshots(editor);
  // No files came back (even if a folder did): offer to start something.
  if (WelcomeScreen.showAtLaunch && editor.buffers.length === 0) welcome.show();
}

void guard(start);
