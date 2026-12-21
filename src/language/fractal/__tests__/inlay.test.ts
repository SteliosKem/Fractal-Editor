// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { fractal } from "..";
import { setCompilerSymbols, type CompilerDefinition, type CompilerName, type CompilerSymbols } from "../compiler-symbols";
import { inlayHintsEnabled, inlayHintsIn, parameterNames } from "../inlay";

const PATH = "/p/main.frc";
const CODE = [
  "<define>",
  "class Point {",
  "    public x: i64;",
  "    public move(dx: i64, dy: i64): i64 { return dx + dy; }",
  "}",
  "fn add(a: i64, b: i64): i64 { return a + b; }",
  "fn printValue(value: i64): i64 { return value; }",
  "<!define>",
  "let total = add(1, 2);",
  "let p = Point { x: 1 };",
  "let dx = 3;",
  "let m = p.move(dx, total);",
  "const shown: i64 = printValue(m);",
  "",
].join("\n");

/** Where the `nth` `text` is, as the compiler writes places (1-based line, 0-based column). */
function at(text: string, nth = 0) {
  let index = -1;
  for (let i = 0; i <= nth; i++) index = CODE.indexOf(text, index + 1);
  const before = CODE.slice(0, index);
  const line = before.split("\n").length;
  return { line, col: index - before.lastIndexOf("\n") - 1, len: text.length };
}

const definitions: CompilerDefinition[] = [
  { id: 0, kind: "class", name: "Point", place: { path: PATH, ...at("Point") } },
  { id: 1, kind: "method", name: "move", type: "i64", signature: "move(dx: i64, dy: i64): i64", container: "Point", place: { path: PATH, ...at("move") } },
  { id: 2, kind: "function", name: "add", type: "i64", signature: "add(a: i64, b: i64): i64", place: { path: PATH, ...at("add") } },
  { id: 3, kind: "function", name: "printValue", type: "i64", signature: "printValue(value: i64): i64", place: { path: PATH, ...at("printValue") } },
  { id: 4, kind: "local", name: "total", type: "i64", place: { path: PATH, ...at("total") } },
  { id: 5, kind: "local", name: "p", type: "Point", place: { path: PATH, ...at("p =") , len: 1 } },
  { id: 6, kind: "local", name: "dx", type: "i64", place: { path: PATH, ...at("dx =") , len: 2 } },
  { id: 7, kind: "local", name: "m", type: "i64", place: { path: PATH, ...at("m =") , len: 1 } },
  { id: 8, kind: "constant", name: "shown", type: "i64", place: { path: PATH, ...at("shown") } },
];
const names: CompilerName[] = [
  { ...at("add", 1), definition: 2 },
  { ...at("move", 1), definition: 1 },
  { ...at("printValue", 1), definition: 3 },
  { ...at("dx,"), len: 2, definition: 6 },
  { ...at("total", 1), definition: 4 },
];
const RUN: CompilerSymbols = { definitions, files: [{ path: PATH, names }] };

function loaded(extra = [] as ReturnType<typeof inlayHintsEnabled.of>[]) {
  const state = EditorState.create({ doc: CODE, extensions: [fractal(), extra] });
  return state.update({ effects: setCompilerSymbols.of({ run: RUN, path: PATH }) }).state;
}

/** The code with its hints written in, like the editor shows it. */
function shown(state: EditorState) {
  let out = state.doc.toString();
  for (const h of inlayHintsIn(state).reverse()) out = out.slice(0, h.pos) + (h.kind === "type" ? h.text : `${h.text} `) + out.slice(h.pos);
  return out.split("\n").slice(8).join("\n");
}

describe("inlay hints", () => {
  it("reads parameter names from a signature", () => {
    expect(parameterNames("move(dx: i64, dy: Map<K, V>): i64")).toEqual(["dx", "dy"]);
    expect(parameterNames("f(cb: (i32, i32) -> i32, xs: [i32; 2])")).toEqual(["cb", "xs"]);
    expect(parameterNames("main(): i32")).toEqual([]);
  });

  it("shows inferred types and parameter names, leaving out the obvious ones", () => {
    expect(shown(loaded())).toBe(
      [
        "let total: i64 = add(a: 1, b: 2);",
        "let p = Point { x: 1 };", // the type is written right there
        "let dx: i64 = 3;",
        "let m: i64 = p.move(dx, dy: total);", // `dx` already says it
        "const shown: i64 = printValue(m);", // a written type; printValue's one argument is its value
        "",
      ].join("\n"),
    );
  });

  it("shows nothing before a check, for an edited name, or when turned off", () => {
    expect(inlayHintsIn(EditorState.create({ doc: CODE, extensions: [fractal()] }))).toEqual([]);
    let state = loaded();
    const add = CODE.indexOf("add(1");
    state = state.update({ changes: { from: add, to: add + 1, insert: "A" } }).state;
    expect(shown(state)).toContain("let total: i64 = Add(1, 2);");

    const view = new EditorView({ state: loaded([inlayHintsEnabled.of(false)]), parent: document.body });
    expect(view.dom.querySelector(".cm-inlay-hint")).toBeNull();
    view.setState(loaded());
    expect([...view.dom.querySelectorAll(".cm-inlay-hint")].map((e) => e.textContent)).toContain("b:");
    view.destroy();
  });
});
