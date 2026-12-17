import { EditorState, type Extension } from "@codemirror/state";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { fractal } from "./fractal";
import { nasm } from "./nasm";

/** NASM assembly (what the Fractal compiler emits); `.s` is GNU syntax (language-data's Gas). */
const NASM_FILE = /\.(asm|nasm|inc)$/i;

/**
 * Language support by file name, available at once:
 *   - Fractal (.frc): full support — grammar-based highlighting, indentation,
 *     folding, completion and snippets (src/language/fractal).
 *   - NASM assembly (.asm, .nasm, .inc).
 *   - Everything else: comment syntax by extension (so Toggle Comment works)
 *     until loadLanguage brings the real language.
 */
export function languageFor(path: string | null): Extension {
  if (path && /\.frc$/i.test(path)) return fractal();
  if (path && NASM_FILE.test(path)) return nasm();
  const tokens = path ? commentTokensFor(path) : undefined;
  return tokens ? EditorState.languageData.of(() => [{ commentTokens: tokens }]) : [];
}

/**
 * Highlighting for every other language CodeMirror knows (JavaScript,
 * Rust, C/C++, Python, Markdown, JSON, shell, …), loaded on first use so
 * the app stays small. `null` when languageFor already covers the file or
 * nothing matches.
 */
export async function loadLanguage(path: string | null): Promise<Extension | null> {
  const match = describeLanguage(path);
  return match ? match.load() : null;
}

/** The language-data entry for a file, if loadLanguage would load one. */
export function describeLanguage(path: string | null): LanguageDescription | null {
  if (!path || /\.frc$/i.test(path) || NASM_FILE.test(path)) return null;
  const name = path.split(/[\\/]/).pop() ?? "";
  return LanguageDescription.matchFilename(languages, name) ?? byNameFallback(name);
}

/** Common files language-data doesn't name by extension. */
function byNameFallback(name: string): LanguageDescription | null {
  const alias = /^(\.?(bash|zsh)rc|\.?(bash_)?profile|\.zshenv|\.env(\..*)?)$/i.test(name)
    ? "shell"
    : /^(\.gitignore|\.gitattributes|\.editorconfig)$/i.test(name)
      ? "properties"
      : /\.(jsonc|json5)$/i.test(name)
        ? "json"
        : null;
  return alias ? LanguageDescription.matchLanguageName(languages, alias, false) : null;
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
