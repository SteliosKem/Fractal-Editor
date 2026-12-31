// Stands in for the Rust backend so the real frontend can run in a browser
// (Playwright). Opens one Fractal file whose check reports an error, and
// fakes a shell for the terminal.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { defaultSettings } from "../src/settings";

export const SOURCE = "<define>\nfn main(): i32 {\n    let x: i32 = 5;\n    return undefinedName;\n}\n<!define>\n";

interface TestHooks {
  /** Options of each Find in Workspace. */
  searches: unknown[];
  /** Change settings, as saving settings.json does. */
  settings(patch: object): Promise<void>;
  agentStarts: unknown[];
  dialogs: string[];
  agentSent: Record<string, any>[];
  /** Everything written to the terminal (keystrokes). */
  terminalWrites: string[];
  /** Emit an app event, e.g. a menu command: emit("menu", "undo"). */
  emit: typeof emit;
  /** Make the fake compiler fail with an error, or the program never exit. */
  buildFails: boolean;
  programHangs: boolean;
  /** Commands run in the Output pane, and files saved. */
  commands: string[][];
  saved: string[];
  /** Compiler Explorer requests: what was on. */
  explores: { optimize: boolean; regalloc: boolean; boundsChecks: boolean; contracts: boolean }[];
  /** Single-file checks, and whole-project checks (their overlay paths). */
  fileChecks: number;
  projectChecks: string[][];
  /** Debug Adapter Protocol requests the editor sent: [command, arguments]. */
  debugRequests: [string, any][];
  /** The project's "Std" as the editor set it (fractal_project_set_std). */
  stdSet: boolean[];
  /** Build settings the editor saved (fractal_project_configure), and Clean Build Folder requests. */
  configured: { architecture: string | null; std: boolean | null }[];
  cleans: { root: string | null; file: string | null }[];
  /** Package changes asked for (fractal_packages_change): [action, what, rev]. */
  packageChanges: (string | null)[][];
  /** Files renamed (rename_path): [from, to]. */
  renamed: [string, string][];
  /** Window buttons pressed (minimize, toggle_maximize, close). */
  windowCalls: string[];
}
const hooks: TestHooks = {
  terminalWrites: [],
  agentStarts: [],
  dialogs: [],
  agentSent: [],
  emit,
  buildFails: false,
  programHangs: false,
  commands: [],
  saved: [],
  explores: [],
  fileChecks: 0,
  projectChecks: [],
  debugRequests: [],
  stdSet: [],
  configured: [],
  cleans: [],
  packageChanges: [],
  renamed: [],
  windowCalls: [],
  searches: [],
  settings: (patch) => emit("settings-changed", { ...defaultSettings, ...patch }),
};

/** The app's 32 × 32 icon. */
const LOGO =
  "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";

/** The menu as menu_tree describes it on Windows (a part of the real one). */
const MENU_TREE = [
  {
    kind: "submenu",
    title: "File",
    items: [
      { kind: "item", id: "new", title: "New File", shortcut: "CmdOrCtrl+N", enabled: true },
      { kind: "separator" },
      { kind: "submenu", title: "Open Recent", items: [{ kind: "item", id: "clear-recent", title: "Clear Menu", shortcut: null, enabled: true }] },
      { kind: "item", id: "close-window", title: "Close Window", shortcut: "CmdOrCtrl+Shift+W", enabled: true },
    ],
  },
  {
    kind: "submenu",
    title: "Edit",
    items: [
      { kind: "item", id: "undo", title: "Undo", shortcut: "CmdOrCtrl+Z", enabled: true },
      { kind: "separator" },
      { kind: "item", id: "copy", title: "Copy", shortcut: "CmdOrCtrl+C", enabled: true },
      { kind: "item", id: "find-in-workspace", title: "Find in Workspace…", shortcut: "CmdOrCtrl+Shift+F", enabled: true },
    ],
  },
  {
    kind: "submenu",
    title: "View",
    items: [
      { kind: "item", id: "toggle-console", title: "Show Console", shortcut: "CmdOrCtrl+Shift+Y", enabled: true },
      { kind: "item", id: "zoom-in", title: "Zoom In", shortcut: "CmdOrCtrl+=", enabled: false },
    ],
  },
];

// ---------- A fake debugger (lldb-dap) for main.frc ----------
// main.frc (SOURCE): line 3 `let x: i32 = 5;`, line 4 `return undefinedName;`.
const DEBUG_MAP = {
  version: 1,
  functions: [
    {
      name: "main",
      symbol: "_main",
      file: "/p/main.frc",
      line: 2,
      variables: [{ name: "x", type: "i32", line: 3, offset: -4, size: 4, indirect: false }],
    },
  ],
  globals: [],
};
const RBP = 0x7000;
/** The program's memory: x = 5 at [rbp - 4]; everything else is 0. */
const debugMemory = new Map<number, number>([[RBP - 4, 5]]);
let debugLine = 0;
let launched: (() => void) | null = null;
let debugBreakpoints: number[] = [];
const debugEvent = (event: string, body: object = {}) =>
  setTimeout(() => void emit("debug-event", { session: 1, event, body }), 10);

