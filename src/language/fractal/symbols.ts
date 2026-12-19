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
 * methods, where a member's name alone means `this->name`), then globals —
 * every definition in `<define>` and `<external>` blocks, the file's
 * `expects` parameters, and variables of the main body defined before the
 * cursor. In a project every file's definitions are visible everywhere:
 * those come from `setProjectSymbols` (other files' outlines).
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
  FieldDefinition: "FieldName",
  MethodDefinition: "MethodName",
};

/** Blocks whose entries are definitions. */
const DEFINITION_BLOCKS = new Set(["DefineBlock", "ExternalBlock"]);

function* children(node: SyntaxNode): Generator<SyntaxNode> {
  for (let child = node.firstChild; child; child = child.nextSibling) yield child;
}

/** A definition node (unwrapping `@decorator` and `public`/`private`). */
function unwrap(node: SyntaxNode): SyntaxNode | null {
  if (node.name === "DecoratedDefinition") {
    return node.getChild("FunctionDefinition") ?? node.getChild("VariableDefinition") ?? node.getChild("ClassDefinition");
  }
  if (node.name === "Member") return node.getChild("FieldDefinition") ?? node.getChild("MethodDefinition");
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
    case "MethodDefinition":
      kind = "method";
      break;
    case "FieldDefinition":
      kind = "field";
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

/** The file's `expects(…)` clause, if any. */
function expectsClause(program: SyntaxNode): SyntaxNode | null {
  return program.getChild("ExpectsClause");
}

/**
 * Every definition in `<define>` / `<external>` blocks, the `expects`
 * parameters (after the clause), plus main-body variables before `pos`.
 */
function globals(state: EditorState, program: SyntaxNode, pos: number): FractalSymbol[] {
  const out: FractalSymbol[] = [];
  const expects = expectsClause(program);
  if (expects && pos >= expects.to) {
    for (const param of expects.getChild("ParamList")?.getChildren("Param") ?? []) {
      const symbol = symbolFor(state, param);
      if (symbol) out.push(symbol);
    }
  }
  for (const item of children(program)) {
    if (DEFINITION_BLOCKS.has(item.name)) {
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
      case "MethodDefinition":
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
      return n.name === "Program" || DEFINITION_BLOCKS.has(n.name) || n.name === "DecoratedDefinition";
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
      symbol = classSymbol(state, name) ?? undefined;
      break;
    case "PropertyName": {
      const member = memberAt(state, nameNode);
      if (member?.local) symbol = member.local;
      else if (!member) {
        // The object's class is unknown: the first member with that name in this file.
        for (const c of classes(state)) {
          symbol = classMembers(state, c).find((s) => s.name === name);
          if (symbol) break;
        }
      }
      break;
    }
  }
  return symbol ? { symbol, ...at } : null;
}

// ---------- Other files of the project ----------

/** A definition in another file (see workspace-symbols.ts). */
export interface ProjectSymbol {
  name: string;
  kind: SymbolKind;
  path: string;
  /** 1-based line, 0-based column of the name. */
  line: number;
  col: number;
  detail: string;
  /** The class it belongs to (fields and methods). */
  container: string | null;
  /** Declared type (variables, fields, parameters) or return type (functions, methods), as written. */
  type: string | null;
  /** `private` members. */
  private?: boolean;
  /** A variable of the file's code: local to that file, not visible to others. */
  fileLocal?: boolean;
}

let projectSource: () => ProjectSymbol[] = () => [];

/** The project's definitions (other files included). */
export function projectSymbols(): ProjectSymbol[] {
  return projectSource();
}

/**
 * Where the definitions of the project's other files come from (every
 * definition is visible in every file, without imports).
 */
export function setProjectSymbols(source: () => ProjectSymbol[]) {
  projectSource = source;
}

/** A top-level definition named `name` in another file. */
function projectGlobal(name: string): ProjectSymbol | undefined {
  return projectSymbols().find((s) => s.container === null && s.name === name && !s.fileLocal);
}

/** The definition in another file that the name at `pos` refers to, when it isn't in this file. */
export function projectSymbolAt(state: EditorState, pos: number): { symbol: ProjectSymbol; from: number; to: number } | null {
  const nameNode = nameNodeAt(state, pos);
  if (!nameNode || symbolAt(state, pos)) return null;
  const name = state.sliceDoc(nameNode.from, nameNode.to);
  let symbol: ProjectSymbol | undefined;
  switch (nameNode.name) {
    case "VariableName":
      symbol = projectGlobal(name);
      break;
    case "TypeName":
      symbol = projectSymbols().find((s) => s.kind === "class" && s.name === name);
      break;
    case "PropertyName":
      symbol = memberAt(state, nameNode)?.external;
      break;
  }
  return symbol ? { symbol, from: nameNode.from, to: nameNode.to } : null;
}

// ---------- Types (from the syntax: declared types, literals, returns) ----------

/** A type, as far as navigation needs it: classes, pointers and arrays. */
export type TypeInfo =
  | { kind: "class"; name: string }
  | { kind: "pointer"; to: TypeInfo }
  | { kind: "array"; of: TypeInfo; size?: number }
  | { kind: "other"; text: string };

const TYPE_NODES = ["PrimitiveType", "TypeName", "PointerType", "ArrayType"];

/** The type node directly inside `node` (e.g. a definition's declared type). */
function typeChild(node: SyntaxNode): SyntaxNode | null {
  for (const name of TYPE_NODES) {
    const child = node.getChild(name);
    if (child) return child;
  }
  return null;
}

function typeFromNode(state: EditorState, node: SyntaxNode): TypeInfo {
  switch (node.name) {
    case "TypeName":
      return { kind: "class", name: state.sliceDoc(node.from, node.to) };
    case "PointerType": {
      const inner = typeChild(node);
      return inner ? { kind: "pointer", to: typeFromNode(state, inner) } : { kind: "other", text: "" };
    }
    case "ArrayType": {
      const inner = typeChild(node);
      const size = node.getChild("Number");
      return inner
        ? { kind: "array", of: typeFromNode(state, inner), ...(size ? { size: Number(state.sliceDoc(size.from, size.to)) } : {}) }
        : { kind: "other", text: "" };
    }
    default:
      return { kind: "other", text: state.sliceDoc(node.from, node.to) };
  }
}

/** Read a type written as text, e.g. `(Vec)`, `[Body, 4]`, `i32`. */
export function parseType(text: string): TypeInfo | null {
  const t = text.trim();
  if (!t) return null;
  if (t.startsWith("(") && t.endsWith(")")) {
    const to = parseType(t.slice(1, -1));
    return to && { kind: "pointer", to };
  }
  if (t.startsWith("[") && t.endsWith("]")) {
    let depth = 0;
    let end = t.length - 1;
    for (let i = 1; i < t.length - 1; i++) {
      if ("([".includes(t[i])) depth++;
      else if (")]".includes(t[i])) depth--;
      else if (t[i] === "," && depth === 0) {
        end = i;
        break;
      }
    }
    const of = parseType(t.slice(1, end));
    const size = end < t.length - 1 ? Number(t.slice(end + 1, -1).trim()) : NaN;
    return of && { kind: "array", of, ...(Number.isInteger(size) ? { size } : {}) };
  }
  if (KEYWORDS.has(t)) return { kind: "other", text: t };
  return /^[A-Za-z_]\w*$/.test(t) ? { kind: "class", name: t } : null;
}

/** How a type is written. */
export function typeText(type: TypeInfo): string {
  switch (type.kind) {
    case "class":
      return type.name;
    case "pointer":
      return `(${typeText(type.to)})`;
    case "array":
      return type.size === undefined ? `[${typeText(type.of)}]` : `[${typeText(type.of)}, ${type.size}]`;
    default:
      return type.text;
  }
}

/** A class in this file, by name. */
function classSymbol(state: EditorState, name: string): FractalSymbol | null {
  for (const c of classes(state)) {
    const symbol = symbolFor(state, c);
    if (symbol?.name === name) return symbol;
  }
  return null;
}

/** A member of a class, from this file or another one. */
export interface MemberInfo {
  name: string;
  kind: "field" | "method";
  /** Field type or method return type. */
  type: TypeInfo | null;
  private: boolean;
  className: string;
  local?: FractalSymbol;
  external?: ProjectSymbol;
  detail: string;
}

function isPrivate(def: SyntaxNode) {
  return def.parent?.name === "Member" && def.parent.firstChild?.name === "private";
}

/** The members of class `name` (this file first, then the project's other files). */
export function membersOf(state: EditorState, name: string): MemberInfo[] {
  const local = classSymbol(state, name);
  if (local) {
    return classMembers(state, local.node).map((m) => {
      const type = typeChild(m.node);
      return {
        name: m.name,
        kind: m.kind === "method" ? "method" : "field",
        type: type ? typeFromNode(state, type) : null,
        private: isPrivate(m.node),
        className: name,
        local: m,
        detail: signature(state, m),
      };
    });
  }
  return projectSymbols()
    .filter((s) => s.container === name && (s.kind === "field" || s.kind === "method"))
    .map((s) => ({
      name: s.name,
      kind: s.kind as "field" | "method",
      type: s.type ? parseType(s.type) : null,
      private: !!s.private,
      className: name,
      external: s,
      detail: s.detail,
    }));
}

/** The class a method or `this` is in. */
function enclosingClass(state: EditorState, node: SyntaxNode): string | null {
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === "ClassDefinition") {
      const name = n.getChild("ClassName");
      return name ? state.sliceDoc(name.from, name.to) : null;
    }
  }
  return null;
}

