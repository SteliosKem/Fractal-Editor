import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { compilerDefinitionIn, compilerNameAt, compilerReferencesIn, type CompilerDefinition } from "./compiler-symbols";
import { KEYWORDS } from "./symbols";

/**
 * Refactorings for Fractal: Extract to Variable, Extract to Function, Inline
 * Variable and Add Type Annotation. Each looks at the code first and either
 * explains why it can't run here (`problem`) or gives the edit. They change
 * nothing whose meaning would change: an expression that only runs
 * sometimes isn't hoisted, a function can't take over a variable it would
 * have to change, a variable isn't inlined where its inputs change first.
 * What a name refers to and its type come from the compiler's last check.
 */

export interface Change {
  from: number;
  to: number;
  insert: string;
}

export interface Refactoring {
  changes: Change[];
  /** What to select afterwards (positions after the changes). */
  select?: { from: number; to: number };
}

export type Outcome = Refactoring | { problem: string };

const EXPRESSIONS = new Set([
  "Number",
  "String",
  "Character",
  "Boolean",
  "Null",
  "This",
  "VariableName",
  "ParenthesizedExpression",
  "ArrayExpression",
  "ObjectLiteral",
  "CastExpression",
  "GenericExpression",
  "CallExpression",
  "IndexExpression",
  "MemberExpression",
  "UnaryExpression",
  "BinaryExpression",
  "AssignmentExpression",
  "InterpolatedString",
  "TryExpression",
  "SliceExpression",
  "LambdaExpression",
]);
/** Expressions that need no parentheses wherever they're put. */
const ATOMS = new Set([
  "Number",
  "String",
  "Character",
  "Boolean",
  "Null",
  "This",
  "VariableName",
  "ParenthesizedExpression",
  "ArrayExpression",
  "CastExpression",
  "GenericExpression",
  "CallExpression",
  "IndexExpression",
  "MemberExpression",
  "InterpolatedString",
  "TryExpression",
  "SliceExpression",
]);
const BODIES = new Set(["FunctionDefinition", "MethodDefinition", "TestDefinition"]);
const TYPES = new Set(["PrimitiveType", "TypeName", "GenericType", "PointerType", "ArrayType", "UnitType", "FunctionType"]);
const LOCAL_KINDS = new Set(["local", "parameter", "constant"]);

const isName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !KEYWORDS.has(name);

function tree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, 1000) ?? syntaxTree(state);
}

function hasError(node: SyntaxNode) {
  let found = false;
  node.cursor().iterate((n) => {
    if (n.type.isError) found = true;
    return !found;
  });
  return found;
}

/** The selection without the spaces and line breaks around it. */
function trimmed(state: EditorState, from: number, to: number) {
  const text = state.sliceDoc(from, to);
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  return start >= end ? { from, to: from } : { from: from + start, to: from + end };
}

/** Every node of `name` inside `node` (itself included). */
function all(node: SyntaxNode, names: string | Set<string>): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  const wanted = typeof names === "string" ? new Set([names]) : names;
  node.cursor().iterate((n) => {
    if (wanted.has(n.name)) out.push(n.node);
  });
  return out;
}

/** The function, method or test `node` is in, or the file's code (Program). */
function bodyAround(node: SyntaxNode): SyntaxNode {
  for (let n: SyntaxNode | null = node; n; n = n.parent) if (BODIES.has(n.name) || n.name === "Program") return n;
  return node;
}

/** The indentation of the line `pos` is on. */
function indentAt(state: EditorState, pos: number) {
  return /^\s*/.exec(state.doc.lineAt(pos).text)![0];
}

/** Whether only spaces come before `pos` on its line. */
function startsLine(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  return !state.sliceDoc(line.from, pos).trim();
}

/** Names used or declared in `scope` (a new name must not be one of them). */
function namesIn(state: EditorState, scope: SyntaxNode): Set<string> {
  const names = new Set<string>();
  for (const n of all(scope, new Set(["VariableName", "VariableDefinitionName", "ParamName", "LoopVariableName", "BindingName", "FunctionName"]))) names.add(state.sliceDoc(n.from, n.to));
  return names;
}

