// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { fractal } from "..";
import { KEYWORD_HELP, keywordAt } from "../keywords";
import { KEYWORDS } from "../symbols";

function at(doc: string, find: string, offset = 1) {
  const state = EditorState.create({ doc, extensions: [fractal()] });
  ensureSyntaxTree(state, doc.length, 5000);
  return keywordAt(state.update({}).state, doc.indexOf(find) + offset);
}

describe("keyword explanations", () => {
  it("cover every keyword of the grammar", () => {
    const grammar = readFileSync("src/language/fractal/fractal.grammar", "utf8");
    const words = [...grammar.matchAll(/kw<"(\w+)">/g)].map((m) => m[1]);
    expect(words.length).toBeGreaterThan(30);
    expect([...words, ...KEYWORDS].filter((w) => !KEYWORD_HELP.has(w))).toEqual([]);
  });

  it("are found on keywords, types and block tags", () => {
    const doc = "<define>\nfn f(n: i32) { while n => break; }\n<!define>\n";
    expect(at(doc, "while")).toMatchObject({ word: "while", from: doc.indexOf("while"), help: { title: "Loop" } });
    expect(at(doc, "i32")?.word).toBe("i32");
    expect(at(doc, "<define>")?.word).toBe("<define>");
    expect(at(doc, "<!define>", 4)?.help).toBe(KEYWORD_HELP.get("<define>"));
    expect(at("<define>\n@external\nfn f();\n<!define>", "external")?.help.title).toBe("Decorator");
  });

  it("are found on inheritance words", () => {
    const doc = "<define>\nclass B inherits A { public override f() { super.f(); } }\n<!define>\n";
    for (const word of ["inherits", "override", "super"]) expect(at(doc, word)?.word).toBe(word);
  });

  it("aren't shown in strings, comments or other names", () => {
    expect(at('let s = "while x";', "while")).toBeNull();
    expect(at("// if so\nlet a = 1;", "if")).toBeNull();
    expect(at("/* a\n if so */ let a = 1;", "if")).toBeNull();
    expect(at("let iffy = 1;", "iffy")).toBeNull();
  });

  it("explain test only where it's a keyword", () => {
    expect(at('<define>\ntest "a" { }\n<!define>', "test")?.word).toBe("test");
    expect(at("let test = 1;", "test")).toBeNull();
  });

  it("explain words that are only sometimes keywords", () => {
    const doc = '<define>\nfn f(n: i32 where n > 0): i32 { defer g(); for i in 0..n => g(); return n; }\nclass V { public operator +(o: V): V { return o; } }\nexample f(1) == 1;\n<!define>\n';
    for (const word of ["where", "defer", "for", "in ", "operator", "example"]) expect(at(doc, word)?.word).toBe(word.trim());
    for (const word of ["where", "defer", "in", "operator", "example"]) expect(at(`let ${word} = 1;`, word)).toBeNull();
    expect(at('let s = $"for {x}";', "for")).toBeNull();
    expect(at('let s = $"{x and y}";', "and")?.word).toBe("and");
  });

  it("belong to the side of an edge that is hovered", () => {
    const state = EditorState.create({ doc: "(i32)", extensions: [fractal()] });
    expect(keywordAt(state, 1, -1)).toBeNull();
    expect(keywordAt(state, 1, 1)?.word).toBe("i32");
    expect(keywordAt(state, 4, 1)).toBeNull();
  });
});

const compiler = process.env.FRACTAL_COMPILER ?? "";

describe.skipIf(!compiler)("keyword examples, with the real compiler", () => {
  it("all compile", { timeout: 60_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "fractal-keywords-"));
    const failed: string[] = [];
    try {
      for (const [word, { example }] of KEYWORD_HELP) {
        if (!example) continue;
        let code = example;
        const main = join(dir, "example.frc");
        const args = ["-o", join(dir, "check"), "--check", "--std"];
        if (word === "expects") {
          // Only valid in a file that isn't the main one: checked as a function instead.
          code = `<define>\n${example.replace(/^expects(.*);\n(.*)$/, "fn file$1 { $2 }")}\n<!define>\nlet done = 1;\n`;
        } else if (/^(fn|class|enum|test|@)/.test(example)) code = `<define>\n${example}\n<!define>\nlet done = 1;\n`;
        else if (!example.startsWith("<")) code = `let n: i32 = 3;\nlet names = ["Ada", "Bo"];\n${example}\n`;
        writeFileSync(main, code);
        try {
          execFileSync(compiler, ["-f", main, ...args], { encoding: "utf8", stdio: "pipe" });
        } catch (e) {
          const { stdout, stderr } = e as { stdout: string; stderr: string };
          failed.push(`${word}: ${stdout}${stderr}`);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(failed).toEqual([]);
  });
});
