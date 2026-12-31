import { syntaxTree } from "@codemirror/language";
import type { Action, Diagnostic } from "@codemirror/lint";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { typeOf, variantsOf } from "./symbols";

/**
 * Help with `match` on enums:
 * - "Add Missing Arms" on the compiler's "This match doesn't handle
 *   Color.Blue, Color.Green; …" warning (like Xcode's "Add missing cases");
 * - a hint on `x.extract(V)` outside an arm for `V` of a match on `x`: if
 *   `x` holds another variant then, the program stops (exit code 102).
 */

const MISSING = /^This match doesn't handle (.+?); add arms or an 'else'$/;

/** The match statement whose keyword is at `pos`. */
function matchAt(state: EditorState, pos: number): SyntaxNode | null {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (n.name === "MatchStatement") return n;
  }
  return null;
}

/** Insert `Name => ;` arms for `names` before the match's closing brace, indented like its arms. */
export function addMissingArms(view: EditorView, matchPos: number, names: string[]) {
  const state = view.state;
  const match = matchAt(state, matchPos);
  const body = match?.getChild("MatchBody");
  const close = body?.lastChild;
  if (!match || !body || close?.name !== "}") return;
  const arms = body.getChildren("MatchArm");
  const matchLine = state.doc.lineAt(match.from);
  const baseIndent = /^\s*/.exec(matchLine.text)![0];
  const closeLine = state.doc.lineAt(close.from);
  const oneLine = closeLine.number === state.doc.lineAt(body.from).number;
  if (oneLine) {
    // `match c { Red => ; }`: add them inline, before the `}`.
    const insert = names.map((n) => `${n} => ; `).join("");
    const at = close.from;
    const before = state.sliceDoc(at - 1, at);
    view.dispatch({ changes: { from: at, insert: (before === " " ? "" : " ") + insert }, userEvent: "input.fix" });
    return;
  }
  const armIndent = arms.length ? /^\s*/.exec(state.doc.lineAt(arms[0].from).text)![0] : baseIndent + "    ";
  // Before an `else` arm if there is one, so it stays last.
  const elseArm = arms.find((a) => a.firstChild?.name === "else");
  const line = elseArm ? state.doc.lineAt(elseArm.from) : closeLine;
  const text = names.map((n) => `${armIndent}${n} => ;\n`).join("");
  const at = line.text.slice(0, close.from - line.from).trim() && !elseArm ? close.from : line.from;
  view.dispatch({ changes: { from: at, insert: at === line.from ? text : "\n" + text + baseIndent }, userEvent: "input.fix" });
}

/** The "Add Missing Arms" action for a missing-arms warning (undefined for other diagnostics). */
export function missingArmsAction(message: string, matchPos: number): Action | undefined {
  const m = MISSING.exec(message);
  if (!m) return undefined;
  // "Color.Blue, Color.Green": arms can name variants without the enum.
  const names = m[1].split(", ").map((n) => n.slice(n.indexOf(".") + 1));
  return { name: names.length === 1 ? `Add “${names[0]}”` : "Add Missing Arms", apply: (view) => addMissingArms(view, matchPos, names) };
}

/** Variants a match arm handles (bare or `Enum.V`). */
function armVariants(state: EditorState, arm: SyntaxNode): string[] {
  const out: string[] = [];
  for (let c = arm.firstChild; c && c.name !== "=>"; c = c.nextSibling) {
    const name = c.name === "MemberExpression" ? c.getChild("PropertyName") : c.name === "VariantPattern" ? c.getChild("VariableName") : c.name === "VariableName" ? c : null;
    if (name) out.push(state.sliceDoc(name.from, name.to));
  }
  return out;
}

/**
 * Hints for `x.extract(V)` that aren't inside an arm handling `V` of a match
 * on the same `x` (compared as written).
 */
export function extractHints(state: EditorState): Diagnostic[] {
  const out: Diagnostic[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name !== "CallExpression") return;
      const callee = n.node.firstChild;
      const property = callee?.name === "MemberExpression" ? callee.getChild("PropertyName") : null;
      if (!callee?.firstChild || !property || state.sliceDoc(property.from, property.to) !== "extract") return;
      const arg = n.node.getChild("ArgList")?.getChild("VariableName");
      if (!arg) return;
      const variant = state.sliceDoc(arg.from, arg.to);
      const object = state.sliceDoc(callee.firstChild.from, callee.firstChild.to).replace(/\s+/g, "");
      const type = typeOf(state, callee.firstChild);
      if (type?.kind === "class" && !variantsOf(state, type.name).some((v) => v.name === variant)) return; // the compiler reports it
      for (let p: SyntaxNode | null = n.node.parent; p; p = p.parent) {
        if (p.name !== "MatchArm") continue;
        const match = p.parent?.parent;
        const subject = match?.getChild("MatchBody")?.prevSibling;
        if (subject && state.sliceDoc(subject.from, subject.to).replace(/\s+/g, "") === object && armVariants(state, p).includes(variant)) return;
      }
      out.push({
        from: property.from,
        to: n.to,
        severity: "info",
        message: `Not in a match arm for ${variant}: if ${object} holds another variant here, the program stops (exit code 102).`,
        source: "Fractal (hint)",
      });
    },
  });
  return out;
}
