// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ensureSyntaxTree } from "@codemirror/language";
import { fractal } from "..";
import { onRunTest, setTestResultsEffect, stringValue, testAt, testKey, testResultsField, testsIn, type TestState } from "../tests";

Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const code = `<define>
let test: i32 = 1;

fn twice(test: i32): i32 {
    return test * 2;
}

test "doubles" {
    assert(twice(2) == 4, "2 * 2");
}

test "say \\"hi\\"" { }
<!define>
test = 3;
`;

const stateOf = (doc: string) => {
  const state = EditorState.create({ doc, extensions: [fractal()] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state.update({}).state; // takes the finished tree
};

describe("finding tests", () => {
  it("finds each test with its name and where it starts", () => {
    const state = stateOf(code);
    const tests = testsIn(state);
    expect(tests.map((t) => t.name)).toEqual(["doubles", 'say "hi"']);
    expect(state.sliceDoc(tests[0].from, tests[0].to)).toBe('test "doubles"');
    expect(state.doc.lineAt(tests[1].from).number).toBe(12);
  });

  it("leaves `test` as a name everywhere else", () => {
    expect(testsIn(stateOf('<define>\nlet test: i32 = 1;\n<!define>\ntest = 2;\nlet x = test;\n'))).toEqual([]);
  });

  it("finds the test on a line", () => {
    const state = stateOf(code);
    expect(testAt(state, state.doc.line(8).from + 3)?.name).toBe("doubles");
    expect(testAt(state, state.doc.line(9).from)).toBeNull();
  });

  it("reads string literals", () => {
    expect(stringValue('"a \\"b\\" \\\\ c"')).toBe('a "b" \\ c');
    expect(stringValue('"open')).toBeNull();
  });
});

describe("results", () => {
  const passed: TestState = { status: "passed", exitCode: 0, milliseconds: 3 };
  const failed: TestState = { status: "failed", exitCode: 1, output: "panic: no\n" };

  it("merges the results of one test, and replaces them after a full run", () => {
    let state = stateOf(code);
    state = state.update({ effects: setTestResultsEffect.of({ results: new Map([["doubles", passed]]), replace: true }) }).state;
    state = state.update({ effects: setTestResultsEffect.of({ results: new Map([['say "hi"', failed]]), replace: false }) }).state;
    expect([...state.field(testResultsField).keys()]).toEqual(["doubles", 'say "hi"']);
    state = state.update({ effects: setTestResultsEffect.of({ results: new Map([["doubles", failed]]), replace: true }) }).state;
    expect([...state.field(testResultsField)]).toEqual([["doubles", failed]]);
  });

  it("shows a marker per test that runs it when clicked, then how it went", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({ state: stateOf(code), parent });
    const markers = () => [...parent.querySelectorAll<HTMLElement>(".cm-test-gutter .cm-test-marker")];
    expect(markers().map((m) => m.className)).toEqual(["cm-test-marker idle", "cm-test-marker idle"]);
    expect(markers()[0].title).toBe('Run test "doubles"');

    const run = vi.fn();
    onRunTest(run);
    markers()[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(run).toHaveBeenCalledWith('say "hi"', false);

    view.dispatch({
      effects: setTestResultsEffect.of({
        results: new Map<string, TestState>([
          ["doubles", passed],
          ['say "hi"', failed],
        ]),
        replace: true,
      }),
    });
    expect(markers().map((m) => m.className)).toEqual(["cm-test-marker passed", "cm-test-marker failed"]);
    expect(markers()[1].title).toContain("failed (exit code 1)");
    expect(markers()[1].title).toContain("panic: no");

    view.dispatch({ effects: setTestResultsEffect.of({ results: new Map([["doubles", "running" as const]]), replace: false }) });
    expect(markers()[0].className).toBe("cm-test-marker running");
    view.destroy();
    parent.remove();
  });

  it("shows examples too: a click checks only that one, and a failed one says what it gave", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const doc = "<define>\nfn sq(x: i32): i32 { return x * x; }\nexample sq(3) == 9;\n  example sq( 2 ) // why\n    ==5 ;\nexample streq($\"a{1}  b\", \"a1  b\");\n<!define>\n";
    const view = new EditorView({ state: stateOf(doc), parent });
    const examples = testsIn(view.state);
    // Named as the compiler does: one space where there are spaces, line breaks or comments.
    expect(examples.map((e) => e.name)).toEqual(["sq(3) == 9", "sq( 2 ) ==5", 'streq($"a{1}  b", "a1  b")']);
    const markers = () => [...parent.querySelectorAll<HTMLElement>(".cm-test-marker")];
    expect(markers()[0].title).toBe("Check example sq(3) == 9");
    const run = vi.fn();
    onRunTest(run);
    markers()[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(run).toHaveBeenCalledWith("sq( 2 ) ==5", true);
    const results = new Map<string, TestState>([
      [testKey(examples[0]), { status: "passed" }],
      [testKey(examples[1]), { status: "failed", got: "4", expected: "5" }],
    ]);
    view.dispatch({ effects: setTestResultsEffect.of({ results, replace: true }) });
    expect(markers().map((m) => m.className)).toEqual(["cm-test-marker passed", "cm-test-marker failed", "cm-test-marker idle"]);
    expect(markers()[1].title).toContain("Got 4, expected 5");
    view.destroy();
    parent.remove();
  });

  it("adds no markers to a file without tests", () => {
    const parent = document.createElement("div");
    const view = new EditorView({ state: stateOf("<define>\nfn f() { }\n<!define>\n"), parent });
    expect(parent.querySelectorAll(".cm-test-marker").length).toBe(0);
    view.destroy();
  });
});
