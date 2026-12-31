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

export type SymbolKind =
  | "function"
  | "variable"
  | "constant"
  | "parameter"
  | "class"
  | "field"
  | "method"
  | "enum"
  | "enumerator"
  | "typeParameter";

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
  EnumDefinition: "EnumName",
  EnumVariant: "VariantName",
};

/** Names that are a definition by themselves: a loop's variables, the value a match arm names. */
const BINDINGS = new Set(["LoopVariableName", "BindingName"]);

/** Blocks whose entries are definitions. */
const DEFINITION_BLOCKS = new Set(["DefineBlock", "ExternalBlock"]);

function* children(node: SyntaxNode): Generator<SyntaxNode> {
  for (let child = node.firstChild; child; child = child.nextSibling) yield child;
}

/** A definition node (unwrapping `@decorator` and `public`/`private`). */
function unwrap(node: SyntaxNode): SyntaxNode | null {
  if (node.name === "DecoratedDefinition") {
    return (
      node.getChild("FunctionDefinition") ??
      node.getChild("VariableDefinition") ??
      node.getChild("ClassDefinition") ??
      node.getChild("EnumDefinition")
    );
  }
  if (node.name === "Member") return node.getChild("FieldDefinition") ?? node.getChild("MethodDefinition");
  return NAME_NODES[node.name] ? node : null;
}

function symbolFor(state: EditorState, def: SyntaxNode, inClass = false): FractalSymbol | null {
  if (BINDINGS.has(def.name)) return { name: state.sliceDoc(def.from, def.to), kind: "variable", from: def.from, to: def.to, node: def };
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
    case "EnumDefinition":
      kind = "enum";
      break;
    case "EnumVariant":
      kind = "enumerator";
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

/** The parent a class is written to inherit from, e.g. `Shape` or `Box<i64>`. */
function writtenParent(state: EditorState, classDef: SyntaxNode): string | null {
  const type = classDef.getChild("InheritsClause")?.lastChild;
  return type && !type.type.isError && type.name !== "inherits" ? state.sliceDoc(type.from, type.to) : null;
}

/** Members of the classes that `classDef` inherits from, as far as they're in this file (nearest first). */
function inheritedLocally(state: EditorState, classDef: SyntaxNode): FractalSymbol[] {
  const out: FractalSymbol[] = [];
  const seen = new Set<number>([classDef.from]);
  for (let at: SyntaxNode | null = classDef; at; ) {
    const parent = writtenParent(state, at);
    const symbol: FractalSymbol | null = parent ? classSymbol(state, className(parent)) : null;
    if (!symbol || seen.has(symbol.node.from)) break;
    seen.add(symbol.node.from);
    out.push(...classMembers(state, symbol.node).filter((m) => !isPrivate(m.node)));
    at = symbol.node;
  }
  return out;
}

/** `Box` for `Box<i64>`. */
const className = (type: string) => type.replace(/\s*<[\s\S]*$/, "");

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
      case "ForStatement":
      case "MatchArm": {
        // `for i, x in values => …`, `Num(n) => …`: known after the `=>`.
        const arrow = node.getChild("=>");
        if (!arrow || pos < arrow.to) break;
        const names = node.name === "ForStatement" ? node.getChildren("LoopVariableName") : (node.getChild("VariantPattern")?.getChildren("BindingName") ?? []);
        for (const name of names) {
          const symbol = symbolFor(state, name);
          if (symbol) out.push(symbol);
        }
        break;
      }
      case "ExpectsClause": // in a `where`; the code after it gets them from globals()
      case "LambdaExpression":
      case "FunctionDefinition":
      case "MethodDefinition":
        for (const param of node.getChild("ParamList")?.getChildren("Param") ?? []) {
          const symbol = symbolFor(state, param);
          if (symbol) out.push(symbol);
        }
        break;
      case "ClassDefinition":
        out.push(...classMembers(state, node), ...inheritedLocally(state, node));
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
    if (/Name$/.test(node.name) && node.name !== "DecoratorName" && node.name !== "UnitName") return node;
  }
  return null;
}

