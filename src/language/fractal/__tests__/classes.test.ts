import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { fractal } from "..";
import {
  layoutOf,
  parseType,
  projectSymbolAt,
  setProjectSymbols,
  signature,
  symbolAt,
  typeText,
  visibleSymbols,
  type ProjectSymbol,
} from "../symbols";
import { symbolsIn } from "../workspace-symbols";

// The language as of the compiler's class, method, object-literal and
// multi-file commits (December 2026).
const SRC = `<external>
fn puts(text: str): i32;
<!external>

<define>
class Vec {
    public x: i32 = 0;
    public y: i32 = 0;
    public len(): i32 { return x + y; }
}
class Counter {
    private count: i64 = 0;
    public x: i64;
    public step: (Counter) = &null;
    public tags: [i32, 3] = [1, 2, 3];
    public add(n: i64): i64 {
        count = count + n;
        return this->count;
    }
    public get(): Vec { return Vec { x: 1 }; }
}
fn make(): Vec { return Vec { y: 2 }; }
<!define>

let v = Vec { x: 3, y: 4 };
let c: Counter;
let p: (Counter) = &c;
let vs: [Vec, 4];
v.x;
c.x;
p->add(1);
make().len();
vs[1].y;
p->get().x;
(@p).step->count;
return v.len();
`;

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [fractal()] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state; // takes the finished tree
}

const state = stateOf(SRC);
/** Position of `text` (the n-th occurrence) plus `offset`. */
const at = (text: string, offset = 0, nth = 1) => {
  let i = -1;
  for (let k = 0; k < nth; k++) i = SRC.indexOf(text, i + 1);
  if (i < 0) throw new Error(`not found: ${text}`);
  return i + offset;
};
/** "Class.member line" of what the name at `pos` refers to. */
const target = (pos: number) => {
  const found = symbolAt(state, pos);
  if (!found) return null;
  const line = state.doc.lineAt(found.symbol.from).number;
  return `${found.symbol.kind} ${found.symbol.name}:${line}`;
};

afterEach(() => setProjectSymbols(() => []));

describe("classes, methods and object literals", () => {
  it("parse without errors", () => {
    let errors = 0;
    syntaxTree(state).iterate({ enter: (n) => void (n.type.isError && errors++) });
    expect(errors).toBe(0);
  });

  it("resolve a member through the object's type, not the first class with that name", () => {
    expect(target(at("v.x;", 2))).toBe("field x:7"); // Vec.x (from `let v = Vec { … }`)
    expect(target(at("c.x;", 2))).toBe("field x:13"); // Counter.x (from `let c: Counter`)
    expect(target(at("p->add", 3))).toBe("method add:16"); // through a pointer
    expect(target(at("make().len", 7))).toBe("method len:9"); // a call's return type
    expect(target(at("vs[1].y", 6))).toBe("field y:8"); // an array element
    expect(target(at("p->get().x", 10))).toBe("field x:7"); // a method's return type
    expect(target(at("(@p).step->count", 11))).toBe("field count:12"); // deref, then a pointer field
  });

  it("resolve this->, implicit members inside methods, and object literal fields", () => {
    expect(target(at("this->count", 6))).toBe("field count:12");
    expect(target(at("count = count", 0))).toBe("field count:12");
    expect(target(at("Vec { x: 3", 6))).toBe("field x:7");
    expect(target(at("Vec { x: 3", 0))).toBe("class Vec:6");
  });

  it("describe fields and methods without let / fn", () => {
    const sig = (pos: number) => signature(state, symbolAt(state, pos)!.symbol);
    expect(sig(at("count: i64"))).toBe("private count: i64 = 0");
    expect(sig(at("add(n"))).toBe("public add(n: i64): i64");
    expect(sig(at("puts(text"))).toBe("fn puts(text: str): i32");
  });

  it("see the expects parameters in the file's code", () => {
    const file = stateOf("expects(x: i32, v: Vec): i64;\nreturn x * v.y;\n");
    const names = visibleSymbols(file, file.doc.length).map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(["x", "v"]));
  });

  it("read types written as text", () => {
    for (const t of ["(Vec)", "[Body, 4]", "[(i32)]", "i64", "[[i32, 2], 3]"]) expect(typeText(parseType(t)!)).toBe(t);
  });

  it("lay classes out like the compiler (C rules; scalars other than 64-bit ones take 4 bytes)", () => {
    expect(layoutOf(state, "Vec")).toEqual({
      size: 8,
      alignment: 4,
      fields: [
        { name: "x", type: "i32", offset: 0, size: 4 },
        { name: "y", type: "i32", offset: 4, size: 4 },
      ],
    });
    const counter = layoutOf(state, "Counter")!;
    expect(counter.fields.map((f) => `${f.name}@${f.offset}`)).toEqual(["count@0", "x@8", "step@16", "tags@24"]);
    expect(counter.size).toBe(40); // 24 + 12, rounded up to 8
    const self = stateOf("<define>\nclass A { public b: B; }\nclass B { public a: A; }\n<!define>\n");
    expect(layoutOf(self, "A")).toBeNull(); // contains itself
  });
});