/** The declared (or, for calls, returned) type of a symbol. */
function typeOfSymbol(state: EditorState, symbol: FractalSymbol, depth: number): TypeInfo | null {
  const def = symbol.node;
  const declared = typeChild(def);
  if (declared) return typeFromNode(state, declared);
  if (def.name === "VariableDefinition") {
    // `let v = Vec { … }` / `let v = make();`: the value's type.
    const value = def.lastChild?.name === ";" ? def.lastChild.prevSibling : def.lastChild;
    if (value && value.name !== "VariableDefinitionName") return typeOf(state, value, depth + 1);
  }
  return null;
}

/** The type of an expression, as far as the syntax tells (null if unknown). */
export function typeOf(state: EditorState, node: SyntaxNode, depth = 0): TypeInfo | null {
  if (depth > 20) return null;
  const sub = (n: SyntaxNode | null) => (n ? typeOf(state, n, depth + 1) : null);
  switch (node.name) {
    case "VariableName": {
      const name = state.sliceDoc(node.from, node.to);
      const symbol = visibleSymbols(state, node.from).find((s) => s.name === name);
      if (symbol) return typeOfSymbol(state, symbol, depth);
      const other = projectGlobal(name);
      return other?.type ? parseType(other.type) : null;
    }
    case "This": {
      const name = enclosingClass(state, node);
      return name ? { kind: "pointer", to: { kind: "class", name } } : null;
    }
    case "ObjectLiteral": {
      const name = node.getChild("TypeName");
      return name ? { kind: "class", name: state.sliceDoc(name.from, name.to) } : null;
    }
    case "ParenthesizedExpression":
      return sub(node.firstChild?.nextSibling ?? null);
    case "UnaryExpression": {
      const inner = sub(node.lastChild);
      if (node.firstChild?.name === "DerefOp") return inner?.kind === "pointer" ? inner.to : null;
      if (node.firstChild?.name === "AddressOp") return inner && { kind: "pointer", to: inner };
      return inner;
    }
    case "IndexExpression": {
      const inner = sub(node.firstChild);
      if (inner?.kind === "array") return inner.of;
      if (inner?.kind === "pointer") return inner.to;
      return null;
    }
    case "MemberExpression":
      return memberOf(state, node, depth)?.type ?? null;
    case "CallExpression": {
      const callee = node.firstChild;
      if (!callee) return null;
      if (callee.name === "MemberExpression") return memberOf(state, callee, depth)?.type ?? null;
      if (callee.name === "VariableName") {
        const name = state.sliceDoc(callee.from, callee.to);
        const symbol = visibleSymbols(state, callee.from).find((s) => s.name === name);
        if (symbol) return typeOfSymbol(state, symbol, depth);
        const other = projectGlobal(name);
        return other?.type ? parseType(other.type) : null;
      }
      return null;
    }
  }
  return null;
}

