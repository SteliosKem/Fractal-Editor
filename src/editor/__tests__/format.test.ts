import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import { fractal } from "../../language/fractal";
import { formatChange, formatText } from "../format";
import { enclosingHeaders } from "../extras";

const state = (doc: string) => {
  const s = EditorState.create({ doc, extensions: [fractal(), indentUnit.of("    ")] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
};

/** Every token's text, in order (comments included), and whether the tree has errors. */
function tokens(s: EditorState) {
  const out: string[] = [];
  let errors = 0;
  syntaxTree(s).iterate({
    enter: (n) => {
      if (n.type.isError) errors++;
      if (!n.node.firstChild && n.to > n.from) out.push(s.sliceDoc(n.from, n.to));
    },
  });
  return { out, errors };
}

describe("Fractal spacing", () => {
  const format = (code: string) => formatText(state(code));

  it("spaces operators, commas, colons and braces", () => {
    expect(format("<define>\nfn add(a:i64,b :i64):i64{\nreturn a+b*2;\n}\n<!define>\nlet x=add( 1 ,2);\nif x>=3=>x+=1;\n")).toBe(
      "<define>\nfn add(a: i64, b: i64): i64 {\n    return a + b * 2;\n}\n<!define>\nlet x = add(1, 2);\nif x >= 3 => x += 1;\n",
    );
  });

  it("keeps unary operators, members, indexes and generics tight", () => {
    expect(format("<define>\nfn first <T> (v: [T]): T { return v [0]; }\n<!define>\nlet p = & q;\nlet n = - @ p -> size + a . b;\nlet o : Vec < i64 > = make :: < i64 > (1);\n")).toBe(
      "<define>\nfn first<T>(v: [T]): T { return v[0]; }\n<!define>\nlet p = &q;\nlet n = -@p->size + a.b;\nlet o: Vec<i64> = make::<i64>(1);\n",
    );
  });

  it("leaves comments, strings and line breaks alone", () => {
    const code = '<define>\nfn f(a: i32,\n      b: i32): i32 {\n    let s = "a  ,b";   // aligned\n    /* x  +  y */ return a;\n}\n<!define>\n';
    expect(format(code)).toBe('<define>\nfn f(a: i32,\n     b: i32): i32 {\n    let s = "a  ,b";   // aligned\n    /* x  +  y */ return a;\n}\n<!define>\n');
  });

  it("only re-indents a file with syntax errors", () => {
    expect(format("<define>\nfn f( {\nlet  x=1;\n}\n<!define>\n")).toContain("let  x=1;");
  });

  // The compiler's test programs and standard library, when the compiler is checked out beside this repo.
  const dirs = [process.env.FRACTAL_PROGRAMS, "../Fractal/Tests/programs", "../Fractal/std", "../Fractal-1/Tests/programs", "../Fractal-1/std"]
    .filter((d): d is string => !!d)
    .map((d) => resolve(process.cwd(), d))
    .filter((d) => existsSync(d));
  const files = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".frc")).map((f) => join(d, f)));
  it.skipIf(!files.length)("keeps every token of real programs, and formats them once and for all", () => {
    for (const file of files) {
      const original = state(readFileSync(file, "utf8"));
      const before = tokens(original);
      if (before.errors) continue;
      const once = state(formatText(original));
      expect(tokens(once), file).toEqual(before);
      expect(formatText(once), file).toBe(once.doc.toString());
    }
  });
});

describe("Format Document", () => {
  it("re-indents, trims, collapses blank lines and ends with one newline", () => {
    const messy = "<define>\nfn main(): i32 {\nlet x = 1;   \n\n\n\n      return x;\n}\n<!define>\n\n\n";
    expect(formatText(state(messy))).toBe("<define>\nfn main(): i32 {\n    let x = 1;\n\n    return x;\n}\n<!define>\n");
  });

  it("changes only what differs, and nothing when already formatted", () => {
    const s = state("<define>\nfn f(): i32 {\n  return 1;\n}\n<!define>\n");
    const spec = formatChange(s)!;
    const change = spec.changes as { from: number; to: number; insert: string };
    expect(s.sliceDoc(change.from, change.to)).toBe("");
    expect(change.insert).toBe("  ");
    const done = state(formatText(s));
    expect(formatChange(done)).toBeNull();
  });
});

describe("sticky scroll headers", () => {
  it("finds the enclosing blocks of a line, outermost first", () => {
    const doc = [
      "<define>", // 1
      "class Point {", // 2
      "    public fn length(): i32 {", // 3
      "        let a = 1;", // 4
      "        return a;", // 5
      "    }", // 6
      "}", // 7
      "<!define>", // 8
    ].join("\n");
    const s = state(doc);
    expect(enclosingHeaders(s, 5)).toEqual([1, 2, 3]);
    expect(enclosingHeaders(s, 5, 2)).toEqual([2, 3]);
    expect(enclosingHeaders(s, 1)).toEqual([]);
  });
});
