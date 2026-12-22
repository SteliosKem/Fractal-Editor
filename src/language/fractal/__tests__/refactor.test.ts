import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { indentUnit } from "@codemirror/language";
import { fractal, fractalLanguage } from "..";
import { setCompilerSymbols, type CompilerDefinition, type CompilerName, type CompilerSymbols } from "../compiler-symbols";
import {
  addTypeAnnotation,
  extractFunction,
  extractFunctionTarget,
  extractVariable,
  extractVariableTarget,
  inlineVariable,
  refactoringsAt,
  type Outcome,
} from "../refactor";

const PATH = "/p/main.frc";

/**
 * Symbols like the compiler's, worked out from the syntax: each name is the
 * nearest declaration of it before (tests use distinct names), its type from `types`.
 */
function fakeSymbols(code: string, types: Record<string, string>): CompilerSymbols {
  const tree = fractalLanguage.parser.parse(code);
  const definitions: CompilerDefinition[] = [];
  const names: CompilerName[] = [];
  const where = (n: SyntaxNode) => {
    const before = code.slice(0, n.from);
    return { line: before.split("\n").length, col: n.from - before.lastIndexOf("\n") - 1, len: n.to - n.from };
  };
  tree.iterate({
    enter: (n) => {
      const text = code.slice(n.from, n.to);
      const kinds: Record<string, string> = { VariableDefinitionName: "local", ParamName: "parameter", FunctionName: "function" };
      if (kinds[n.name]) {
        const isConst = n.name === "VariableDefinitionName" && code.slice(n.node.parent!.from).startsWith("const");
        const global = n.node.parent?.parent?.name === "DefineBlock" && n.name === "VariableDefinitionName";
        definitions.push({ id: definitions.length, kind: global ? "global" : isConst ? "constant" : kinds[n.name], name: text, type: types[text], place: { path: PATH, ...where(n.node) } });
      } else if (n.name === "VariableName") {
        const def = [...definitions].reverse().find((d) => d.name === text);
        names.push({ ...where(n.node), definition: def?.id, type: def?.type });
      }
    },
  });
  return { definitions, files: [{ path: PATH, names }] };
}

function stateOf(code: string, symbols: CompilerSymbols | null) {
  const state = EditorState.create({ doc: code, extensions: [fractal(), indentUnit.of("    ")] });
  return state.update({ effects: setCompilerSymbols.of({ run: symbols, path: PATH }) }).state;
}

const loaded = (code: string, types: Record<string, string> = {}) => stateOf(code, fakeSymbols(code, types));

function apply(state: EditorState, outcome: Outcome): string {
  if ("problem" in outcome) throw new Error(outcome.problem);
  return state.update({ changes: outcome.changes }).state.doc.toString();
}

/** The range of the `nth` `text`. */
function range(code: string, text: string, nth = 0): [number, number] {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = code.indexOf(text, at + 1);
  if (at < 0) throw new Error(`no ${text}`);
  return [at, at + text.length];
}

const problemOf = (o: Outcome | { problem: string } | object) => ("problem" in o ? o.problem : null);

