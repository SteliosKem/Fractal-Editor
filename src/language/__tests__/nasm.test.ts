import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { nasm } from "../nasm";
import { describeLanguage, languageFor } from "..";

/** [text, classes] for each highlighted token. */
function tokens(source: string): [string, string][] {
  const state = EditorState.create({ doc: source, extensions: nasm() });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000)!;
  const out: [string, string][] = [];
  highlightTree(tree, classHighlighter, (from, to, classes) => out.push([source.slice(from, to), classes]));
  return out;
}
const classOf = (source: string, text: string) => tokens(source).find(([t]) => t === text)?.[1];

// Real output of the Fractal compiler (hello world).
const HELLO = `extern _printf,
section .text
global _main
_main:
    push rbp
    lea r10, [rel Lstr.0]
    mov QWORD [rbp - 8], r10 ; store
    call _printf
    ret
section .data
Lstr.0: db "Hello, Fractal!", 10, 0
`;

describe("NASM highlighting", () => {
  it("tells instructions, registers, labels, directives and data apart", () => {
    expect(classOf(HELLO, "section")).toBe("tok-meta");
    expect(classOf(HELLO, "global")).toBe("tok-meta");
    expect(classOf(HELLO, "_main:")).toMatch(/tok-labelName/);
    expect(classOf(HELLO, "push")).toBe("tok-keyword");
    expect(classOf(HELLO, "rbp")).toBe("tok-variableName2"); // special(variableName): a register
    expect(classOf(HELLO, "QWORD")).toBe("tok-typeName");
    expect(classOf(HELLO, "rel")).toBe("tok-typeName");
    expect(classOf(HELLO, "Lstr.0")).toMatch(/tok-labelName/);
    expect(classOf(HELLO, "8")).toBe("tok-number");
    expect(classOf(HELLO, "; store")).toBe("tok-comment");
    expect(classOf(HELLO, '"Hello, Fractal!"')).toBe("tok-string");
    expect(classOf(HELLO, "db")).toBe("tok-meta");
  });

  it("reads NASM number forms and labels without colons", () => {
    const src = "SIZE equ 0x10\nmov eax, 0FFh\nmov ebx, 101b\n%define X 1\n.loop:\n jnz .loop";
    expect(classOf(src, "SIZE")).toMatch(/tok-labelName/);
    expect(classOf(src, "equ")).toBe("tok-meta");
    expect(classOf(src, "0x10")).toBe("tok-number");
    expect(classOf(src, "0FFh")).toBe("tok-number");
    expect(classOf(src, "101b")).toBe("tok-number");
    expect(classOf(src, "%define")).toBe("tok-meta");
    expect(classOf(src, ".loop:")).toMatch(/tok-labelName/);
    expect(classOf(src, "jnz")).toBe("tok-keyword");
  });
});

describe("language by file", () => {
  it("uses NASM for .asm and loads others lazily", () => {
    expect(languageFor("/p/build/intermediate/Hello.asm")).not.toEqual([]);
    expect(describeLanguage("/p/a.asm")).toBeNull(); // built in, nothing to load
    expect(describeLanguage("/p/main.frc")).toBeNull();
    expect(describeLanguage("/p/start.s")?.name).toBe("Gas");
    expect(describeLanguage("/p/src/lib.rs")?.name).toBe("Rust");
    expect(describeLanguage("/p/runtime.c")?.name).toBe("C");
    expect(describeLanguage("/p/README.md")?.name).toBe("Markdown");
    expect(describeLanguage("/p/build_config.json")?.name).toBe("JSON");
    expect(describeLanguage("/p/.zshrc")?.name).toBe("Shell");
    expect(describeLanguage("/p/notes.txt")).toBeNull();
  });
});
