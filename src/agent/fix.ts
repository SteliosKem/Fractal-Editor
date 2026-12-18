import type { Action, Diagnostic } from "@codemirror/lint";
import type { EditorView } from "@codemirror/view";

export interface FixIssue {
  severity: "error" | "warning" | "info" | "hint";
  message: string;
}

export interface FixRequest {
  /** Path shown to Claude (relative to the workspace when inside it). */
  file: string;
  /** 1-based line of the issues. */
  line: number;
  issues: FixIssue[];
  /** The file's text, if known, for an excerpt around the line. */
  text?: string;
}

/** Lines shown before and after the issue's line. */
const EXCERPT_RADIUS = 6;

/**
 * The message for "Fix with Claude": what's shown in the transcript, and
 * the context sent with it (an excerpt around the line, with line numbers).
 */
export function fixPrompt(request: FixRequest): { text: string; context: string } {
  const { file, line, issues } = request;
  const where = `line ${line} of ${file}`;
  let text: string;
  if (issues.length === 1) {
    const [issue] = issues;
    text = `Fix the ${issue.severity} on ${where}: ${issue.message}`;
  } else {
    text = `Fix these issues on ${where}:\n${issues.map((i) => `- ${i.severity}: ${i.message}`).join("\n")}`;
  }
  let context = `<editor-context>The issue${issues.length === 1 ? " was" : "s were"} reported by the editor's Fractal checker. After fixing, compile the file to confirm it's gone.`;
  if (request.text !== undefined) {
    const lines = request.text.split("\n");
    const from = Math.max(1, line - EXCERPT_RADIUS);
    const to = Math.min(lines.length, line + EXCERPT_RADIUS);
    const width = String(to).length;
    const excerpt = lines
      .slice(from - 1, to)
      .map((l, i) => `${String(from + i).padStart(width)}${from + i === line ? " >" : "  "} ${l}`)
      .join("\n");
    context += `\n${file}, lines ${from}-${to} (> marks line ${line}):\n\`\`\`\n${excerpt}\n\`\`\``;
  }
  context += "</editor-context>";
  return { text, context };
}

// ---------- The "Fix with Claude" action on diagnostics ----------

type FixHandler = (view: EditorView, pos: number) => void;
let handler: FixHandler | null = null;

/** Where "Fix with Claude" goes (set once the agent panel exists). */
export function setFixHandler(h: FixHandler | null) {
  handler = h;
}

const fixAction: Action = {
  name: "Fix with Claude",
  apply: (view, from) => handler?.(view, from),
};

/** Add the action to diagnostics (errors and warnings) when there's a handler. */
export function withFixAction(diagnostics: Diagnostic[]): Diagnostic[] {
  if (!handler) return diagnostics;
  return diagnostics.map((d) =>
    d.severity === "error" || d.severity === "warning" ? { ...d, actions: [...(d.actions ?? []), fixAction] } : d,
  );
}