describe("other files of a project", () => {
  const other = (text: string, path = "/proj/src/lib.frc") => symbolsIn(path, text);
  const project: ProjectSymbol[] = [
    ...other("<define>\nclass Body {\n    public mass: i64 = 1;\n    public pos: Vec2;\n    private secret: i32;\n}\nclass Vec2 { public x: i32; }\nfn weigh(b: Body): i64 { return b.mass; }\n<!define>\n"),
    ...other("expects(x: i32): i32;\nlet local = 1;\nreturn x * x;\n", "/proj/src/square.frc"),
  ];

  it("index a file's code as a function named after the file", () => {
    const square = project.find((s) => s.name === "square")!;
    expect(square).toMatchObject({ kind: "function", detail: "square(x: i32): i32", type: "i32", line: 1 });
    expect(project.find((s) => s.name === "local")?.fileLocal).toBe(true);
    expect(symbolsIn("/proj/src/app.frc", "return 0;\n", true).find((s) => s.name === "app")).toBeUndefined();
  });

  it("resolve names, types and members defined in another file", () => {
    setProjectSymbols(() => project);
    const doc = "let b: Body;\nlet n = square(7);\nb.pos.x;\nlocal;\n";
    const s = stateOf(doc);
    const at = (text: string, offset = 0) => doc.indexOf(text) + offset;
    expect(projectSymbolAt(s, at("square"))?.symbol).toMatchObject({ path: "/proj/src/square.frc", line: 1 });
    expect(projectSymbolAt(s, at("Body"))?.symbol).toMatchObject({ kind: "class", line: 2 });
    expect(projectSymbolAt(s, at("b.pos.x", 6))?.symbol).toMatchObject({ container: "Vec2", name: "x" });
    expect(projectSymbolAt(s, at("local;"))).toBeNull(); // another file's local
    expect(layoutOf(s, "Body")?.fields.map((f) => `${f.name}@${f.offset}`)).toEqual(["mass@0", "pos@8", "secret@12"]);
  });

  async function complete(doc: string) {
    const s = stateOf(doc);
    const sources = s.languageDataAt<CompletionSource>("autocomplete", doc.length);
    const results = await Promise.all(sources.map((source) => source(new CompletionContext(s, doc.length, false))));
    return results.filter((r): r is CompletionResult => r !== null).flatMap((r) => r.options.map((o) => o.label));
  }

  it("complete the members of the object's class (private ones only inside it)", async () => {
    setProjectSymbols(() => project);
    expect((await complete("let b: Body;\nb.")).sort()).toEqual(["mass", "pos"]);
    expect((await complete("let b: Body;\nb.pos.")).sort()).toEqual(["x"]);
    const local = SRC.replace("return v.len();\n", "");
    expect((await complete(local + "c.")).sort()).toEqual(["add", "get", "step", "tags", "x"]);
    expect((await complete(local + "p->step->")).sort()).toEqual(["add", "get", "step", "tags", "x"]);
    expect(await complete("let n = squ")).toContain("square");
  });
});
