import { describe, expect, it } from "vitest";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { ensureSyntaxTree, indentUnit } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { formatText } from "../../../editor/format";
import { fractal, fractalLanguage } from "..";
import { parametersOf } from "../arguments";
import { parameterNames } from "../inlay";
import { extractFunctionTarget, extractVariableTarget } from "../refactor";
import { parseType, references, signature, symbolAt, typeOf, typeText, unhandledVariantsAt } from "../symbols";

// Loops, function values, named arguments, slices, `$"…"`, `defer`, `where`,
// units, operators and examples (the compiler's 2026-12 language additions).

const CODE = `<define>
enum Item { Num(i64), Text(str), Empty }
class Vec {
    public x: i64 = 0;
    public init(x: i64 = 0) { this->x = x; }
    public operator +(other: Vec): Vec { return Vec(x + other.x); }
    public operator [](i: i64): f64 { return 1.0; }
    public size(): i64 { return 3; }
    public pick<T>(v: T): i32 { return 1; }
}
fn box(w: i32, height: i32 = 1 where height > 0): i32 { return w * height; }
fn apply(f: fn(i64): bool, speed: f64<m/s^2>): i64 { return 0; }
example box(2, height: 3) == 6;
<!define>
let items: [i32, 3] = [1, 2, 3];
for i, x in items => { let twice = x * 2; }
for n in 0..10 => { let s = n; }
let part = items[1..3];
let first = part[0];
let text = $"{first:.2} and {part.size}";
let check: fn(i64): bool = fn(k) => k > 2;
let answer = check(4);
let item: Item = Item.Num(3);
match item {
    Num(value) => { let kept = value; }
    Empty => { }
}
let a = Vec(1);
let sum = a + a;
let at = a[0];
let picked = a.pick::<i64>(2);
let wide = box(4, height: 2);
defer print(text);
let height = 5;
`;

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [fractal(), indentUnit.of("    ")] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state;
}
const state = stateOf(CODE);
/** Just inside the `nth` `text`. */
const pos = (text: string, nth = 0, doc = CODE) => {
  let i = -1;
  for (let k = 0; k <= nth; k++) i = doc.indexOf(text, i + 1);
  if (i < 0) throw new Error(`no ${text}`);
  return i;
};
const lineOf = (at: number) => state.doc.lineAt(at).number;
const typeAfter = (name: string) => {
  const def = ensureSyntaxTree(state, CODE.length)!.resolveInner(pos(`let ${name}`) + 4, 1).parent!;
  const value = def.lastChild!.name === ";" ? def.lastChild!.prevSibling! : def.lastChild!;
  const type = typeOf(state, value);
  return type && typeText(type);
};

describe("names", () => {
  it("find a loop's variables, only in its body", () => {
    expect(symbolAt(state, pos("x * 2"))?.symbol.from).toBe(pos("x in items"));
    expect(symbolAt(state, pos("n; }"))?.symbol.from).toBe(pos("n in 0"));
    expect(symbolAt(state, pos("x in items"))?.symbol.name).toBe("x");
    const outside = stateOf("for i in 0..i => { }\n");
    expect(symbolAt(outside, "for i in 0..".length)).toBeNull();
  });

  it("find what a match arm names, and a function value's parameter", () => {
    expect(symbolAt(state, pos("value; }"))?.symbol.from).toBe(pos("value)"));
    expect(symbolAt(state, pos("k > 2"))?.symbol.from).toBe(pos("k) =>"));
  });

  it("lead from a named argument to the parameter, and count it as a reference", () => {
    const parameter = pos("height: i32");
    expect(symbolAt(state, pos("height: 2"))?.symbol.from).toBe(parameter);
    const found = references(state, symbolAt(state, parameter)!.symbol).map((r) => lineOf(r.from));
    // Its definition, `where`, the body, the example and the call; not the variable at the end.
    expect(found).toEqual([11, 11, 11, 13, 32]);
    const init = stateOf("<define>\nclass P { public init(x: i64) { } }\n<!define>\nlet p = P(x: 1);\n");
    expect(symbolAt(init, init.doc.toString().indexOf("x: 1"))?.symbol.from).toBe(init.doc.toString().indexOf("x: i64"));
  });

  it("don't take a unit for a type or variable", () => {
    expect(symbolAt(state, pos("m/s"))).toBeNull();
  });

  it("describe loop variables and bindings", () => {
    const sig = (at: number) => signature(state, symbolAt(state, at)!.symbol);
    expect(sig(pos("x in items"))).toBe("for i, x in items");
    expect(sig(pos("value)"))).toBe("Num(value)");
    expect(sig(pos("box("))).toContain("height: i32 = 1 where height > 0");
  });
});

