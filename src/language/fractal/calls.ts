import { Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import type { CompilerDefinition, CompilerName, CompilerSymbols } from "./compiler-symbols";
import { fractalLanguage } from ".";

/**
 * Call hierarchy from the compiler's symbols: who calls a function (method,
 * test or a file's code), and what it calls. The compiler says what each
 * name refers to; the syntax says which uses are calls and which function
 * they're in. Each file comes with its text and names as they are now (open
 * files may have been edited since the check).
 */

export interface CallFile {
  text: string;
  /** The compiler's names in this text (1-based lines, 0-based columns). */
  names: CompilerName[];
}

/** One place a call is written: the called name. */
export interface CallSite {
  line: number;
  col: number;
  len: number;
}

/** A function and the calls that connect it (in `path`, at `sites`). */
export interface CallGroup {
  /** The caller (incoming) or the one called (outgoing); null if the compiler has no entry for it. */
  definition: CompilerDefinition | null;
  label: string;
  /** Where the calls are written. */
  path: string;
  sites: CallSite[];
}

const BODIES = ["FunctionDefinition", "MethodDefinition", "TestDefinition", "ExampleDefinition"];
const NAME_OF: Record<string, string> = { FunctionDefinition: "FunctionName", MethodDefinition: "MethodName", TestDefinition: "TestName" };
const CALLABLE = new Set(["function", "method", "file", "test", "example"]);

class Files {
  private parsed = new Map<string, { doc: Text; tree: Tree }>();
  constructor(
    readonly run: CompilerSymbols,
    readonly files: Map<string, CallFile>,
  ) {}

  get(path: string) {
    let p = this.parsed.get(path);
    const file = this.files.get(path);
    if (!p && file) {
      p = { doc: Text.of(file.text.split("\n")), tree: fractalLanguage.parser.parse(file.text) };
      this.parsed.set(path, p);
    }
    return p ?? null;
  }

  position(doc: Text, line: number, col: number) {
    return line >= 1 && line <= doc.lines ? doc.line(line).from + col : null;
  }

  place(doc: Text, pos: number) {
    const line = doc.lineAt(pos);
    return { line: line.number, col: pos - line.from };
  }

  /** The compiler's definition written at `node` (a function's name) in `path`. */
  definitionAt(path: string, doc: Text, node: SyntaxNode) {
    const { line, col } = this.place(doc, node.from);
    return this.run.definitions.find((d) => d.place?.path === path && d.place.line === line && d.place.col === col) ?? null;
  }

  /** The function, method or test whose body holds `pos`; else the file's code. */
  enclosing(path: string, pos: number): { definition: CompilerDefinition | null; label: string; body: SyntaxNode | null } {
    const p = this.get(path)!;
    for (let n: SyntaxNode | null = p.tree.resolveInner(pos, 1); n; n = n.parent) {
      if (!BODIES.includes(n.name)) continue;
      if (n.name === "ExampleDefinition") {
        const text = p.doc.sliceString(n.from, n.to).replace(/\s+/g, " ").replace(/\s*;$/, "");
        return { definition: this.definitionAt(path, p.doc, n), label: text, body: n };
      }
      const name = n.getChild(NAME_OF[n.name]);
      if (!name || (name.from <= pos && pos < name.to)) continue; // the definition's own name
      // At the name; a test is placed at its `test`.
      const definition = this.definitionAt(path, p.doc, name) ?? this.definitionAt(path, p.doc, n);
      const text = p.doc.sliceString(name.from, name.to);
      return { definition, label: definition ? labelOf(definition) : n.name === "TestDefinition" ? `test ${text}` : text, body: n };
    }
    const file = this.run.definitions.find((d) => d.kind === "file" && d.place?.path === path) ?? null;
    return { definition: file, label: file ? labelOf(file) : `${baseName(path)} (top level)`, body: null };
  }
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** How a function is listed: `add`, `Point.move`, `test "adds"`, `main.frc`. */
export function labelOf(d: CompilerDefinition): string {
  if (d.kind === "method") return `${d.container}.${d.name}`;
  if (d.kind === "example") return `example ${d.name}`;
  if (d.kind === "test") return d.signature ?? `test "${d.name}"`;
  if (d.kind === "file") return `${d.name}.frc`;
  return d.name;
}

/** Whether `node` (a name) is what's called: `f(…)`, `x.f(…)`, `f::<T>(…)`. */
function isCallee(node: SyntaxNode): boolean {
  let callee: SyntaxNode | null = node;
  const parent = node.parent;
  if (node.name === "PropertyName" && parent?.name === "MemberExpression") callee = parent;
  if (callee.parent?.name === "GenericExpression") callee = callee.parent;
  const call = callee.parent;
  return call?.name === "CallExpression" && call.firstChild?.from === callee.from && call.firstChild.to === callee.to;
}

function nameNodeAt(tree: Tree, pos: number): SyntaxNode | null {
  const n = tree.resolveInner(pos, 1);
  return n.name === "VariableName" || n.name === "PropertyName" ? n : null;
}

function group(groups: Map<string, CallGroup>, key: string, make: () => Omit<CallGroup, "sites">, site: CallSite) {
  let g = groups.get(key);
  if (!g) groups.set(key, (g = { ...make(), sites: [] }));
  g.sites.push(site);
}

const ordered = (groups: Map<string, CallGroup>) => {
  const list = [...groups.values()];
  for (const g of list) g.sites.sort((a, b) => a.line - b.line || a.col - b.col);
  return list.sort((a, b) => a.path.localeCompare(b.path) || a.sites[0].line - b.sites[0].line);
};

/** Who calls `definition`: one group per caller, with the calls it makes. */
export function incomingCalls(run: CompilerSymbols, files: Map<string, CallFile>, definition: CompilerDefinition): CallGroup[] {
  const f = new Files(run, files);
  const groups = new Map<string, CallGroup>();
  for (const [path, file] of files) {
    for (const name of file.names) {
      if (name.definition !== definition.id) continue;
      const p = f.get(path)!;
      const pos = f.position(p.doc, name.line, name.col);
      const node = pos === null ? null : nameNodeAt(p.tree, pos);
      if (!node || !isCallee(node)) continue;
      const caller = f.enclosing(path, node.from);
      const key = `${path}\n${caller.definition?.id ?? caller.label}`;
      group(groups, key, () => ({ definition: caller.definition, label: caller.label, path }), { line: name.line, col: name.col, len: name.len });
    }
  }
  return ordered(groups);
}

/** The node whose code is `definition`'s body (a file's code: the whole file). */
function bodyOf(f: Files, definition: CompilerDefinition): { path: string; node: SyntaxNode; file: boolean } | null {
  const place = definition.place;
  if (!place?.path) return null;
  const p = f.get(place.path);
  if (!p) return null;
  if (definition.kind === "file") return { path: place.path, node: p.tree.topNode, file: true };
  const pos = f.position(p.doc, place.line, place.col);
  if (pos === null) return null;
  for (let n: SyntaxNode | null = p.tree.resolveInner(pos, 1); n; n = n.parent) {
    if (BODIES.includes(n.name)) return { path: place.path, node: n, file: false };
  }
  return null;
}

/** What `definition` calls: one group per function called, with where. */
export function outgoingCalls(run: CompilerSymbols, files: Map<string, CallFile>, definition: CompilerDefinition): CallGroup[] {
  const f = new Files(run, files);
  const body = bodyOf(f, definition);
  if (!body) return [];
  const p = f.get(body.path)!;
  const file = files.get(body.path)!;
  const groups = new Map<string, CallGroup>();
  for (const name of file.names) {
    if (name.definition === undefined) continue;
    const called = run.definitions[name.definition];
    if (!called || !CALLABLE.has(called.kind)) continue;
    const pos = f.position(p.doc, name.line, name.col);
    if (pos === null || pos < body.node.from || pos >= body.node.to) continue;
    const node = nameNodeAt(p.tree, pos);
    if (!node || !isCallee(node)) continue;
    // A file's code is what's outside its functions; a function's, what isn't in one nested inside.
    const owner = f.enclosing(body.path, node.from).body;
    if (body.file ? owner !== null : owner?.from !== body.node.from || owner.to !== body.node.to) continue;
    group(groups, String(called.id), () => ({ definition: called, label: labelOf(called), path: body.path }), { line: name.line, col: name.col, len: name.len });
  }
  return ordered(groups);
}

/** The function, method, test or file whose code holds `pos` (for Call Hierarchy away from a name). */
export function definitionAround(run: CompilerSymbols, path: string, file: CallFile, pos: number): CompilerDefinition | null {
  return new Files(run, new Map([[path, file]])).enclosing(path, pos).definition;
}
