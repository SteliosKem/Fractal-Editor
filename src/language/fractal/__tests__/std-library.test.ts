// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { CompletionContext, type Completion, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { fractal, substituteTypes, typeArguments } from "..";
import { membersOf, projectSymbolAt, setProjectSymbols, variantsOf, type ProjectSymbol } from "../symbols";
import { StdLibrary, missingLibraryNames, setLibraryHooks } from "../std-library";
import { symbolsIn } from "../workspace-symbols";

// A small standard library, written like the compiler's std/.
const COLLECTIONS = `/* Containers. */
<define>

// A value, or none.
enum Option<T> {
    Some(T),
    None
}

// The value, or \`fallback\` on None.
fn unwrapOr<T>(option: Option<T>, fallback: T): T {
    return fallback;
}

// A growable list of any type.
class List<T> {
    private items: (T) = &null;
    private count: i64 = 0;

    // Adds \`value\` at the end.
    public push(value: T) {
        count += 1;
    }

    public get(index: i64): T {
        return items[index];
    }

    public size(): i64 {
        return count;
    }
}

class Pair<A, B> {
    public first: A;
    public second: B;
    public init(first: A, second: B) { }
}
<!define>
`;
const CORE = `<define>
fn println(text: str) {
    printf("%s\\n", text);
}
<!define>
`;
const C = `<external>
fn printf(format: str, ...): i32;
<!external>
`;
const FILES = [
  { path: "/std/c.frc", text: C },
  { path: "/std/std.frc", text: CORE },
  { path: "/std/collections.frc", text: COLLECTIONS },
];

function stdLibrary() {
  const library = new StdLibrary();
  library.set(FILES);
  return library;
}

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [fractal()] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state; // takes the finished tree
}

async function complete(doc: string): Promise<Completion[]> {
  const s = stateOf(doc);
  const sources = s.languageDataAt<CompletionSource>("autocomplete", doc.length);
  const results = await Promise.all(sources.map((source) => source(new CompletionContext(s, doc.length, false))));
  return results.filter((r): r is CompletionResult => r !== null).flatMap((r) => r.options);
}

afterEach(() => {
  setProjectSymbols(() => []);
  setLibraryHooks({ active: () => true, used: () => {} });
});

describe("the standard library's definitions", () => {
  it("are read from its files with their doc comments and type parameters", () => {
    const symbols = stdLibrary().all();
    expect(symbols.every((s) => s.library)).toBe(true);
    const list = symbols.find((s) => s.name === "List" && s.kind === "class")!;
    expect(list).toMatchObject({ typeParams: ["T"], doc: "A growable list of any type.", path: "/std/collections.frc" });
    expect(symbols.find((s) => s.name === "push")).toMatchObject({ container: "List", doc: "Adds `value` at the end." });
    expect(symbols.find((s) => s.name === "unwrapOr")).toMatchObject({ typeParams: ["T"], doc: "The value, or `fallback` on None." });
    expect(symbols.find((s) => s.name === "Pair")?.typeParams).toEqual(["A", "B"]);
    expect(symbols.find((s) => s.name === "printf")?.kind).toBe("function"); // C's, from c.frc
    // No file function for a library file.
    expect(symbols.some((s) => s.name === "collections")).toBe(false);
  });

  it("tell which reported names they define", () => {
    const library = stdLibrary();
    expect(library.find("List")?.kind).toBe("class");
    expect(
      missingLibraryNames(
        ["Undefined name 'println'", "Unknown type 'List'", "Undefined name 'mine'", "Expected ';'", "Undefined name 'println'"],
        library,
      ),
    ).toEqual(["println", "List"]);
  });

  it("give members and variants, the project's own class winning over the library's", () => {
    const library = stdLibrary().all();
    setProjectSymbols(() => library);
    const s = stateOf("let l: List<i64>;\n");
    expect(membersOf(s, "List").map((m) => m.name)).toEqual(["items", "count", "push", "get", "size"]);
    expect(variantsOf(s, "Option").map((v) => v.name)).toEqual(["Some", "None"]);

    const own: ProjectSymbol[] = symbolsIn("/proj/src/list.frc", "<define>\nclass List {\n    public head: i64;\n}\n<!define>\n", true);
    setProjectSymbols(() => [...own, ...library]);
    expect(membersOf(s, "List").map((m) => m.name)).toEqual(["head"]);
    expect(projectSymbolAt(s, 8)?.symbol.path).toBe("/proj/src/list.frc"); // `List` in the type
  });

  it("fill in a generic class's type arguments", () => {
    expect(typeArguments("List<i64>")).toEqual(["i64"]);
    expect(typeArguments("Map<str, List<Pair<i64, f64>>>")).toEqual(["str", "List<Pair<i64, f64>>"]);
    expect(typeArguments("i64")).toEqual([]);
    expect(substituteTypes("public push(value: T)", ["T"], ["i64"])).toBe("public push(value: i64)");
    expect(substituteTypes("public get(key: K): Option<V>", ["K", "V"], ["str", "f64"])).toBe("public get(key: str): Option<f64>");
    expect(substituteTypes("public push(value: T)", ["T"], [])).toBe("public push(value: T)");
  });
});

