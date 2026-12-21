import type { ValueNode } from "./values";

/**
 * Fractal expressions on a stopped program, for watches, breakpoint
 * conditions and logpoints. The debugger knows nothing of Fractal's
 * variables, so these are evaluated here, on the values the Variables view
 * decodes: names (locals, then globals), `.field`, `->field`, `[index]`,
 * `@pointer` and an array's `.size`; numbers, strings, characters, `true`,
 * `false`, `&null` and enum values (`Color.Red`); `+ - * / %`, comparisons,
 * `and`, `or`, `not` (also `&&`, `||`, `!`) and parentheses.
 */

export type Value = number | string | boolean | null;

/** A value found in the program (expandable), or one computed from them. */
export type Result = { node: ValueNode } | { value: Value };

type Token = { kind: "name" | "number" | "string" | "char" | "op"; text: string };

const OPERATORS = ["->", "==", "!=", "<=", ">=", "&&", "||", "&null", "<", ">", "+", "-", "*", "/", "%", "(", ")", "[", "]", ".", "@", "!"];

export class ExpressionError extends Error {}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = text.slice(i);
    const number = /^(\d+(\.\d+)?|0x[0-9a-f]+)/i.exec(rest);
    if (number) {
      tokens.push({ kind: "number", text: number[0] });
      i += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_]\w*/.exec(rest);
    if (name) {
      tokens.push({ kind: "name", text: name[0] });
      i += name[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let value = "";
      while (j < text.length && text[j] !== c) {
        if (text[j] === "\\" && j + 1 < text.length) {
          const e = text[++j];
          value += e === "n" ? "\n" : e === "t" ? "\t" : e === "0" ? "\0" : e;
        } else value += text[j];
        j++;
      }
      if (j >= text.length) throw new ExpressionError(`Unclosed ${c === '"' ? "string" : "character"}`);
      tokens.push({ kind: c === '"' ? "string" : "char", text: value });
      i = j + 1;
      continue;
    }
    const op = OPERATORS.find((o) => rest.startsWith(o));
    if (!op) throw new ExpressionError(`Unexpected '${c}'`);
    tokens.push({ kind: "op", text: op });
    i += op.length;
  }
  return tokens;
}

/** The parsed expression, evaluated lazily against the program's values. */
type Expr =
  | { kind: "literal"; value: Value }
  | { kind: "path"; text: string; root: string; steps: Step[] }
  | { kind: "unary"; op: string; operand: Expr }
  | { kind: "binary"; op: string; left: Expr; right: Expr };

type Step = { kind: "field"; name: string } | { kind: "arrow"; name: string } | { kind: "index"; index: Expr } | { kind: "deref" };

function parse(text: string): Expr {
  const tokens = tokenize(text);
  let at = 0;
  const peek = () => tokens[at];
  const isOp = (...ops: string[]) => peek()?.kind === "op" && ops.includes(peek()!.text);
  const isWord = (...words: string[]) => peek()?.kind === "name" && words.includes(peek()!.text);
  const expect = (op: string) => {
    if (!isOp(op)) throw new ExpressionError(`Expected '${op}'${peek() ? ` before '${peek()!.text}'` : " at the end"}`);
    at++;
  };

  const or = (): Expr => {
    let left = and();
    while (isOp("||") || isWord("or")) {
      at++;
      left = { kind: "binary", op: "or", left, right: and() };
    }
    return left;
  };
  const and = (): Expr => {
    let left = not();
    while (isOp("&&") || isWord("and")) {
      at++;
      left = { kind: "binary", op: "and", left, right: not() };
    }
    return left;
  };
  const not = (): Expr => {
    if (isOp("!") || isWord("not")) {
      at++;
      return { kind: "unary", op: "not", operand: not() };
    }
    return compare();
  };
  const compare = (): Expr => {
    const left = sum();
    if (isOp("==", "!=", "<", ">", "<=", ">=")) {
      const op = tokens[at++].text;
      return { kind: "binary", op, left, right: sum() };
    }
    return left;
  };
  const sum = (): Expr => {
    let left = product();
    while (isOp("+", "-")) {
      const op = tokens[at++].text;
      left = { kind: "binary", op, left, right: product() };
    }
    return left;
  };
  const product = (): Expr => {
    let left = operand();
    while (isOp("*", "/", "%")) {
      const op = tokens[at++].text;
      left = { kind: "binary", op, left, right: operand() };
    }
    return left;
  };
  const operand = (): Expr => {
    const t = peek();
    if (!t) throw new ExpressionError("Expected a value at the end");
    if (isOp("(")) {
      at++;
      const inner = or();
      expect(")");
      return inner;
    }
    if (isOp("-")) {
      at++;
      return { kind: "unary", op: "-", operand: operand() };
    }
    if (isOp("&null")) {
      at++;
      return { kind: "literal", value: null };
    }
    if (t.kind === "number") {
      at++;
      return { kind: "literal", value: Number(t.text) };
    }
    if (t.kind === "string") {
      at++;
      return { kind: "literal", value: t.text };
    }
    if (t.kind === "char") {
      at++;
      if ([...t.text].length !== 1) throw new ExpressionError("A character is one letter: 'a'");
      return { kind: "literal", value: t.text.codePointAt(0)! };
    }
    if (isWord("true", "false")) {
      at++;
      return { kind: "literal", value: t.text === "true" };
    }
    return path();
  };
  const path = (): Expr => {
    const start = at;
    let derefs = 0;
    while (isOp("@")) {
      at++;
      derefs++;
    }
    const root = peek();
    if (root?.kind !== "name") throw new ExpressionError(root ? `Unexpected '${root.text}'` : "Expected a name at the end");
    at++;
    const steps: Step[] = [];
    for (;;) {
      if (isOp(".", "->")) {
        const arrow = tokens[at++].text === "->";
        const name = peek();
        if (name?.kind !== "name") throw new ExpressionError(`Expected a name after '${arrow ? "->" : "."}'`);
        at++;
        steps.push({ kind: arrow ? "arrow" : "field", name: name.text });
      } else if (isOp("[")) {
        at++;
        const index = or();
        expect("]");
        steps.push({ kind: "index", index });
      } else break;
    }
    for (let i = 0; i < derefs; i++) steps.push({ kind: "deref" });
    const text = tokens
      .slice(start, at)
      .map((tk) => (tk.kind === "string" ? JSON.stringify(tk.text) : tk.text))
      .join("");
    return { kind: "path", text, root: root.text, steps };
  };

  const expr = or();
  if (at < tokens.length) throw new ExpressionError(`Unexpected '${tokens[at].text}'`);
  return expr;
}

