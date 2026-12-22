import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";
import { fractal } from "..";
import { fractalSpacing } from "../format";
import { layoutOf, membersOf, projectSymbolAt, renameProblem, renameReferences, setProjectSymbols, signature, symbolAt } from "../symbols";
import { symbolsIn } from "../workspace-symbols";

// The compiler README's rules: "Inheritance", "Virtual methods and `super`".
const SRC = `<define>
class Box<T> {
    public value: T;
    public get(): T { return value; }
}
class IntBox inherits Box<i64> { public n: i32 = 0; }
class Named<T> inherits Box<T> { public name: str; }
class Base {
    public id: i32 = 7;
    private hid: i8 = 1;
}
class Shape inherits Base {
    public tag: i8 = 1;
    public virtual area(): i64 { return 0; }
    public describe(): i64 { return area() * 10 + id; }
}
class Rect inherits Shape {
    public w: i64 = 0;
    public init(w: i64) { this->w = w; }
    public override area(): i64 { return w + super.area() + this->tag; }
    public grow() { id = 9; }
}
<!define>
let r = Rect(4);
r.id = 3;
r.describe();
let b: IntBox;
b.get();
`;

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [fractal()] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state;
}
const state = stateOf(SRC);
const at = (text: string, offset = 0) => {
  const i = SRC.indexOf(text);
  if (i < 0) throw new Error(`not found: ${text}`);
  return i + offset;
};
const target = (pos: number) => {
  const found = symbolAt(state, pos);
  return found && signature(state, found.symbol);
};
function complete(s: EditorState, pos: number) {
  const cx = new CompletionContext(s, pos, true);
  return s
    .languageDataAt<CompletionSource>("autocomplete", pos)
    .flatMap((source) => (source(cx) as CompletionResult | null)?.options ?? [])
    .map((o) => o.label);
}
function errors(s: EditorState) {
  let n = 0;
  syntaxTree(s).iterate({ enter: (node) => void (node.type.isError && n++) });
  return n;
}

afterEach(() => setProjectSymbols(() => []));

describe("inheritance", () => {
  it("parses without errors, and is spaced by the formatter", () => {
    expect(errors(state)).toBe(0);
    expect(fractalSpacing(state)).toEqual([]);
    const messy = stateOf("<define>\nclass A   inherits  B<i32>{ public   virtual f() { super . f(); } }\n<!define>\n");
    expect(messy.update({ changes: fractalSpacing(messy)! }).state.doc.line(2).text).toBe("class A inherits B<i32> { public virtual f() { super.f(); } }");
  });

  it("only takes virtual and override before methods", () => {
    expect(errors(stateOf("<define>\nclass A { public virtual x: i32; }\n<!define>\n"))).toBeGreaterThan(0);
  });

  it("highlights the words as keywords", () => {
    const marked = new Map<string, string>();
    const styles = tagHighlighter([
      { tag: tags.definitionKeyword, class: "definition" },
      { tag: tags.modifier, class: "modifier" },
      { tag: tags.self, class: "self" },
    ]);
    highlightTree(syntaxTree(state), styles, (from, to, cls) => marked.set(SRC.slice(from, to), cls));
    expect([marked.get("inherits"), marked.get("virtual"), marked.get("override"), marked.get("super")]).toEqual(["definition", "modifier", "modifier", "self"]);
  });

  it("finds inherited members, and the parent's version through super", () => {
    expect(target(at("r.id", 2))).toBe("public id: i32 = 7");
    expect(target(at("r.describe", 2))).toBe("public describe(): i64");
    expect(target(at("super.area", 6))).toBe("public virtual area(): i64");
    expect(target(at("this->tag", 6))).toBe("public tag: i8 = 1");
    expect(target(at("id = 9"))).toBe("public id: i32 = 7");
    expect(target(at("inherits Shape", 9))).toBe("class Shape inherits Base");
  });

  it("lists members with the class that declares them, overrides once, generic types filled in", () => {
    expect(membersOf(state, "Rect").map((m) => `${m.className}.${m.name}`)).toEqual([
      "Rect.w", "Rect.init", "Rect.area", "Rect.grow", "Shape.tag", "Shape.describe", "Base.id", "Base.hid",
    ]);
    expect(membersOf(state, "IntBox").find((m) => m.name === "get")?.detail).toBe("public get(): i64");
  });

  it("completes inherited members, but not a parent's private ones", () => {
    const labels = complete(state, at("r.id", 2));
    expect(labels).toEqual(expect.arrayContaining(["w", "area", "tag", "describe", "id"]));
    expect(labels).not.toContain("hid");
    const inside = complete(state, at("id = 9"));
    expect(inside).toContain("tag");
    expect(inside).not.toContain("hid");
    expect(complete(state, at("super.area", 6))).toEqual(expect.arrayContaining(["area", "describe", "id"]));
  });

  it("follows parents into other files", () => {
    const base = SRC.slice(0, SRC.indexOf("class Rect")) + "<!define>\n";
    setProjectSymbols(() => symbolsIn("/p/shape.frc", base, true));
    const child = "<define>\nclass Rect inherits Shape {\n    public f(): i64 { return describe(); }\n}\n<!define>\nlet r: Rect;\nr.id;\n";
    const s = stateOf(child);
    expect(projectSymbolAt(s, child.indexOf("describe"))?.symbol).toMatchObject({ name: "describe", container: "Shape", path: "/p/shape.frc" });
    expect(projectSymbolAt(s, child.indexOf("r.id") + 2)?.symbol).toMatchObject({ name: "id", container: "Base" });
    expect(complete(s, child.indexOf("describe"))).toContain("describe");
    expect(layoutOf(s, "Rect")?.size).toBe(24);
  });

  it("leaves other files' @internal definitions out of completion", () => {
    setProjectSymbols(() => symbolsIn("/p/lib.frc", "<define>\n@internal fn hidden() { }\n@internal class Secret { }\nfn shared() { }\n<!define>\n", true));
    const labels = complete(stateOf("s"), 1);
    expect(labels).toContain("shared");
    expect(labels).not.toContain("hidden");
    expect(labels).not.toContain("Secret");
  });

  it("copes with classes that inherit themselves or something unknown", () => {
    const s = stateOf("<define>\nclass A inherits B { public x: i32; }\nclass B inherits A { public y: i32; }\nclass C inherits Nope { public z: i32; }\n<!define>\n");
    expect(membersOf(s, "A").map((m) => m.name)).toEqual(["x", "y"]);
    expect(layoutOf(s, "A")).toBeNull();
    expect(layoutOf(s, "C")).toBeNull();
  });

  it("refuses the new keywords as names", () => {
    const symbol = symbolAt(state, at("class Rect", 6))!.symbol;
    for (const word of ["super", "inherits", "virtual", "override", "for"]) expect(renameProblem(state, symbol, word)).toMatch(/keyword/);
  });
});

