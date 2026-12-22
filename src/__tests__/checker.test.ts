// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forEachDiagnostic } from "@codemirror/lint";
import type { LoadedFile } from "../fs";
import { defaultSettings, type Settings } from "../settings";

Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

type Check = { compiler: string | null; diagnostics: unknown[]; failure: string | null; problem?: string | null };
let respond: (text: string) => Check;
/** When set, the next check waits for it. */
let gate: Promise<void> | null = null;
const project = { root: "/proj", sourceDir: "/proj/src", mainFile: "/proj/src/app.frc", name: "app" };
type ProjectArgs = { root: string; overlays: { path: string; text: string }[] };
let respondProject: (args: ProjectArgs) => unknown = () => ({});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const invoke = vi.fn(async (cmd: string, args?: any): Promise<unknown> => {
  if (cmd === "check_fractal") {
    if (gate) {
      const wait = gate;
      gate = null;
      await wait;
    }
    return respond(args!.text);
  }
  if (cmd === "fractal_project") return (args.path as string).startsWith("/proj/") ? project : null;
  if (cmd === "check_fractal_project") return respondProject(args);
  return undefined;
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: any) => invoke(c, a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: vi.fn(), open: vi.fn(), save: vi.fn() }));

const { TabbedEditor } = await import("../editor/tabbed");
const { FractalChecker, diagnosticCode, setExplainCode } = await import("../checker");

const file = (text: string): LoadedFile => ({ text, encoding: "utf8", line_ending: "lf" });
const program = "<define>\nfn main(): i32 {\n    return y;\n}\n<!define>\n";
const checks = () => invoke.mock.calls.filter(([cmd]) => cmd === "check_fractal").length;

/** Issues on the buffer, as "line:col-col severity message". */
function issues(state: Parameters<typeof forEachDiagnostic>[0]) {
  const out: string[] = [];
  forEachDiagnostic(state, (d, from, to) => {
    const line = state.doc.lineAt(from);
    out.push(`${line.number}:${from - line.from}-${to - line.from} ${d.severity} ${d.message}`);
  });
  return out;
}

let settings: Settings;
let editor: InstanceType<typeof TabbedEditor>;
let checker: InstanceType<typeof FractalChecker>;

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockClear();
  settings = { ...defaultSettings };
  respond = () => ({
    compiler: "/usr/local/bin/Fractal",
    diagnostics: [{ severity: "error", message: "Undefined name 'y'", line: 3, col: 11, len: 1 }],
    failure: null,
  });
  document.body.innerHTML = "<div id=host></div>";
  editor = new TabbedEditor(document.getElementById("host")!, {
    changed: () => {},
    pathChanged: () => {},
    bufferEvent: (b, e) => checker.handle(b, e),
  });
  checker = new FractalChecker(editor, () => settings, () => {});
});

afterEach(() => vi.useRealTimers());

const type = (text: string) => editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: text } });

