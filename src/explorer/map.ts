import { StreamLanguage, syntaxTree, type StreamParser } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/** 1-based, inclusive line range of one function in the compiler's output. */
export interface Block {
  from: number;
  to: number;
}

/**
 * Functions in NASM output: a label like `_add:` (macOS) or `add:` up to the
 * next function or `section`. Local labels (`.While1:`) stay inside.
 */
export function asmFunctions(asm: string): Map<string, Block> {
  const lines = asm.split("\n");
  const blocks = new Map<string, Block>();
  let current: { name: string; from: number } | null = null;
  const end = (to: number) => {
    if (current) blocks.set(current.name, { from: current.from, to });
    current = null;
  };
  lines.forEach((line, i) => {
    // Methods are `Class.method` (`_Counter.add:`).
    const label = /^_?([A-Za-z_][\w.]*):\s*(;.*)?$/.exec(line);
    if (label) {
      // `global _add` just before the label belongs to it.
      const from = i > 0 && /^\s*global\s/.test(lines[i - 1]) ? i : i + 1;
      end(from - 1);
      current = { name: label[1], from };
    } else if (/^\s*(section|global)\s/.test(line) && current) {
      if (/^\s*section\s/.test(line)) end(i);
    }
  });
  end(trimEnd(lines, lines.length));
  return blocks;
}

