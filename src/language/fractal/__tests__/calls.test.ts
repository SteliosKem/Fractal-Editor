import { describe, expect, it } from "vitest";
import type { CompilerDefinition, CompilerName, CompilerSymbols } from "../compiler-symbols";
import { incomingCalls, labelOf, outgoingCalls, type CallFile, type CallGroup } from "../calls";

const LIB = "/p/src/lib.frc";
const MAIN = "/p/src/main.frc";
const TEXT: Record<string, string> = {
  [LIB]: [
    "<define>",
    "fn add(a: i64, b: i64): i64 { return a + b; }",
    "fn twice(a: i64): i64 { return add(a, a); }",
    "class Counter {",
    "    public n: i64;",
    "    public bump(by: i64): i64 { this.n = add(this.n, by); return twice(this.n); }",
    "}",
    "<!define>",
    "",
  ].join("\n"),
  [MAIN]: [
    "let c = Counter { n: 0 };",
    "let x = add(1, 2) + add(3, 4);",
    "c.bump(x);",
    "<define>",
    'test "adds" { let y = twice(2); return; }',
    "<!define>",
    "",
  ].join("\n"),
};

/** The 1-based line and 0-based column of the `nth` `text` in `path`. */
function at(path: string, text: string, nth = 0) {
  const code = TEXT[path];
  let index = -1;
  for (let i = 0; i <= nth; i++) index = code.indexOf(text, index + 1);
  if (index < 0) throw new Error(`no ${text}`);
  const before = code.slice(0, index);
  return { line: before.split("\n").length, col: index - before.lastIndexOf("\n") - 1, len: text.length };
}

const def = (id: number, kind: string, name: string, path: string, needle: string, extra: Partial<CompilerDefinition> = {}): CompilerDefinition => {
  const { len: _len, ...place } = at(path, needle);
  return { id, kind, name, place: { path, ...place, len: name.length }, ...extra };
};

const definitions: CompilerDefinition[] = [
  def(0, "function", "add", LIB, "add", { signature: "add(a: i64, b: i64): i64" }),
  def(1, "function", "twice", LIB, "twice", { signature: "twice(a: i64): i64" }),
  def(2, "class", "Counter", LIB, "Counter"),
  def(3, "method", "bump", LIB, "bump", { container: "Counter", signature: "bump(by: i64): i64" }),
  { id: 4, kind: "file", name: "main", signature: "main(): i32", place: { path: MAIN, line: 1, col: 0, len: 4 } },
  def(5, "test", "adds", MAIN, 'test "adds"', { signature: 'test "adds"' }),
  { id: 6, kind: "local", name: "c", type: "Counter", place: { path: MAIN, line: 1, col: 4, len: 1 } },
];
const n = (path: string, text: string, nth: number, definition: number): CompilerName => ({ ...at(path, text, nth), definition });
const names: Record<string, CompilerName[]> = {
  [LIB]: [n(LIB, "add", 1, 0), n(LIB, "add", 2, 0), n(LIB, "twice", 1, 1)],
  [MAIN]: [n(MAIN, "Counter", 0, 2), n(MAIN, "add", 0, 0), n(MAIN, "add", 1, 0), n(MAIN, "c", 1, 6), n(MAIN, "bump", 0, 3), n(MAIN, "twice", 0, 1)],
};
const RUN: CompilerSymbols = { definitions, files: Object.entries(names).map(([path, list]) => ({ path, names: list })) };
const FILES = new Map<string, CallFile>(Object.keys(TEXT).map((path) => [path, { text: TEXT[path], names: names[path] }]));

const brief = (groups: CallGroup[]) => groups.map((g) => `${g.label} @ ${g.path.slice(7)}:${g.sites.map((s) => s.line).join(",")}`);

describe("call hierarchy", () => {
  it("lists who calls a function, once per caller, with each call", () => {
    expect(brief(incomingCalls(RUN, FILES, definitions[0]))).toEqual(["twice @ lib.frc:3", "Counter.bump @ lib.frc:6", "main.frc @ main.frc:2,2"]);
    expect(incomingCalls(RUN, FILES, definitions[0]).find((g) => g.label === "main.frc")?.sites.map((s) => s.col)).toEqual([8, 20]);
    expect(brief(incomingCalls(RUN, FILES, definitions[1]))).toEqual(["Counter.bump @ lib.frc:6", 'test "adds" @ main.frc:5']);
    // Using a class (an object literal) isn't calling it.
    expect(incomingCalls(RUN, FILES, definitions[2])).toEqual([]);
  });

  it("lists what a function, method, test or file calls", () => {
    expect(brief(outgoingCalls(RUN, FILES, definitions[3]))).toEqual(["add @ lib.frc:6", "twice @ lib.frc:6"]);
    expect(brief(outgoingCalls(RUN, FILES, definitions[1]))).toEqual(["add @ lib.frc:3"]);
    expect(brief(outgoingCalls(RUN, FILES, definitions[0]))).toEqual([]);
    expect(brief(outgoingCalls(RUN, FILES, definitions[4]))).toEqual(["add @ main.frc:2,2", "Counter.bump @ main.frc:3"]); // not the test's call
    expect(brief(outgoingCalls(RUN, FILES, definitions[5]))).toEqual(["twice @ main.frc:5"]);
  });

  it("names functions the way they're written", () => {
    expect(definitions.slice(0, 6).map(labelOf)).toEqual(["add", "twice", "Counter", "Counter.bump", "main.frc", 'test "adds"']);
  });
});