function debugRequest(command: string, args: any): unknown {
  hooks.debugRequests.push([command, args]);
  switch (command) {
    case "launch":
      debugEvent("initialized");
      return new Promise<object>((resolve) => (launched = () => resolve({})));
    case "setBreakpoints":
      if (args.source.path === "/p/main.frc") debugBreakpoints = args.breakpoints.map((b: { line: number }) => b.line);
      return { breakpoints: args.breakpoints.map((b: { line: number }) => ({ verified: b.line !== 1, line: b.line })) };
    case "configurationDone":
      launched?.();
      if (debugBreakpoints.length) {
        debugLine = debugBreakpoints.filter((l) => l !== 1)[0] ?? debugBreakpoints[0]; // line 1 isn't placed
        debugEvent("stopped", { reason: "breakpoint", threadId: 1 });
      } else {
        debugEvent("exited", { exitCode: 0 });
        debugEvent("terminated");
      }
      return {};
    case "stackTrace":
      return {
        stackFrames: [
          { id: 1, name: "main.While1", line: debugLine, source: { path: "/p/main.frc" } },
          { id: 2, name: "start", line: 0 },
        ],
      };
    case "evaluate":
      return { result: "0x" + RBP.toString(16) };
    case "writeMemory": {
      const address = Number(args.memoryReference);
      [...atob(args.data)].forEach((c, i) => debugMemory.set(address + i, c.charCodeAt(0)));
      return { bytesWritten: atob(args.data).length };
    }
    case "readMemory": {
      const address = Number(args.memoryReference);
      const bytes = new Uint8Array(args.count);
      for (let i = 0; i < args.count; i++) bytes[i] = debugMemory.get(address + i) ?? 0;
      return { address: args.memoryReference, data: btoa(String.fromCharCode(...bytes)) };
    }
    case "next":
      debugLine++;
      debugEvent("stopped", { reason: "step", threadId: 1 });
      return {};
    case "continue":
      debugEvent("output", { category: "stdout", output: "Hello from the debugger\n" });
      debugEvent("exited", { exitCode: 3 });
      debugEvent("terminated");
      return {};
    default:
      return {};
  }
}

/** With __e2eProject: /q is a Fractal project (main file app.frc, plus square.frc). */
const isProject = () => !!(window as { __e2eProject?: boolean }).__e2eProject;
const PROJECT_BASE = { root: "/q", sourceDir: "/q/src", mainFile: "/q/src/app.frc", name: "app" };
/** The project's "Std" (build_config.json): off until the editor turns it on. */
let projectStd = false;
let projectArchitecture = "x86_64-intel-win";
const project = () => ({ ...PROJECT_BASE, std: projectStd, architecture: projectArchitecture, buildDir: "/q/build/intermediate", packages: projectPackages.length ? JSON.stringify(projectPackages) : null });
/** The project's packages; adding vec brings base, which it needs. */
let projectPackages: { name: string; git: string; rev: string | null; commit: string; neededBy: string | null; fetched: boolean; files: { path: string; text: string }[] }[] = [];

/** A small standard library, like the compiler's std/. */
const STD_FILES = [
  { path: "/fake/std/c.frc", text: "<external>\nfn printf(format: str, ...): i32;\n<!external>\n" },
  { path: "/fake/std/std.frc", text: "<define>\n// Prints `text` and a newline.\nfn println(text: str) {\n    printf(\"%s\\n\", text);\n}\n<!define>\n" },
  {
    path: "/fake/std/collections.frc",
    text:
      "<define>\n// A growable list of any type.\nclass List<T> {\n    private count: i64 = 0;\n\n    // Adds `value` at the end.\n    public push(value: T) {\n        count += 1;\n    }\n\n" +
      "    public size(): i64 {\n        return count;\n    }\n}\n<!define>\n",
  },
];
const PROJECT_FILES: Record<string, string> = {
  "/q/src/app.frc": "let v = Vec { x: 3 };\nreturn square(v.x);\n",
  "/q/src/square.frc":
    "expects(x: i32): i32;\n\n<define>\nclass Vec {\n    public x: i32 = 0;\n    public y: i64 = 0;\n}\n<!define>\n\nreturn undefinedName;\n",
};
(window as unknown as { __test: TestHooks }).__test = hooks;

let opened = false;
type Sink = { onmessage: (data: ArrayBuffer) => void };
let shell: Sink | null = null;
let shellId = 0;
let nextId = 1;
let line = "";
const encoder = new TextEncoder();
const sendTo = (sink: Sink | null, text: string) => sink?.onmessage(encoder.encode(text).buffer as ArrayBuffer);
const send = (text: string) => sendTo(shell, text);
/** The PTY session ends (as Rust reports it). */
const exit = (id: number, code: number | null) => setTimeout(() => void emit("terminal-exit", { id, code }), 20);

/** Fake compiler and program, run in the Output pane. */
function runCommand(id: number, sink: Sink, command: string[]) {
  hooks.commands.push(command);
  if (command[0] === "/fake/Fractal") {
    if (hooks.buildFails) {
      setTimeout(() => {
        sendTo(sink, "\x1b[91mError\x1b[0m: Undefined name 'undefinedName'\r\nmain.frc 4:11:  return undefinedName;\r\n");
        exit(id, 1);
      }, 20);
    } else exit(id, 0);
    return;
  }
  setTimeout(() => sendTo(sink, "Hello from Fractal!\r\n"), 20);
  if (!hooks.programHangs) exit(id, 0);
}

const SAMPLE_TREE = [
  ["build", true, true],
  ["src", true, false],
  ["build_config.json", false, false],
  ["main.frc", false, false],
  ["math.frc", false, false],
  ["README.md", false, false],
  ["runtime.c", false, false],
  ["runtime.h", false, false],
  ["notes.txt", false, false],
  ["logo.png", false, false],
  [".gitignore", false, false],
].map(([name, is_dir, ignored]) => ({ name, path: `/p/${name}`, is_dir, ignored }));

/** Saved agent conversations; kept in sessionStorage so a reload (a "restart") finds them. */
const conversations: Record<string, { id: string; workspace: string | null; title: string; updatedAt: number; data: string }> =
  JSON.parse(sessionStorage.getItem("e2eConversations") ?? "{}");

const OTHER = "<define>\n// uses undefinedName too\nfn f(): i32 { return undefinedName; }\n<!define>\n";