describe("FractalChecker", () => {
  it("checks a .frc file when it opens and shows the compiler's issues", async () => {
    const buffer = editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    expect(checks()).toBe(1);
    expect(issues(buffer.state)).toEqual(["3:11-12 error Undefined name 'y'"]);
    expect(checker.status.compiler).toBe("/usr/local/bin/Fractal");
  });

  it("shows the stage as the source, and notes that jump to their line", async () => {
    respond = () => ({
      compiler: "/usr/local/bin/Fractal",
      diagnostics: [
        {
          severity: "error",
          message: "Variable 'y' is already defined",
          line: 3,
          col: 11,
          len: 1,
          stage: "analyzer",
          notes: [{ message: "'y' was first defined here", line: 2, col: 3 }],
        },
      ],
      failure: null,
    });
    const buffer = editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    const found: { source?: string; el?: HTMLElement }[] = [];
    forEachDiagnostic(buffer.state, (d) => found.push({ source: d.source, el: d.renderMessage?.(editor.view) as HTMLElement }));
    expect(found[0].source).toBe("Fractal analyzer");
    expect(found[0].el?.textContent).toBe("Variable 'y' is already definedNote: 'y' was first defined here, line 2");
    found[0].el!.querySelector("a")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(editor.view.state.selection.main.head).toBe(buffer.state.doc.line(2).from + 3);
  });

  it("shows an error code in the source, with an action that explains it", async () => {
    respond = () => ({
      compiler: "/usr/local/bin/Fractal",
      diagnostics: [{ severity: "error", message: "Undefined name 'y'", line: 3, col: 11, len: 1, stage: "analyzer", code: "E0010" }],
      failure: null,
    });
    const explained: string[] = [];
    setExplainCode((code) => explained.push(code));
    const buffer = editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    const found: Parameters<Parameters<typeof forEachDiagnostic>[1]>[0][] = [];
    forEachDiagnostic(buffer.state, (d) => found.push(d));
    expect(found[0].source).toBe("Fractal analyzer · E0010");
    expect(diagnosticCode(found[0])).toBe("E0010");
    const explain = found[0].actions?.find((a) => a.name === "Explain E0010");
    explain!.apply(editor.view, 0, 0);
    expect(explained).toEqual(["E0010"]);
    expect(diagnosticCode({ source: "Fractal analyzer" })).toBeUndefined();
  });

  it("ignores other files", async () => {
    editor.open("/p/notes.txt", file("hello"));
    await vi.runAllTimersAsync();
    expect(checks()).toBe(0);
  });

  it("while typing: waits for a pause, then checks once", async () => {
    editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    type("a");
    await vi.advanceTimersByTimeAsync(300);
    type("b");
    await vi.advanceTimersByTimeAsync(300);
    expect(checks()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(checks()).toBe(2);
  });

  it("on save: typing doesn't check, saving does", async () => {
    settings.fractalDiagnostics = "onSave";
    const buffer = editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    type("x");
    await vi.advanceTimersByTimeAsync(2000);
    expect(checks()).toBe(1);
    await buffer.save();
    await vi.runAllTimersAsync();
    expect(checks()).toBe(2);
  });

  it("off: never checks; turning it off clears issues", async () => {
    const buffer = editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    expect(issues(buffer.state)).toHaveLength(1);
    settings.fractalDiagnostics = "off";
    checker.recheckAll();
    expect(issues(buffer.state)).toEqual([]);
    type("x");
    await vi.advanceTimersByTimeAsync(2000);
    expect(checks()).toBe(1);
  });

  it("drops results for text that changed while checking", async () => {
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    gate = slow;
    const buffer = editor.open("/p/main.frc", file(program));
    await vi.advanceTimersByTimeAsync(0); // the check starts…
    type("z"); // …the text changes…
    release(); // …and then the stale result arrives
    await vi.advanceTimersByTimeAsync(0);
    expect(issues(buffer.state)).toEqual([]);
    await vi.runAllTimersAsync(); // the follow-up check applies
    expect(issues(buffer.state)).toHaveLength(1);
  });

  it("without a usable compiler, shows syntax errors from the grammar and says why", async () => {
    respond = () => ({
      compiler: null,
      diagnostics: [],
      failure: null,
      problem: "/usr/local/bin/Fractal doesn't report errors (it may be outdated).",
    });
    const buffer = editor.open("/p/main.frc", file("<define>\nfn main(): i32 {\n    let x = ;\n}\n<!define>\n"));
    await vi.runAllTimersAsync();
    expect(checker.status.compiler).toBeNull();
    expect(checker.status.problem).toContain("doesn't report errors");
    expect(issues(buffer.state).every((i) => i.includes("Syntax error"))).toBe(true);
    expect(issues(buffer.state).length).toBeGreaterThan(0);
  });

  it("keeps the previous issues when a check fails (e.g. timed out)", async () => {
    const buffer = editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    respond = () => ({ compiler: "/c", diagnostics: [], failure: "The Fractal compiler took longer than 15s" });
    await buffer.save();
    await vi.runAllTimersAsync();
    expect(issues(buffer.state)).toHaveLength(1);
    expect(checker.status.failure).toContain("took longer");
  });

  it("checks background tabs too", async () => {
    const a = editor.open("/p/a.frc", file(program));
    editor.open("/p/b.frc", file(program));
    await vi.runAllTimersAsync();
    expect(issues(a.state)).toHaveLength(1);
  });

  it("checks a project's files together, with every open file's unsaved text", async () => {
    const checked: ProjectArgs[] = [];
    respondProject = (args) => {
      checked.push(args);
      const square = args.overlays.find((o) => o.path.endsWith("square.frc"))?.text ?? "";
      return {
        compiler: "/usr/local/bin/Fractal",
        problem: null,
        failure: null,
        success: !square.includes("y"),
        files: [
          { path: "/proj/src/app.frc", diagnostics: [] },
          {
            path: "/proj/src/square.frc",
            diagnostics: square.includes("y")
              ? [{ severity: "error", message: "Undefined name 'y'", line: 2, col: 7, len: 1, notes: [{ message: "called here", line: 1, col: 7, path: "/proj/src/app.frc" }] }]
              : [],
          },
        ],
        general: [],
      };
    };
    const seen: unknown[] = [];
    checker = new FractalChecker(editor, () => settings, () => {}, (_p, result) => seen.push(result));
    const app = editor.open("/proj/src/app.frc", file("return square(7);\n"));
    const square = editor.open("/proj/src/square.frc", file("expects(x: i32): i32;\nreturn x * x;\n"));
    await vi.runAllTimersAsync();
    expect(checks()).toBe(0); // no single-file checks: `square` would be undefined on its own
    expect(issues(app.state)).toEqual([]);
    editor.view.dispatch({ changes: { from: square.state.doc.line(2).from + 7, to: square.state.doc.line(2).from + 8, insert: "y" } });
    await vi.runAllTimersAsync();
    const last = checked[checked.length - 1];
    expect(last.root).toBe("/proj");
    expect(last.overlays.map((o) => o.path).sort()).toEqual(["/proj/src/app.frc", "/proj/src/square.frc"]);
    expect(issues(square.state)).toEqual(["2:7-8 error Undefined name 'y'"]);
    expect(issues(app.state)).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    // A file outside the project is still checked on its own.
    editor.open("/p/main.frc", file(program));
    await vi.runAllTimersAsync();
    expect(checks()).toBe(1);
  });
});
