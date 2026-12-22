import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { fractal } from "..";
import { outline, outlinePath, references, renameProblem, symbolAt } from "../symbols";

function state(doc: string) {
  const s = EditorState.create({ doc, extensions: fractal() });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s.update({}).state; // takes the finished tree
}
/** Position of the n-th occurrence of `text`. */
const at = (doc: string, text: string, n = 0) => {
  let i = -1;
  for (let k = 0; k <= n; k++) i = doc.indexOf(text, i + 1);
  if (i < 0) throw new Error(`no ${text}`);
  return i;
};

const SRC = `<define>
// Adds two numbers.
fn add(a: i32, b: i32): i32 {
    let total = a + b;
    return total;
}

class Point {
    public x: i32;
    public length(): i32 {
        return x;
    }
}

fn main(): i32 {
    let a = 1;
    let total = add(a, 2);
    {
        let a = 5;
        total = total + a;
    }
    return add(total, a);
}
<!define>
`;

describe("references", () => {
  it("finds every use of a function, definition included", () => {
    const s = state(SRC);
    const { symbol } = symbolAt(s, at(SRC, "add"))!;
    const refs = references(s, symbol);
    expect(refs.map((r) => s.doc.lineAt(r.from).number)).toEqual([3, 17, 22]);
    expect(refs.map((r) => r.definition)).toEqual([true, false, false]);
  });

  it("respects scopes: a parameter, and a shadowing inner local", () => {
    const s = state(SRC);
    // `a` the parameter of add: its definition and `a + b`.
    const param = symbolAt(s, at(SRC, "a: i32"))!.symbol;
    expect(references(s, param).map((r) => s.doc.lineAt(r.from).number)).toEqual([3, 4]);
    // main's outer `a` (line 16): not the inner one on lines 19-20.
    const outer = symbolAt(s, at(SRC, "let a = 1") + 4)!.symbol;
    expect(references(s, outer).map((r) => s.doc.lineAt(r.from).number)).toEqual([16, 17, 22]);
    const inner = symbolAt(s, at(SRC, "let a = 5") + 4)!.symbol;
    expect(references(s, inner).map((r) => s.doc.lineAt(r.from).number)).toEqual([19, 20]);
  });

  it("finds class members used inside methods", () => {
    const s = state(SRC);
    const x = symbolAt(s, at(SRC, "x: i32"))!.symbol;
    expect(x.kind).toBe("field");
    expect(references(s, x).map((r) => s.doc.lineAt(r.from).number)).toEqual([9, 11]);
  });
});

describe("outline", () => {
  it("lists functions and classes with members, and where the cursor is", () => {
    const s = state(SRC);
    const items = outline(s);
    expect(items.map((i) => `${i.kind} ${i.name}`)).toEqual(["function add", "class Point", "function main"]);
    expect(items[1].children.map((i) => `${i.kind} ${i.name}`)).toEqual(["field x", "method length"]);
    expect(items[0].detail).toBe("fn add(a: i32, b: i32): i32");
    expect(outlinePath(items, at(SRC, "return x")).map((i) => i.name)).toEqual(["Point", "length"]);
    expect(outlinePath(items, 0)).toEqual([]);
  });
});

describe("rename checks", () => {
  it("rejects bad names, keywords and clashes", () => {
    const s = state(SRC);
    const total = symbolAt(s, at(SRC, "total", 2))!.symbol; // main's total
    expect(renameProblem(s, total, "sum")).toBeNull();
    expect(renameProblem(s, total, "2x")).toMatch(/letters/);
    expect(renameProblem(s, total, "while")).toMatch(/keyword/);
    expect(renameProblem(s, total, "add")).toMatch(/already used here \(function on line 3\)/);
  });
});

import { symbolsIn } from "../workspace-symbols";

describe("workspace symbols", () => {
  it("lists a file's definitions with lines and classes", () => {
    const symbols = symbolsIn("/p/a.frc", SRC);
    expect(symbols.map((s) => `${s.kind} ${s.container ? s.container + "." : ""}${s.name}:${s.line}:${s.col}`)).toEqual([
      "function add:3:3",
      "class Point:8:6",
      "field Point.x:9:11",
      "method Point.length:10:11",
      "function main:15:3",
    ]);
  });
});
