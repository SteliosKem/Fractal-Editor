import { indentRange } from "@codemirror/language";
import type { EditorState, TransactionSpec } from "@codemirror/state";

/**
 * Format Document: re-indent every line with the language's indentation
 * rules, remove trailing whitespace, keep at most one blank line in a row,
 * and end with a single newline. (Fractal has no formatter of its own yet.)
 */
export function formatText(state: EditorState): string {
  const reindented = indentRange(state, 0, state.doc.length).apply(state.doc).toString();
  const lines = reindented.split("\n").map((l) => l.replace(/[ \t]+$/, ""));
  const out: string[] = [];
  for (const line of lines) {
    if (line === "" && out.length && out[out.length - 1] === "") continue; // collapse blank runs
    out.push(line);
  }
  while (out.length > 1 && out[out.length - 1] === "") out.pop();
  return out.join("\n") + "\n";
}

/** The edit that turns the document into its formatted text (only the part that differs). */
export function formatChange(state: EditorState): TransactionSpec | null {
  const current = state.doc.toString();
  const next = formatText(state);
  if (next === current) return null;
  let start = 0;
  while (start < current.length && start < next.length && current[start] === next[start]) start++;
  let endA = current.length;
  let endB = next.length;
  while (endA > start && endB > start && current[endA - 1] === next[endB - 1]) {
    endA--;
    endB--;
  }
  return { changes: { from: start, to: endA, insert: next.slice(start, endB) }, userEvent: "input.format" };
}
