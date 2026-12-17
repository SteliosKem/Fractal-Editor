import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/**
 * Symbols in a Fractal file, from the syntax tree: what's defined, what's
 * visible where, and what a name refers to. Used by Jump to Definition,
 * hover info and completion.
 *
 * Scoping follows the language: block-local `let`/`const` (from the line
 * they're defined on), then function parameters, then class members (inside
 * methods), then globals — every definition in `<define>` blocks, plus
 * variables of the main body defined before the cursor.
 */

export type SymbolKind = "function" | "variable" | "constant" | "parameter" | "class" | "field" | "method";

export interface FractalSymbol {
  name: string;
  kind: SymbolKind;
  /** The name in its definition. */
  from: number;
  to: number;
  /** The whole definition (FunctionDefinition, VariableDefinition, Param, ClassDefinition). */
  node: SyntaxNode;
}

const NAME_NODES: Record<string, string> = {
  FunctionDefinition: "FunctionName",
  VariableDefinition: "VariableDefinitionName",
  ClassDefinition: "ClassName",
  Param: "ParamName",
};

function* children(node: SyntaxNode): Generator<SyntaxNode> {
  for (let child = node.firstChild; child; child = child.nextSibling) yield child;
}

/** A definition node (unwrapping `@decorator` and `public`/`private`). */
function unwrap(node: SyntaxNode): SyntaxNode | null {
  if (node.name === "DecoratedDefinition" || node.name === "Member") {
    const inner = node.getChild("FunctionDefinition") ?? node.getChild("VariableDefinition") ?? node.getChild("ClassDefinition");
    return inner ?? null;
  }
  return NAME_NODES[node.name] ? node : null;
}

function symbolFor(state: EditorState, def: SyntaxNode, inClass = false): FractalSymbol | null {
  const nameNode = def.getChild(NAME_NODES[def.name] ?? "");
  if (!nameNode) return null;
  let kind: SymbolKind;
  switch (def.name) {
    case "FunctionDefinition":
      kind = inClass ? "method" : "function";
      break;
    case "ClassDefinition":
      kind = "class";
      break;
    case "Param":
      kind = "parameter";
      break;
    default:
      kind = inClass ? "field" : def.getChild("const") ? "constant" : "variable";
  }
  return { name: state.sliceDoc(nameNode.from, nameNode.to), kind, from: nameNode.from, to: nameNode.to, node: def };
}

function classMembers(state: EditorState, classDef: SyntaxNode): FractalSymbol[] {
  const body = classDef.getChild("ClassBody");
  if (!body) return [];
  const out: FractalSymbol[] = [];
  for (const member of children(body)) {
    const def = unwrap(member);
    const symbol = def && symbolFor(state, def, true);
    if (symbol) out.push(symbol);
  }
  return out;
}

/** Every definition in `<define>` blocks, plus main-body variables before `pos`. */
function globals(state: EditorState, program: SyntaxNode, pos: number): FractalSymbol[] {
  const out: FractalSymbol[] = [];
  for (const item of children(program)) {
    if (item.name === "DefineBlock") {
      for (const entry of children(item)) {
        const def = unwrap(entry);
        const symbol = def && symbolFor(state, def);
        if (symbol) out.push(symbol);
      }
    } else if (item.name === "VariableDefinition" && item.to <= pos) {
      const symbol = symbolFor(state, item);
      if (symbol) out.push(symbol);
    }
  }
  return out;
}

/**
 * Everything visible at `pos`, innermost first (so shadowing works: the
 * first match for a name is the one it refers to).
 */
export function visibleSymbols(state: EditorState, pos: number): FractalSymbol[] {
  const tree = syntaxTree(state);
  const out: FractalSymbol[] = [];
  let program: SyntaxNode | null = null;

  for (let node: SyntaxNode | null = tree.resolveInner(pos, -1); node; node = node.parent) {
    switch (node.name) {
      case "Block": {
        // Later definitions shadow earlier ones: add the latest first.
        const locals = [...children(node)].filter((c) => c.name === "VariableDefinition" && c.to <= pos);
        for (const def of locals.reverse()) {
          const symbol = symbolFor(state, def);
          if (symbol) out.push(symbol);
        }
        break;
      }
      case "FunctionDefinition":
        for (const param of node.getChild("ParamList")?.getChildren("Param") ?? []) {
          const symbol = symbolFor(state, param);
          if (symbol) out.push(symbol);
        }
        break;
      case "ClassDefinition":
        out.push(...classMembers(state, node));
        break;
      case "Program":
        program = node;
        break;
    }
  }
  if (program) out.push(...globals(state, program, pos));
  return out;
}

