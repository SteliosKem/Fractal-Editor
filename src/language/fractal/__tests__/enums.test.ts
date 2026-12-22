// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { fractal } from "..";
import { layoutOf, outline, signature, symbolAt, typeOf, typeText } from "../symbols";
import { describeDefinition } from "../compiler-symbols";
import { addMissingArms, extractHints, missingArmsAction } from "../match-fixes";

// The language as of the compiler's enum, match, cast and operator commits (December 2026).
const SRC = `<define>
class P { public x: i64; }
enum Color { Red, Green = 5, Blue, }
enum Node {
    Num(i32),
    At(P),
    Empty
}
<!define>
let c = Color.Green;
let n: Node = Node.Num(3);
let k = i32(c) & 1 == 0;
k <<= 2;
match c {
    Red, Blue => k |= 1;
    else => ;
}
match n {
    Num => k += n.extract(Num);
    At => k = n.extract(At).x;
    Empty => ;
}
let bad = n.extract(Num);
`;

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [fractal()] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state; // takes the finished tree
}
const state = stateOf(SRC);
const at = (text: string, offset = 0) => {
  const i = SRC.indexOf(text);
  if (i < 0) throw new Error(`not found: ${text}`);
  return i + offset;
};
const target = (pos: number) => {
  const found = symbolAt(state, pos);
  return found ? `${found.symbol.kind} ${found.symbol.name}:${state.doc.lineAt(found.symbol.from).number}` : null;
};

describe("enums, match, casts and operators", () => {
  it("parse without errors", () => {
    let errors = 0;
    syntaxTree(state).iterate({ enter: (n) => void (n.type.isError && errors++) });
    expect(errors).toBe(0);
  });

  it("list enums and their variants in the outline", () => {
    const enums = outline(state).filter((i) => i.kind === "enum");
    expect(enums.map((e) => `${e.name}: ${e.children.map((c) => c.name).join(" ")}`)).toEqual(["Color: Red Green Blue", "Node: Num At Empty"]);
    expect(enums[1].children[1].type).toBe("P"); // what At carries
  });

  it("resolve Color.Green, bare arm names and extract's variant", () => {
    expect(target(at("Color.Green", 6))).toBe("enumerator Green:3");
    expect(target(at("Color.Green"))).toBe("enum Color:3");
    expect(target(at("Red, Blue =>"))).toBe("enumerator Red:3");
    expect(target(at("Num => k"))).toBe("enumerator Num:5");
    expect(target(at("extract(At)", 8))).toBe("enumerator At:6");
    expect(target(at("n: Node", 3))).toBe("enum Node:4");
    expect(signature(state, symbolAt(state, at("At => k"))!.symbol)).toBe("Node.At(P)");
  });

  it("type enum values, extract and casts", () => {
    const node = (text: string, name: string, offset = 0) => {
      for (let n: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(at(text, offset), 1); n; n = n.parent) {
        if (n.name === name) return n;
      }
      throw new Error(name);
    };
    expect(typeText(typeOf(state, node("Color.Green", "MemberExpression"))!)).toBe("Color");
    expect(typeText(typeOf(state, node("Node.Num(3)", "CallExpression", 5))!)).toBe("Node");
    expect(typeText(typeOf(state, node("n.extract(At)", "CallExpression", 2))!)).toBe("P");
    expect(typeText(typeOf(state, node("i32(c)", "CastExpression"))!)).toBe("i32");
  });

  it("lay out enums like the compiler: an i32, or a tag and room for the largest value", () => {
    expect(layoutOf(state, "Color")).toEqual({ size: 4, alignment: 4, fields: [] });
    expect(layoutOf(state, "Node")).toEqual({
      size: 16,
      alignment: 8,
      fields: [
        { name: "tag", type: "i32", offset: 0, size: 4 },
        { name: "value", type: "(largest variant)", offset: 8, size: 8 },
      ],
    });
  });

  /** Completions at `|` (or the end). */
  async function complete(text: string) {
    const pos = text.includes("|") ? text.indexOf("|") : text.length;
    const doc = text.replace("|", "");
    const s = stateOf(doc);
    const sources = s.languageDataAt<CompletionSource>("autocomplete", pos);
    const results = await Promise.all(sources.map((source) => source(new CompletionContext(s, pos, true))));
    return results.filter((r): r is CompletionResult => r !== null).flatMap((r) => r.options.map((o) => o.label));
  }

  it("complete variants after the enum's name, in match arms and in extract", async () => {
    const defs = SRC.slice(0, SRC.indexOf("<!define>") + 10);
    expect(await complete(defs + "let c = Color.")).toEqual(["Red", "Green", "Blue"]);
    // Variants not handled yet are offered (and boosted); Red already has an arm.
    const arms = await complete(defs + "let c = Color.Red;\nmatch c {\n    Red => ;\n    |\n}\n");
    expect(arms).toEqual(expect.arrayContaining(["Green", "Blue"]));
    expect(arms.filter((a) => a === "Red")).toHaveLength(0);
    expect(await complete(defs + "let n = Node.Empty;\nlet v = n.extract(")).toEqual(["Num", "At"]);
    expect(await complete(defs + "let n = Node.Empty;\nn.")).toEqual(["extract"]);
  });

  it("hint at extract outside an arm for its variant", () => {
    const hints = extractHints(state);
    expect(hints).toHaveLength(1);
    expect(state.doc.lineAt(hints[0].from).text).toBe("let bad = n.extract(Num);");
    expect(hints[0].severity).toBe("info");
  });

  it("add the arms a match leaves out", () => {
    const doc = "<define>\nenum Color { Red, Green, Blue }\n<!define>\nlet c = Color.Red;\nmatch c {\n    Red => ;\n    else => ;\n}\n";
    const view = new EditorView({ state: stateOf(doc), parent: document.body });
    const action = missingArmsAction("This match doesn't handle Color.Green, Color.Blue; add arms or an 'else'", doc.indexOf("match"))!;
    expect(action.name).toBe("Add Missing Arms");
    action.apply(view, 0, 0);
    expect(view.state.doc.toString()).toContain("    Red => ;\n    Green => ;\n    Blue => ;\n    else => ;\n}");
    // On one line, inline.
    const short = "let c = 1;\nmatch c { Red => ; }\n";
    const v2 = new EditorView({ state: stateOf(short), parent: document.body });
    addMissingArms(v2, short.indexOf("match"), ["Blue"]);
    expect(v2.state.doc.toString()).toBe("let c = 1;\nmatch c { Red => ; Blue => ; }\n");
    expect(missingArmsAction("Undefined name 'x'", 0)).toBeUndefined();
  });

  it("describe the compiler's enums", () => {
    expect(describeDefinition({ id: 0, kind: "enum", name: "Node" })).toBe("enum Node");
    expect(describeDefinition({ id: 1, kind: "enumerator", name: "At", container: "Node", signature: "At(P) = 1" })).toBe("Node.At(P) = 1");
  });
});