/** Literal, line-by-line search (what the real search does for plain text). */
function searchLines(text: string, query: string, caseSensitive: boolean) {
  const norm = (s: string) => (caseSensitive ? s : s.toLowerCase());
  return text.split("\n").flatMap((line, i) => {
    const ranges: [number, number][] = [];
    for (let at = norm(line).indexOf(norm(query)); at >= 0; at = norm(line).indexOf(norm(query), at + query.length))
      ranges.push([at, at + query.length]);
    return ranges.length ? [{ line: i + 1, col: ranges[0][0], col_end: ranges[0][1], preview: line, ranges }] : [];
  });
}

function replaceLines(text: string, query: string, replacement: string, caseSensitive: boolean, lines: number[] | null) {
  let count = 0;
  const flags = caseSensitive ? "g" : "gi";
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  const out = text.split("\n").map((line, i) =>
    lines && !lines.includes(i + 1) ? line : line.replace(pattern, () => (count++, replacement)),
  );
  return { text: out.join("\n"), count };
}

/** main.frc as last committed: line 4 differs from SOURCE. */
const HEAD_SOURCE = SOURCE.replace("return undefinedName;", "return 0;");
const CONFLICTED = "<define>\nfn main(): i32 {\n<<<<<<< HEAD\n    return 0;\n=======\n    return 1;\n>>>>>>> feature\n}\n<!define>\n";
let gitOperation: { kind: string; incoming: string; message: string } | null = null;
const gitBranches = ["main", "feature/login"];
const gitTags = [{ name: "v0.1", commit: "c2c2c2c", annotated: true, message: "First release", date: 1_700_000_200 }];
const gitStashes: { message: string; date: number }[] = [];
const gitRepo = {
  root: "/p",
  branch: "main",
  commit: "abc1234",
  upstream: "origin/main",
  ahead: 1,
  behind: 0,
  files: [
    (window as { __e2eConflict?: boolean }).__e2eConflict
      ? { path: "/p/main.frc", orig: null, index: "U", worktree: "U" }
      : { path: "/p/main.frc", orig: null, index: ".", worktree: "M" },
    { path: "/p/README.md", orig: null, index: "A", worktree: "." },
    { path: "/p/notes.txt", orig: null, index: "?", worktree: "?" },
  ],
};

/** File contents written by the app or the fake agent (others read as SOURCE). */
let currentSettings = { ...defaultSettings };
const files: Record<string, string> = { ...((window as { __e2eFiles?: Record<string, string> }).__e2eFiles ?? {}) };
if ((window as { __e2eConflict?: boolean }).__e2eConflict) {
  files["/p/main.frc"] = CONFLICTED;
  gitOperation = { kind: "merge", incoming: "feature", message: "Merge branch 'feature'" };
}

/** Fake Claude Code: reads main.frc, streams a reply, asks to edit, finishes. */
let agent: { onmessage: (line: string) => void } | null = null;
let agentAnswer: ((behavior: string) => void) | null = null;
const agentSay = (message: object) => agent?.onmessage(JSON.stringify(message));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const delta = (text: string) => ({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, parent_tool_use_id: null });
async function agentTurn() {
  const assistant = (block: object) => agentSay({ type: "assistant", message: { content: [block] }, parent_tool_use_id: null });
  const result = (id: string, content: string) =>
    agentSay({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] }, parent_tool_use_id: null });
  await pause(30);
  assistant({ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/p/main.frc" } });
  result("t1", "<define>\nfn main(): i32 { ... }");
  agentSay({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null });
  for (const part of ["`undefinedName` is never ", "declared. I'll return **x** instead:"]) {
    agentSay(delta(part));
    await pause(20);
  }
  assistant({ type: "text", text: "`undefinedName` is never declared. I'll return **x** instead:" });
  const input = { file_path: "/p/main.frc", old_string: "    return undefinedName;", new_string: "    return x;" };
  assistant({ type: "tool_use", id: "t2", name: "Edit", input });
  const behavior = await new Promise<string>((resolve) => {
    agentAnswer = resolve;
    agentSay({
      type: "control_request",
      request_id: "perm-1",
      request: { subtype: "can_use_tool", tool_name: "Edit", input, tool_use_id: "t2", permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] },
    });
  });
  agentAnswer = null;
  if (behavior === "allow") {
    // Like Claude Code: write the file, report its text from before.
    const original = files["/p/main.frc"] ?? SOURCE;
    files["/p/main.frc"] = original.replace(input.old_string, input.new_string);
    agentSay({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "The file /p/main.frc has been updated." }] },
      parent_tool_use_id: null,
      tool_use_result: { filePath: "/p/main.frc", oldString: input.old_string, newString: input.new_string, originalFile: original },
    });
  }
  else agentSay({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "The user denied this action.", is_error: true }] }, parent_tool_use_id: null });
  assistant({ type: "text", text: behavior === "allow" ? "Fixed — `main` now returns `x`.\n\n- Removed the undefined name\n- Build with ⌘B" : "OK, I left the file unchanged." });
  agentSay({ type: "result", subtype: "success", is_error: false, duration_ms: 4200, total_cost_usd: 0.012, num_turns: 3, session_id: "fake-session" });
}

/** A turn where Claude asks two questions (AskUserQuestion), then says what it heard. */
async function agentQuestionTurn() {
  const input = {
    questions: [
      { question: "Which loop should the sample use?", header: "Loop", multiSelect: false, options: [{ label: "while", description: "A condition" }, { label: "for", description: "A counter" }] },
      { question: "Which checks should run?", header: "Checks", multiSelect: true, options: [{ label: "Types", description: "" }, { label: "Bounds", description: "" }] },
    ],
  };
  await pause(30);
  agentSay({ type: "assistant", message: { content: [{ type: "tool_use", id: "q1", name: "AskUserQuestion", input }] }, parent_tool_use_id: null });
  const behavior = await new Promise<string>((resolve) => {
    agentAnswer = resolve;
    agentSay({ type: "control_request", request_id: "ask-1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input, tool_use_id: "q1" } });
  });
  agentAnswer = null;
  agentSay({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "q1", content: behavior === "allow" ? "Your questions have been answered." : "The user declined." }] }, parent_tool_use_id: null });
  agentSay({ type: "assistant", message: { content: [{ type: "text", text: "Thanks." }] }, parent_tool_use_id: null });
  agentSay({ type: "result", subtype: "success", is_error: false, duration_ms: 900, num_turns: 2, session_id: "fake-session" });
}