/** The definition that the name at `pos` refers to (or is). */
export function symbolAt(state: EditorState, pos: number): { symbol: FractalSymbol; from: number; to: number } | null {
  const nameNode = nameNodeAt(state, pos);
  if (!nameNode) return null;
  const name = state.sliceDoc(nameNode.from, nameNode.to);
  const at = { from: nameNode.from, to: nameNode.to };

  // A generic definition's type parameter (`T` in `class Box<T>`): itself.
  if (nameNode.name === "TypeParamName") {
    return { symbol: { name, kind: "typeParameter", from: nameNode.from, to: nameNode.to, node: nameNode }, ...at };
  }

  // On a definition's own name: that definition.
  const parent = nameNode.parent;
  if (BINDINGS.has(nameNode.name)) return { symbol: symbolFor(state, nameNode)!, ...at };
  if (parent && NAME_NODES[parent.name] === nameNode.name) {
    const inClass = parent.parent?.name === "Member";
    const symbol = symbolFor(state, parent, inClass);
    return symbol ? { symbol, ...at } : null;
  }

  let symbol: FractalSymbol | undefined;
  switch (nameNode.name) {
    case "VariableName":
      symbol = visibleSymbols(state, nameNode.from).find((s) => s.name === name) ?? variantAt(state, nameNode)?.local;
      break;
    case "ArgumentName":
      symbol = parameterNamed(state, nameNode, name);
      break;
    case "TypeName":
      symbol = typeParameter(nameNode, state, name) ?? classSymbol(state, name) ?? enumSymbol(state, name) ?? undefined;
      break;
    case "PropertyName": {
      const variant = variantAt(state, nameNode);
      if (variant) {
        symbol = variant.local;
        break;
      }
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

/** The function, method or init() that a call runs, when it's in this file. */
function calledHere(state: EditorState, call: SyntaxNode): SyntaxNode | null {
  let callee = call.firstChild;
  if (callee?.name === "GenericExpression") callee = callee.firstChild;
  if (callee?.name === "MemberExpression") return memberOf(state, callee)?.local?.node ?? null;
  if (callee?.name !== "VariableName") return null;
  const name = state.sliceDoc(callee.from, callee.to);
  const symbol = visibleSymbols(state, callee.from).find((s) => s.name === name);
  if (symbol?.kind !== "class") return symbol?.node ?? null;
  return membersOf(state, name).find((m) => m.name === "init")?.local?.node ?? null;
}

/** The parameter that `height: 2` in a call gives a value. */
function parameterNamed(state: EditorState, argument: SyntaxNode, name: string): FractalSymbol | undefined {
  const call = argument.parent?.parent?.parent; // NamedArgument, ArgList, CallExpression
  const called = call?.name === "CallExpression" ? calledHere(state, call) : null;
  for (const param of called?.getChild("ParamList")?.getChildren("Param") ?? []) {
    const symbol = symbolFor(state, param);
    if (symbol?.name === name) return symbol;
  }
  return undefined;
}

/** `T` inside a generic definition: its type parameter (innermost first). */
function typeParameter(node: SyntaxNode, state: EditorState, name: string): FractalSymbol | undefined {
  for (let n: SyntaxNode | null = node.parent; n; n = n.parent) {
    const params = n.getChild("TypeParams");
    if (!params) continue;
    for (const p of params.getChildren("TypeParamName")) {
      if (state.sliceDoc(p.from, p.to) === name) return { name, kind: "typeParameter", from: p.from, to: p.to, node: p };
    }
  }
  return undefined;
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
  /** The `//` comment lines above it. */
  doc?: string;
  /** A generic class's, enum's or function's type parameters (`T`, `K`…). */
  typeParams?: string[];
  /** The parent class as written (`Shape`, `Box<i64>`), for a class that inherits. */
  inherits?: string;
  /** Part of the standard library (std/), not of the project. */
  library?: boolean;
  /** The package it's from (one of the project's packages, not its own code). */
  package?: string;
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

/** Marked `@internal`: only its own file can use it. */
export const isInternal = (s: ProjectSymbol) => /^(@external )?@internal\b/.test(s.detail);

/** A top-level definition named `name` in another file (the project's own before the library's). */
function projectGlobal(name: string): ProjectSymbol | undefined {
  const all = projectSymbols().filter((s) => s.container === null && s.name === name && !s.fileLocal);
  return all.find((s) => !s.library) ?? all[0];
}

/** A class or enum named `name` in another file (the project's own before the library's). */
function projectType(name: string): ProjectSymbol | undefined {
  const all = projectSymbols().filter((s) => (s.kind === "class" || s.kind === "enum") && s.name === name);
  return all.find((s) => !s.library) ?? all[0];
}

/**
 * The members (or variants) of type `name` from other files: the project's
 * own class when it has one by that name, otherwise the library's.
 */
function projectMembersOf(name: string, kinds: SymbolKind[]): ProjectSymbol[] {
  const owner = projectType(name);
  return projectSymbols().filter(
    (s) => s.container === name && kinds.includes(s.kind) && (!owner || !!s.library === !!owner.library),
  );
}

/** The definition in another file that the name at `pos` refers to, when it isn't in this file. */
export function projectSymbolAt(state: EditorState, pos: number): { symbol: ProjectSymbol; from: number; to: number } | null {
  const nameNode = nameNodeAt(state, pos);
  if (!nameNode || symbolAt(state, pos)) return null;
  const name = state.sliceDoc(nameNode.from, nameNode.to);
  let symbol: ProjectSymbol | undefined;
  switch (nameNode.name) {
    case "VariableName":
      symbol = inheritedAt(state, nameNode, name)?.external ?? projectGlobal(name) ?? variantAt(state, nameNode)?.external;
      break;
    case "TypeName":
      symbol = projectType(name);
      break;
    case "PropertyName":
      symbol = variantAt(state, nameNode)?.external ?? memberAt(state, nameNode)?.external;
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
  /** A function value's type, `fn(i32): bool`. */
  | { kind: "function"; returns: TypeInfo | null; text: string }
  | { kind: "other"; text: string };

const TYPE_NODES = ["PrimitiveType", "UnitType", "GenericType", "TypeName", "PointerType", "ArrayType", "FunctionType"];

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
    case "GenericType": {
      // `Box<i64>`: navigation goes to the template `Box`.
      const base = node.getChild("TypeName");
      return base ? { kind: "class", name: state.sliceDoc(base.from, base.to) } : { kind: "other", text: "" };
    }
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
    case "FunctionType":
      return parseType(state.sliceDoc(node.from, node.to)) ?? { kind: "other", text: "" };
    default:
      return { kind: "other", text: state.sliceDoc(node.from, node.to) };
  }
}

/** Where the bracket opened at `open` closes in `text` (-1 if it doesn't). */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ("([<".includes(text[i])) depth++;
    else if (")]>".includes(text[i]) && --depth === 0) return i;
  }
  return -1;
}

/** Read a type written as text, e.g. `(Vec)`, `[Body, 4]`, `i32`. */
export function parseType(text: string): TypeInfo | null {
  const t = text.trim();
  if (!t) return null;
  if (/^fn\s*\(/.test(t)) {
    const close = closing(t, t.indexOf("("));
    const rest = /^\s*:\s*([\s\S]+)$/.exec(t.slice(close + 1));
    return close < 0 ? null : { kind: "function", returns: rest && parseType(rest[1]), text: t };
  }
  if (/^[iuf]\d+\s*</.test(t)) return { kind: "other", text: t }; // `f64<m/s>`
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
  // `Box<i64>` (a generic instance): its template.
  const generic = /^([A-Za-z_]\w*)\s*</.exec(t);
  if (generic && t.endsWith(">")) return { kind: "class", name: generic[1] };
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

// ---------- Enums ----------

/** All enums in the file. */
function enumsIn(state: EditorState): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === "EnumDefinition") out.push(n.node);
      return n.name === "Program" || DEFINITION_BLOCKS.has(n.name) || n.name === "DecoratedDefinition";
    },
  });
  return out;
}