/** Check `text` without evaluating it: an error message, or null. */
export function checkExpression(text: string): string | null {
  try {
    parse(text);
    return null;
  } catch (e) {
    return e instanceof ExpressionError ? e.message : String(e);
  }
}

const childNamed = async (node: ValueNode, name: string) => (await node.children?.())?.find((c) => c.name === name);
const isPointer = (node: ValueNode) => node.type.startsWith("(") || node.value === "&null";

/** Follow a pointer: the value it points at. */
async function deref(node: ValueNode, text: string): Promise<ValueNode> {
  if (node.value === "&null") throw new ExpressionError(`${text} is &null`);
  if (!isPointer(node) || !node.children) throw new ExpressionError(`${text} isn't a pointer`);
  const [target] = await node.children();
  if (!target) throw new ExpressionError(`Can't read what ${text} points at`);
  return target;
}

/** The value a node shows, as something to compute with. */
export function valueOf(node: ValueNode): Value {
  const v = node.value;
  if (v === "true" || v === "false") return v === "true";
  if (v === "&null") return null;
  if (/^0x[0-9a-f]+$/i.test(v)) return Number(BigInt(v));
  const number = /^-?\d+(\.\d+)?(e[+-]?\d+)?(?= |$)/i.exec(v);
  if (number && !node.type.startsWith("[")) return Number(number[0]);
  if (v === "NaN" || v === "Infinity" || v === "-Infinity") return Number(v);
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v.replace(/…$/, "")) as string;
    } catch {
      return v;
    }
  }
  return v; // an enum value (Color.Red), an object…
}

async function resolve(path: Extract<Expr, { kind: "path" }>, roots: ValueNode[], scope: Scope): Promise<ValueNode | Value> {
  let node: ValueNode | undefined = roots.find((r) => r.name === path.root);
  if (!node) {
    // `Color.Red`: an enum value, written as the Variables view shows it.
    if (path.steps.length === 1 && path.steps[0].kind === "field" && /^[A-Z]/.test(path.root)) return `${path.root}.${path.steps[0].name}`;
    throw new ExpressionError(`No variable named '${path.root}' here`);
  }
  let text = path.root;
  for (const step of path.steps) {
    if (step.kind === "deref") {
      node = await deref(node, text);
      text = `@${text}`;
    } else if (step.kind === "index") {
      const index = await evaluate(step.index, roots, scope);
      if (typeof index !== "number" || !Number.isInteger(index)) throw new ExpressionError(`An index must be a whole number`);
      if (!node.type.startsWith("[")) throw new ExpressionError(`${text} isn't an array`);
      const size = Number(/^(\d+) elements$/.exec(node.value)?.[1] ?? NaN);
      if (index < 0 || (!Number.isNaN(size) && index >= size)) throw new ExpressionError(`${text}[${index}] is out of bounds (${size} elements)`);
      const element = await childNamed(node, `[${index}]`);
      if (!element) throw new ExpressionError(`Only the first 100 elements of ${text} can be read`);
      node = element;
      text = `${text}[${index}]`;
    } else {
      if (step.kind === "arrow") {
        node = await deref(node, text);
      } else if (isPointer(node)) {
        throw new ExpressionError(`${text} is a pointer: write ${text}->${step.name}`);
      }
      // An array's element count.
      if (step.name === "size" && node.type.startsWith("[")) {
        const size = /^(\d+) elements$/.exec(node.value)?.[1];
        if (size === undefined) throw new ExpressionError(`The size of ${text} isn't known`);
        return Number(size);
      }
      const field: ValueNode | undefined = await childNamed(node, step.name);
      if (!field) throw new ExpressionError(`${text} has no field '${step.name}'`);
      node = field;
      text = `${text}${step.kind === "arrow" ? "->" : "."}${step.name}`;
    }
  }
  return node;
}