mockWindows("main");
mockIPC(
  (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "update_settings":
        currentSettings = { ...currentSettings, ...(a.patch as object) };
        void emit("settings-changed", currentSettings);
        return currentSettings;
      case "get_settings":
        return { settings: defaultSettings, path: "/tmp/settings.json", error: null };
      case "take_pending_opens":
        if (opened) return [];
        opened = true;
        if ((window as { __e2eEmpty?: boolean }).__e2eEmpty) return []; // a launch with nothing to open
        if (isProject()) {
          Object.assign(files, PROJECT_FILES);
          return [{ path: "/q", is_dir: true }, { path: "/q/src/app.frc", is_dir: false }];
        }
        if ((window as { __e2eFiles?: object }).__e2eFiles)
          return Object.keys((window as unknown as { __e2eFiles: object }).__e2eFiles).map((path) => ({ path, is_dir: false }));
        // With __e2eTree set (screenshots), also open /p as the workspace.
        return [
          ...((window as { __e2eTree?: boolean }).__e2eTree ? [{ path: "/p", is_dir: true }] : []),
          { path: "/p/main.frc", is_dir: false },
        ];
      case "file_size":
        return SOURCE.length; // also: "the build produced the program"
      case "read_file":
        if (isProject() && a.path === "/q/build_config.json") {
          return { text: JSON.stringify({ Name: "app", SourcePath: "src", BuildPath: "build", Architecture: projectArchitecture, Std: projectStd }), encoding: "utf8", line_ending: "lf" };
        }
        return { text: files[String(a.path)] ?? SOURCE, encoding: "utf8", line_ending: "lf" };
      case "fractal_project":
        return isProject() && String(a.path).startsWith("/q") ? project() : null;
      case "fractal_project_set_std":
        projectStd = Boolean(a.enabled);
        hooks.stdSet.push(projectStd);
        return project();
      case "fractal_std_library":
        return STD_FILES;
      case "fractal_project_configure":
        hooks.configured.push({ architecture: a.architecture ?? null, std: a.std ?? null });
        if (a.architecture) projectArchitecture = String(a.architecture);
        if (typeof a.std === "boolean") projectStd = a.std;
        return project();
      case "fractal_packages":
        return projectPackages;
      case "fractal_packages_change": {
        hooks.packageChanges.push([String(a.action), (a.what as string) ?? null, (a.rev as string) ?? null]);
        if (a.action === "remove") {
          projectPackages = [];
          return "Removed base (only vec needed it).\nRemoved vec.";
        }
        if (a.action === "fetch") return projectPackages.map((p) => `${p.name} ${p.commit.slice(0, 10)}`).join("\n");
        if (!String(a.what).includes("vec")) throw `Couldn't clone it from ${a.what}:\nfatal: repository not found`;
        projectPackages = [
          { name: "vec", git: String(a.what), rev: (a.rev as string) ?? null, commit: "1a2b3c4d5e6f7890", neededBy: null, fetched: true, files: [{ path: "/q/packages/vec/src/vec.frc", text: "<define>\n/// Twice n.\nfn vec_twice(n: i64): i64 { return n * 2; }\n<!define>\n" }] },
          { name: "base", git: "https://example.com/base.git", rev: null, commit: "99887766554433", neededBy: "vec", fetched: true, files: [] },
        ];
        return "Pinned base at 9988776655 (needed by vec).\nAdded vec (1a2b3c4d5e).";
      }
      case "fractal_clean_build":
        hooks.cleans.push({ root: a.root ?? null, file: a.file ?? null });
        return a.root ? "/q/build/intermediate" : null;
      case "fractal_explain":
        if (String(a.code).toUpperCase() !== "E0010") throw "The compiler has no explanation for " + a.code + ".";
        return { code: "E0010", title: "Undefined name", explanation: "The name isn't a variable, parameter or function that can be seen here.\n\n    let total = count + 1;   // 'count' isn't defined" };
      case "check_fractal_project": {
        // The whole project: an error in each file that has `undefinedName`.
        const overlays = (a.overlays ?? []) as { path: string; text: string }[];
        hooks.projectChecks.push(overlays.map((o) => o.path));
        const textOf = (path: string) => overlays.find((o) => o.path === path)?.text ?? files[path] ?? "";
        const result = Object.keys(PROJECT_FILES).map((path) => {
          const lines = textOf(path).split("\n");
          const line = lines.findIndex((l) => l.includes("undefinedName"));
          // Without the standard library, println is unknown.
          const printLine = projectStd ? -1 : lines.findIndex((l) => l.includes("println("));
          return {
            path,
            diagnostics: [
              ...(line < 0 ? [] : [{ severity: "error", message: "Undefined name 'undefinedName'", line: line + 1, col: lines[line].indexOf("undefinedName"), len: 13 }]),
              ...(printLine < 0 ? [] : [{ severity: "error", message: "Undefined name 'println'", line: printLine + 1, col: lines[printLine].indexOf("println"), len: 7 }]),
            ],
          };
        });
        // Symbols like the compiler's --symbols: each known word refers to its definition.
        const definitions = [
          { id: 0, kind: "class", name: "Vec", place: { path: "/q/src/square.frc", line: 4, col: 6, len: 3 }, layout: { size: 16, alignment: 8, fields: [{ name: "x", type: "i32", offset: 0, size: 4 }, { name: "y", type: "i64", offset: 8, size: 8 }] } },
          { id: 1, kind: "field", name: "x", type: "i32", container: "Vec", place: { path: "/q/src/square.frc", line: 5, col: 11, len: 1 } },
          { id: 2, kind: "file", name: "square", type: "i32", signature: "square(x: i32): i32", place: { path: "/q/src/square.frc", line: 1, col: 0, len: 7 } },
          { id: 3, kind: "local", name: "v", type: "Vec", doc: "The vector we square.", place: { path: "/q/src/app.frc", line: 1, col: 4, len: 1 } },
        ];
        const words: Record<string, { definition: number; type?: string }> = { Vec: { definition: 0 }, x: { definition: 1, type: "i32" }, square: { definition: 2, type: "i32" }, v: { definition: 3, type: "Vec" } };
        const symbolFiles = Object.keys(PROJECT_FILES).map((path) => {
          const names: { line: number; col: number; len: number; definition: number; type?: string }[] = [];
          textOf(path).split("\n").forEach((text, i) => {
            for (const m of text.matchAll(/[A-Za-z_]\w*/g)) {
              const known = words[m[0]];
              const own = definitions[known?.definition ?? -1]?.place;
              if (!known || (own.path === path && own.line === i + 1 && own.col === m.index)) continue;
              if (path.endsWith("square.frc") && m[0] === "x" && i === 0) continue; // the parameter x
              names.push({ line: i + 1, col: m.index!, len: m[0].length, ...known });
            }
          });
          return { path, names };
        });
        return {
          compiler: "/fake/Fractal", problem: null, failure: null, files: result, general: [],
          success: result.every((f) => !f.diagnostics.length),
          symbols: { definitions, files: symbolFiles },
        };
      }
      case "check_fractal": {
        // The fake compiler: an error per `undefinedName`, a warning per `// warn`.
        hooks.fileChecks++;
        const text = String(a.text ?? "");
        const diagnostics = [
          ...(text.includes("undefinedName") ? [{ severity: "error", message: "Undefined name 'undefinedName'", line: 4, col: 11, len: 13, code: "E0010" }] : []),
          ...[...text.matchAll(/\/\/ warn/g)].map(() => ({ severity: "warning", message: "Unused value", line: 1, col: 0, len: 1 })),
          // --performance-notes: each malloc.
          ...(currentSettings.performanceNotes && text.includes("malloc")
            ? [{ severity: "hint", stage: "codegen", message: "This allocates memory on every turn of a loop", line: text.slice(0, text.indexOf("malloc")).split("\n").length, col: 0, len: 6 }]
            : []),
        ];
        return { compiler: "/fake/Fractal", diagnostics, failure: null, problem: null };
      }
      case "fractal_explore": {
        // Fake codegen: a block per `fn name` with `; line N` markers like the
        // compiler's: one per body line (a "; spill" line without register allocation).
        const text = String(a.text ?? "");
        const options = a.options as (typeof hooks.explores)[number];
        hooks.explores.push(options);
        if (isProject() && String(a.path ?? "").startsWith("/q/src/")) {
          // The whole project: each file's code is a function (main for app.frc),
          // its markers name the file (`; line N square.frc`).
          const path = String(a.path);
          const overlays = (a.overlays ?? []) as { path: string; text: string }[];
          const textOf = (p: string) => (p === path ? text : (overlays.find((o) => o.path === p)?.text ?? files[p] ?? ""));
          const marker = path.slice("/q/src/".length);
          const broken = Object.keys(PROJECT_FILES).find((p) => textOf(p).includes("undefinedName"));
          if (broken) {
            const line = textOf(broken).split("\n").findIndex((l) => l.includes("undefinedName")) + 1;
            const here = broken === path;
            return {
              compiler: "/fake/Fractal", problem: null, failure: null, success: false, asm: null, ir: null, registers: null,
              diagnostics: here ? [{ severity: "error", message: "Undefined name 'undefinedName'", line, col: 7, len: 13 }] : [],
              markerFile: marker,
              elsewhere: here ? null : `${broken.slice("/q/src/".length)}:${line}: Undefined name 'undefinedName'`,
            };
          }
          let asm = "section .text\n";
          for (const p of Object.keys(PROJECT_FILES)) {
            const name = p.endsWith("app.frc") ? "main" : "square";
            const file = p.slice("/q/src/".length);
            asm += `global _${name}\n_${name}:\n`;
            let inDefine = false;
            textOf(p).split("\n").forEach((line, i) => {
              if (line.startsWith("<define>")) inDefine = true;
              if (!inDefine && line.trim() && !line.startsWith("expects")) asm += `    ; line ${i + 1} ${file}\n    nop ; ${line.trim()}\n`;
              if (line.startsWith("<!define>")) inDefine = false;
            });
            asm += "    ret\n";
          }
          return {
            compiler: "/fake/Fractal", problem: null, failure: null, success: true, asm,
            ir: "fn main():\n    return 0\n\nfn square(t0.x:i32):\n    return t0.x", registers: "fn main: t0=rax\nfn square: t0.x=rdi",
            diagnostics: [], markerFile: marker, elsewhere: null,
          };
        }
        if (text.includes("undefinedName")) {
          return {
            compiler: "/fake/Fractal", problem: null, failure: null, success: false, asm: null, ir: null, registers: null,
            diagnostics: [{ severity: "error", message: "Undefined name 'undefinedName'", line: 4, col: 11, len: 13 }],
          };
        }
        const names = [...text.matchAll(/fn (\w+)\(/g)].map((m) => m[1]);
        const spill = options.regalloc ? "" : "    mov [rbp - 4], edi ; spill\n";
        let asm = "section .text\n";
        let inFunction = false;
        text.split("\n").forEach((line, i) => {
          const fn = /^fn (\w+)\(/.exec(line);
          if (fn) {
            asm += `global _${fn[1]}\n_${fn[1]}:\n    ; line ${i + 1}\n    push rbp\n${spill}`;
            inFunction = true;
          } else if (inFunction && line.trim() === "}") {
            asm += "    ret\n";
            inFunction = false;
          } else if (inFunction && line.trim()) {
            asm += `    ; line ${i + 1}\n    nop ; ${line.trim()}\n`;
          }
        });
        asm += "section .data\n";
        const ir = names.map((n) => `fn ${n}():\n    return 0`).join("\n\n");
        const registers = names.map((n) => `fn ${n}: t0=rbx`).join("\n");
        return { compiler: "/fake/Fractal", problem: null, failure: null, success: true, asm, ir, registers, diagnostics: [] };
      }
      case "rename_path": {
        // A file renamed in place (the project's sources move with it).
        const from = String(a.path);
        const to = from.slice(0, from.lastIndexOf("/") + 1) + String(a.name);
        if (to in files || to in PROJECT_FILES) throw `“${a.name}” already exists.`;
        for (const store of [files, PROJECT_FILES]) {
          if (!(from in store)) continue;
          store[to] = store[from];
          delete store[from];
        }
        hooks.renamed.push([from, to]);
        return to;
      }
      case "list_dir":
        if (a.path === "/q") return [{ name: "build_config.json", path: "/q/build_config.json", is_dir: false, ignored: false }, { name: "src", path: "/q/src", is_dir: true, ignored: false }];
        if (a.path === "/q/src") return Object.keys(PROJECT_FILES).sort().map((path) => ({ name: path.slice(7), path, is_dir: false, ignored: false }));
        return a.path === "/p" ? SAMPLE_TREE : [];
      case "list_recovered":
        return [];
      case "find_fractal_compiler":
        return { path: "/fake/Fractal", problem: null, missing: [], tests: true, runs_files: true };
      case "debug_permission":
        return true;
      case "debug_start":
        return { session: 1, capabilities: { supportsConfigurationDoneRequest: true, supportsWriteMemoryRequest: true } };
      case "debug_request":
        return debugRequest(String(a.command), a.arguments);
      case "debug_stop":
        debugEvent("terminated");
        return null;
      case "fractal_build_dir":
        files["/cache/builds/main/main.debug.json"] = JSON.stringify(DEBUG_MAP); // what `-g` writes
        {
          const report = (window as { __e2eReport?: object }).__e2eReport; // what `test --report` writes
          if (report) files["/cache/builds/main/test-report.json"] = JSON.stringify(report);
        }
        return "/cache/builds/main";
      case "read_image":
        if (!String(a.path).endsWith("logo.png")) throw "Couldn't read it";
        return { mediaType: "image/png", data: LOGO, size: atob(LOGO).length };
      case "open_url":
        hooks.commands.push(`open ${a.url}`);
        return null;
      case "history_versions": // newest first
        return [
          { id: 3, time: Date.now(), source: "saved", size: 1 },
          { id: 2, time: Date.now() - 300_000, source: "autoSaved", size: 1 },
          { id: 1, time: Date.now() - 86_400_000 * 3, source: "before", size: 1 },
        ];
      case "history_text":
        return a.id === 3 ? files[String(a.path)] : a.id === 2 ? "let undefinedName = 2;\n" : "// the first version\n";
      case "write_file":
        hooks.saved.push(String(a.path));
        files[String(a.path)] = String(a.contents);
        return null;
      case "terminal_kill":
        exit(Number(a.id), null);
        return null;
      // Commands (build, run) go to the Output pane; otherwise a fake shell
      // that echoes what's typed and "runs" a line on Enter.
      case "terminal_spawn": {
        const id = nextId++;
        if (Array.isArray(a.command)) {
          runCommand(id, a.onData as Sink, a.command as string[]);
          return id;
        }
        shell = a.onData as Sink;
        shellId = id;
        setTimeout(() => send("fake-shell$ "), 10);
        return id;
      }
      case "conversations_list":
        return Object.values(conversations)
          .filter((c) => c.workspace === (a.workspace ?? null))
          .sort((x, y) => y.updatedAt - x.updatedAt)
          .map(({ data: _data, ...summary }) => summary);
      case "conversation_load":
        return conversations[String(a.id)]?.data ?? null;
      case "conversation_save":
        conversations[String(a.id)] = {
          id: String(a.id),
          workspace: (a.workspace as string | null) ?? null,
          title: String(a.title),
          updatedAt: Date.now(),
          data: String(a.data),
        };
        sessionStorage.setItem("e2eConversations", JSON.stringify(conversations));
        return null;
      case "conversation_delete":
        delete conversations[String(a.id)];
        sessionStorage.setItem("e2eConversations", JSON.stringify(conversations));
        return null;
      case "default_project_location":
        return "/Users/me/Documents";
      case "suggest_project_name":
        return "MyProject";
      case "create_project":
        hooks.commands.push(`create ${a.parent}/${a.name}${a.git ? " +git" : ""}`);
        return { folder: `${a.parent}/${a.name}`, mainFile: `${a.parent}/${a.name}/src/${a.name}.frc`, gitProblem: null };
      // A fake repository at /p (only when the tree test opens /p).
      case "git_status":
        return String(a.dir) === "/p" ? { ...gitRepo, files: gitRepo.files.map((f) => ({ ...f })) } : null;
      case "git_head_text":
        return String(a.path) === "/p/main.frc" ? HEAD_SOURCE : null;
      case "git_stage":
        hooks.commands.push(`git stage ${(a.paths as string[]).join(" ")}`);
        for (const f of gitRepo.files)
          if ((a.paths as string[]).includes(f.path) && f.index === "U") {
            f.index = "M";
            f.worktree = ".";
          } else if ((a.paths as string[]).includes(f.path)) {
            f.index = f.index === "?" ? "A" : f.worktree === "." ? f.index : f.worktree;
            f.worktree = ".";
          }
        return null;
      case "git_unstage":
        for (const f of gitRepo.files) if ((a.paths as string[]).includes(f.path)) [f.index, f.worktree] = [".", f.index];
        return null;
      case "git_branches":
        return {
          current: gitRepo.branch,
          local: gitBranches.map((name, i) => ({ name, upstream: null, ahead: 0, behind: 0, gone: false, date: 1_700_000_000 - i, subject: "work" })),
          remote: [{ name: "origin/experiment", upstream: null, ahead: 0, behind: 0, gone: false, date: 1_600_000_000, subject: "try" }],
        };
      case "git_switch": {
        const name = String(a.name);
        hooks.commands.push(`git switch ${name}`);
        const local = name.replace(/^origin\//, "");
        if (!gitBranches.includes(local)) gitBranches.push(local);
        gitRepo.branch = local;
        return null;
      }
      case "git_delete_branch": {
        const name = String(a.name);
        if (name === "main" && !a.force) throw "the branch 'main' is not fully merged.";
        hooks.commands.push(`git branch ${a.force ? "-D" : "-d"} ${name}`);
        gitBranches.splice(gitBranches.indexOf(name), 1);
        return null;
      }
      case "git_rename_branch":
        hooks.commands.push(`git branch -m ${a.from} ${a.to}`);
        gitBranches[gitBranches.indexOf(String(a.from))] = String(a.to);
        if (gitRepo.branch === a.from) gitRepo.branch = String(a.to);
        return null;
      case "git_tags":
        return gitTags;
      case "git_create_tag":
        hooks.commands.push(`git tag ${a.name} ${String(a.rev ?? "HEAD").slice(0, 2)}${a.message ? ` -m ${a.message}` : ""}`);
        gitTags.unshift({ name: String(a.name), commit: String(a.rev ?? "c3").slice(0, 7), annotated: !!a.message, message: String(a.message ?? ""), date: 1_700_000_400 });
        return null;
      case "git_delete_tag":
        hooks.commands.push(`git tag -d ${a.name}`);
        gitTags.splice(gitTags.findIndex((t) => t.name === a.name), 1);
        return null;
      case "git_push_tag":
        hooks.commands.push(`git push tag ${a.name}`);
        return null;
      case "git_checkout_detached":
        {
          // The fake hashes are "c2000…"; their short form in the fake log is "c2c2c2c".
          const short = String(a.rev).startsWith("c") ? String(a.rev).slice(0, 2).repeat(4).slice(0, 7) : String(a.rev);
          hooks.commands.push(`git checkout --detach ${short}`);
          gitRepo.branch = null as unknown as string;
          gitRepo.commit = short;
        }
        return null;
      case "git_revert":
      case "git_cherry_pick":
        hooks.commands.push(`${cmd === "git_revert" ? "git revert" : "git cherry-pick"} ${String(a.hash).slice(0, 2)}`);
        return { conflicts: false, summary: "" };
      case "git_merge":
        hooks.commands.push(`git merge ${a.branch}`);
        return { conflicts: false, summary: "Fast-forward" };
      case "git_rebase":
        hooks.commands.push(`git rebase ${a.onto}`);
        gitOperation = { kind: "rebase", incoming: "abc1234", message: "" };
        gitRepo.files = [{ path: "/p/main.frc", orig: null, index: "U", worktree: "U" }];
        return { conflicts: true, summary: "" };
      case "git_previous_branch":
        return "main";
      case "git_create_branch":
        hooks.commands.push(`git create ${a.name}`);
        gitBranches.push(String(a.name));
        gitRepo.branch = String(a.name);
        return null;
      case "workspace_files":
        if (isProject()) return Object.keys(PROJECT_FILES);
        if ((window as { __e2eTree?: boolean }).__e2eTree) {
          // The sample project: main.frc (open), math.frc and src/util.frc (closed).
          files["/p/math.frc"] ??= "<define>\nfn m(): i32 { return 1; } // warn\n<!define>\n";
          files["/p/src/util.frc"] ??= SOURCE;
          return ["/p/main.frc", "/p/math.frc", "/p/src/util.frc"];
        }
        return Object.keys(files).filter((f) => f.endsWith(".frc"));
      case "menu_tree":
        return MENU_TREE;
      case "plugin:window|minimize":
      case "plugin:window|toggle_maximize":
      case "plugin:window|close":
        hooks.windowCalls.push(cmd.slice("plugin:window|".length));
        return null;
      case "plugin:window|is_maximized":
        return false;
      case "menu_commands":
        return [
          { id: "find-in-workspace", title: "Find in Workspace", path: ["Edit"], shortcut: "CmdOrCtrl+Shift+F", enabled: true },
          { id: "toggle-sidebar", title: "Toggle Navigator", path: ["View"], shortcut: "CmdOrCtrl+0", enabled: true },
          { id: "toggle-console", title: "Show Console", path: ["View"], shortcut: "CmdOrCtrl+Shift+Y", enabled: true },
          { id: "git-pull", title: "Pull", path: ["Source Control"], shortcut: null, enabled: true },
          { id: "compare", title: "Compare with Last Commit", path: ["Source Control"], shortcut: "Alt+Shift+CmdOrCtrl+Enter", enabled: true },
        ];
      case "git_operation":
        return gitOperation;
      case "git_operation_action":
        hooks.commands.push(`git ${a.kind} --${a.action}`);
        gitOperation = null;
        return null;
      case "git_blame": {
        const lines = String(files[String(a.path)] ?? SOURCE).split("\n").slice(0, -1);
        return lines.map((_, i) => ({
          hash: (i < 2 ? "c1" : "c3").padEnd(40, "0"),
          author: i < 2 ? "Ann" : "Bob",
          date: i < 2 ? 1_600_000_000 : 1_700_000_000,
          summary: i < 2 ? "First" : "Return the answer",
        }));
      }
      case "git_stashes":
        return gitStashes.map((s, index) => ({ ...s, index }));
      case "git_stash_push":
        hooks.commands.push(`git stash push ${a.message}${a.untracked ? " +untracked" : ""}`);
        gitStashes.unshift({ message: `On ${gitRepo.branch}: ${a.message}`, date: Math.floor(Date.now() / 1000) });
        gitRepo.files = [];
        return null;
      case "git_stash_action":
        hooks.commands.push(`git stash ${a.action} ${a.index}`);
        if (a.action !== "apply") gitStashes.splice(Number(a.index), 1);
        return null;
      case "git_log": {
        const all = [
          { hash: "c3".padEnd(40, "0"), short: "c3c3c3c", subject: "Return the answer", body: "", author: "Ann", email: "ann@x", date: 1_700_000_300, refs: ["HEAD -> main", "origin/main"], parents: ["c2".padEnd(40, "0")] },
          { hash: "c2".padEnd(40, "0"), short: "c2c2c2c", subject: "Add a variable", body: "", author: "Bob", email: "bob@x", date: 1_700_000_200, refs: ["tag: v0.1"], parents: ["c1".padEnd(40, "0")] },
          { hash: "c1".padEnd(40, "0"), short: "c1c1c1c", subject: "First", body: "", author: "Ann", email: "ann@x", date: 1_700_000_100, refs: [], parents: [] },
        ];
        hooks.commands.push(`git log ${a.path ?? "all"}${a.rev ? ` @${a.rev}` : ""}`);
        return Number(a.skip) > 0 ? [] : all;
      }
      case "git_commit_files":
        return [{ path: "/p/main.frc", orig: null, status: "M" }];
      case "git_file_at":
        return String(a.rev).startsWith("c3") ? HEAD_SOURCE : SOURCE.replace("return undefinedName;", "return 1;");
      case "git_commit":
        hooks.commands.push(`git commit ${a.message}`);
        gitRepo.files = gitRepo.files.filter((f) => f.index === "." || f.index === "?");
        gitRepo.ahead += 1;
        return `def5678 ${a.message}`;
      // Open Quickly / @-mentions over the two files.
      case "quick_open": {
        const query = String(a.query).toLowerCase();
        return ["/p/main.frc", "/p/other.frc"]
          .filter((path) => path.slice(3).includes(query))
          .map((path) => ({ path, relative: path.slice(3), indices: [] }));
      }
      case "agent_find":
        return { path: "/fake/claude", problem: null };
      case "agent_start":
        agent = a.onLine as { onmessage: (line: string) => void };
        hooks.agentStarts.push(a.options);
        setTimeout(() => agentSay({ type: "system", subtype: "init", session_id: "fake-session", model: "claude-opus-5-5", slash_commands: ["compact", "context", "init", "fractal-check", "__internal"] }), 10);
        return 1;
      case "agent_send": {
        const message = JSON.parse(String(a.line));
        hooks.agentSent.push(message);
        if (message.type === "user") void (/^Ask me/.test(typeof message.message.content === "string" ? message.message.content : message.message.content.at(-1)?.text ?? "") ? agentQuestionTurn() : agentTurn());
        if (message.type === "control_response") agentAnswer?.(message.response.response.behavior);
        return null;
      }
      case "agent_stop":
        agentSay({ type: "_exit", code: null, stderr: "" });
        return null;
      case "terminal_write": {
        if (Number(a.id) !== shellId) return null;
        const data = String(a.data);
        hooks.terminalWrites.push(data);
        if (data === "\r") {
          send(`\r\nran: ${line}\r\nfake-shell$ `);
          line = "";
        } else {
          line += data;
          send(data);
        }
        return null;
      }
      // Find in Workspace over two files: main.frc (or its unsaved text) and other.frc.
      case "search_workspace": {
        hooks.searches.push(a.options);
        const o = a.options as { query: string; case_sensitive: boolean };
        const unsaved = (a.unsaved ?? {}) as Record<string, string>;
        const disk: Record<string, string> = {
          "/p/main.frc": files["/p/main.frc"] ?? SOURCE,
          "/p/other.frc": files["/p/other.frc"] ?? OTHER,
        };
        const found = Object.entries(disk)
          .map(([path, text]) => ({ path, relative: path.slice(3), matches: searchLines(unsaved[path] ?? text, o.query, o.case_sensitive) }))
          .filter((f) => f.matches.length);
        const id = Number(a.id);
        setTimeout(() => {
          void emit("search-results", { id, files: found });
          void emit("search-done", { id, files: found.length, matches: found.reduce((n, f) => n + f.matches.length, 0), truncated: false, cancelled: false });
        }, 10);
        return null;
      }
      case "replace_in_text": {
        const o = a.options as { query: string; replacement: string; case_sensitive: boolean };
        return replaceLines(String(a.text), o.query, o.replacement, o.case_sensitive, a.lines as number[] | null);
      }
      case "replace_in_files": {
        const o = a.options as { query: string; replacement: string; case_sensitive: boolean };
        return (a.files as { path: string; lines: number[] | null }[]).map(({ path, lines }) => {
          const before = files[path] ?? (path === "/p/other.frc" ? OTHER : SOURCE);
          const { text, count } = replaceLines(before, o.query, o.replacement, o.case_sensitive, lines);
          files[path] = text;
          hooks.commands.push(`replace ${path} ${count}`);
          return { path, count, error: null };
        });
      }
      case "plugin:dialog|message":
        hooks.dialogs.push(String(a.message));
        if (a.title === "Replace All") return "Replace";
        // Confirm these; other questions are answered "Cancel".
        return ["Delete Branch", "Check Out", "Delete Tag", "Merge", "Rebase", "Revert", "Cherry-Pick"].includes(String(a.title))
          ? "Ok"
          : null;
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);