/** An enum in this file, by name. */
function enumSymbol(state: EditorState, name: string): FractalSymbol | null {
  for (const e of enumsIn(state)) {
    const symbol = symbolFor(state, e);
    if (symbol?.name === name) return symbol;
  }
  return null;
}

/** Whether `name` is an enum (this file or another of the project). */
export function isEnum(state: EditorState, name: string): boolean {
  return !!enumSymbol(state, name) || projectSymbols().some((s) => s.kind === "enum" && s.name === name);
}

/** A variant of an enum, from this file or another one. */
export interface VariantInfo {
  name: string;
  /** The type it carries (`Num(i32)`), or null. */
  carries: string | null;
  detail: string;
  local?: FractalSymbol;
  external?: ProjectSymbol;
}

/** The variants of enum `name`, in order. */
export function variantsOf(state: EditorState, name: string): VariantInfo[] {
  const local = enumSymbol(state, name);
  if (local) {
    return (local.node.getChild("EnumBody")?.getChildren("EnumVariant") ?? []).flatMap((v) => {
      const symbol = symbolFor(state, v);
      if (!symbol) return [];
      const carried = typeChild(v);
      return [{ name: symbol.name, carries: carried ? state.sliceDoc(carried.from, carried.to) : null, detail: signature(state, symbol), local: symbol }];
    });
  }
  return projectMembersOf(name, ["enumerator"]).map((s) => ({ name: s.name, carries: s.type, detail: s.detail, external: s }));
}

/** `Color` in `Color.Red` when it names an enum (and no variable hides it). */
function enumNamedBy(state: EditorState, object: SyntaxNode): string | null {
  if (object.name === "GenericExpression") object = object.getChild("VariableName") ?? object; // `Option::<str>.None`
  if (object.name !== "VariableName") return null;
  const name = state.sliceDoc(object.from, object.to);
  const symbol = visibleSymbols(state, object.from).find((s) => s.name === name);
  if (symbol) return symbol.kind === "enum" ? name : null;
  return projectSymbols().some((s) => s.kind === "enum" && s.name === name) ? name : null;
}

