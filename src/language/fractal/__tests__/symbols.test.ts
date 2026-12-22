import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { fractal } from "..";
import { docComment, signature, symbolAt, visibleSymbols } from "../symbols";

const code = `// Adds two numbers.
// Returns their sum.
<define>

const LIMIT: i32 = 10;

fn add(a: i32, b: i32): i32 {
    let total = a + b;
    return total;
}

@external
fn printf(fmt: str): i32;

class Point {
    public x: i32;
    private norm(): i32 { return x; }
}

fn shadow(a: i32): i32 {
    let a2 = a;
    {
        let a = 5;
        return a;
    }
}

<!define>

let p: Point;
let result: i32 = add(1, LIMIT);
p.x;
printf("%d", result);
`;

const created = EditorState.create({ doc: code, extensions: [fractal()] });
ensureSyntaxTree(created, created.doc.length, 5000);
const state = created.update({}).state; // takes the finished tree

/** Position of the n-th occurrence of `text` (plus `offset`). */
function at(text: string, n = 1, offset = 0) {
  let i = -1;
  for (let k = 0; k < n; k++) i = code.indexOf(text, i + 1);
  if (i < 0) throw new Error(`no ${text}`);
  return i + offset;
}

/** Line number of the definition a position resolves to. */
const target = (pos: number) => {
  const found = symbolAt(state, pos);
  return found && { name: found.symbol.name, kind: found.symbol.kind, line: state.doc.lineAt(found.symbol.from).number };
};

describe("Fractal symbols", () => {
  it("resolves calls and globals to their definitions", () => {
    expect(target(at("add(1", 1, 1))).toEqual({ name: "add", kind: "function", line: 7 });
    expect(target(at("LIMIT)", 1, 2))).toEqual({ name: "LIMIT", kind: "constant", line: 5 });
    expect(target(at('printf("', 1, 3))).toEqual({ name: "printf", kind: "function", line: 13 });
  });

  it("resolves parameters and locals inside functions", () => {
    expect(target(at("a + b", 1, 0))).toEqual({ name: "a", kind: "parameter", line: 7 });
    expect(target(at("return total", 1, 8))).toEqual({ name: "total", kind: "variable", line: 8 });
  });

  it("respects shadowing by inner blocks", () => {
    expect(target(at("return a;", 1, 7))).toEqual({ name: "a", kind: "variable", line: 23 });
    expect(target(at("let a2 = a", 1, 9))).toEqual({ name: "a", kind: "parameter", line: 20 });
  });

  it("a local isn't visible before its definition", () => {
    const names = visibleSymbols(state, at("let total")).map((s) => s.name);
    expect(names).toContain("a");
    expect(names).not.toContain("total");
  });

  it("resolves types and members to the class", () => {
    expect(target(at("p: Point", 1, 4))).toEqual({ name: "Point", kind: "class", line: 15 });
    expect(target(at("p.x", 1, 2))).toEqual({ name: "x", kind: "field", line: 16 });
    expect(target(at("return x", 1, 7))).toEqual({ name: "x", kind: "field", line: 16 });
  });

  it("main-body variables are visible after their definition", () => {
    expect(target(at("result);", 1, 1))).toEqual({ name: "result", kind: "variable", line: 31 });
  });

  it("on a definition's own name, returns that definition", () => {
    expect(target(at("fn add", 1, 4))).toEqual({ name: "add", kind: "function", line: 7 });
  });

  it("describes definitions", () => {
    const sig = (pos: number) => signature(state, symbolAt(state, pos)!.symbol);
    expect(sig(at("add(1", 1, 1))).toBe("fn add(a: i32, b: i32): i32");
    expect(sig(at('printf("', 1, 1))).toBe("@external fn printf(fmt: str): i32");
    expect(sig(at("LIMIT)", 1, 1))).toBe("const LIMIT: i32");
    expect(sig(at("return total", 1, 8))).toBe("let total = a + b");
    expect(sig(at("a + b", 1, 0))).toBe("a: i32");
    expect(sig(at("p.x", 1, 2))).toBe("public x: i32");
    expect(sig(at("p: Point", 1, 4))).toBe("class Point");
  });

  it("reads // comments above a definition as documentation", () => {
    const doc = EditorState.create({ doc: "<define>\n// Squares a number.\n// Fast.\nfn sq(x: i32): i32 { return x * x; }\n<!define>\nsq(2);", extensions: [fractal()] });
    ensureSyntaxTree(doc, doc.doc.length, 5000);
    const found = symbolAt(doc, doc.doc.toString().lastIndexOf("sq"));
    expect(docComment(doc, found!.symbol)).toBe("Squares a number.\nFast.");
  });

  it("reads /// doc comments, without the slashes", () => {
    const doc = EditorState.create({ doc: "<define>\n/// Squares a number.\n///\n///   Indented.\nfn sq(x: i32): i32 { return x * x; }\n<!define>\nsq(2);", extensions: [fractal()] });
    ensureSyntaxTree(doc, doc.doc.length, 5000);
    const found = symbolAt(doc, doc.doc.toString().lastIndexOf("sq"));
    expect(docComment(doc, found!.symbol)).toBe("Squares a number.\n\n  Indented.");
  });

  it("nothing for keywords, literals or unknown names", () => {
    expect(symbolAt(state, at("return total", 1, 2))).toBeNull();
    expect(symbolAt(state, at('"%d"', 1, 1))).toBeNull();
    const unknown = EditorState.create({ doc: "nope();", extensions: [fractal()] });
    expect(symbolAt(unknown, 1)).toBeNull();
  });
});