describe("Extract to Variable", () => {
  const code = "<define>\nfn f(a: i64, b: i64): i64 {\n    return a + b * 2;\n}\nfn g(a2: i64): i64 { return a2 + 1; }\n<!define>\n";

  it("declares the value just before its statement, with a suggested name", () => {
    const state = loaded(code);
    expect(apply(state, extractVariable(state, ...range(code, "b * 2"), "twice"))).toContain("    let twice = b * 2;\n    return a + twice;\n");
    // On one line: before the statement, on that line; the selection's spaces don't count.
    expect(extractVariableTarget(state, ...range(code, " a2 + 1"))).toMatchObject({ suggestion: "value" });
    expect(apply(state, extractVariable(state, ...range(code, "a2 + 1"), "value"))).toContain("{ let value = a2 + 1; return value; }");
    const out = extractVariable(state, ...range(code, "b * 2"), "twice");
    expect("select" in out && out.select).toEqual({ from: code.indexOf("a + b") + "let twice = b * 2;\n    ".length + 4, to: code.indexOf("a + b") + "let twice = b * 2;\n    ".length + 9 });
  });

  it("suggests names from what the expression is", () => {
    const c = "<define>\nfn getSize(): i64 { return 1; }\nfn add(p: i64, q: i64): i64 { return p + q; }\n<!define>\nlet n = getSize() + 1;\nlet m = add(n, 2) * 3;\nlet ok = n > 2;\n";
    const state = loaded(c);
    expect(extractVariableTarget(state, ...range(c, "getSize()", 1))).toMatchObject({ suggestion: "size" });
    expect(extractVariableTarget(state, ...range(c, "add(n, 2)"))).toMatchObject({ suggestion: "result" });
    expect(extractVariableTarget(state, ...range(c, "n > 2"))).toMatchObject({ suggestion: "condition" });
    expect(problemOf(extractVariable(state, ...range(c, "getSize() + 1"), "m"))).toMatch(/already used/);
    expect(problemOf(extractVariable(state, ...range(c, "getSize() + 1"), "if"))).toMatch(/can't be a name/);
  });

  it("refuses where the value would run at another time, or isn't a value", () => {
    const c = [
      "<define>",
      "let g = 1 + 2;",
      "fn f(a: i64, b: i64, c: bool): i64 {",
      "    while a < 10 => a = a + 1;",
      "    if c => b = b * 2;",
      "    if c and a > b => { return 1; }",
      "    a = b + 1;",
      "    return f(a, b, c);",
      "}",
      "<!define>",
      "",
    ].join("\n");
    const state = loaded(c);
    const problem = (text: string, nth = 0) => problemOf(extractVariableTarget(state, ...range(c, text, nth)));
    expect(problem("a < 10")).toMatch(/while loop/);
    expect(problem("b * 2")).toMatch(/\{ \}/);
    expect(problem("a > b")).toMatch(/right of “and”/);
    expect(problem("1 + 2")).toMatch(/in a function/);
    const assigned = c.indexOf("a = b + 1");
    expect(problemOf(extractVariableTarget(state, assigned, assigned + 1))).toMatch(/assigned to/);
    const callee = c.indexOf("f(a, b, c)");
    expect(problemOf(extractVariableTarget(state, callee, callee + 1))).toMatch(/function being called/);
    expect(problem("b + 1;")).toMatch(/whole expression/);
    expect(problem("c and a > b")).toBeNull(); // the whole condition is fine
  });
});

describe("Extract to Function", () => {
  const top = [
    "<define>",
    "fn add(a: i64, b: i64): i64 { return a + b; }",
    "<!define>",
    "let x = 3;",
    "let y = 4;",
    "let s = add(x, y);",
    "let t = s * 2;",
    "return t;",
    "",
  ].join("\n");
  const types = { x: "i64", y: "i64", s: "i64", t: "i64", a: "i64", b: "i64" };

  it("takes what the code uses as parameters and returns the variable used after it", () => {
    const state = loaded(top, types);
    const selected = range(top, "let s = add(x, y);\nlet t = s * 2;");
    expect(extractFunctionTarget(state, ...selected)).toMatchObject({ suggestion: "extracted" });
    expect(apply(state, extractFunction(state, ...selected, "scaled"))).toBe(
      [
        "<define>",
        "fn add(a: i64, b: i64): i64 { return a + b; }",
        "",
        "fn scaled(x: i64, y: i64): i64 {",
        "    let s = add(x, y);",
        "    let t = s * 2;",
        "    return t;",
        "}",
        "<!define>",
        "let x = 3;",
        "let y = 4;",
        "let t = scaled(x, y);",
        "return t;",
        "",
      ].join("\n"),
    );
    const out = extractFunction(state, ...selected, "scaled");
    const after = apply(state, out);
    expect("select" in out && after.slice(out.select!.from, out.select!.to)).toBe("scaled");
  });

  it("puts a function's code after that function, and starts a <define> block when there is none", () => {
    const c = "<define>\nfn f(n: i64): i64 {\n    let m = n * 2;\n    if m > 3 => {\n        m = 3;\n    }\n    return m;\n}\n<!define>\n";
    const state = loaded(c, { n: "i64", m: "i64" });
    expect(apply(state, extractFunction(state, ...range(c, "let m = n * 2;"), "doubled"))).toBe(
      "<define>\nfn f(n: i64): i64 {\n    let m = doubled(n);\n    if m > 3 => {\n        m = 3;\n    }\n    return m;\n}\n\nfn doubled(n: i64): i64 {\n    let m = n * 2;\n    return m;\n}\n<!define>\n",
    );
    const plain = "let k = 2;\nlet j = k + 1;\nreturn j;\n";
    const s2 = loaded(plain, { k: "i64", j: "i64" });
    expect(apply(s2, extractFunction(s2, ...range(plain, "let j = k + 1;"), "next"))).toBe(
      "let k = 2;\n<define>\nfn next(k: i64): i64 {\n    let j = k + 1;\n    return j;\n}\n<!define>\n\nlet j = next(k);\nreturn j;\n",
    );
  });

  it("refuses code that returns, changes outer variables or leaves two values", () => {
    const c = [
      "<define>",
      "fn f(n: i64): i64 {",
      "    let a = 1;",
      "    let b = 2;",
      "    n = n + 1;",
      "    loop {",
      "        if n > 3 => break;",
      "    }",
      "    return a + b + n;",
      "}",
      "<!define>",
      "",
    ].join("\n");
    const state = loaded(c, { n: "i64", a: "i64", b: "i64" });
    const problem = (text: string) => problemOf(extractFunctionTarget(state, ...range(c, text)));
    expect(problem("return a + b + n;")).toMatch(/returns/);
    expect(problem("n = n + 1;")).toMatch(/changes n/);
    expect(problem("let a = 1;\n    let b = 2;")).toMatch(/a, b are used after it/);
    expect(problem("if n > 3 => break;")).toMatch(/break for a loop outside/);
    expect(problem("loop {\n        if n > 3 => break;\n    }")).toBeNull();
    expect(problem("a = 1;")).toMatch(/whole statements/);
    expect(problemOf(extractFunction(state, ...range(c, "let a = 1;"), "f"))).toMatch(/already used/);
  });
});

describe("Inline Variable", () => {
  it("puts the value at each use (in parentheses where needed) and removes the declaration", () => {
    const c = "<define>\nfn g(v: i64): i64 { return v; }\nfn f(a: i64, b: i64): i64 {\n    let s = a + b;\n    let r = g(s);\n    return s * 2 + r;\n}\n<!define>\n";
    const state = loaded(c);
    expect(apply(state, inlineVariable(state, c.indexOf("s = a")))).toContain("{\n    let r = g(a + b);\n    return (a + b) * 2 + r;\n}");
    // From a use, too.
    expect(apply(state, inlineVariable(state, c.indexOf("s * 2")))).toContain("return (a + b) * 2 + r;");
    expect(apply(state, inlineVariable(state, c.indexOf("r;")))).toContain("    return s * 2 + g(s);\n}");
  });

  it("refuses variables that change, values that call twice or whose inputs change", () => {
    const c = [
      "<define>",
      "fn g(v: i64): i64 { return v; }",
      "fn f(a: i64): i64 {",
      "    let once = g(a);",
      "    let changed = a + 1;",
      "    changed = 2;",
      "    let p = &a;",
      "    let input = a * 2;",
      "    a = 5;",
      "    let unused = 1;",
      "    return once + once + input;",
      "}",
      "<!define>",
      "",
    ].join("\n");
    const state = loaded(c);
    const problem = (text: string) => problemOf(inlineVariable(state, c.indexOf(text)));
    expect(problem("once =")).toMatch(/call it 2 times/);
    expect(problem("changed =")).toMatch(/changed on line 6/);
    expect(problem("input =")).toMatch(/a changes on line 9/);
    expect(problem("a: i64")).toMatch(/parameter/);
    expect(problem("g(v")).toMatch(/function/);
    expect(apply(state, inlineVariable(state, c.indexOf("unused")))).not.toContain("unused");
  });
});

describe("Add Type Annotation and the Refactor menu", () => {
  it("writes the compiler's type, and lists what can run", () => {
    const c = "let total = 1 + 2;\nlet n: i64 = total;\nreturn n;\n";
    const state = loaded(c, { total: "i64", n: "i64" });
    expect(apply(state, addTypeAnnotation(state, c.indexOf("total")))).toBe("let total: i64 = 1 + 2;\nlet n: i64 = total;\nreturn n;\n");
    expect(problemOf(addTypeAnnotation(state, c.indexOf("n:")))).toMatch(/already has a type/);
    expect(problemOf(addTypeAnnotation(stateOf(c, null), 5))).toMatch(/check the file/);
    expect(refactoringsAt(state, c.indexOf("total"), c.indexOf("total"))).toEqual(["inline-variable", "add-type-annotation"]);
    expect(refactoringsAt(state, ...range(c, "1 + 2"))).toEqual(["extract-variable"]);
    expect(refactoringsAt(state, ...range(c, "let total = 1 + 2;"))).toEqual(["extract-function"]);
  });
});

// ---------- With the real compiler: the refactored programs still compile and do the same ----------

const compiler = process.env.FRACTAL_COMPILER ?? "";

/** The compiler's --symbols, read like the editor does (src-tauri/src/fractal_symbols.rs). */
function realSymbols(source: string, dir: string): CompilerSymbols {
  const out = execFileSync(compiler, ["-f", source, "-o", join(dir, "check"), "--check", "--json", "--symbols"], { encoding: "utf8" });
  interface Range {
    start: { line: number; column: number; offset: number };
    end: { offset: number };
  }
  const json = JSON.parse(out).symbols as {
    definitions: (CompilerDefinition & { file?: string; range?: Range })[];
    references: { file: string; range: Range; definition: number }[];
    types: { file: string; range: Range; type: string }[];
  };
  const ours = (file?: string) => !!file && resolve(file).toLowerCase() === resolve(source).toLowerCase();
  const place = (r: Range) => ({ line: r.start.line, col: r.start.column - 1, len: r.end.offset - r.start.offset });
  const names = new Map<string, CompilerName>();
  for (const r of json.references.filter((x) => ours(x.file))) names.set(`${r.range.start.offset}`, { ...place(r.range), definition: r.definition });
  for (const t of json.types.filter((x) => ours(x.file))) {
    const key = `${t.range.start.offset}`;
    names.set(key, { ...(names.get(key) ?? place(t.range)), type: t.type });
  }
  return {
    definitions: json.definitions.map(({ file, range, ...d }) => ({ ...d, place: ours(file) && range ? { path: PATH, ...place(range) } : undefined })),
    files: [{ path: PATH, names: [...names.values()] }],
  };
}

function exitCode(code: string, dir: string, name: string): number | null {
  const source = join(dir, `${name}.frc`);
  writeFileSync(source, code);
  execFileSync(compiler, ["-f", source, "-o", join(dir, name)], { stdio: "ignore" });
  const run = spawnSync(join(dir, name, process.platform === "win32" ? `${name}.exe` : name));
  return run.status;
}

describe.skipIf(!compiler)("refactoring with the real compiler", () => {
  it("keeps the program's result", () => {
    const code = [
      "<define>",
      "fn add(a: i64, b: i64): i64 { return a + b; }",
      "<!define>",
      "let x = 3;",
      "let y = add(x, 4) * 2;",
      "let z = y - 1;",
      "if z > 10 => {",
      "    z = z + x;",
      "}",
      "return i32(z);",
      "",
    ].join("\n");
    const dir = mkdtempSync(join(tmpdir(), "fe-refactor-"));
    writeFileSync(join(dir, "main.frc"), code);
    const state = stateOf(code, realSymbols(join(dir, "main.frc"), dir));
    expect(exitCode(code, dir, "original")).toBe(16);
    const variants: Record<string, string> = {
      variable: apply(state, extractVariable(state, ...range(code, "add(x, 4)"), "sum")),
      function: apply(state, extractFunction(state, ...range(code, "let y = add(x, 4) * 2;\nlet z = y - 1;"), "start")),
      inline: apply(state, inlineVariable(state, code.indexOf("y - 1"))),
      typed: apply(state, addTypeAnnotation(state, code.indexOf("z ="))),
    };
    expect(variants.function).toContain("fn start(x: i32): i64 {");
    expect(variants.inline).toContain("let z = (add(x, 4) * 2) - 1;");
    expect(variants.typed).toContain("let z: i64 = y - 1;");
    for (const [name, variant] of Object.entries(variants)) expect([name, exitCode(variant, dir, name)]).toEqual([name, 16]);
  }, 60_000);
});