/** The class whose members follow `object` and `.` / `->` (a pointer for `->`). */
function classOf(type: TypeInfo | null, arrow: boolean): string | null {
  if (!type) return null;
  if (arrow) return type.kind === "pointer" && type.to.kind === "class" ? type.to.name : null;
  return type.kind === "class" ? type.name : null;
}

/** The member a MemberExpression (`a.b`, `p->b`) refers to. */
function memberOf(state: EditorState, member: SyntaxNode, depth = 0): MemberInfo | null {
  const object = member.firstChild;
  const property = member.getChild("PropertyName");
  if (!object || !property) return null;
  const arrow = member.getChild("->") !== null;
  const className = classOf(typeOf(state, object, depth + 1), arrow);
  if (!className) return null;
  const name = state.sliceDoc(property.from, property.to);
  return membersOf(state, className).find((m) => m.name === name) ?? null;
}

/** The member a PropertyName refers to: in `a.b` / `p->b`, or a field of an object literal. */
function memberAt(state: EditorState, property: SyntaxNode): MemberInfo | null {
  const parent = property.parent;
  if (parent?.name === "MemberExpression") return memberOf(state, parent);
  if (parent?.name === "FieldValue") {
    const literal = parent.parent?.parent;
    const className = literal?.getChild("TypeName");
    if (!className) return null;
    const name = state.sliceDoc(property.from, property.to);
    return membersOf(state, state.sliceDoc(className.from, className.to)).find((m) => m.name === name) ?? null;
  }
  return null;
}