/** All classes in the file. */
function classes(state: EditorState): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === "ClassDefinition") out.push(n.node);
      // Classes only live at the top of <define> blocks (or in decorators/members).
      return n.name === "Program" || n.name === "DefineBlock" || n.name === "DecoratedDefinition" || n.name === "ClassDefinition" || n.name === "ClassBody" || n.name === "Member";
    },
  });
  return out;
}

/** The identifier-like node at `pos` (either side), if any. */
function nameNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    const node = tree.resolveInner(pos, side);
    if (/Name$/.test(node.name) && node.name !== "DecoratorName") return node;
  }
  return null;
}

/** The definition that the name at `pos` refers to (or is). */
export function symbolAt(state: EditorState, pos: number): { symbol: FractalSymbol; from: number; to: number } | null {
  const nameNode = nameNodeAt(state, pos);
  if (!nameNode) return null;
  const name = state.sliceDoc(nameNode.from, nameNode.to);
  const at = { from: nameNode.from, to: nameNode.to };

  // On a definition's own name: that definition.
  const parent = nameNode.parent;
  if (parent && NAME_NODES[parent.name] === nameNode.name) {
    const inClass = parent.parent?.name === "Member";
    const symbol = symbolFor(state, parent, inClass);
    return symbol ? { symbol, ...at } : null;
  }

  let symbol: FractalSymbol | undefined;
  switch (nameNode.name) {
    case "VariableName":
      symbol = visibleSymbols(state, nameNode.from).find((s) => s.name === name);
      break;
    case "TypeName":
      symbol = classes(state)
        .map((c) => symbolFor(state, c))
        .find((s) => s?.name === name) ?? undefined;
      break;
    case "PropertyName":
      // Without types we can't tell which class; take the first member with that name.
      for (const c of classes(state)) {
        symbol = classMembers(state, c).find((s) => s.name === name);
        if (symbol) break;
      }
      break;
  }
  return symbol ? { symbol, ...at } : null;
}

const MAX_SIGNATURE = 120;

/** Node names that can be a function body. */
const STATEMENTS = new Set([
  "Block", "EmptyStatement", "ReturnStatement", "IfStatement", "WhileStatement", "LoopStatement",
  "BreakStatement", "ContinueStatement", "ExpressionStatement", "VariableDefinition",
]);

/** One-line summary of a definition, e.g. `fn add(a: i32, b: i32): i32`. */
export function signature(state: EditorState, symbol: FractalSymbol): string {
  const def = symbol.node;
  const text = (from: number, to: number) => state.sliceDoc(from, to).replace(/\s+/g, " ").trim();
  let sig: string;
  switch (def.name) {
    case "FunctionDefinition": {
      // Everything before the body.
      const body = def.lastChild && STATEMENTS.has(def.lastChild.name) ? def.lastChild : null;
      sig = text(def.from, body ? body.from : def.to);
      break;
    }
    case "VariableDefinition": {
      // `let x: T`, or `let x = <value>` when there's no type.
      const type = def.getChild("PrimitiveType") ?? def.getChild("TypeName") ?? def.getChild("PointerType") ?? def.getChild("ArrayType");
      const keyword = def.getChild("const") ? "const" : "let";
      if (type) sig = `${keyword} ${symbol.name}: ${text(type.from, type.to)}`;
      else sig = text(def.from, def.to).replace(/;$/, "");
      break;
    }
    case "ClassDefinition":
      sig = `class ${symbol.name}`;
      break;
    default:
      sig = text(def.from, def.to);
  }
  const wrapper = def.parent;
  if (wrapper?.name === "DecoratedDefinition") {
    const decorator = wrapper.getChild("Decorator");
    if (decorator) sig = `${text(decorator.from, decorator.to)} ${sig}`;
  }
  if (wrapper?.name === "Member") {
    const access = wrapper.firstChild;
    if (access && (access.name === "public" || access.name === "private")) sig = `${access.name} ${sig}`;
  }
  return sig.length > MAX_SIGNATURE ? sig.slice(0, MAX_SIGNATURE - 1) + "…" : sig;
}

/** `//` comment lines directly above a definition (Quick Help–style docs). */
export function docComment(state: EditorState, symbol: FractalSymbol): string {
  let start = symbol.node.from;
  if (symbol.node.parent?.name === "DecoratedDefinition" || symbol.node.parent?.name === "Member") {
    start = symbol.node.parent.from;
  }
  const lines: string[] = [];
  for (let n = state.doc.lineAt(start).number - 1; n >= 1; n--) {
    const text = state.doc.line(n).text.trim();
    if (!text.startsWith("//")) break;
    lines.unshift(text.replace(/^\/\/\s?/, ""));
  }
  return lines.join("\n");
}

