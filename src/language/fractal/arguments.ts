import { syntaxTree } from "@codemirror/language";
import { snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { compilerNameAt } from "./compiler-symbols";
import { calleeName } from "./inlay";
import { membersOf, projectSymbolAt, signature, symbolAt } from "./symbols";

/**
 * Completion in two small places: the parameters a call can still be given
 * by name (`box(4, height: 2)`), and how a value is written in a string
 * (`$"{price:.2}"`).
 */

export interface ParameterInfo {
  name: string;
  /** As written: `height: i32 = 1 where height > 0`. */
  detail: string;
}

/** The parameters in a signature, as written (`…` where it was cut short is left out). */
export function parametersOf(text: string): ParameterInfo[] {
  const out: ParameterInfo[] = [];
  const open = text.indexOf("(");
  if (open < 0) return out;
  let depth = 0;
  let start = open + 1;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      while (++i < text.length && text[i] !== '"') if (text[i] === "\\") i++;
      continue;
    }
    // `<` opens type arguments (`Map<K, V>`); in a condition (`n < 5`) it compares.
    if (c === "(" || c === "[" || (c === "<" && /\w/.test(text[i - 1]) && !/[ =]/.test(text[i + 1] ?? " "))) depth++;
    else if (depth > 0 && (c === ")" || c === "]" || c === ">")) depth--;
    else if (depth === 0 && (c === "," || c === ")")) {
      const detail = text.slice(start, i).trim();
      const name = /^([A-Za-z_]\w*)\s*:/.exec(detail)?.[1];
      if (name) out.push({ name, detail });
      if (c === ")") break;
      start = i + 1;
    }
  }
  return out;
}

/** The signature of what `call` calls: from the compiler, this file, or another one. */
function signatureOf(state: EditorState, call: SyntaxNode): string | null {
  const name = call.firstChild && calleeName(call.firstChild);
  if (!name) return null;
  const known = compilerNameAt(state, name.from)?.definition;
  // Function values are called in order: their type has no names.
  if (known) return known.signature && known.kind !== "class" ? known.signature : known.kind === "class" ? initOf(state, known.name) : null;
  const here = symbolAt(state, name.from)?.symbol;
  if (here) return here.kind === "class" ? initOf(state, here.name) : here.kind === "function" || here.kind === "method" ? signature(state, here) : null;
  const other = projectSymbolAt(state, name.from)?.symbol;
  if (!other) return null;
  return other.kind === "class" ? initOf(state, other.name) : other.kind === "function" || other.kind === "method" ? other.detail : null;
}

const initOf = (state: EditorState, className: string) => membersOf(state, className.replace(/<.*$/, "")).find((m) => m.name === "init")?.detail ?? null;

/** At the start of an argument: the parameters no argument gives yet. */
export function namedArgumentsAt(state: EditorState, pos: number): ParameterInfo[] {
  // Only right after `(` or `,` (and the word being typed).
  const before = state.sliceDoc(Math.max(0, pos - 200), pos);
  if (!/[(,]\s*[A-Za-z0-9_]*$/.test(before)) return [];
  const start = pos - /[A-Za-z0-9_]*$/.exec(before)![0].length;
  let list: SyntaxNode | null = syntaxTree(state).resolveInner(start, -1);
  while (list && list.name !== "ArgList") {
    if (/^(ArrayExpression|ObjectFields|Block|ParamList|ParenthesizedExpression)$/.test(list.name)) return [];
    list = list.parent;
  }
  const call = list?.parent;
  if (!list || call?.name !== "CallExpression") return [];
  const text = signatureOf(state, call);
  if (!text) return [];
  const parameters = parametersOf(text);
  let position = 0;
  const given = new Set<string>();
  for (let a = list.firstChild; a; a = a.nextSibling) {
    if (a.name === "(" || a.name === ")" || a.name === "," || a.type.isError || /Comment$/.test(a.name)) continue;
    if (a.from <= pos && pos <= a.to) continue; // the one being typed
    if (a.name === "NamedArgument") {
      const name = a.getChild("ArgumentName");
      if (name) given.add(state.sliceDoc(name.from, name.to));
    } else if (a.from < pos) position++;
  }
  return parameters.slice(position).filter((p) => !given.has(p.name));
}

const FORMATS: Completion[] = [
  { label: ".2", detail: "two decimals", info: "For f32 and f64: 3.14159 is written 3.14." },
  { label: "8", detail: "at least 8 wide", info: "Spaces are added on the left." },
  { label: "<8", detail: "at least 8 wide, on the left", info: "Spaces are added on the right." },
  { label: "05", detail: "5 digits, filled with zeros", info: "42 is written 00042." },
  { label: "x", detail: "hexadecimal", info: "For integers: 255 is written ff (FF with X)." },
  { label: "c", detail: "a character", info: "For integers and bytes: 65 is written A." },
  { label: "d", detail: "a number", info: "An enum value's number instead of its name." },
  { label: "e", detail: "with an exponent", info: "For f32 and f64: 1200.0 is written 1.200000e+03." },
].map((c, i) => snippetCompletion(c.label, { ...c, type: "constant", boost: -i }));

/** After `{value:` in a string: how to write it. */
export function formatSpecs(context: CompletionContext): CompletionResult | null {
  const node = syntaxTree(context.state).resolveInner(context.pos, -1);
  const spec = node.name === "FormatSpec" ? node : node.parent?.name === "FormatSpec" ? node.parent : null;
  if (!spec || context.pos <= spec.from) return null;
  return { from: spec.from + 1, options: FORMATS, validFor: /^[^}"]*$/ };
}