/**
 * The class whose members can follow `.` / `->` at `pos` (just after the
 * dot or arrow, or in a member name being typed): null if unknown.
 */
export function memberClassAt(state: EditorState, pos: number): { className: string; insideClass: string | null } | null {
  const before = state.sliceDoc(Math.max(0, pos - 200), pos);
  const m = /(\.|->)([A-Za-z0-9_]*)$/.exec(before);
  if (!m) return null;
  const opEnd = pos - m[2].length;
  const opStart = opEnd - m[1].length;
  const arrow = m[1] === "->";
  // The largest expression that ends right before the operator.
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(opStart, -1);
  let best: SyntaxNode | null = null;
  for (; node; node = node.parent) {
    if (node.to !== opStart) break;
    if (EXPRESSIONS.has(node.name)) best = node;
  }
  if (!best) return null;
  const className = classOf(typeOf(state, best), arrow);
  return className ? { className, insideClass: enclosingClass(state, best) } : null;
}

const EXPRESSIONS = new Set([
  "VariableName", "This", "ObjectLiteral", "ParenthesizedExpression", "UnaryExpression",
  "IndexExpression", "MemberExpression", "CallExpression",
]);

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
    case "FunctionDefinition":
    case "MethodDefinition": {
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
    case "FieldDefinition":
      sig = text(def.from, def.to).replace(/;$/, "");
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
  /** Declared type, or return type for functions and methods (as written). */
  type: string | null;
  private: boolean;
  /** A variable of the file's code (outside `<define>`): not visible to other files. */
  fileLocal: boolean;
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
      type: (() => {
        const type = typeChild(symbol.node);
        return type ? state.sliceDoc(type.from, type.to) : null;
      })(),
      private: isPrivate(symbol.node),
      fileLocal: symbol.node.parent?.name === "Program",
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
    if (DEFINITION_BLOCKS.has(node.name)) {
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

/**
 * A file's code as a function, as other files see it: the `expects`
 * parameters and return type (`square.frc` with `expects(x: i32): i32;` is
 * `square(x: i32): i32`). Null when the file has neither code nor `expects`.
 */
export function fileFunction(state: EditorState, fileName: string): { name: string; detail: string; type: string | null; line: number; col: number } | null {
  const name = fileName.replace(/\.frc$/i, "");
  if (!/^[A-Za-z_]\w*$/.test(name)) return null;
  const program = syntaxTree(state).topNode;
  const expects = expectsClause(program);
  const code = [...children(program)].find((c) => !DEFINITION_BLOCKS.has(c.name) && c.name !== "ExpectsClause" && !c.type.isError);
  if (!expects && !code) return null;
  const params = expects?.getChild("ParamList");
  const ret = expects && typeChild(expects);
  const at = state.doc.lineAt((expects ?? code)!.from);
  const paramText = params ? state.sliceDoc(params.from, params.to).replace(/\s+/g, " ") : "()";
  return {
    name,
    detail: `${name}${paramText}${ret ? `: ${state.sliceDoc(ret.from, ret.to)}` : ""}`,
    type: ret ? state.sliceDoc(ret.from, ret.to) : null,
    line: at.number,
    col: (expects ?? code)!.from - at.from,
  };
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
  ("fn let const class public private return if else while loop break continue and or true false null this expects " +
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

// ---------- Class layouts ----------

export interface FieldLayout {
  name: string;
  type: string;
  offset: number;
  size: number;
}

export interface ClassLayout {
  size: number;
  alignment: number;
  fields: FieldLayout[];
}

/** 8-byte scalars; every other scalar takes 4 bytes (as in the compiler). */
const QWORD = new Set(["i64", "u64", "f64", "str"]);

/** Size and alignment of a type (null if unknown: an unknown class, a cycle, or `[T]`). */
function sizeOf(state: EditorState, type: TypeInfo, seen: Set<string>): { size: number; alignment: number } | null {
  switch (type.kind) {
    case "pointer":
      return { size: 8, alignment: 8 };
    case "array": {
      if (type.size === undefined) return null;
      const element = sizeOf(state, type.of, seen);
      return element && { size: element.size * type.size, alignment: element.alignment };
    }
    case "class": {
      const layout = layoutOf(state, type.name, seen);
      return layout && { size: layout.size, alignment: layout.alignment };
    }
    default:
      return QWORD.has(type.text) ? { size: 8, alignment: 8 } : { size: 4, alignment: 4 };
  }
}

/**
 * How the compiler lays out class `name` in memory (C's rules: fields in
 * order, each aligned to its own alignment, the size rounded up to the
 * strictest one). Null when a field's size can't be known here.
 */
export function layoutOf(state: EditorState, name: string, seen = new Set<string>()): ClassLayout | null {
  if (seen.has(name)) return null; // contains itself
  const fields = membersOf(state, name).filter((m) => m.kind === "field");
  if (!fields.length && !classSymbol(state, name) && !projectSymbols().some((s) => s.kind === "class" && s.name === name)) return null;
  const inner = new Set(seen).add(name);
  const out: FieldLayout[] = [];
  let offset = 0;
  let alignment = 1;
  for (const field of fields) {
    if (!field.type) return null;
    const size = sizeOf(state, field.type, inner);
    if (!size) return null;
    offset = Math.ceil(offset / size.alignment) * size.alignment;
    out.push({ name: field.name, type: typeText(field.type), offset, size: size.size });
    offset += size.size;
    alignment = Math.max(alignment, size.alignment);
  }
  return { size: Math.ceil(offset / alignment) * alignment, alignment, fields: out };
}