describe("completing standard library names", () => {
  it("offers its functions and classes, with their docs", async () => {
    setProjectSymbols(() => stdLibrary().all());
    const options = await complete("let x = unwr");
    const unwrapOr = options.find((o) => o.label === "unwrapOr")!;
    expect(unwrapOr.detail).toBe("fn unwrapOr<T>(option: Option<T>, fallback: T): T");
    expect(String(unwrapOr.info)).toContain("The value, or `fallback` on None.");
    expect(String(unwrapOr.info)).toContain("Standard library · collections.frc");
    expect(unwrapOr.apply).toBeUndefined(); // the library is on: a plain insert
  });

  it("lists a generic object's members with its types", async () => {
    setProjectSymbols(() => stdLibrary().all());
    const options = await complete("let l: List<i64>;\nl.");
    expect(options.map((o) => o.label).sort()).toEqual(["get", "push", "size"]); // private fields left out
    expect(options.find((o) => o.label === "push")?.detail).toBe("public push(value: i64)");
    expect(options.find((o) => o.label === "get")?.detail).toBe("public get(index: i64): i64");
    expect(String(options.find((o) => o.label === "push")?.info)).toBe("Adds `value` at the end.");
  });

  it("where the library is off: says so, and choosing one asks to add it", async () => {
    setProjectSymbols(() => stdLibrary().all());
    const used = vi.fn();
    setLibraryHooks({ active: () => false, used });
    const options = await complete("printl");
    const println = options.find((o) => o.label === "println")!;
    expect(println.detail).toBe("fn println(text: str) · standard library");
    const view = new EditorView({ state: stateOf("printl") });
    (println.apply as (view: EditorView, completion: Completion, from: number, to: number) => void)(view, println, 0, 6);
    expect(view.state.doc.toString()).toBe("println");
    expect(used).toHaveBeenCalledWith("println");
    view.destroy();
  });
});

describe("a long file's definitions", () => {
  it("are all found, not only those in the first part parsed", () => {
    const fns = Array.from({ length: 400 }, (_, i) => `// Number ${i}.\nfn f${i}(x: i64): i64 {\n    return x + ${i};\n}\n`).join("\n");
    const symbols = symbolsIn("/p/long.frc", `<define>\n${fns}<!define>\n`, true);
    expect(symbols.filter((s) => s.kind === "function").length).toBe(400);
    expect(symbols.find((s) => s.name === "f399")).toMatchObject({ doc: "Number 399.", line: 1998 });
  });
});

// The compiler's real library, when it's checked out next to this repository.
const REAL_STD = join(__dirname, "../../../../../Fractal-1/std");

describe.skipIf(!existsSync(REAL_STD))("the compiler's std/", () => {
  it("parses into the containers and functions it documents", () => {
    const files = readdirSync(REAL_STD)
      .filter((f) => f.endsWith(".frc"))
      .map((f) => ({ path: join(REAL_STD, f), text: readFileSync(join(REAL_STD, f), "utf8") }));
    const library = new StdLibrary();
    library.set(files);
    for (const name of ["List", "Map", "StrMap", "Set", "Stack", "Queue", "Deque", "Pair", "Option", "Result", "StringBuilder", "println", "readFile", "sortArray"]) {
      expect(library.find(name), name).toBeTruthy();
    }
    setProjectSymbols(() => library.all());
    const s = stateOf("let m: Map<i64, str>;\n");
    expect(membersOf(s, "Map").map((m) => m.name)).toEqual(expect.arrayContaining(["set", "get", "getOr", "entry", "has", "remove", "keyList"]));
    expect(library.find("Map")?.typeParams).toEqual(["K", "V"]);
  });
});
