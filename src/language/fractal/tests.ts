import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, GutterMarker, gutter } from "@codemirror/view";
import type { Tree } from "@lezer/common";

/**
 * Fractal tests (`test "name" { ... }`) and examples (`example f(2) == 4;`)
 * in the gutter, like Xcode's test diamonds: ▶ runs it, then it shows ✓ or ✗ (hover for the output of
 * a failed one). Results come from `Fractal test --report` (see Runner.test).
 */

/** How a test went, as the compiler's report says (its "tests" list). */
export interface TestResult {
  status: "passed" | "failed" | "notRun";
  exitCode?: number;
  milliseconds?: number;
  output?: string;
  /** A failed example that compares: both sides' values. */
  got?: string;
  expected?: string;
}

export type TestState = TestResult | "running";

export interface TestLocation {
  /** The test's name, or the example's condition as written. */
  name: string;
  example: boolean;
  /** Where `test "name"` (or the example) starts and ends. */
  from: number;
  to: number;
}

/** A string literal's text, without its quotes and escapes (null if unclosed). */
export function stringValue(literal: string): string | null {
  if (literal.length < 2 || !literal.startsWith('"') || !literal.endsWith('"')) return null;
  return literal.slice(1, -1).replace(/\\(.)/g, (_, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
}

/** What its result is remembered under: a test and an example can read the same. */
export const testKey = (t: { name: string; example: boolean }) => (t.example ? `example ${t.name}` : t.name);

/** An example's text as the compiler names it: spaces, line breaks and comments between tokens become one space. */
function exampleText(state: EditorState, tree: Tree, from: number, to: number): string {
  let text = "";
  let last = from;
  tree.iterate({
    from,
    to,
    enter: (n) => {
      if (n.from < from || n.to > to || /Comment$/.test(n.name)) return n.from < from;
      if (n.node.firstChild && n.name !== "InterpolatedString") return true;
      if (text && n.from > last) text += " ";
      text += state.sliceDoc(n.from, n.to);
      last = n.to;
      return false;
    },
  });
  return text;
}

const CONTAINERS = new Set(["Program", "DefineBlock", "ExternalBlock", "DecoratedDefinition"]);
const found = new WeakMap<Tree, TestLocation[]>();

/** The tests and examples in the file, in order. */
export function testsIn(state: EditorState): TestLocation[] {
  const tree = syntaxTree(state);
  const known = found.get(tree);
  if (known) return known;
  const out: TestLocation[] = [];
  tree.iterate({
    enter: (n) => {
      if (n.name === "TestDefinition") {
        const nameNode = n.node.getChild("TestName");
        const name = nameNode ? stringValue(state.sliceDoc(nameNode.from, nameNode.to)) : null;
        if (nameNode && name !== null) out.push({ name, example: false, from: n.from, to: nameNode.to });
        return false;
      }
      if (n.name === "ExampleDefinition") {
        const what = n.node.getChild("example");
        const end = n.node.getChild(";");
        if (what && end) out.push({ name: exampleText(state, tree, what.to, end.from), example: true, from: n.from, to: end.to });
        return false;
      }
      return CONTAINERS.has(n.name);
    },
  });
  found.set(tree, out);
  return out;
}

/** The test or example that starts on the line at `pos`, if any. */
export function testAt(state: EditorState, pos: number): TestLocation | null {
  const line = state.doc.lineAt(pos);
  return testsIn(state).find((t) => t.from >= line.from && t.from <= line.to) ?? null;
}

/**
 * Results for some of this file's tests, by name. `replace`: forget the
 * others' results too (a run of every test); otherwise only these change.
 */
export const setTestResultsEffect = StateEffect.define<{ results: Map<string, TestState>; replace: boolean }>();

export const testResultsField = StateField.define<Map<string, TestState>>({
  create: () => new Map(),
  update(value, tr) {
    for (const e of tr.effects) {
      if (!e.is(setTestResultsEffect)) continue;
      value = e.value.replace ? new Map(e.value.results) : new Map([...value, ...e.value.results]);
    }
    return value;
  },
});

let runListener: (name: string, example: boolean) => void = () => {};

/** Called with a test's name (or an example's text) when its marker is clicked. */
export function onRunTest(listener: (name: string, example: boolean) => void) {
  runListener = listener;
}

/** The first lines of what a failed test printed, for its tooltip. */
function excerpt(output: string, lines = 12): string {
  const all = output.replace(/\r/g, "").trimEnd().split("\n");
  return all.length > lines ? [...all.slice(0, lines), "…"].join("\n") : all.join("\n");
}

class TestMarker extends GutterMarker {
  constructor(
    readonly name: string,
    readonly example: boolean,
    readonly state: TestState | undefined,
  ) {
    super();
  }
  eq(other: TestMarker) {
    return other.name === this.name && other.example === this.example && other.state === this.state;
  }
  toDOM() {
    const el = document.createElement("div");
    const s = this.state;
    const kind = s === "running" ? "running" : s?.status === "passed" ? "passed" : s?.status === "failed" ? "failed" : "idle";
    el.className = `cm-test-marker ${kind}`;
    const quoted = `"${this.name}"`;
    if (this.example) el.title = this.exampleTitle(s);
    else if (s === "running") el.title = `Running test ${quoted}…`;
    else if (kind === "passed") el.title = `Test ${quoted} passed (${Math.round((s as TestResult).milliseconds ?? 0)} ms). Click to run it again.`;
    else if (kind === "failed") {
      const r = s as TestResult;
      const out = r.output ? `\n\n${excerpt(r.output)}` : "";
      el.title = `Test ${quoted} failed (exit code ${r.exitCode ?? "?"}). Click to run it again.${out}`;
    } else el.title = `Run test ${quoted}`;
    el.addEventListener("mousedown", (event) => {
      event.preventDefault(); // keep the editor's selection
      runListener(this.name, this.example);
    });
    return el;
  }
  private exampleTitle(s: TestState | undefined): string {
    const what = `example ${this.name}`;
    if (s === "running") return `Checking ${what}…`;
    if (s?.status === "passed") return `Holds: ${what}. Click to check it again.`;
    if (s?.status !== "failed") return `Check ${what}`;
    const values = s.got !== undefined ? `\n\nGot ${s.got}, expected ${s.expected ?? "?"}` : s.output ? `\n\n${excerpt(s.output)}` : "";
    return `Doesn't hold: ${what}. Click to check it again.${values}`;
  }
}

const theme = EditorView.baseTheme({
  // The marker is positioned, so it gives its column no width by itself.
  ".cm-test-gutter .cm-gutterElement": { position: "relative", width: "14px" },
  ".cm-test-marker": {
    position: "absolute",
    inset: "0",
    width: "14px",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  // A diamond (Xcode's), with ▶ on hover; filled green or red once run.
  ".cm-test-marker::before": {
    content: '""',
    width: "8px",
    height: "8px",
    transform: "rotate(45deg)",
    border: "1.5px solid #8e8e93",
    borderRadius: "1.5px",
    boxSizing: "border-box",
  },
  ".cm-test-marker.passed::before": { background: "#34c759", borderColor: "#34c759" },
  ".cm-test-marker.failed::before": { background: "#ff3b30", borderColor: "#ff3b30" },
  ".cm-test-marker.running::before": { borderColor: "#2f7bf6", animation: "cm-test-pulse 0.9s ease-in-out infinite alternate" },
  ".cm-test-marker:hover::before": {
    content: '""',
    transform: "none",
    border: "none",
    borderRadius: "0",
    width: "9px",
    height: "10px",
    background: "#8e8e93",
    clipPath: "polygon(0 0, 100% 50%, 0 100%)",
  },
  ".cm-test-marker.passed:hover::before": { background: "#34c759" },
  ".cm-test-marker.failed:hover::before": { background: "#ff3b30" },
  "@keyframes cm-test-pulse": { from: { opacity: "0.25" }, to: { opacity: "1" } },
});

/** The test gutter: only as wide as a marker, and only when the file has tests. */
export function testGutter(): Extension {
  return [
    testResultsField,
    gutter({
      class: "cm-test-gutter",
      markers: (view) => {
        const results = view.state.field(testResultsField);
        const builder = new RangeSetBuilder<GutterMarker>();
        let last = -1;
        for (const test of testsIn(view.state)) {
          const line = view.state.doc.lineAt(test.from);
          if (line.from === last) continue; // one per line
          last = line.from;
          builder.add(line.from, line.from, new TestMarker(test.name, test.example, results.get(testKey(test))));
        }
        return builder.finish();
      },
    }),
    theme,
  ];
}