function unique(base: string, taken: Set<string>) {
  if (!taken.has(base) && isName(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

/** The problem with a new name, if any. */
export function nameProblem(name: string, taken: Set<string>): string | null {
  if (!isName(name)) return `“${name}” can't be a name: use letters, digits and _, not a keyword.`;
  if (taken.has(name)) return `“${name}” is already used here.`;
  return null;
}

// ---------- Extract to Variable ----------

/** The selected expression and the statement it can be put before, or why not. */
interface ExpressionTarget {
  expression: SyntaxNode;
  statement: SyntaxNode;
  suggestion: string;
  taken: Set<string>;
}

function selectedExpression(state: EditorState, from: number, to: number): SyntaxNode | null {
  let n: SyntaxNode | null = tree(state).resolveInner(from, 1);
  while (n && n.to < to) n = n.parent;
  for (; n && n.from === from && n.to === to; n = n.parent) if (EXPRESSIONS.has(n.name)) return n;
  return null;
}

/** Why `expression` can't be computed once just before its statement (null: it can), and that statement. */
function hoistable(expression: SyntaxNode): { statement: SyntaxNode } | { problem: string } {
  let child = expression;
  for (let p = expression.parent; p; child = p, p = p.parent) {
    switch (p.name) {
      case "Block":
      case "Program":
        return { statement: child };
      case "BinaryExpression": {
        const op = child.prevSibling;
        if (op && (op.name === "and" || op.name === "or")) return { problem: `It's on the right of “${op.name}”, so it only runs sometimes.` };
        break;
      }
      case "WhileStatement":
        return { problem: "It's in a while loop's condition or body, which runs again each time." };
      case "LoopStatement":
        return { problem: "Put the loop's body in { } first." };
      case "ForStatement":
        // What it goes over is worked out once, before the first turn.
        if (child.prevSibling?.name === "=>") return { problem: "Put the loop's body in { } first." };
        break;
      case "DeferStatement":
        return { problem: "It's in a defer, which runs when the block ends." };
      case "LambdaExpression":
        return { problem: "It's in a function value, which runs when it's called: put its body in { } first." };
      case "WhereClause":
        return { problem: "It's a parameter's condition, checked at each call." };
      case "IfStatement":
        if (child.prevSibling?.name !== "if") return { problem: "Put this branch in { } first: it only runs sometimes." };
        break;
      case "MatchArm":
        return { problem: child.nextSibling ? "A match arm's value can't be a variable." : "Put this arm in { } first: it only runs sometimes." };
      case "FunctionDefinition":
      case "MethodDefinition":
      case "TestDefinition":
        return { problem: "Put the function's body in { } first." };
      case "DefineBlock":
      case "ExternalBlock":
      case "ExampleDefinition":
      case "ExpectsClause":
      case "Param":
      case "FieldDefinition":
      case "EnumVariant":
      case "ClassBody":
        return { problem: "Only code in a function (or a file's code) can have variables extracted." };
    }
  }
  return { problem: "Select an expression in a function." };
}

function suggestName(state: EditorState, expression: SyntaxNode): string {
  const text = (n: SyntaxNode | null) => (n ? state.sliceDoc(n.from, n.to) : "");
  switch (expression.name) {
    case "CallExpression": {
      const callee = expression.firstChild;
      const name = callee?.name === "MemberExpression" ? text(callee.getChild("PropertyName")) : callee?.name === "GenericExpression" ? text(callee.getChild("VariableName") ?? callee.getChild("MemberExpression")?.getChild("PropertyName") ?? null) : text(callee);
      const stripped = name.replace(/^(get|make|compute|calculate|read|load)_?(?=[A-Za-z])/, "");
      return stripped ? stripped[0].toLowerCase() + stripped.slice(1) : "result";
    }
    case "MemberExpression":
      return text(expression.getChild("PropertyName")) || "value";
    case "IndexExpression":
      return "item";
    case "String":
    case "InterpolatedString":
      return "text";
    case "LambdaExpression":
      return "action";
    case "Boolean":
      return "flag";
    case "BinaryExpression": {
      const op = expression.firstChild?.nextSibling;
      return op && /^(CompareOp|and|or)$/.test(op.name) ? "condition" : "value";
    }
    case "ObjectLiteral":
      return text(expression.getChild("TypeName")).replace(/^./, (c) => c.toLowerCase()) || "value";
    default:
      return "value";
  }
}

function expressionTarget(state: EditorState, selFrom: number, selTo: number): ExpressionTarget | { problem: string } {
  const { from, to } = trimmed(state, selFrom, selTo);
  if (from === to) return { problem: "Select the expression to extract." };
  const expression = selectedExpression(state, from, to);
  if (!expression) return { problem: "The selection isn't a whole expression." };
  if (expression.name === "SliceExpression") return { problem: "A slice can't be stored in a variable." };
  if (expression.name === "AssignmentExpression") return { problem: "An assignment can't be a variable's value." };
  const parent = expression.parent!;
  if (parent.name === "AssignmentExpression" && parent.firstChild?.from === expression.from && parent.firstChild.to === expression.to) {
    return { problem: "It's assigned to: a copy in a variable wouldn't change it." };
  }
  if (parent.name === "UnaryExpression" && parent.firstChild?.name === "AddressOp") return { problem: "Its address is taken: a copy would have another address." };
  if (parent.name === "CallExpression" && parent.firstChild?.from === expression.from) return { problem: "It's the function being called." };
  const at = hoistable(expression);
  if ("problem" in at) return at;
  if (hasError(at.statement)) return { problem: "Fix the syntax errors here first." };
  const taken = namesIn(state, bodyAround(expression));
  // A call's name is usually the function's own (taken): then "result".
  const base = suggestName(state, expression);
  const suggestion = unique(taken.has(base) && expression.name === "CallExpression" ? "result" : base, taken);
  return { expression, statement: at.statement, suggestion, taken };
}

/** The name Extract to Variable suggests, the names already used there, or why it can't run. */
export function extractVariableTarget(state: EditorState, from: number, to: number): { suggestion: string; taken: Set<string> } | { problem: string } {
  const t = expressionTarget(state, from, to);
  return "problem" in t ? t : { suggestion: t.suggestion, taken: t.taken };
}

/** `let name = <selection>;` before the statement, and the selection replaced by `name`. */
export function extractVariable(state: EditorState, selFrom: number, selTo: number, name: string): Outcome {
  const t = expressionTarget(state, selFrom, selTo);
  if ("problem" in t) return t;
  const problem = nameProblem(name, t.taken);
  if (problem) return { problem };
  const { expression, statement } = t;
  const value = state.sliceDoc(expression.from, expression.to);
  const declaration = startsLine(state, statement.from) ? `let ${name} = ${value};\n${indentAt(state, statement.from)}` : `let ${name} = ${value}; `;
  const at = expression.from + declaration.length;
  return {
    changes: [
      { from: statement.from, to: statement.from, insert: declaration },
      { from: expression.from, to: expression.to, insert: name },
    ],
    select: { from: at, to: at + name.length },
  };
}

// ---------- Extract to Function ----------

interface StatementsTarget {
  statements: SyntaxNode[];
  from: number;
  to: number;
  body: SyntaxNode;
  params: { name: string; type: string }[];
  /** A variable declared in the selection and used after it: returned. */
  result: { name: string; type: string; keyword: string } | null;
  taken: Set<string>;
}

/** The statements exactly covering from…to, in one block (or the file's code). */
function selectedStatements(state: EditorState, from: number, to: number): { container: SyntaxNode; statements: SyntaxNode[] } | null {
  for (let n: SyntaxNode | null = tree(state).resolveInner(from, 1); n; n = n.parent) {
    if (n.name !== "Block" && n.name !== "Program") continue;
    if (n.from > from || n.to < to || (n.name === "Block" && (n.from === from || n.to === to))) continue;
    const statements: SyntaxNode[] = [];
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.to <= from || c.from >= to || c.name === "{" || c.name === "}") continue;
      if (c.from < from || c.to > to) return null; // a statement cut in two
      statements.push(c);
    }
    if (!statements.length || statements[0].from !== from || statements[statements.length - 1].to !== to) return null;
    return { container: n, statements };
  }
  return null;
}

/** The variable an assignment changes, through `.` and `[ ]` (null if through a pointer). */
function assignedBase(target: SyntaxNode): SyntaxNode | null {
  let n: SyntaxNode | null = target;
  while (n && (n.name === "MemberExpression" || n.name === "IndexExpression" || n.name === "ParenthesizedExpression")) {
    if (n.name === "MemberExpression" && n.getChild("->")) return null;
    n = n.name === "ParenthesizedExpression" ? n.firstChild?.nextSibling ?? null : n.firstChild;
  }
  return n?.name === "VariableName" ? n : null;
}

function statementsTarget(state: EditorState, selFrom: number, selTo: number): StatementsTarget | { problem: string } {
  const { from, to } = trimmed(state, selFrom, selTo);
  if (from === to) return { problem: "Select the statements to extract." };
  const found = selectedStatements(state, from, to);
  if (!found) return { problem: "Select whole statements, in one block." };
  const { statements } = found;
  for (const s of statements) {
    if (/^(DefineBlock|ExternalBlock|ExpectsClause)$/.test(s.name)) return { problem: "Select statements only, not <define> blocks." };
    if (hasError(s)) return { problem: "Fix the syntax errors here first." };
  }
  const body = bodyAround(found.container);
  const inside = (pos: number) => pos >= from && pos < to;

  for (const s of statements) {
    if (all(s, "ReturnStatement").length) return { problem: "It returns: only code that runs to its end can be a function." };
    if (all(s, "TryExpression").length) return { problem: "It has a ?, which can return: only code that runs to its end can be a function." };
    if (s.name === "DeferStatement") return { problem: "It has a defer, which would run when the new function ends instead." };
    for (const jump of all(s, new Set(["BreakStatement", "ContinueStatement"]))) {
      let loop: SyntaxNode | null = jump.parent;
      while (loop && loop.name !== "WhileStatement" && loop.name !== "ForStatement" && loop.name !== "LoopStatement") loop = loop.parent;
      if (!loop || !inside(loop.from)) return { problem: `It has a ${jump.name === "BreakStatement" ? "break" : "continue"} for a loop outside the selection.` };
    }
    if (body.name === "MethodDefinition" && all(s, new Set(["This", "Super"])).length) return { problem: "It uses this or super: only code without it can leave the method." };
  }

  // What the code refers to: variables declared before it become parameters.
  const params = new Map<number, { name: string; type: string; first: number }>();
  const ownDefinition = (def: CompilerDefinition) => compilerDefinitionIn(state, def);
  const declaredOutside = new Set(
    all(body, new Set(["VariableDefinitionName", "ParamName", "LoopVariableName", "BindingName"]))
      .filter((n) => !inside(n.from))
      .map((n) => state.sliceDoc(n.from, n.to)),
  );
  for (const s of statements) {
    for (const v of all(s, "VariableName")) {
      const entry = compilerNameAt(state, v.from);
      if (!entry || entry.from !== v.from) {
        if (declaredOutside.has(state.sliceDoc(v.from, v.to))) return { problem: "The compiler's symbols are out of date here: check the file first." };
        continue;
      }
      const def = entry.definition;
      if (!def || !LOCAL_KINDS.has(def.kind)) continue;
      const own = ownDefinition(def);
      if (def.kind === "constant" && (!own || own.from < body.from || own.to > body.to)) continue; // a global constant
      if (own && inside(own.from)) continue;
      if (!def.type) return { problem: `The compiler gave no type for ${def.name}.` };
      if (!params.has(def.id)) params.set(def.id, { name: def.name, type: def.type, first: v.from });
    }
    for (const a of all(s, "AssignmentExpression")) {
      const base = a.firstChild && assignedBase(a.firstChild);
      const def = base && compilerNameAt(state, base.from)?.definition;
      if (def && params.has(def.id)) return { problem: `It changes ${def.name}, which is declared outside it.` };
    }
    for (const u of all(s, "UnaryExpression")) {
      if (u.firstChild?.name !== "AddressOp") continue;
      const base = u.lastChild && assignedBase(u.lastChild);
      const def = base && compilerNameAt(state, base.from)?.definition;
      if (def && params.has(def.id)) return { problem: `It takes the address of ${def.name}, which is declared outside it.` };
    }
  }

  // Variables declared in it and used after it: one can be returned.
  const escaping: { name: string; type: string; keyword: string }[] = [];
  for (const s of statements) {
    for (const d of all(s, "VariableDefinition")) {
      const nameNode = d.getChild("VariableDefinitionName");
      const def = nameNode && compilerNameAt(state, nameNode.from)?.definition;
      if (!nameNode || !def) continue;
      if (!compilerReferencesIn(state, def).some((r) => r.from >= to)) continue;
      if (!def.type) return { problem: `The compiler gave no type for ${def.name}.` };
      escaping.push({ name: def.name, type: def.type, keyword: state.sliceDoc(d.firstChild!.from, d.firstChild!.to) });
    }
  }
  if (escaping.length > 1) return { problem: `${escaping.map((e) => e.name).join(", ")} are used after it: a function returns one value.` };

  const result = escaping[0] ?? null;
  const ordered = [...params.values()].sort((a, b) => a.first - b.first);
  const generic = body.name === "FunctionDefinition" ? all(body.getChild("TypeParams") ?? body.firstChild!, "TypeParamName").map((n) => state.sliceDoc(n.from, n.to)) : [];
  for (const t of [...ordered.map((p) => p.type), ...(result ? [result.type] : [])]) {
    const used = generic.find((g) => new RegExp(`\\b${g}\\b`).test(t));
    if (used) return { problem: `It uses the type parameter ${used}.` };
  }
  const taken = new Set<string>();
  for (const n of all(tree(state).topNode, new Set(["FunctionName", "ClassName", "EnumName"]))) taken.add(state.sliceDoc(n.from, n.to));
  for (const n of namesIn(state, body)) taken.add(n);
  return { statements, from, to, body, params: ordered.map(({ name, type }) => ({ name, type })), result, taken };
}

/** The names already used there, or why Extract to Function can't run. */
export function extractFunctionTarget(state: EditorState, from: number, to: number): { suggestion: string; taken: Set<string> } | { problem: string } {
  const t = statementsTarget(state, from, to);
  return "problem" in t ? t : { suggestion: unique("extracted", t.taken), taken: t.taken };
}

/** Where the new function goes, and the indentation of its lines. */
function functionPlace(state: EditorState, body: SyntaxNode, at: number): { pos: number; before: string; after: string; indent: string } {
  if (body.name !== "Program") {
    let top = body;
    while (top.parent && top.parent.name !== "DefineBlock" && top.parent.name !== "Program") top = top.parent;
    const indent = indentAt(state, top.from);
    return { pos: top.to, before: "\n\n", after: "", indent };
  }
  // A file's code: the last <define> block before it, else a new one before its statement.
  let block: SyntaxNode | null = null;
  for (let c = body.firstChild; c; c = c.nextSibling) if (c.name === "DefineBlock" && c.to <= at) block = c;
  const close = block?.getChild("DefineClose");
  if (block && close) {
    const line = state.doc.lineAt(close.from);
    const previous = line.number > 1 ? state.doc.line(line.number - 1).text : "";
    return { pos: line.from, before: previous.trim() ? "\n" : "", after: "\n", indent: "" };
  }
  let statement = body.firstChild;
  while (statement && statement.to <= at) statement = statement.nextSibling;
  const pos = statement ? state.doc.lineAt(statement.from).from : at;
  return { pos, before: "<define>\n", after: "\n<!define>\n\n", indent: "" };
}

/** The selected statements become `fn name(…) { … }`, called where they were. */
export function extractFunction(state: EditorState, selFrom: number, selTo: number, name: string): Outcome {
  const t = statementsTarget(state, selFrom, selTo);
  if ("problem" in t) return t;
  const problem = nameProblem(name, t.taken);
  if (problem) return { problem };
  const unit = state.facet(indentUnit);
  const place = functionPlace(state, t.body, t.from);
  // The code, re-indented one level inside the new function.
  const firstIndent = indentAt(state, t.from);
  const code = state.sliceDoc(t.from, t.to).split("\n");
  const lines = code.map((l, i) => {
    const text = i === 0 ? l : l.startsWith(firstIndent) ? l.slice(firstIndent.length) : l.trimStart();
    return text.trim() ? place.indent + unit + text : "";
  });
  if (t.result) lines.push(`${place.indent}${unit}return ${t.result.name};`);
  const signature = `fn ${name}(${t.params.map((p) => `${p.name}: ${p.type}`).join(", ")})${t.result ? `: ${t.result.type}` : ""}`;
  const fn = `${place.indent}${signature} {\n${lines.join("\n")}\n${place.indent}}`;
  const args = t.params.map((p) => p.name).join(", ");
  const call = t.result ? `${t.result.keyword} ${t.result.name} = ${name}(${args});` : `${name}(${args});`;
  const insert = { from: place.pos, to: place.pos, insert: `${place.before}${fn}${place.after}` };
  const replace = { from: t.from, to: t.to, insert: call };
  const callName = t.result ? t.result.keyword.length + t.result.name.length + 4 : 0;
  // Select the new name at the call (positions after both changes).
  const shift = place.pos <= t.from ? insert.insert.length : 0;
  const at = t.from + shift + callName;
  return { changes: place.pos <= t.from ? [insert, replace] : [replace, insert], select: { from: at, to: at + name.length } };
}

// ---------- Inline Variable ----------

function initializerOf(definition: SyntaxNode): SyntaxNode | null {
  let afterColon = false;
  let value: SyntaxNode | null = null;
  for (let c = definition.firstChild; c; c = c.nextSibling) {
    if (c.name === ":") afterColon = true;
    else if (afterColon && TYPES.has(c.name)) afterColon = false;
    else if (EXPRESSIONS.has(c.name)) value = c;
  }
  return value;
}

/** Whether a use is changed (assigned, or its address taken) rather than read. */
function changedAt(use: SyntaxNode): boolean {
  let n = use;
  for (let p = n.parent; p; n = p, p = p.parent) {
    if (p.name === "AssignmentExpression") return p.firstChild?.from === n.from && p.firstChild.to === n.to;
    if (p.name === "UnaryExpression" && p.firstChild?.name === "AddressOp") return true;
    if ((p.name === "MemberExpression" || p.name === "IndexExpression") && p.firstChild?.from === n.from && p.firstChild.to === n.to) {
      if (p.name === "MemberExpression" && p.getChild("->")) return false;
      continue;
    }
    if (p.name === "ParenthesizedExpression") continue;
    return false;
  }
  return false;
}

/** Whether `use` (a name) can take an expression without parentheses. */
function standsAlone(use: SyntaxNode): boolean {
  const p = use.parent;
  if (!p) return true;
  if (p.name === "AssignmentExpression") return p.lastChild?.from === use.from;
  return /^(ArgList|VariableDefinition|ReturnStatement|ParenthesizedExpression|ExpressionStatement|ArrayExpression|FieldValue|IfStatement|WhileStatement|ForStatement|MatchStatement|IndexExpression|NamedArgument|Interpolation)$/.test(p.name) &&
    !(p.name === "IndexExpression" && p.firstChild?.from === use.from);
}

/** Each use of the variable at `pos` replaced by its value, and its declaration removed. */
export function inlineVariable(state: EditorState, pos: number): Outcome {
  const entry = compilerNameAt(state, pos);
  const def = entry?.definition;
  if (!def) return { problem: "Put the cursor on a variable (after a check, so the compiler knows it)." };
  if (!LOCAL_KINDS.has(def.kind) || def.kind === "parameter") return { problem: `${def.name} is a ${def.kind}: only variables declared with let or const can be inlined.` };
  const own = compilerDefinitionIn(state, def);
  if (!own) return { problem: `${def.name} is declared in another file.` };
  const t = tree(state);
  const declaration = t.resolveInner(own.from, 1).parent;
  if (declaration?.name !== "VariableDefinition") return { problem: "The compiler's symbols are out of date here: check the file first." };
  if (declaration.parent?.name === "DefineBlock") return { problem: `${def.name} is a global: only variables in code can be inlined.` };
  if (hasError(declaration)) return { problem: "Fix the syntax errors here first." };
  const value = initializerOf(declaration);
  if (!value) return { problem: `${def.name} has no value to inline.` };

  const uses: SyntaxNode[] = [];
  for (const r of compilerReferencesIn(state, def)) {
    if (r.own) continue;
    const node = t.resolveInner(r.from, 1);
    if (node.name !== "VariableName" || node.from !== r.from) return { problem: "The compiler's symbols are out of date here: check the file first." };
    if (changedAt(node)) return { problem: `${def.name} is changed on line ${state.doc.lineAt(node.from).number}: it has to stay a variable.` };
    uses.push(node);
  }
  const calls = all(value, "CallExpression").length;
  if (calls && uses.length > 1) return { problem: `Its value calls a function: inlining would call it ${uses.length} times.` };
  // The value's inputs must be the same at every use.
  const last = Math.max(declaration.to, ...uses.map((u) => u.to));
  for (const v of all(value, "VariableName")) {
    const input = compilerNameAt(state, v.from)?.definition;
    if (!input) continue;
    for (const r of compilerReferencesIn(state, input)) {
      if (r.own || r.from <= declaration.to || r.from >= last) continue;
      const node = t.resolveInner(r.from, 1);
      if (node.name === "VariableName" && changedAt(node)) return { problem: `${input.name} changes on line ${state.doc.lineAt(r.from).number}, before ${def.name} is used.` };
    }
  }

  const text = state.sliceDoc(value.from, value.to);
  const changes: Change[] = uses.map((u) => ({ from: u.from, to: u.to, insert: ATOMS.has(value.name) || standsAlone(u) ? text : `(${text})` }));
  // Remove the declaration: its whole line if it's alone there.
  const line = state.doc.lineAt(declaration.from);
  const endLine = state.doc.lineAt(declaration.to);
  const alone = !state.sliceDoc(line.from, declaration.from).trim() && !state.sliceDoc(declaration.to, endLine.to).trim();
  if (alone) changes.push({ from: line.from, to: Math.min(endLine.to + 1, state.doc.length), insert: "" });
  else changes.push({ from: declaration.from, to: /^ /.test(state.sliceDoc(declaration.to, declaration.to + 1)) ? declaration.to + 1 : declaration.to, insert: "" });
  return { changes: changes.sort((a, b) => a.from - b.from) };
}

// ---------- Add Type Annotation ----------

/** `let x = …` → `let x: T = …`, with the compiler's type. */
export function addTypeAnnotation(state: EditorState, pos: number): Outcome {
  let n: SyntaxNode | null = tree(state).resolveInner(pos, -1);
  while (n && n.name !== "VariableDefinition") n = n.parent;
  if (!n) n = tree(state).resolveInner(pos, 1).parent;
  if (n?.name !== "VariableDefinition") return { problem: "Put the cursor on a let or const." };
  const name = n.getChild("VariableDefinitionName");
  if (!name) return { problem: "Put the cursor on a let or const." };
  if (n.getChild(":")) return { problem: "It already has a type." };
  const entry = compilerNameAt(state, name.from);
  const type = entry?.own ? entry.definition?.type : undefined;
  if (!type) return { problem: "The compiler hasn't given its type yet: check the file first." };
  return { changes: [{ from: name.to, to: name.to, insert: `: ${type}` }] };
}

/** Which refactorings can run with this selection (for the Refactor menu). */
export function refactoringsAt(state: EditorState, from: number, to: number): ("extract-variable" | "extract-function" | "inline-variable" | "add-type-annotation")[] {
  const out: ("extract-variable" | "extract-function" | "inline-variable" | "add-type-annotation")[] = [];
  if (from !== to) {
    if (!("problem" in extractVariableTarget(state, from, to))) out.push("extract-variable");
    if (!("problem" in extractFunctionTarget(state, from, to))) out.push("extract-function");
  } else {
    if (!("problem" in inlineVariable(state, from))) out.push("inline-variable");
    if (!("problem" in addTypeAnnotation(state, from))) out.push("add-type-annotation");
  }
  return out;
}
