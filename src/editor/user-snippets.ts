import { snippetCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { language } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";

/**
 * The user's snippets: snippets.json beside settings.json (User Snippets…),
 * in VS Code's format, offered as completions in every editor. Rust makes
 * the file and says when it changes (settings.rs).
 */

export interface UserSnippet {
  name: string;
  prefix: string;
  /** VS Code syntax: `$1`, `${1:name}`, `$0`. */
  body: string;
  description: string;
  /** Language names it's offered in ("fractal", "cpp"…); empty: every file. */
  scope: string[];
}

/** JSON that may have // and /* *\/ comments and trailing commas, as snippets.json may. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      // A string, escapes and all.
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/** The snippets in snippets.json, and what's wrong with it (the snippets that are fine still count). */
export function parseSnippets(text: string): { snippets: UserSnippet[]; error: string | null } {
  let doc: unknown;
  try {
    doc = parseJsonc(text);
  } catch (err) {
    return { snippets: [], error: `snippets.json isn't valid JSON: ${(err as Error).message}` };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { snippets: [], error: "snippets.json must hold an object of snippets." };
  const snippets: UserSnippet[] = [];
  let error: string | null = null;
  for (const [name, raw] of Object.entries(doc)) {
    const s = raw as Record<string, unknown>;
    const prefixes = typeof s?.prefix === "string" ? [s.prefix] : Array.isArray(s?.prefix) ? s.prefix.filter((p) => typeof p === "string") : [];
    const body = typeof s?.body === "string" ? s.body : Array.isArray(s?.body) && s.body.every((l) => typeof l === "string") ? s.body.join("\n") : null;
    if (!prefixes.length || body === null) {
      error ??= `The snippet “${name}” needs a "prefix" and a "body".`;
      continue;
    }
    const scope = (Array.isArray(s.scope) ? s.scope.join(",") : typeof s.scope === "string" ? s.scope : "")
      .split(/[\s,]+/)
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean);
    const description = typeof s.description === "string" ? s.description : "";
    for (const prefix of prefixes) snippets.push({ name, prefix, body, description, scope });
  }
  return { snippets, error };
}

/** A VS Code body as a CodeMirror template: `$1` → `${1}` (CodeMirror needs the braces). */
export const toTemplate = (body: string) => body.replace(/\$(\d+)/g, "$${$1}");

let current: UserSnippet[] = [];

/** Replace the snippets offered (snippets.json was read). */
export function setUserSnippets(snippets: UserSnippet[]) {
  current = snippets;
}

function source(context: CompletionContext): CompletionResult | null {
  if (!current.length) return null;
  const word = context.matchBefore(/[\w-]+/);
  if (!word && !context.explicit) return null;
  const lang = context.state.facet(language)?.name.toLowerCase() ?? "";
  const options = current
    .filter((s) => !s.scope.length || s.scope.includes(lang))
    .map((s) =>
      snippetCompletion(toTemplate(s.body), {
        label: s.prefix,
        detail: s.description || s.name,
        type: "text",
        boost: 1, // above words, as the user asked for these
      }),
    );
  return options.length ? { from: word?.from ?? context.pos, options, validFor: /^[\w-]*$/ } : null;
}

/** Offers the user's snippets in any editor, alongside the language's own completions. */
export const userSnippets: Extension = EditorState.languageData.of(() => [{ autocomplete: source }]);