/** Functions in the IR dump: `fn add(…):` up to the next blank line or `fn`. */
export function irFunctions(ir: string): Map<string, Block> {
  const lines = ir.split("\n");
  const blocks = new Map<string, Block>();
  let current: { name: string; from: number } | null = null;
  const end = (to: number) => {
    if (current) blocks.set(current.name, { from: current.from, to });
    current = null;
  };
  lines.forEach((line, i) => {
    const fn = /^fn ([A-Za-z_][\w.]*)\(/.exec(line);
    if (fn) {
      end(trimEnd(lines, i));
      current = { name: fn[1], from: i + 1 };
    } else if (!line.trim() && current) {
      end(i);
    }
  });
  end(trimEnd(lines, lines.length));
  return blocks;
}

/**
 * `; line N <file>`: the compiler's source line marker. The file (relative to
 * the project's sources) came later; older markers are just `; line N`.
 */
const MARKER = /^\s*;\s*line (\d+)(?:[ \t]+(\S.*?))?\s*$/;

/** Where a function starts in either listing (ends any marked chunk). */
const BOUNDARY = /^(fn [A-Za-z_][\w.]*\(|_?[A-Za-z_][\w.]*:\s*(;.*)?$|\s*(global|section)\s)/;

/**
 * The compiler's `; line N` markers: for each source line, the output lines
 * that came from it (a line can have several chunks, e.g. a loop's
 * condition and its jump back). A chunk runs from its marker (included) to
 * the line before the next marker, function, or blank line. Empty without markers
 * (older compilers). With `file`, markers that name another file (code from
 * the project's other files) are left out.
 */
export function lineChunks(text: string, file: string | null = null): Map<number, Block[]> {
  const lines = text.split("\n");
  const chunks = new Map<number, Block[]>();
  let current: { source: number; from: number } | null = null;
  const end = (to: number) => {
    if (current && to >= current.from) {
      const list = chunks.get(current.source) ?? [];
      list.push({ from: current.from, to });
      chunks.set(current.source, list);
    }
    current = null;
  };
  lines.forEach((line, i) => {
    const marker = MARKER.exec(line);
    if (marker) {
      end(i);
      if (file && marker[2] && marker[2] !== file) return; // another file's code
      current = { source: Number(marker[1]), from: i + 1 };
    } else if (!line.trim() || BOUNDARY.test(line)) {
      end(i);
    }
  });
  end(lines.length);
  return chunks;
}

/** The source line an output line came from (its chunk's marker), if any. */
export function sourceLineAt(chunks: Map<number, Block[]>, outputLine: number): number | null {
  for (const [source, blocks] of chunks) {
    if (blocks.some((b) => outputLine >= b.from && outputLine <= b.to)) return source;
  }
  return null;
}

/** The last non-blank line number (1-based) at or before `count` lines. */
function trimEnd(lines: string[], count: number) {
  let n = count;
  while (n > 0 && !lines[n - 1].trim()) n--;
  return n;
}

/**
 * The IR with each function's register assignment as a comment under its
 * header: `fn add: t0.a=rdi t1.b=rsi` becomes `    ; t0.a=rdi t1.b=rsi`.
 */
export function irWithRegisters(ir: string, registers: string | null): string {
  if (!registers) return ir;
  const assigned = new Map<string, string>();
  for (const line of registers.split("\n")) {
    const m = /^fn ([A-Za-z_][\w.]*):\s*(.*)$/.exec(line.trim());
    if (m && m[2]) assigned.set(m[1], m[2]);
  }
  return ir
    .split("\n")
    .flatMap((line) => {
      const fn = /^fn ([A-Za-z_][\w.]*)\(/.exec(line);
      const regs = fn && assigned.get(fn[1]);
      return regs ? [line, `    ; registers: ${regs}`] : [line];
    })
    .join("\n");
}

type Node = ReturnType<typeof syntaxTree>["topNode"];

const nameOf = (state: EditorState, node: Node, child: string) => {
  const name = node.getChild(child);
  return name ? state.sliceDoc(name.from, name.to) : null;
};

/**
 * The name of the compiled function the position is in: a function's name,
 * `Class.method` for a method, or `fileFunction` in the file's top-level code
 * (`main` in the main file, otherwise the function named after the file).
 */
export function functionAt(state: EditorState, pos: number, fileFunction: string | null = null): string | null {
  for (let node = syntaxTree(state).resolveInner(pos, -1) as Node | null; node; node = node.parent) {
    if (node.name === "FunctionDefinition") return nameOf(state, node, "FunctionName");
    if (node.name === "MethodDefinition") {
      const method = nameOf(state, node, "MethodName");
      const cls = node.parent?.parent?.parent;
      const className = cls?.name === "ClassDefinition" ? nameOf(state, cls, "ClassName") : null;
      return method && className ? `${className}.${method}` : null;
    }
    if (node.name === "DefineBlock" || node.name === "ExternalBlock") return null;
    if (node.parent?.name === "Program" && !node.type.isError) return fileFunction;
  }
  return null;
}

/**
 * Where compiled function `name` is defined in the source: `fn name`, a
 * method `Class.method`, or (for `fileFunction`) where the file's code starts.
 */
export function functionDefinition(state: EditorState, name: string, fileFunction: string | null = null): number | null {
  const [className, method] = name.includes(".") ? name.split(".", 2) : [null, null];
  let found: number | null = null;
  syntaxTree(state).iterate({
    enter: (node) => {
      if (found !== null) return false;
      if (node.name === "FunctionDefinition" && !className) {
        const n = node.node.getChild("FunctionName");
        if (n && state.sliceDoc(n.from, n.to) === name) found = n.from;
        return false;
      }
      if (node.name === "ClassDefinition") {
        if (!className || nameOf(state, node.node, "ClassName") !== className) return false;
        for (const member of node.node.getChild("ClassBody")?.getChildren("Member") ?? []) {
          const m = member.getChild("MethodDefinition")?.getChild("MethodName");
          if (m && state.sliceDoc(m.from, m.to) === method) found = m.from;
        }
        return false;
      }
      return undefined;
    },
  });
  if (found === null && name === fileFunction) {
    // The first statement outside <define> / <external> (or the expects line).
    for (let n = syntaxTree(state).topNode.firstChild; n; n = n.nextSibling) {
      if (n.name !== "DefineBlock" && n.name !== "ExternalBlock" && !n.type.isError && n.name !== "LineComment" && n.name !== "BlockComment") {
        found = n.from;
        break;
      }
    }
  }
  return found;
}

// ---------- Highlighting for the IR ----------

const irParser: StreamParser<null> = {
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^;.*/)) return "comment";
    if (stream.match(/^(fn|return|call|goto|if|sext|trunc|not|neg)\b/)) return "keyword";
    if (stream.match(/^\.[A-Za-z_]\w*/)) return "labelName";
    if (stream.match(/^t\d+(\.[A-Za-z_]\w*)?/)) return "variableName";
    if (stream.match(/^stack\d+/)) return "variableName.special";
    if (stream.match(/^@[A-Za-z_]\w*/)) return "variableName.special";
    if (stream.match(/^:(i|u)(8|16|32|64)\b/)) return "typeName";
    if (stream.match(/^-?\d+/)) return "number";
    if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return "string";
    if (stream.match(/^(==|!=|<=|>=|[-+*/<>=&|^~!])/)) return "operator";
    stream.next();
    return null;
  },
};

export const irLanguage = StreamLanguage.define(irParser);
