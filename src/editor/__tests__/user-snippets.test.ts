// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { autocompletion, completionStatus, currentCompletions, startCompletion, acceptCompletion } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { parseJsonc, parseSnippets, setUserSnippets, toTemplate, userSnippets } from "../user-snippets";
import { fractal } from "../../language/fractal";

// jsdom has no layout; CodeMirror measures ranges.
Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const FILE = `// comments are fine
{
  "Print a line": {
    "prefix": "pl",
    "body": ["println(\\"\${1:text}\\");", "$0"], // trailing comment
    "description": "println",
    "scope": "fractal",
  },
  "Header": { "prefix": ["hdr", "header"], "body": "/* $1 */" },
  "Broken": { "body": "no prefix" },
}
`;

describe("user snippets", () => {
  it("reads JSON with comments and trailing commas, keeping // inside strings", () => {
    expect(parseJsonc('{ "a": "http://x", /* b */ "c": [1, 2,], }')).toEqual({ a: "http://x", c: [1, 2] });
  });

  it("reads VS Code's snippet format; a broken snippet is reported, the rest kept", () => {
    const { snippets, error } = parseSnippets(FILE);
    expect(snippets.map((s) => [s.prefix, s.scope])).toEqual([
      ["pl", ["fractal"]],
      ["hdr", []],
      ["header", []],
    ]);
    expect(snippets[0].body).toBe('println("${1:text}");\n$0');
    expect(error).toMatch(/“Broken” needs a "prefix" and a "body"/);
    expect(parseSnippets("{ nope").error).toMatch(/isn't valid JSON/);
    expect(parseSnippets(FILE.replace(/[\s\S]*/, "[]")).error).toMatch(/object/);
  });

  it("the example in a new snippets.json works once uncommented", () => {
    const rust = readFileSync("src-tauri/src/settings.rs", "utf8").replace(/\r\n/g, "\n");
    const template = /SNIPPETS_TEMPLATE: &str = r#"([\s\S]*?)"#;/.exec(rust)![1];
    expect(parseSnippets(template)).toEqual({ snippets: [], error: null });
    const { snippets, error } = parseSnippets(template.replace(/^ {2}\/\/ /gm, "  "));
    expect(error).toBeNull();
    expect(snippets).toEqual([{ name: "Print a line", prefix: "pl", body: 'println("${1:text}");\n$0', description: "println with a field for the text", scope: ["fractal"] }]);
  });

  it("writes $1 as CodeMirror's ${1}", () => {
    expect(toTemplate("a $1 b ${2:x} $0")).toBe("a ${1} b ${2:x} ${0}");
  });

  it("offers them in the editor, by language, and expands the chosen one", async () => {
    setUserSnippets(parseSnippets(FILE).snippets);
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = (doc: string, extensions = [fractal()]) =>
      new EditorView({ parent, state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [extensions, userSnippets, autocompletion({ activateOnTypingDelay: 0, interactionDelay: 0 })] }) });
    const complete = async (view: EditorView) => {
      startCompletion(view);
      for (let i = 0; i < 50 && completionStatus(view.state) !== "active"; i++) await new Promise((r) => setTimeout(r, 10));
      return currentCompletions(view.state).map((c) => c.label);
    };

    const frc = editor("pl");
    expect(await complete(frc)).toContain("pl");
    acceptCompletion(frc);
    expect(frc.state.doc.toString()).toBe('println("text");\n');
    // The field is selected, ready to type over.
    expect(frc.state.sliceDoc(frc.state.selection.main.from, frc.state.selection.main.to)).toBe("text");

    const plain = editor("p", []); // no language: only unscoped snippets
    const labels = await complete(plain);
    expect(labels).not.toContain("pl");
    frc.destroy();
    plain.destroy();
  });
});