// ---------- References, outline ----------

export interface Reference {
  from: number;
  to: number;
  /** This occurrence is the definition itself. */
  definition: boolean;
}

/** Name nodes that can refer to a symbol (or define one). */
const REFERENCE_NODES = new Set(["VariableName", "TypeName", "PropertyName", ...Object.values(NAME_NODES)]);

/** Is `a` the same definition as `b`? (Symbols are rebuilt on each lookup.) */
const same = (a: FractalSymbol, b: FractalSymbol) => a.from === b.from && a.to === b.to;

/**
 * Every place in the file that refers to `symbol` (its definition
 * included), in document order — resolved with the same scoping as Jump to
 * Definition, so a shadowing local or another class's member isn't counted.
 */
export function references(state: EditorState, symbol: FractalSymbol): Reference[] {
  const out: Reference[] = [];
  const tree = syntaxTree(state);
  tree.iterate({
    enter: (n) => {
      if (!REFERENCE_NODES.has(n.name)) return;
      if (n.to - n.from !== symbol.to - symbol.from || state.sliceDoc(n.from, n.to) !== symbol.name) return;
      const found = symbolAt(state, n.from);
      if (found && same(found.symbol, symbol)) out.push({ from: n.from, to: n.to, definition: n.from === symbol.from });
    },
  });
  return out;
}

export interface OutlineItem {
  name: string;
  kind: SymbolKind;
  /** The definition's name (to jump to). */
  from: number;
  to: number;
  /** The whole definition (to tell which one the cursor is in). */
  start: number;
  end: number;
  detail: string;
  children: OutlineItem[];
}

/** The file's definitions in order: globals, functions and classes (with their members). */
export function outline(state: EditorState): OutlineItem[] {
  const program = syntaxTree(state).topNode;
  const item = (symbol: FractalSymbol, children: OutlineItem[] = []): OutlineItem => {
    const whole = symbol.node.parent?.name === "DecoratedDefinition" || symbol.node.parent?.name === "Member" ? symbol.node.parent : symbol.node;
    return {
      name: symbol.name,
      kind: symbol.kind,
      from: symbol.from,
      to: symbol.to,
      start: whole.from,
      end: whole.to,
      detail: signature(state, symbol),
      children,
    };
  };
  const out: OutlineItem[] = [];
  const add = (def: SyntaxNode) => {
    const symbol = symbolFor(state, def);
    if (!symbol) return;
    out.push(item(symbol, def.name === "ClassDefinition" ? classMembers(state, def).map((m) => item(m)) : []));
  };
  for (const node of children(program)) {
    if (node.name === "DefineBlock") {
      for (const entry of children(node)) {
        const def = unwrap(entry);
        if (def) add(def);
      }
    } else if (node.name === "VariableDefinition") {
      add(node);
    }
  }
  return out;
}

/** The innermost outline items containing `pos` (outermost first), e.g. [class Point, fn length]. */
export function outlinePath(items: OutlineItem[], pos: number): OutlineItem[] {
  for (const it of items) {
    if (pos >= it.start && pos <= it.end) return [it, ...outlinePath(it.children, pos)];
  }
  return [];
}

/** Fractal's reserved words (the grammar's `kw<…>`): not usable as names. */
export const KEYWORDS = new Set(
  ("fn let const class public private return if else while loop break continue and or true false null this " +
    "i8 i16 i32 i64 u8 u16 u32 u64 f32 f64 bool str external internal").split(" "),
);

/**
 * Why `name` can't replace `symbol`'s name (null if it can): not an
 * identifier, a keyword, or already the name of something visible there.
 */
export function renameProblem(state: EditorState, symbol: FractalSymbol, name: string): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return "Use letters, digits and _, starting with a letter or _.";
  if (KEYWORDS.has(name)) return `“${name}” is a keyword.`;
  if (name === symbol.name) return null;
  // Clash where the symbol is defined, or where it's used.
  const places = [symbol.from, ...references(state, symbol).map((r) => r.from)];
  for (const pos of places) {
    const clash = visibleSymbols(state, pos).find((s) => s.name === name && !same(s, symbol));
    if (clash) return `“${name}” is already used here (${clash.kind} on line ${state.doc.lineAt(clash.from).number}).`;
  }
  return null;
}