describe("types", () => {
  it("follow loops, slices, strings, function values, operators and bindings", () => {
    expect(typeAfter("twice")).toBeNull(); // arithmetic is left to the compiler
    expect(typeAfter("s =")).toBe("i64");
    expect(typeAfter("part")).toBe("[i32]");
    expect(typeAfter("first")).toBe("i32");
    expect(typeAfter("text")).toBe("str");
    expect(typeAfter("answer")).toBe("bool");
    expect(typeAfter("kept")).toBe("i64");
    expect(typeAfter("sum")).toBe("Vec");
    expect(typeAfter("at")).toBe("f64");
    expect(typeAfter("picked")).toBe("i32");
  });

  it("are read from text", () => {
    expect(parseType("fn(fn(i32): bool, [i64]): (Vec)")).toMatchObject({ kind: "function", returns: { kind: "pointer", to: { kind: "class", name: "Vec" } } });
    expect(parseType("fn(i32)")).toMatchObject({ kind: "function", returns: null });
    expect(parseType("f64<m/s^2>")).toEqual({ kind: "other", text: "f64<m/s^2>" });
  });
});

describe("match with bindings", () => {
  it("counts an arm that names its value as handled", () => {
    expect(unhandledVariantsAt(state, pos("    Empty =>"))?.map((v) => v.name)).toEqual(["Text"]);
  });
});

describe("completion", () => {
  async function complete(doc: string, explicit = true): Promise<string[]> {
    const at = doc.indexOf("|");
    const s = stateOf(doc.replace("|", ""));
    const out: string[] = [];
    for (const source of s.languageDataAt<CompletionSource>("autocomplete", at)) {
      const result = (await source(new CompletionContext(s, at, explicit))) as CompletionResult | null;
      const typed = result ? s.sliceDoc(result.from, at) : "";
      for (const o of result?.options ?? []) if (o.label.startsWith(typed)) out.push(o.label);
    }
    return out;
  }
  const defs = CODE.slice(0, pos("<!define>") + 10);

  it("offers a call's parameters by name, without those it has", async () => {
    expect(await complete(`${defs}box(|);`)).toEqual(expect.arrayContaining(["w:", "height:"]));
    const second = await complete(`${defs}box(4, |);`);
    expect(second).toContain("height:");
    expect(second).not.toContain("w:");
    expect(await complete(`${defs}box(height: 1, |);`)).not.toContain("height:");
    expect(await complete(`${defs}box(4 + |);`)).not.toContain("height:");
    expect(await complete(`${defs}let v = Vec(|);`)).toContain("x:");
  });

  it("knows loop variables and bindings", async () => {
    expect(await complete("for index in 0..3 => { in| }")).toContain("index");
    expect(await complete(`${defs}let item: Item = Item.Empty;\nmatch item { Num(value) => { val| } }`)).toContain("value");
  });

  it("offers formats after `:` in a string, and nothing in its text", async () => {
    expect(await complete('let s = $"{x:|}";')).toEqual([".2", "8", "<8", "05", "x", "c", "d", "e"]);
    expect(await complete('let x = 1; let s = $"wh|";')).toEqual([]);
    expect(await complete('let total = 1; let s = $"{to|}";')).toContain("total");
  });

  it("leaves operators out of an object's members", async () => {
    const members = await complete(`${defs}let v = Vec(1);\nv.|`);
    expect(members).toEqual(expect.arrayContaining(["x", "size", "pick"]));
    expect(members.filter((m) => m.startsWith("operator"))).toEqual([]);
  });

  it("offers the new statements and definitions", async () => {
    expect(await complete("fo|")).toEqual(expect.arrayContaining(["for", "for in", "for index in"]));
    expect(await complete("def|")).toContain("defer");
    expect(await complete("<define>\nexa|\n<!define>")).toContain("example");
  });
});

