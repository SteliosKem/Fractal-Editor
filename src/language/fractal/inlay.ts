import { syntaxTree } from "@codemirror/language";
import { Facet, RangeSetBuilder, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { compilerNameAt, compilerSymbolsField } from "./compiler-symbols";

/**
 * Inlay hints from the compiler's last check (`--symbols`): the type of a
 * `let` / `const` written without one (`let total: i64 = …`), and parameter
 * names before call arguments (`add(a: 1, b: 2)`). Nothing is shown until a
 * check has run, and a name that's being edited loses its hint until the
 * next one. A parameter name is left out where the argument already says it
 * (a variable or field of that name) and for a lone argument the function's
 * name ends with (`print(value)`); a type is left out for `Point { … }`.
 */

export interface InlayHint {
  pos: number;
  text: string;
  kind: "type" | "parameter";
}

/** Off when any configuration says so (the Text Editing setting). */
export const inlayHintsEnabled = Facet.define<boolean, boolean>({ combine: (values) => values.every(Boolean) });

const CALLABLE = new Set(["function", "method", "file"]);
const PUNCTUATION = new Set(["(", ")", ","]);

/** The parameter names in a signature like `move(dx: i64, dy: Map<K, V>): i64`. */
export function parameterNames(signature: string): string[] {
  const open = signature.indexOf("(");
  if (open < 0) return [];
  const names: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < signature.length; i++) {
    const c = signature[i];
    if (c === '"') {
      // A default's text: skip it.
      while (++i < signature.length && signature[i] !== '"') if (signature[i] === "\\") i++;
      continue;
    }
    // `<` opens type arguments (`Map<K, V>`); in a condition (`n < 5`) it compares.
    if (c === "(" || c === "[" || (c === "<" && /\w/.test(signature[i - 1]) && signature[i + 1] !== " " && signature[i + 1] !== "=")) depth++;
    else if ((c === ")" || c === "]" || c === ">") && depth > 0) depth--;
    else if ((c === "," || c === ")") && depth === 0) {
      const name = /^\s*([A-Za-z_]\w*)\s*:/.exec(signature.slice(start, i))?.[1];
      if (name) names.push(name);
      if (c === ")") break;
      start = i + 1;
    }
  }
  return names;
}

/** The name a callee is called by: `f`, `obj.f`, `p->f`, `f::<T>`. */
export function calleeName(callee: SyntaxNode): SyntaxNode | null {
  if (callee.name === "VariableName") return callee;
  if (callee.name === "MemberExpression") return callee.getChild("PropertyName");
  if (callee.name === "GenericExpression") return callee.firstChild && calleeName(callee.firstChild);
  return null;
}

function obvious(state: EditorState, argument: SyntaxNode, parameter: string, functionName: string, count: number): boolean {
  if (parameter.startsWith("_")) return true;
  const named = argument.name === "MemberExpression" ? argument.getChild("PropertyName") : argument;
  if (named && (named.name === "VariableName" || named.name === "PropertyName")) {
    const text = state.sliceDoc(named.from, named.to).toLowerCase();
    if (text === parameter.toLowerCase() || text.endsWith(parameter.toLowerCase())) return true;
  }
  return count === 1 && functionName.toLowerCase().endsWith(parameter.toLowerCase());
}

/** The hints between `from` and `to`, in order. */
export function inlayHintsIn(state: EditorState, from = 0, to = state.doc.length): InlayHint[] {
  const value = state.field(compilerSymbolsField, false);
  if (!value?.names.length) return [];
  const hints: InlayHint[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: (n) => {
      if (n.name === "VariableDefinition") {
        const name = n.node.getChild("VariableDefinitionName");
        if (!name || n.node.getChild(":")) return;
        if (n.node.getChild("ObjectLiteral") || n.node.getChild("LambdaExpression")) return;
        const entry = compilerNameAt(state, name.from);
        if (name.to < from || name.to > to) return;
        if (entry?.own && entry.from === name.from && entry.to === name.to && entry.definition?.type) {
          hints.push({ pos: name.to, text: `: ${entry.definition.type}`, kind: "type" });
        }
      } else if (n.name === "Param" && n.node.parent?.parent?.name === "LambdaExpression") {
        // `fn(x) => …`: the type it gets from where it's used.
        const name = n.node.getChild("ParamName");
        const entry = name && !n.node.getChild(":") ? compilerNameAt(state, name.from) : null;
        if (name && entry?.own && entry.from === name.from && entry.definition?.type && name.from >= from && name.to <= to) {
          hints.push({ pos: name.to, text: `: ${entry.definition.type}`, kind: "type" });
        }
      } else if (n.name === "CallExpression") {
        const callee = n.node.firstChild;
        const args = n.node.getChild("ArgList");
        const name = callee && calleeName(callee);
        if (!name || !args) return;
        const definition = compilerNameAt(state, name.from)?.definition;
        if (!definition?.signature || !CALLABLE.has(definition.kind)) return;
        const parameters = parameterNames(definition.signature);
        const argumentNodes: SyntaxNode[] = [];
        for (let a = args.firstChild; a; a = a.nextSibling) {
          if (a.name === "NamedArgument") break; // says its parameter itself; so do those after it
          if (!PUNCTUATION.has(a.name) && !a.type.isError && !/Comment$/.test(a.name)) argumentNodes.push(a);
        }
        argumentNodes.forEach((argument, i) => {
          const parameter = parameters[i];
          if (!parameter || obvious(state, argument, parameter, definition.name, parameters.length)) return;
          if (argument.from >= from && argument.from <= to) hints.push({ pos: argument.from, text: `${parameter}:`, kind: "parameter" });
        });
      }
    },
  });
  return hints.sort((a, b) => a.pos - b.pos);
}

class HintWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly kind: InlayHint["kind"],
  ) {
    super();
  }
  eq(other: HintWidget) {
    return other.text === this.text && other.kind === this.kind;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = `cm-inlay-hint cm-inlay-${this.kind}`;
    span.textContent = this.text;
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

function decorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  if (!view.state.facet(inlayHintsEnabled)) return builder.finish();
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    for (const hint of inlayHintsIn(view.state, from, to)) {
      if (hint.pos <= last) continue; // already added from the range before
      last = hint.pos;
      builder.add(hint.pos, hint.pos, Decoration.widget({ widget: new HintWidget(hint.text, hint.kind), side: hint.kind === "type" ? 1 : -1 }));
    }
  }
  return builder.finish();
}

const theme = EditorView.baseTheme({
  ".cm-inlay-hint": {
    fontSize: "0.85em",
    padding: "0 3px",
    borderRadius: "3px",
    color: "var(--label-2, #8e8e93)",
    backgroundColor: "color-mix(in srgb, var(--label-2, #8e8e93) 12%, transparent)",
    fontStyle: "normal",
    whiteSpace: "pre",
    userSelect: "none",
  },
  ".cm-inlay-type": { marginLeft: "1px" },
  ".cm-inlay-parameter": { marginRight: "3px" },
});

export function inlayHints() {
  return [theme, ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorations(view);
      }
      update(u: ViewUpdate) {
        const changed =
          u.docChanged ||
          u.viewportChanged ||
          u.startState.field(compilerSymbolsField, false) !== u.state.field(compilerSymbolsField, false) ||
          u.startState.facet(inlayHintsEnabled) !== u.state.facet(inlayHintsEnabled) ||
          syntaxTree(u.startState) !== syntaxTree(u.state);
        if (changed) this.decorations = decorations(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  )];
}