/** The enum a match is on, from its subject's type. */
function matchedEnum(state: EditorState, match: SyntaxNode): string | null {
  const subject = match.getChild("MatchBody")?.prevSibling;
  if (!subject) return null;
  const type = classOf(typeOf(state, subject), false);
  return type && isEnum(state, type) ? type : null;
}

/**
 * The variant a name refers to: `Color.Red`, a bare `Red` in an arm of a
 * match on a Color, or `Red` in `x.extract(Red)`.
 */
function variantAt(state: EditorState, nameNode: SyntaxNode): VariantInfo | null {
  const name = state.sliceDoc(nameNode.from, nameNode.to);
  const parent = nameNode.parent;
  let enumName: string | null = null;
  if (nameNode.name === "PropertyName" && parent?.name === "MemberExpression" && parent.firstChild) {
    enumName = enumNamedBy(state, parent.firstChild);
  } else if (nameNode.name === "VariableName" && parent?.name === "MatchArm" && parent.parent?.parent) {
    enumName = matchedEnum(state, parent.parent.parent);
  } else if (nameNode.name === "VariableName" && parent?.name === "VariantPattern" && parent.parent?.parent?.parent) {
    enumName = matchedEnum(state, parent.parent.parent.parent);
  } else if (nameNode.name === "VariableName" && parent?.name === "ArgList") {
    const callee = parent.parent?.firstChild;
    const property = callee?.name === "MemberExpression" ? callee.getChild("PropertyName") : null;
    if (callee?.firstChild && property && state.sliceDoc(property.from, property.to) === "extract") {
      enumName = classOf(typeOf(state, callee.firstChild), false);
    }
  }
  if (!enumName) return null;
  return variantsOf(state, enumName).find((v) => v.name === name) ?? null;
}

/** After `Color.`: the enum's variants (null when the name before the dot isn't an enum). */
export function enumVariantsAfterDot(state: EditorState, pos: number): VariantInfo[] | null {
  const m = /\.([A-Za-z0-9_]*)$/.exec(state.sliceDoc(Math.max(0, pos - 100), pos));
  if (!m) return null;
  const dot = pos - m[0].length;
  const object = syntaxTree(state).resolveInner(dot, -1);
  if (object.name !== "VariableName" || object.to !== dot) return null;
  const name = enumNamedBy(state, object);
  return name ? variantsOf(state, name) : null;
}

/** In `x.extract(`: the variants of `x`'s enum that carry a value. */
export function extractVariantsAt(state: EditorState, pos: number): VariantInfo[] | null {
  const m = /\.extract\(\s*([A-Za-z0-9_]*)$/.exec(state.sliceDoc(Math.max(0, pos - 100), pos));
  if (!m) return null;
  const dot = pos - m[0].length;
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(dot, -1);
  let best: SyntaxNode | null = null;
  for (; node; node = node.parent) {
    if (node.to !== dot) break;
    if (EXPRESSIONS.has(node.name)) best = node;
  }
  const name = best ? classOf(typeOf(state, best), false) : null;
  return name && isEnum(state, name) ? variantsOf(state, name).filter((v) => v.carries) : null;
}

/**
 * At the start of a match arm (not in its statement): the variants of the
 * matched enum that no arm handles yet.
 */
export function unhandledVariantsAt(state: EditorState, pos: number): VariantInfo[] | null {
  let body: SyntaxNode | null = null;
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === "MatchArm") {
      // In the arm's statement (after `=>`): not a place for arm values.
      const arrow = n.getChild("=>");
      if (arrow && pos >= arrow.to) return null;
    }
    if (n.name === "MatchBody") {
      body = n;
      break;
    }
    if (n.name === "Block" || n.name === "ClassBody") return null;
  }
  const match = body?.parent;
  const enumName = match ? matchedEnum(state, match) : null;
  if (!body || !enumName) return null;
  const handled = new Set<string>();
  for (const arm of body.getChildren("MatchArm")) {
    for (let c = arm.firstChild; c && c.name !== "=>"; c = c.nextSibling) {
      if (c.from <= pos && pos <= c.to) continue; // the value being typed
      const name = c.name === "MemberExpression" ? c.getChild("PropertyName") : c.name === "VariantPattern" ? c.getChild("VariableName") : c.name === "VariableName" ? c : null;
      if (name) handled.add(state.sliceDoc(name.from, name.to));
    }
  }
  return variantsOf(state, enumName).filter((v) => !handled.has(v.name));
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

