import { EditorState, type Extension } from "@codemirror/state";

/**
 * Language support hook. Today: comment syntax by file extension, so Toggle
 * Comment works for common files.
 *
 * Later this is where the custom language plugs in:
 *   - a Lezer grammar (`@lezer/generator`) -> LRLanguage + highlight tags
 *   - indentation and folding from the grammar (replaces indent folding)
 *   - autocompletion, snippets
 *   - diagnostics from a Rust-side parser/LSP via Tauri commands
 */
export function languageFor(path: string | null): Extension {
  const tokens = path ? commentTokensFor(path) : undefined;
  return tokens ? EditorState.languageData.of(() => [{ commentTokens: tokens }]) : [];
}

interface CommentTokens {
  line?: string;
  block?: { open: string; close: string };
}

const C_STYLE: CommentTokens = { line: "//", block: { open: "/*", close: "*/" } };
const HASH: CommentTokens = { line: "#" };
const DASHES: CommentTokens = { line: "--" };
const MARKUP: CommentTokens = { block: { open: "<!--", close: "-->" } };

const byExtension: Record<string, CommentTokens> = {
  ...Object.fromEntries(
    ["c", "h", "cc", "cpp", "hpp", "cs", "java", "kt", "swift", "go", "rs", "js", "mjs", "cjs", "jsx", "ts", "tsx",
      "dart", "scala", "zig", "glsl", "wgsl", "jsonc", "m", "mm", "php", "proto"].map((e) => [e, C_STYLE]),
  ),
  ...Object.fromEntries(
    ["py", "rb", "sh", "bash", "zsh", "fish", "pl", "r", "toml", "yaml", "yml", "conf", "ini", "cfg", "mk",
      "dockerfile", "cmake", "nim", "ex", "exs"].map((e) => [e, HASH]),
  ),
  ...Object.fromEntries(["lua", "sql", "hs", "elm", "ada"].map((e) => [e, DASHES])),
  ...Object.fromEntries(["html", "htm", "xml", "svg", "md", "markdown", "vue"].map((e) => [e, MARKUP])),
  css: { block: { open: "/*", close: "*/" } },
  scss: C_STYLE,
  less: C_STYLE,
  lisp: { line: ";" },
  clj: { line: ";" },
  asm: { line: ";" },
  tex: { line: "%" },
  erl: { line: "%" },
};

const byName: Record<string, CommentTokens> = {
  Makefile: HASH,
  Dockerfile: HASH,
  CMakeLists: HASH,
};

function commentTokensFor(path: string): CommentTokens | undefined {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return byExtension[ext] ?? byName[dot > 0 ? name.slice(0, dot) : name];
}
