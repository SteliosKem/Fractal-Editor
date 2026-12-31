import { ensureSyntaxTree } from "@codemirror/language";
import type { ChangeSpec, EditorState } from "@codemirror/state";

/**
 * Fractal's spacing, for Format Document (src/editor/format.ts re-indents
 * afterwards). Only the spaces between tokens on a line change: line breaks,
 * comments, strings and every token stay as they are. Spaces go around
 * binary operators, `=` and `=>`, after `,` and `:`, and around braces; none
 * inside parentheses and brackets, before `,` `;` `(` of a call, around `.`
 * `->` `::`, inside `<T>`, or after a unary `-` `!` `~` `@` `&`. Elsewhere a
 * run of spaces becomes one (and tokens that touch keep touching), except
 * before a comment at the end of a line, which keeps its alignment.
 */

interface Leaf {
  name: string;
  parent: string;
  from: number;
  to: number;
}

const BINARY_PARENTS = new Set(["BinaryExpression", "AssignmentExpression"]);
const OPERATORS = new Set(["ArithOp", "BitOp", "CompareOp", "AssignOp", "LogicOp", "and", "or"]);
const UNARY = new Set(["ArithOp", "BitOp", "LogicOp", "@", "&"]);
const ANGLES = new Set(["TypeParams", "TypeArgs"]);
const STRING_PARTS = new Set(["InterpolatedString", "FormatSpec"]);
const COMMENTS = new Set(["LineComment", "BlockComment"]);

/** The tokens in order (null if the file has a syntax error: then nothing is respaced). */
function leaves(state: EditorState): Leaf[] | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 2000);
  if (!tree) return null;
  const out: Leaf[] = [];
  let broken = false;
  tree.iterate({
    enter: (n) => {
      if (n.type.isError) broken = true;
      if (broken) return false;
      if (n.node.firstChild || n.to <= n.from) return true;
      out.push({ name: n.name, parent: n.node.parent?.name ?? "", from: n.from, to: n.to });
      return true;
    },
  });
  if (broken) return null;
  // Punctuation the grammar leaves unnamed (the "=" of a let, the "<" ">" of
  // type parameters) has no node: pick it out of the text between tokens.
  const all: Leaf[] = [];
  let at = 0;
  for (const leaf of [...out, null]) {
    const end = leaf ? leaf.from : state.doc.length;
    const text = state.doc.sliceString(at, end);
    // `=$"…"`: two of them, touching.
    for (const m of text.matchAll(/\S+?(?=\$")|\S+/g)) {
      const from = at + (m.index ?? 0);
      all.push({ name: m[0], parent: tree.resolveInner(from, 1).name, from, to: from + m[0].length });
    }
    if (leaf) {
      all.push(leaf);
      at = leaf.to;
    }
  }
  return all;
}

const isOperator = (l: Leaf) => (OPERATORS.has(l.name) && BINARY_PARENTS.has(l.parent)) || l.name === "=" || l.name === "=>";
const isUnary = (l: Leaf) => UNARY.has(l.name) && (l.parent === "UnaryExpression" || l.parent === "DerefOp" || l.parent === "AddressOp");

/** The spaces wanted between two tokens on one line (`gap`: what's there now). */
function spacing(prev: Leaf, cur: Leaf, gap: string): string {
  const p = prev.name;
  const c = cur.name;
  if (STRING_PARTS.has(cur.parent) && STRING_PARTS.has(prev.parent)) return gap; // the text of a $"…"
  if (p === "InterpolationOpen" || (c === "}" && cur.parent === "Interpolation") || cur.parent === "FormatSpec") return "";
  if (COMMENTS.has(c)) return gap.length ? gap : " ";
  if (p === "BlockComment") return gap;
  if (c === "," || c === ";") return "";
  if (p === ",") return " ";
  if (p === "(" || p === "[" || c === ")" || c === "]") return "";
  // `operator []=(…)`: one name; `0..n`; `f64<m/s^2>`; `value?`
  if (cur.parent === "OperatorSymbol") return prev.parent === "OperatorSymbol" ? "" : " ";
  if (prev.parent === "OperatorSymbol") return "";
  if (cur.parent === "RangeOp" || prev.parent === "RangeOp" || c === "?") return "";
  if (cur.parent === "UnitArgs" || (prev.parent === "UnitArgs" && p !== ">")) return "";
  if (c === "(" && cur.parent === "FunctionType") return "";
  if (c === "." || c === "->" || c === "::" || p === "." || p === "->" || p === "::") return "";
  if (isUnary(prev)) return "";
  if ((c === "<" || c === ">") && ANGLES.has(cur.parent)) return "";
  if (p === "<" && ANGLES.has(prev.parent)) return "";
  if (isOperator(cur) || isOperator(prev)) return " ";
  if (c === ":") return "";
  if (p === ":") return " ";
  if (c === "(" && (cur.parent === "ArgList" || cur.parent === "ParamList")) return "";
  if (c === "[" && (cur.parent === "IndexExpression" || cur.parent === "SliceExpression")) return "";
  if (p === "{" && c === "}") return gap.length ? " " : "";
  if (c === "{" || p === "{" || c === "}") return " ";
  return gap.length ? " " : "";
}

/** The changes that respace the file, or null if it can't be parsed cleanly. */
export function fractalSpacing(state: EditorState): ChangeSpec[] | null {
  const tokens = leaves(state);
  if (!tokens) return null;
  const changes: ChangeSpec[] = [];
  for (let i = 1; i < tokens.length; i++) {
    const prev = tokens[i - 1];
    const cur = tokens[i];
    const gap = state.doc.sliceString(prev.to, cur.from);
    if (gap.includes("\n") || /\S/.test(gap)) continue; // a line break (indentation comes later)
    const wanted = spacing(prev, cur, gap);
    if (wanted !== gap) changes.push({ from: prev.to, to: cur.from, insert: wanted });
  }
  return changes;
}
