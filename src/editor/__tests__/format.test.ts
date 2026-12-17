import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, indentUnit } from "@codemirror/language";
import { fractal } from "../../language/fractal";
import { formatChange, formatText } from "../format";
import { enclosingHeaders } from "../extras";

const state = (doc: string) => {
  const s = EditorState.create({ doc, extensions: [fractal(), indentUnit.of("    ")] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
};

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
