import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { fractal } from "..";
import { layoutOf, references, symbolAt } from "../symbols";

// Generics, bytes and floats (the compiler's language-types branch, December 2026).
const SRC = `<external>
fn printf(format: str, ...): i32;
<!external>
<define>
class Box<T> {
    public value: T;
    public get(): T { return value; }
}
class Pixel { public r: u8; public g: u8; public alpha: f32; public weight: f64; public flag: bool; }
enum Option<T> { Some(T), None }
fn largest<T>(a: T, b: T): T {
    if a > b => return a;
    return b;
}
<!define>
let b: Box<i64>;
let nested: Box<Box<i32>>;
let o = Option::<str>.None;
let m = largest::<i64>(3, 9);
let c: u8 = 'A';
let f = 2.5;
b.value = i64(f) >> 1;
`;

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [fractal()] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state; // takes the finished tree
}
const state = stateOf(SRC);
const at = (text: string, offset = 0) => SRC.indexOf(text) + offset;
const target = (pos: number) => {
  const found = symbolAt(state, pos);
  return found ? `${found.symbol.kind} ${found.symbol.name}:${state.doc.lineAt(found.symbol.from).number}` : null;
};

describe("generics, bytes and floats", () => {
  it("parse without errors", () => {
    let errors = 0;
    syntaxTree(state).iterate({ enter: (n) => void (n.type.isError && errors++) });
    expect(errors).toBe(0);
  });

  it("resolve type parameters and members of generic instances", () => {
    expect(target(at("value: T", 7))).toBe("typeParameter T:5"); // T in a field type
    expect(target(at("get(): T", 7))).toBe("typeParameter T:5");
    expect(target(at("a: T", 3))).toBe("typeParameter T:11"); // the function's own T
    expect(target(at("b.value", 2))).toBe("field value:6"); // through Box<i64>
    expect(target(at("Box<i64>"))).toBe("class Box:5");
    expect(target(at("largest::<i64>"))).toBe("function largest:11");
    const t = symbolAt(state, at("class Box<T>", 10))!.symbol;
    expect(references(state, t).map((r) => state.doc.lineAt(r.from).number)).toEqual([5, 6, 7]);
  });

  it("lay classes out with real byte and float sizes", () => {
    expect(layoutOf(state, "Pixel")?.fields.map((f) => `${f.name}@${f.offset}:${f.size}`)).toEqual([
      "r@0:1",
      "g@1:1",
      "alpha@4:4",
      "weight@8:8",
      "flag@16:4",
    ]);
    expect(layoutOf(state, "Pixel")?.size).toBe(24);
  });

  it("complete the members of a generic instance", async () => {
    const doc = SRC + "b.";
    const s = stateOf(doc);
    const sources = s.languageDataAt<CompletionSource>("autocomplete", doc.length);
    const results = await Promise.all(sources.map((source) => source(new CompletionContext(s, doc.length, false))));
    const labels = results.filter((r): r is CompletionResult => r !== null).flatMap((r) => r.options.map((o) => o.label));
    expect(labels.sort()).toEqual(["get", "value"]);
  });
});
