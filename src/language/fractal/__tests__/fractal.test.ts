import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { foldable, getIndentation, indentUnit, language, syntaxTree } from "@codemirror/language";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { highlightTree, tagHighlighter, tags as t } from "@lezer/highlight";
import type { Tree } from "@lezer/common";
import { fractal, fractalLanguage } from "..";
import { languageFor } from "../..";

const parse = (code: string) => fractalLanguage.parser.parse(code);

/** Names of error nodes (⚠) in the tree. */
function errors(tree: Tree, code: string) {
  const found: string[] = [];
  tree.iterate({
    enter: (n) => {
      if (n.type.isError) found.push(`${n.from}: …${code.slice(Math.max(0, n.from - 15), n.from + 15)}…`);
    },
  });
  return found;
}

/** Compact tree string for structure checks (punctuation unquoted). */
const shape = (code: string) => parse(code).toString().replace(/"/g, "");

const programs: Record<string, string> = {
  readmeSample: `/* Statements above <define> are not allowed.
   Definitions go inside <define>...<!define>. */

<define>

fn add(a: i32, b: i32): i32 {
    return a + b;
}

@external
fn printf(fmt: i32): i32;

<!define>

let result: i32 = add(2, 3);

let p: (i32) = &result;     // (T) is a pointer to T
let v:  i32  = @p;           // @ dereferences a pointer

if v == 5 => {
    printf(v);
} else {
    printf(0);
}
`,
  testFile: `<define>

@external
fn printf(fmt: str): i32;

fn m(a: (str)): str {
    return @a;
}

fn main(): i32 {
    let b = "Hiii";
    let c: i32 = 1;
    let p = m(&b);
    if c == 1 => printf(p);
    else
        printf("Nahh");
}

<!define>`,
  nestedPointers: `<define>
fn main(): i32 {
    let a: i32 = 0;
    let p: (i32) = &a;
    let pp: ((i32)) = &p;
    @@pp = 99;
    return a;
}
<!define>
`,
  loops: `<define>
fn main(): i32 {
    let i: i32 = 0;
    let sum: i32 = 0;
    while i < 10 => {
        i = i + 1;
        sum += i;
    }
    loop {
        if sum >= 100 and i != 3 or !done => break;
        continue;
    }
    return sum;
}
<!define>
`,
  classesAndMore: `<define>
const PI: f32 = 3.14;
class Point {
    public x: i32 = 0;
    public y: i32;
    private id: i32;
    public length(): f64 { return 0.0; }
}
@internal
fn helper(): i32 return 0;
fn noArgs { ; }
fn arrays(xs: [i32]): [i32] {
    let ys = [1, 2, 3];
    let c = 'c';
    let q = "esc \\" \\n";
    let m = point.x + ptr->y * -n % 2 ^ ~bits & mask;
    return ys;
}
<!define>
`,
};

/**
 * The compiler's own test programs, when its repository is checked out next
 * to this one (or FRACTAL_PROGRAMS points at a folder of .frc files), so the
 * grammar keeps up with the language. Skipped otherwise.
 */
const compilerPrograms = process.env.FRACTAL_PROGRAMS ?? resolve(process.cwd(), "../Fractal-1/Tests/programs");
const compilerFiles = existsSync(compilerPrograms) ? readdirSync(compilerPrograms).filter((f) => f.endsWith(".frc")).sort() : [];
// The language features by themselves, next to them.
const featurePrograms = resolve(compilerPrograms, "../features");

describe("Fractal grammar", () => {
  it.each(Object.entries(programs))("parses %s without errors", (_, code) => {
    expect(errors(parse(code), code)).toEqual([]);
  });

  it.skipIf(!compilerFiles.length)("parses every program in the compiler's tests", () => {
    const features = existsSync(featurePrograms) ? readdirSync(featurePrograms).filter((f) => f.endsWith(".frc")) : [];
    const failures = [...compilerFiles.map((f) => join(compilerPrograms, f)), ...features.map((f) => join(featurePrograms, f))]
      .map((file) => {
        const code = readFileSync(file, "utf8");
        return { file, errors: errors(parse(code), code) };
      })
      .filter((f) => f.errors.length);
    expect(failures).toEqual([]);
  });

  it("groups definitions in <define> blocks and decorators with their definition", () => {
    expect(shape("<define>\n@external\nfn printf(fmt: i32): i32;\n<!define>")).toBe(
      "Program(DefineBlock(DefineOpen,DecoratedDefinition(Decorator(@,DecoratorName(external))," +
        "FunctionDefinition(fn,FunctionName,ParamList((,Param(ParamName,:,PrimitiveType(i32)),)),:," +
        "PrimitiveType(i32),EmptyStatement(;))),DefineClose))",
    );
  });

  it("parses pointer and array types", () => {
    expect(shape("let p: ((i32)) = &a;")).toContain(
      "VariableDefinition(let,VariableDefinitionName,:,PointerType((,PointerType((,PrimitiveType(i32),)),)),UnaryExpression(AddressOp(&),VariableName),;)",
    );
    expect(shape("let xs: [Point];")).toContain("ArrayType([,TypeName,])");
    expect(shape("let a: [i32, 5];")).toContain("ArrayType([,PrimitiveType(i32),,,Number,])");
    expect(shape("let m: [[i32, 3], 2];")).toContain("ArrayType([,ArrayType([,PrimitiveType(i32),,,Number,]),,,Number,])");
  });

  it("follows the compiler's operator precedence", () => {
    expect(shape("a + b * c;")).toBe(
      "Program(ExpressionStatement(BinaryExpression(VariableName,ArithOp,BinaryExpression(VariableName,ArithOp,VariableName)),;))",
    );
    expect(shape("@p = 42;")).toBe(
      "Program(ExpressionStatement(AssignmentExpression(UnaryExpression(DerefOp(@),VariableName),AssignOp,Number),;))",
    );
    expect(shape("x = y = 1;")).toBe(
      "Program(ExpressionStatement(AssignmentExpression(VariableName,AssignOp,AssignmentExpression(VariableName,AssignOp,Number)),;))",
    );
    expect(shape("a or b and c;")).toContain("BinaryExpression(VariableName,or,BinaryExpression(VariableName,and,VariableName))");
    expect(shape("a[i + 1] = m[1][2];")).toContain("AssignmentExpression(IndexExpression(VariableName,[,BinaryExpression(VariableName,ArithOp,Number),]),AssignOp,IndexExpression(IndexExpression(VariableName,[,Number,]),[,Number,]))");
    expect(shape("let p: (i32) = &a[2];")).toContain("UnaryExpression(AddressOp(&),IndexExpression(VariableName,[,Number,]))");
    expect(shape("let b = [10, 20];")).toContain("ArrayExpression([,Number,,,Number,])");
    expect(shape("f(x).y;")).toContain("MemberExpression(CallExpression(VariableName,ArgList((,VariableName,))),.,PropertyName)");
  });

  it("attaches a dangling else to the nearest if", () => {
    expect(shape("if a => if b => x; else y;")).toBe(
      "Program(IfStatement(if,VariableName,=>,IfStatement(if,VariableName,=>,ExpressionStatement(VariableName,;),else,ExpressionStatement(VariableName,;))))",
    );
  });

  it("ends an unterminated string at the line break", () => {
    const code = 'let s = "unfinished\nlet t = 1;';
    expect(shape(code)).toContain("VariableDefinition(let,VariableDefinitionName,Number,;)");
  });

  it("keeps going after errors (half-typed code still has structure)", () => {
    const code = "<define>\nfn main(): i32 {\n    let x = \n    return 1;\n}\n<!define>\n";
    const tree = parse(code);
    expect(errors(tree, code).length).toBeGreaterThan(0);
    expect(tree.toString()).toContain("FunctionDefinition(fn,FunctionName");
    expect(tree.toString()).toContain("ReturnStatement");
  });
});

describe("Fractal highlighting", () => {
  /** Maps the tags we care about to readable class names. */
  const highlighter = tagHighlighter([
    { tag: t.keyword, class: "keyword" },
    { tag: t.processingInstruction, class: "define" },
    { tag: t.annotation, class: "decorator" },
    { tag: t.standard(t.typeName), class: "primitive" },
    { tag: t.typeName, class: "type" },
    { tag: t.definition(t.function(t.variableName)), class: "fn-def" },
    { tag: t.function(t.variableName), class: "call" },
    { tag: t.definition(t.variableName), class: "var-def" },
    { tag: t.string, class: "string" },
    { tag: t.number, class: "number" },
    { tag: t.bool, class: "bool" },
    { tag: t.null, class: "null" },
    { tag: t.comment, class: "comment" },
    { tag: t.derefOperator, class: "deref" },
  ]);

  /** text → highlight class, for every highlighted token. */
  function classes(code: string) {
    const out: [string, string][] = [];
    highlightTree(parse(code), highlighter, (from, to, cls) => out.push([code.slice(from, to), cls]));
    return out;
  }

  it("tags keywords, types, definitions, calls and literals", () => {
    const code = '<define>\n@external\nfn add(a: i32): Point { let p = 0; return f("s", 1, true, null); }\n<!define>';
    expect(Object.fromEntries(classes(code))).toEqual({
      "<define>": "define",
      "@external": "decorator",
      fn: "keyword",
      add: "fn-def",
      a: "var-def",
      i32: "primitive",
      Point: "type",
      let: "keyword",
      p: "var-def",
      "0": "number",
      return: "keyword",
      f: "call",
      '"s"': "string",
      "1": "number",
      true: "bool",
      null: "null",
      "<!define>": "define",
    });
  });

  it("tags @ as a decorator in definitions and as dereference in expressions", () => {
    const code = "<define>\n@internal\nfn f(): i32 { return @p + &q; }\n<!define>";
    expect(classes(code).filter(([text]) => /^[@&]/.test(text))).toEqual([
      ["@internal", "decorator"],
      ["@", "deref"],
      ["&", "deref"],
    ]);
  });

  it("tags comments", () => {
    const c = new Map(classes("// line\n/* block */ x;"));
    expect(c.get("// line")).toBe("comment");
    expect(c.get("/* block */")).toBe("comment");
  });
});

describe("Fractal editing", () => {
  const state = (doc: string) => EditorState.create({ doc, extensions: [fractal(), indentUnit.of("    ")] });
  const indentAt = (doc: string) => {
    const s = state(doc);
    syntaxTree(s); // parse
    return getIndentation(s, s.doc.length);
  };

  it("indents blocks, definitions sit at the margin", () => {
    expect(indentAt("<define>\nfn main(): i32 {\n")).toBe(4);
    expect(indentAt("<define>\n")).toBe(0);
    expect(indentAt("<define>\nfn main(): i32 {\n    if x =>\n")).toBe(8);
    expect(indentAt("<define>\nclass P {\n")).toBe(4);
  });

  it("folds function bodies and <define> blocks", () => {
    const doc = "<define>\nfn main(): i32 {\n    return 0;\n}\n<!define>\n";
    const s = state(doc);
    const fnLine = s.doc.line(2);
    expect(foldable(s, fnLine.from, fnLine.to)).toEqual({ from: fnLine.to, to: s.doc.line(4).from });
    const defineLine = s.doc.line(1);
    expect(foldable(s, defineLine.from, defineLine.to)).toEqual({ from: defineLine.to, to: s.doc.line(5).from - 1 });
  });

  async function complete(doc: string, explicit = false) {
    const s = state(doc);
    const pos = doc.length;
    const sources = s.languageDataAt<CompletionSource>("autocomplete", pos);
    const results = await Promise.all(sources.map((source) => source(new CompletionContext(s, pos, explicit))));
    return results.filter((r): r is CompletionResult => r !== null).flatMap((r) => r.options.map((o) => o.label));
  }

  it("completes keywords, snippets and names visible at the cursor", async () => {
    const labels = await complete("<define>\nfn addNumbers(count: i32): i32 { return 0; }\nclass Shape {}\n<!define>\nad");
    expect(labels).toEqual(expect.arrayContaining(["addNumbers", "Shape", "fn", "while", "i32", "define"]));
    expect(labels).not.toContain("count"); // a parameter, outside its function
  });

  it("completes parameters and locals inside a function", async () => {
    const labels = await complete("<define>\nfn f(count: i32): i32 {\n    let total = 0;\n    co");
    expect(labels).toEqual(expect.arrayContaining(["count", "total", "f"]));
  });

  it("completes class members after . and ->", async () => {
    const doc = "<define>\nclass P {\n    public x: i32;\n    public len(): i32 { return 0; }\n}\n<!define>\n";
    const dot = await complete(doc + "p.");
    expect(dot.sort()).toEqual(["len", "x"]);
    expect(await complete(doc + "ptr->l")).toEqual(expect.arrayContaining(["len", "x"]));
  });

  it("doesn't complete inside strings or comments", async () => {
    expect(await complete('let s = "wh')).toEqual([]);
    expect(await complete("// wh")).toEqual([]);
  });

  it("is used for .frc files only", () => {
    const frc = EditorState.create({ extensions: [languageFor("/p/src/main.frc")] });
    expect(frc.facet(language)?.name).toBe("fractal");
    const other = EditorState.create({ extensions: [languageFor("/p/notes.txt")] });
    expect(other.facet(language)).toBeNull();
  });
});
