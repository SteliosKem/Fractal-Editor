import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { fractal } from "..";
import {
  compilerDefinitionIn,
  compilerNameAt,
  compilerReferencesIn,
  describeDefinition,
  describePlace,
  sameName,
  setCompilerSymbols,
  type CompilerSymbols,
} from "../compiler-symbols";

const APP = "let v = Vec { x: 3 };\nreturn square(v.x);\n";
// Shaped like the editor's reading of the compiler's --symbols (lines 1-based, columns 0-based).
const RUN: CompilerSymbols = {
  definitions: [
    { id: 0, kind: "class", name: "Vec", place: { path: "/q/src/lib.frc", line: 2, col: 6, len: 3 }, layout: { size: 4, alignment: 4, fields: [] } },
    { id: 1, kind: "field", name: "x", type: "i32", container: "Vec", place: { path: "/q/src/lib.frc", line: 3, col: 11, len: 1 } },
    { id: 2, kind: "file", name: "square", type: "i32", signature: "square(n: i32): i32", place: { path: "/q/src/square.frc", line: 1, col: 0, len: 7 } },
    { id: 3, kind: "local", name: "v", type: "Vec", place: { path: "/q/src/app.frc", line: 1, col: 4, len: 1 } },
    { id: 4, kind: "function", name: "puts", type: "i32", signature: "puts(s: str): i32", external: true },
  ],
  files: [
    {
      path: "/q/src/app.frc",
      names: [
        { line: 1, col: 8, len: 3, definition: 0 },
        { line: 1, col: 14, len: 1, definition: 1 },
        { line: 2, col: 7, len: 6, definition: 2, type: "i32" },
        { line: 2, col: 14, len: 1, definition: 3, type: "Vec" },
        { line: 2, col: 16, len: 1, definition: 1, type: "i32" },
      ],
    },
  ],
};

function loaded() {
  const state = EditorState.create({ doc: APP, extensions: [fractal()] });
  return state.update({ effects: setCompilerSymbols.of({ run: RUN, path: "/q/src/app.frc" }) }).state;
}

describe("the compiler's symbols in a buffer", () => {
  it("finds what a name refers to and its type", () => {
    const state = loaded();
    expect(compilerNameAt(state, APP.indexOf("v.x"))).toMatchObject({ type: "Vec", definition: { name: "v" } });
    expect(compilerNameAt(state, APP.indexOf("square"))?.definition?.kind).toBe("file");
    const own = compilerDefinitionIn(state, RUN.definitions[3]);
    expect(own && APP.slice(own.from, own.to)).toBe("v");
    expect(own?.from).toBe(4);
    expect(compilerReferencesIn(state, RUN.definitions[1]).map((n) => n.from)).toEqual([14, APP.indexOf("v.x") + 2]);
  });

  it("follows edits, and drops a name that is edited", () => {
    let state = loaded();
    state = state.update({ changes: { from: 0, insert: "// note\n" } }).state;
    expect(compilerNameAt(state, 8 + APP.indexOf("square"))?.definition?.name).toBe("square");
    const at = state.doc.toString().indexOf("v.x");
    state = state.update({ changes: { from: at, to: at + 1, insert: "w" } }).state;
    expect(compilerNameAt(state, at)).toBeNull(); // no longer `v`
    expect(compilerNameAt(state, at + 2)?.definition?.name).toBe("x");
  });

  it("describes definitions for Quick Help", () => {
    expect(describeDefinition(RUN.definitions[1])).toBe("public Vec.x: i32");
    expect(describeDefinition(RUN.definitions[2])).toBe("square(n: i32): i32");
    expect(describeDefinition(RUN.definitions[3])).toBe("let v: Vec");
    expect(describeDefinition(RUN.definitions[4])).toBe("@external fn puts(s: str): i32");
    expect(describePlace(RUN.definitions[1], "/q/src/app.frc")).toBe("Field · lib.frc, line 3");
    expect(describePlace(RUN.definitions[3], "/q/src/app.frc")).toBe("Local · line 1");
    expect(describePlace(RUN.definitions[4], null)).toBe("Function · C");
  });
});

describe("definitions that share one name", () => {
  const at = (line: number, col = 0) => ({ path: "/q/a.frc", line, col, len: 1 });
  const run: CompilerSymbols = {
    definitions: [
      { id: 0, kind: "method", name: "f", container: "A", place: at(1) },
      { id: 1, kind: "method", name: "f", container: "B", place: at(2), overrides: 0 },
      { id: 2, kind: "method", name: "f", container: "C", place: at(3), overrides: 1 },
      { id: 3, kind: "method", name: "f", container: "Other", place: at(4) },
      // Two instances of one generic, one of them overridden.
      { id: 4, kind: "method", name: "g", container: "Box<i32>", place: at(5) },
      { id: 5, kind: "method", name: "g", container: "Box<bool>", place: at(5) },
      { id: 6, kind: "method", name: "g", container: "Sub<i32>", place: at(6), overrides: 4 },
      { id: 7, kind: "function", name: "f", external: true },
      { id: 8, kind: "function", name: "f", external: true },
    ],
    files: [{ path: "/q/a.frc", names: [{ line: 7, col: 0, len: 1, definition: 4 }, { line: 7, col: 2, len: 1, definition: 5 }, { line: 7, col: 4, len: 1, definition: 6 }] }],
  };
  const ids = (id: number, overrides?: boolean) => [...sameName(run, run.definitions[id], overrides)].sort();

  it("links a method with those it overrides and that override it", () => {
    for (const id of [0, 1, 2]) expect(ids(id, true)).toEqual([0, 1, 2]);
    expect(ids(1)).toEqual([1]); // references: its own only
    expect(ids(3, true)).toEqual([3]);
    expect(ids(7, true)).toEqual([7]); // no place: nothing to share
  });

  it("links the instances of a generic", () => {
    expect(ids(4)).toEqual([4, 5]);
    expect(ids(5, true)).toEqual([4, 5, 6]);
    const doc = "1\n2\n3\n4\n5\n6\ng g g\n";
    const state = EditorState.create({ doc, extensions: [fractal()] }).update({ effects: setCompilerSymbols.of({ run, path: "/q/a.frc" }) }).state;
    // The definition once, though both instances have it.
    expect(compilerReferencesIn(state, run.definitions[5]).map((n) => n.from)).toEqual([8, 12, 14]);
    expect(compilerReferencesIn(state, run.definitions[5], true).map((n) => n.from)).toEqual([8, 10, 12, 14, 16]);
  });
});