/** Whether a method can be replaced by children (from how it's written). */
const isVirtual = (m: MemberInfo) => m.kind === "method" && /^(public|private) virtual\b/.test(m.detail);

/** The type parameters and written parent of class `name`, in this file or another one. */
function classHeader(state: EditorState, name: string): { typeParams: string[]; parent: string | null } | null {
  const local = classSymbol(state, name);
  if (local) {
    const params = local.node.getChild("TypeParams")?.getChildren("TypeParamName") ?? [];
    return { typeParams: params.map((p) => state.sliceDoc(p.from, p.to)), parent: writtenParent(state, local.node) };
  }
  const other = projectType(name);
  return other?.kind === "class" ? { typeParams: other.typeParams ?? [], parent: other.inherits ?? null } : null;
}

/**
 * The members of class `name`: its own, then those it inherits, nearest
 * parent first, without the ones it overrides. `className` says which class
 * declares each. A generic parent's (`inherits Box<i64>`) have their types
 * filled in.
 */
export function membersOf(state: EditorState, name: string): MemberInfo[] {
  const out = ownMembersOf(state, name);
  const names = new Set(out.map((m) => m.name));
  const seen = new Set([name]);
  let header = classHeader(state, name);
  // What the type parameters of the class being looked at stand for.
  let resolve = (text: string) => text;
  while (header?.parent) {
    const written = resolve(header.parent);
    const parent = className(written);
    if (seen.has(parent)) break; // inherits itself
    seen.add(parent);
    header = classHeader(state, parent);
    const params = header?.typeParams ?? [];
    const args = typeArguments(written);
    resolve = (text) => substituteTypes(text, params, args);
    for (const m of ownMembersOf(state, parent)) {
      if (names.has(m.name)) continue;
      names.add(m.name);
      const type = m.type && params.length ? parseType(resolve(typeText(m.type))) : m.type;
      out.push({ ...m, type, detail: resolve(m.detail) });
    }
  }
  return out;
}

/** The inherited member that a name alone means inside a method, when its class is in another file. */
function inheritedAt(state: EditorState, node: SyntaxNode, name: string): MemberInfo | null {
  const inside = enclosingClass(state, node);
  if (!inside) return null;
  return membersOf(state, inside).find((m) => m.name === name && m.external && !m.private) ?? null;
}

/** Inherited members from other files, usable by name at `pos` (inside a class). */
export function inheritedFromFiles(state: EditorState, pos: number): MemberInfo[] {
  const inside = enclosingClass(state, syntaxTree(state).resolveInner(pos, -1));
  return inside ? membersOf(state, inside).filter((m) => m.external && !m.private) : [];
}

