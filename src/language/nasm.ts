import { LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";

/**
 * NASM (Intel-syntax x86 / x86-64) assembly — what the Fractal compiler
 * emits. Highlights instructions (the first word of a statement), labels,
 * registers, directives, size keywords, `%` macros, numbers in NASM's
 * notations, strings and `;` comments.
 */

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const GPR = ["ax", "bx", "cx", "dx", "si", "di", "sp", "bp"];
const REGISTERS = new Set<string>([
  ...GPR.flatMap((r) => [r, `e${r}`, `r${r}`]),
  ..."al ah bl bh cl ch dl dh sil dil spl bpl rip eip ip".split(" "),
  ...Array.from({ length: 8 }, (_, i) => [`r${i + 8}`, `r${i + 8}d`, `r${i + 8}w`, `r${i + 8}b`]).flat(),
  ..."cs ds es fs gs ss".split(" "),
  ...Array.from({ length: 32 }, (_, i) => [`xmm${i}`, `ymm${i}`, `zmm${i}`]).flat(),
  ...Array.from({ length: 8 }, (_, i) => [`st${i}`, `mm${i}`, `k${i}`, `cr${i}`, `dr${i}`]).flat(),
  "st",
]);

/** Statements that aren't instructions. */
const DIRECTIVES = words(`
  section segment global extern common bits default align alignb times equ org cpu
  db dw dd dq dt do dy dz resb resw resd resq rest reso resy resz incbin
  struc endstruc istruc iend at absolute use16 use32 use64 static required
`);

/** Words that change an operand. */
const OPERAND_WORDS = words(`
  byte word dword qword tword oword yword zword ptr rel abs near far short strict wrt
  seg nosplit to
`);

/** Instruction prefixes: the instruction still follows. */
const PREFIXES = words("lock rep repe repz repne repnz xacquire xrelease bnd notrack o16 o32 o64 a16 a32 a64");

interface State {
  /** Seen the statement's first word (instruction / directive) on this line. */
  sawOp: boolean;
  /** The current statement is a directive (operands are names). */
  directive: boolean;
}

const NUMBER =
  /^(?:0[xh][0-9a-f_]+|\$[0-9][0-9a-f_]*|[0-9][0-9a-f_]*h|0[by][01_]+|[01_]+[by]|0[oq][0-7_]+|[0-7_]+[oq]|0d[0-9_]+|[0-9][0-9_]*(?:\.[0-9_]*)?(?:e[+-]?[0-9]+)?d?)\b/i;

export const nasmParser: StreamParser<State> = {
  name: "nasm",
  startState: () => ({ sawOp: false, directive: false }),
  token(stream, state) {
    if (stream.sol()) {
      state.sawOp = false;
      state.directive = false;
    }
    if (stream.eatSpace()) return null;
    const ch = stream.peek()!;

    if (ch === ";") {
      stream.skipToEnd();
      return "comment";
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      stream.next();
      let escaped = false;
      for (let c = stream.next(); c !== undefined; c = stream.next()) {
        if (c === ch && !escaped) break;
        escaped = ch === "`" && !escaped && c === "\\";
      }
      return "string";
    }
    // Preprocessor: %define, %macro, %include, %1, %%local …
    if (ch === "%") {
      if (stream.match(/^%%?[\w.$?@]+/) || stream.match(/^%[+-]?\d+/)) return "meta";
      stream.next();
      return "operator";
    }
    if (stream.match(NUMBER)) return "number";
    if (stream.match(/^[\w.$?@#~]+/)) {
      const word = stream.current();
      const lower = word.toLowerCase();
      // A label: `name:` (the colon is optional in NASM, but usual).
      if (!state.sawOp && stream.peek() === ":") {
        stream.next();
        return word.startsWith(".") ? "labelName.local" : "labelName.definition";
      }
      if (REGISTERS.has(lower)) return "variableName.special";
      if (OPERAND_WORDS.has(lower)) return "typeName";
      if (!state.sawOp) {
        if (PREFIXES.has(lower)) return "keyword";
        state.sawOp = true;
        if (DIRECTIVES.has(lower) || lower === "%") {
          state.directive = true;
          return "meta";
        }
        // `name equ 5` / `name db 1`: a label without a colon, then a directive.
        const rest = stream.string.slice(stream.pos);
        const next = /^\s+([\w.]+)/.exec(rest)?.[1]?.toLowerCase();
        if (next && DIRECTIVES.has(next) && !REGISTERS.has(lower)) {
          state.sawOp = false;
          return "labelName.definition";
        }
        return "keyword";
      }
      if (DIRECTIVES.has(lower)) return "meta";
      if (word.startsWith(".")) return state.directive ? "typeName" : "labelName";
      return "labelName";
    }
    if (stream.match(/^[-+*/%&|^~<>=!]+/) || stream.match(/^[[\](),:]/)) return "operator";
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: ";" },
  },
};

export const nasmLanguage = StreamLanguage.define(nasmParser);

export function nasm() {
  return new LanguageSupport(nasmLanguage);
}