const compiler = process.env.FRACTAL_COMPILER ?? "";

describe.skipIf(!compiler)("with the real compiler", () => {
  it("lays children out the same way", { timeout: 20_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "fractal-inherit-"));
    try {
      const file = join(dir, "shapes.frc");
      writeFileSync(file, SRC);
      const out = execFileSync(compiler, ["-f", file, "-o", join(dir, "check"), "--check", "--json", "--symbols"], { encoding: "utf8" });
      const definitions = JSON.parse(out).symbols.definitions as { kind: string; name: string; layout?: unknown }[];
      for (const name of ["IntBox", "Base", "Shape", "Rect"]) {
        expect(layoutOf(state, name), name).toEqual(definitions.find((d) => d.kind === "class" && d.name === name)!.layout);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("renaming a method", () => {
  const lines = (pos: number) => renameReferences(state, symbolAt(state, pos)!.symbol).map((r) => state.doc.lineAt(r.from).text.trim());

  it("covers the methods it overrides and that override it", () => {
    const all = [
      "public virtual area(): i64 { return 0; }",
      "public describe(): i64 { return area() * 10 + id; }",
      "public override area(): i64 { return w + super.area() + this->tag; }",
      "public override area(): i64 { return w + super.area() + this->tag; }",
    ];
    expect(lines(at("virtual area", 8))).toEqual(all);
    expect(lines(at("override area", 9))).toEqual(all);
    expect(lines(at("super.area", 6))).toEqual(all);
  });

  it("leaves other classes' methods and other symbols alone", () => {
    const s = stateOf("<define>\nclass A { public virtual f() { } }\nclass B inherits A { public override f() { } }\nclass C { public f() { } }\n<!define>\nlet c: C;\nc.f();\n");
    const pos = s.doc.toString().indexOf("f() { } }\n<!");
    expect(renameReferences(s, symbolAt(s, pos)!.symbol).map((r) => s.doc.lineAt(r.from).number)).toEqual([4, 7]);
    expect(renameReferences(state, symbolAt(state, at("id: i32"))!.symbol)).toHaveLength(4);
  });
});