/** `List<i64>` → `["i64"]`: the type arguments in a type's text (top level only). */
export function typeArguments(text: string): string[] {
  const open = text.indexOf("<");
  if (open < 0 || !text.trimEnd().endsWith(">")) return [];
  const inner = text.slice(open + 1, text.trimEnd().length - 1);
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if ("<([".includes(c)) depth++;
    else if (">)]".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      out.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(inner.slice(start).trim());
  return out.filter(Boolean);
}

/** `push(value: T)` with T as `i64`: a generic class's members for one instance. */
export function substituteTypes(text: string, params: string[], args: string[]): string {
  if (!params.length || params.length !== args.length) return text;
  const map = new Map(params.map((p, i) => [p, args[i]]));
  return text.replace(/\b[A-Za-z_]\w*\b/g, (word) => map.get(word) ?? word);
}

/** The members class `name` declares itself (this file first, then the project's other files). */
function ownMembersOf(state: EditorState, name: string): MemberInfo[] {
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
  return projectMembersOf(name, ["field", "method"])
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
  if (def.name === "LoopVariableName") {
    // The index (`for i, x in values`) and a range's numbers are i64s.
    const loop = def.parent!;
    const last = loop.getChildren("LoopVariableName").pop()!;
    const over = loop.getChild("in")?.nextSibling;
    if (last.from !== def.from || !over || over.name === "RangeExpression") return { kind: "other", text: "i64" };
    return elementOf(state, typeOf(state, over, depth + 1));
  }
  if (def.name === "BindingName") {
    const variant = def.parent?.getChild("VariableName");
    const carries = variant && variantAt(state, variant)?.carries;
    return carries ? parseType(carries) : null;
  }
  return null;
}

/** What `x[i]` or a loop over `x` gives. */
function elementOf(state: EditorState, type: TypeInfo | null): TypeInfo | null {
  if (type?.kind === "array") return type.of;
  if (type?.kind === "pointer") return type.to;
  if (type?.kind === "other" && type.text === "str") return { kind: "other", text: "u8" };
  if (type?.kind === "class") return operatorOf(state, type, "[]");
  return null;
}

/** What a class's `operator +` (or another) returns. */
function operatorOf(state: EditorState, type: TypeInfo | null, symbol: string): TypeInfo | null {
  if (type?.kind !== "class") return null;
  return membersOf(state, type.name).find((m) => m.name.replace(/\s/g, "") === `operator${symbol}`)?.type ?? null;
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
      const inherited = inheritedAt(state, node, name);
      if (inherited) return inherited.type;
      const other = projectGlobal(name);
      return other?.type ? parseType(other.type) : null;
    }
    case "This": {
      const name = enclosingClass(state, node);
      return name ? { kind: "pointer", to: { kind: "class", name } } : null;
    }
    case "Super": {
      // `super.f()`: the parent, reached with a dot.
      const name = enclosingClass(state, node);
      const parent = name && classHeader(state, name)?.parent;
      return parent ? { kind: "class", name: className(parent) } : null;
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
    case "IndexExpression":
      return elementOf(state, sub(node.firstChild));
    case "SliceExpression": {
      const inner = sub(node.firstChild);
      const of = inner?.kind === "array" || inner?.kind === "pointer" || inner?.kind === "other" ? elementOf(state, inner) : null;
      return of && { kind: "array", of };
    }
    case "BinaryExpression": {
      const op = node.firstChild?.nextSibling;
      return op ? operatorOf(state, sub(node.firstChild), state.sliceDoc(op.from, op.to)) : null;
    }
    case "InterpolatedString":
      return { kind: "other", text: "str" };
    case "LambdaExpression": {
      const returns = typeChild(node);
      return { kind: "function", returns: returns && typeFromNode(state, returns), text: "fn" };
    }
    case "MemberExpression": {
      // `Color.Red`: a value of the enum.
      const object = node.firstChild;
      const named = object && enumNamedBy(state, object);
      if (named) return { kind: "class", name: named };
      return memberOf(state, node, depth)?.type ?? null;
    }
    case "CastExpression": {
      const type = node.getChild("PrimitiveType") ?? node.getChild("UnitType");
      return type ? { kind: "other", text: state.sliceDoc(type.from, type.to) } : null;
    }
    case "CallExpression": {
      let callee = node.firstChild;
      if (callee?.name === "GenericExpression") callee = callee.firstChild; // `largest::<i64>(…)`
      if (!callee) return null;
      if (callee.name === "MemberExpression") {
        const object = callee.firstChild;
        const property = callee.getChild("PropertyName");
        // `Node.Num(3)` makes a value of the enum.
        const named = object && enumNamedBy(state, object);
        if (named) return { kind: "class", name: named };
        // `x.extract(Num)`: the value the variant carries.
        if (object && property && state.sliceDoc(property.from, property.to) === "extract") {
          const enumName = classOf(typeOf(state, object, depth + 1), false);
          const arg = node.getChild("ArgList")?.getChild("VariableName");
          const variant = enumName && arg ? variantsOf(state, enumName).find((v) => v.name === state.sliceDoc(arg.from, arg.to)) : null;
          return variant?.carries ? parseType(variant.carries) : null;
        }
        return memberOf(state, callee, depth)?.type ?? null;
      }
      if (callee.name === "VariableName") {
        const name = state.sliceDoc(callee.from, callee.to);
        const symbol = visibleSymbols(state, callee.from).find((s) => s.name === name);
        if (symbol?.kind === "enum" || symbol?.kind === "class") return { kind: "class", name }; // `Color(2)`, `Point(1, 2)`
        if (symbol) {
          const type = typeOfSymbol(state, symbol, depth);
          // Calling a variable that holds a function gives what the function returns.
          return symbol.kind === "function" || symbol.kind === "method" ? type : type?.kind === "function" ? type.returns : null;
        }
        if (projectType(name)) return { kind: "class", name };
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
  "VariableName", "This", "Super", "ObjectLiteral", "ParenthesizedExpression", "UnaryExpression",
  "IndexExpression", "MemberExpression", "CallExpression", "TryExpression", "SliceExpression",
]);

const MAX_SIGNATURE = 120;

/** Node names that can be a function body. */
const STATEMENTS = new Set([
  "Block", "EmptyStatement", "ReturnStatement", "IfStatement", "WhileStatement", "LoopStatement",
  "ForStatement", "DeferStatement", "MatchStatement", "BreakStatement", "ContinueStatement", "ExpressionStatement", "VariableDefinition",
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
      const type = typeChild(def);
      const keyword = def.getChild("const") ? "const" : "let";
      if (type) sig = `${keyword} ${symbol.name}: ${text(type.from, type.to)}`;
      else sig = text(def.from, def.to).replace(/;$/, "");
      break;
    }
    case "ClassDefinition":
      sig = `class ${symbol.name}`;
      if (writtenParent(state, def)) sig += ` inherits ${text(def.getChild("InheritsClause")!.lastChild!.from, def.getChild("InheritsClause")!.to)}`;
      break;
    case "FieldDefinition":
      sig = text(def.from, def.to).replace(/;$/, "");
      break;
    case "EnumDefinition":
      sig = `enum ${symbol.name}`;
      break;
    case "LoopVariableName": {
      const loop = def.parent!;
      sig = text(loop.from, loop.getChild("=>")?.from ?? def.to);
      break;
    }
    case "BindingName":
      sig = text(def.parent!.from, def.parent!.to);
      break;
    case "EnumVariant": {
      const owner = def.parent?.parent?.getChild("EnumName");
      sig = `${owner ? state.sliceDoc(owner.from, owner.to) + "." : ""}${text(def.from, def.to)}`;
      break;
    }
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
    const dispatch = wrapper.getChild("virtual") ?? wrapper.getChild("override");
    if (dispatch) sig = `${dispatch.name} ${sig}`;
    if (access && (access.name === "public" || access.name === "private")) sig = `${access.name} ${sig}`;
  }
  return sig.length > MAX_SIGNATURE ? sig.slice(0, MAX_SIGNATURE - 1) + "…" : sig;
}

/** `///` (or `//`) comment lines directly above a definition (Quick Help–style docs). */
export function docComment(state: EditorState, symbol: FractalSymbol): string {
  let start = symbol.node.from;
  if (symbol.node.parent?.name === "DecoratedDefinition" || symbol.node.parent?.name === "Member") {
    start = symbol.node.parent.from;
  }
  const lines: string[] = [];
  for (let n = state.doc.lineAt(start).number - 1; n >= 1; n--) {
    const text = state.doc.line(n).text.trim();
    if (!text.startsWith("//")) break;
    lines.unshift(text.replace(/^\/\/\/?\s?/, ""));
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
const REFERENCE_NODES = new Set(["VariableName", "TypeName", "PropertyName", "TypeParamName", "ArgumentName", ...BINDINGS, ...Object.values(NAME_NODES)]);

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

/**
 * Every place in the file to change when `symbol` is renamed: its
 * references and, for a method, those of the methods it overrides and that
 * override it (they must keep one name).
 */
export function renameReferences(state: EditorState, symbol: FractalSymbol): Reference[] {
  const owner = symbol.kind === "method" ? enclosingClass(state, symbol.node) : null;
  if (!owner) return references(state, symbol);
  /** The class and its ancestors, nearest first. */
  const ancestry = (name: string): string[] => {
    const out: string[] = [];
    for (let at: string | null = name; at && !out.includes(at); ) {
      out.push(at);
      const parent: string | null = classHeader(state, at)?.parent ?? null;
      at = parent && className(parent);
    }
    return out;
  };
  const method = (name: string) => ownMembersOf(state, name).find((m) => m.kind === "method" && m.name === symbol.name);
  // The class that introduced the method: the furthest parent that has it.
  const root = ancestry(owner).filter(method).pop() ?? owner;
  const family = classes(state)
    .map((c) => symbolFor(state, c)?.name)
    .filter((name) => name !== undefined && ancestry(name).includes(root))
    .flatMap((name) => method(name!)?.local ?? []);
  return family
    .flatMap((s) => references(state, s))
    .sort((a, b) => a.from - b.from)
    .filter((r, i, all) => !i || all[i - 1].from !== r.from);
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
  /** The parent class as written, for a class that inherits. */
  inherits?: string;
  /** A variable of the file's code (outside `<define>`): not visible to other files. */
  fileLocal: boolean;
  children: OutlineItem[];
}

/** The file's definitions in order: globals, functions and classes (with their members). */
export function outline(state: EditorState): OutlineItem[] {
  const program = syntaxTree(state).topNode;
  const item = (symbol: FractalSymbol, children: OutlineItem[] = []): OutlineItem => {
    const inherits = symbol.kind === "class" ? writtenParent(state, symbol.node) : null;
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
      ...(inherits ? { inherits } : {}),
      fileLocal: symbol.node.parent?.name === "Program",
      children,
    };
  };
  const out: OutlineItem[] = [];
  const add = (def: SyntaxNode) => {
    const symbol = symbolFor(state, def);
    if (!symbol) return;
    const children =
      def.name === "ClassDefinition"
        ? classMembers(state, def)
        : def.name === "EnumDefinition"
          ? (def.getChild("EnumBody")?.getChildren("EnumVariant") ?? []).flatMap((v) => symbolFor(state, v) ?? [])
          : [];
    out.push(item(symbol, children.map((m) => item(m))));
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

/** Fractal's reserved words (the compiler's KEYWORD_MAP): not usable as names. */
export const KEYWORDS = new Set(
  ("fn let const class enum match public private return if else while loop break continue and or true false null this expects " +
    "inherits virtual override super for do global " + // the last two do nothing yet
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

/** Scalar sizes in the compiler (bool and f32 take 4 bytes, like i32). */
const SCALAR_SIZES: Record<string, number> = { i8: 1, u8: 1, i16: 2, u16: 2, i64: 8, u64: 8, f64: 8, str: 8 };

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
      return { size: SCALAR_SIZES[type.text] ?? 4, alignment: SCALAR_SIZES[type.text] ?? 4 };
  }
}

/**
 * How the compiler lays out class `name` in memory (C's rules: fields in
 * order, each aligned to its own alignment, the size rounded up to the
 * strictest one). A child starts with its parent's whole object. The first
 * class of a chain with virtual methods has the hidden pointer to their
 * table before its own fields. Null when a field's size can't be known here.
 */
export function layoutOf(state: EditorState, name: string, seen = new Set<string>()): ClassLayout | null {
  if (seen.has(name)) return null; // contains itself
  if (isEnum(state, name)) return enumLayout(state, name, seen);
  return classLayout(state, name, seen, (text) => text)?.layout ?? null;
}

/** `resolve` fills in the class's type parameters (for a parent like `Box<i64>`). */
function classLayout(
  state: EditorState,
  name: string,
  seen: Set<string>,
  resolve: (text: string) => string,
): { layout: ClassLayout; virtual: boolean } | null {
  if (seen.has(name)) return null;
  const members = ownMembersOf(state, name);
  const fields = members.filter((m) => m.kind === "field");
  const header = classHeader(state, name);
  if (!fields.length && !classSymbol(state, name) && !projectSymbols().some((s) => s.kind === "class" && s.name === name)) return null;
  const inner = new Set(seen).add(name);
  const out: FieldLayout[] = [];
  let offset = 0;
  let alignment = 1;
  let virtual = false;
  if (header?.parent) {
    const written = resolve(header.parent);
    const params = classHeader(state, className(written))?.typeParams ?? [];
    const parent = classLayout(state, className(written), inner, (text) => substituteTypes(text, params, typeArguments(written)));
    if (!parent) return null;
    out.push(...parent.layout.fields);
    ({ size: offset, alignment } = parent.layout);
    virtual = parent.virtual;
  }
  if (!virtual && members.some(isVirtual)) {
    virtual = true;
    offset = Math.ceil(offset / 8) * 8;
    out.push({ name: "$vtable", type: "(null)", offset, size: 8 });
    offset += 8;
    alignment = 8;
  }
  for (const field of fields) {
    const type = field.type && parseType(resolve(typeText(field.type)));
    if (!type) return null;
    const size = sizeOf(state, type, inner);
    if (!size) return null;
    offset = Math.ceil(offset / size.alignment) * size.alignment;
    out.push({ name: field.name, type: typeText(type), offset, size: size.size });
    offset += size.size;
    alignment = Math.max(alignment, size.alignment);
  }
  return { layout: { size: Math.ceil(offset / alignment) * alignment, alignment, fields: out }, virtual };
}

/**
 * An enum's layout: an i32 when no variant carries a value; otherwise a
 * 4-byte tag and room for the largest value (aligned for it), as the
 * compiler lays it out.
 */
function enumLayout(state: EditorState, name: string, seen: Set<string>): ClassLayout | null {
  const variants = variantsOf(state, name);
  if (!variants.some((v) => v.carries)) return { size: 4, alignment: 4, fields: [] };
  const inner = new Set(seen).add(name);
  let largest = 0;
  let alignment = 4;
  for (const v of variants) {
    if (!v.carries) continue;
    const type = parseType(v.carries);
    const size = type && sizeOf(state, type, inner);
    if (!size) return null;
    largest = Math.max(largest, size.size);
    alignment = Math.max(alignment, size.alignment);
  }
  const offset = Math.ceil(4 / alignment) * alignment;
  return {
    size: Math.ceil((offset + largest) / alignment) * alignment,
    alignment,
    fields: [
      { name: "tag", type: "i32", offset: 0, size: 4 },
      { name: "value", type: "(largest variant)", offset, size: largest },
    ],
  };
}