interface Scope {
  /** The node of the whole expression, when it is one path. */
  node?: ValueNode;
}

async function evaluate(expr: Expr, roots: ValueNode[], scope: Scope): Promise<Value> {
  switch (expr.kind) {
    case "literal":
      return expr.value;
    case "path": {
      const found = await resolve(expr, roots, scope);
      if (found !== null && typeof found === "object") {
        scope.node = found;
        return valueOf(found);
      }
      return found;
    }
    case "unary": {
      const v = await evaluate(expr.operand, roots, scope);
      if (expr.op === "not") return !truthy(v);
      if (typeof v !== "number") throw new ExpressionError(`Can't negate ${show(v)}`);
      return -v;
    }
    case "binary": {
      if (expr.op === "and") return truthy(await evaluate(expr.left, roots, scope)) && truthy(await evaluate(expr.right, roots, scope));
      if (expr.op === "or") return truthy(await evaluate(expr.left, roots, scope)) || truthy(await evaluate(expr.right, roots, scope));
      const a = await evaluate(expr.left, roots, scope);
      const b = await evaluate(expr.right, roots, scope);
      switch (expr.op) {
        case "==":
          return equal(a, b);
        case "!=":
          return !equal(a, b);
      }
      if (typeof a !== "number" || typeof b !== "number") {
        if (typeof a === "string" && typeof b === "string" && expr.op !== "-" && expr.op !== "*" && expr.op !== "/" && expr.op !== "%") {
          if (expr.op === "+") return a + b;
          return compareWith(expr.op, a < b ? -1 : a > b ? 1 : 0);
        }
        throw new ExpressionError(`'${expr.op}' needs numbers, not ${show(a)} and ${show(b)}`);
      }
      switch (expr.op) {
        case "+":
          return a + b;
        case "-":
          return a - b;
        case "*":
          return a * b;
        case "/":
          if (b === 0) throw new ExpressionError("Division by zero");
          return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
        case "%":
          if (b === 0) throw new ExpressionError("Division by zero");
          return a % b;
        default:
          return compareWith(expr.op, a - b);
      }
    }
  }
}

const compareWith = (op: string, d: number) => (op === "<" ? d < 0 : op === ">" ? d > 0 : op === "<=" ? d <= 0 : d >= 0);

/** `&null` equals a pointer that is 0; a bool equals 0 / 1 like in Fractal. */
function equal(a: Value, b: Value) {
  const norm = (v: Value) => (v === null ? 0 : typeof v === "boolean" ? Number(v) : v);
  return norm(a) === norm(b);
}

export function truthy(v: Value) {
  return v !== null && v !== false && v !== 0 && v !== "";
}

/** A computed value as the Variables view writes values. */
export function show(v: Value): string {
  if (v === null) return "&null";
  if (typeof v === "string") return /^[A-Z]\w*\.\w+/.test(v) ? v : JSON.stringify(v);
  return String(v);
}

/**
 * Evaluate `text`. A lone path gives its node (objects and arrays still
 * expand); anything else, the computed value. Throws ExpressionError.
 */
export async function evaluateExpression(text: string, roots: ValueNode[]): Promise<Result> {
  const expr = parse(text);
  const scope: Scope = {};
  const value = await evaluate(expr, roots, scope);
  if (expr.kind === "path" && scope.node) return { node: scope.node };
  return { value };
}

/** Whether a breakpoint's condition holds. Throws ExpressionError. */
export async function conditionHolds(text: string, roots: ValueNode[]): Promise<boolean> {
  return truthy(await evaluate(parse(text), roots, {}));
}

/** A logpoint's message: each `{expression}` replaced by its value (`{{` and `}}` are braces). */
export async function formatLogMessage(template: string, roots: ValueNode[]): Promise<string> {
  let out = "";
  let i = 0;
  while (i < template.length) {
    const c = template[i];
    if ((c === "{" || c === "}") && template[i + 1] === c) {
      out += c;
      i += 2;
      continue;
    }
    if (c !== "{") {
      out += c;
      i++;
      continue;
    }
    const end = template.indexOf("}", i);
    if (end < 0) {
      out += template.slice(i);
      break;
    }
    const text = template.slice(i + 1, end);
    try {
      const result = await evaluateExpression(text, roots);
      out += "node" in result ? result.node.value : show(result.value);
    } catch (e) {
      out += `<${e instanceof Error ? e.message : String(e)}>`;
    }
    i = end + 1;
  }
  return out;
}