describe("parameter names in a signature", () => {
  it("aren't confused by defaults, conditions or types", () => {
    const text = 'f(a: Map<K, V>, sep: str = ", (\\"", n: i32 = 5 where n < 5 and n > 0, g: fn(i32, i32): bool): i32';
    expect(parameterNames(text)).toEqual(["a", "sep", "n", "g"]);
    expect(parametersOf(text).map((p) => p.name)).toEqual(["a", "sep", "n", "g"]);
    expect(parametersOf(text)[2].detail).toBe("n: i32 = 5 where n < 5 and n > 0");
  });
});

describe("refactoring", () => {
  const code = `<define>
fn f(items: [i64]): i64 {
    defer done(items[0]);
    for x in items => { use(x + 1); }
    let r = find(1)?;
    let part = items[1..3];
    let g = fn(v: i64) => v + 2;
    return r;
}
fn half(n: i64 where n > 0): i64 { return n / 2; }
example half(4 + 4) == 4;
<!define>
`;
  const s = stateOf(code);
  const variable = (text: string) => {
    const from = code.indexOf(text);
    const target = extractVariableTarget(s, from, from + text.length);
    return target && "problem" in target ? target.problem : target ? "ok" : null;
  };

  it("extracts a variable only where it would mean the same", () => {
    expect(variable("x + 1")).toBe("ok");
    expect(variable("items[0]")).toContain("defer");
    expect(variable("v + 2")).toContain("function value");
    expect(variable("n > 0")).toContain("condition");
    expect(variable("items[1..3]")).toContain("slice");
    expect(variable("4 + 4")).not.toBe("ok");
  });

  it("doesn't move `?` or `defer` into another function", () => {
    const problem = (text: string) => {
      const from = code.indexOf(text);
      const target = extractFunctionTarget(s, from, from + text.length);
      return target && "problem" in target ? target.problem : target;
    };
    expect(problem("let r = find(1)?;")).toContain("?");
    expect(problem("defer done(items[0]);")).toContain("defer");
  });
});

describe("Format Document", () => {
  it("spaces the new syntax", () => {
    const messy = `<define>
fn f(a:i32=1 where a>0,g:fn( i32 ):bool,d:f64< m / s ^ 2 >):i32{
defer done( ) ;
for i in 0 .. a=>print( i ) ;
for i,x in items=>{
s+=x ;
}
let q=items [1 .. 3] ;
let r=find( key:2 , other : 3 )? ;
let h=fn( x )=>x*2 ;
let t=$"a {x+1:.2}  b { y } {{z}}" ;
}
class V{
public operator + ( o:V ):V{ return o ; }
public operator []=( i:i64,v:i64 ){ }
}
example f(  1 )==1 ;
<!define>
`;
    const tidy = `<define>
fn f(a: i32 = 1 where a > 0, g: fn(i32): bool, d: f64<m/s^2>): i32 {
    defer done();
    for i in 0..a => print(i);
    for i, x in items => {
        s += x;
    }
    let q = items[1..3];
    let r = find(key: 2, other: 3)?;
    let h = fn(x) => x * 2;
    let t = $"a {x + 1:.2}  b {y} {{z}}";
}
class V {
    public operator +(o: V): V { return o; }
    public operator []=(i: i64, v: i64) { }
}
example f(1) == 1;
<!define>
`;
    expect(formatText(stateOf(messy))).toBe(tidy);
    expect(formatText(stateOf(tidy))).toBe(tidy);
  });
});

describe("words that are only sometimes keywords", () => {
  it("stay names elsewhere", () => {
    const code = "let in = 1;\nlet where = in + 1;\nlet defer = where;\ndefer = 2;\nlet operator = fn(example) => example;\nexample(1);\n";
    expect(fractalLanguage.parser.parse(code).toString()).not.toContain("⚠");
  });
});
