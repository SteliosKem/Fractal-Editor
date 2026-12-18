import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { asmFunctions, functionAt, functionDefinition, irFunctions, irWithRegisters } from "../explorer/map";
import { fractal } from "../language/fractal";

// Captured from the compiler (-v, December 2026).
const ASM = `section .text
global _add
_add:
    push rbp
    mov ecx, edi
.While1:
    add ecx, esi
    ret
global _main
_main:
    call _add
    ret
section .data
_counter: dd 0
`;

const IR = `fn add(t0.a:i32, t1.b:i32):
    t2:i32 = t0.a + t1.b
    return t2

fn main():
    t1:i32 = call add(2, 3)
    return t1`;

describe("Compiler Explorer mapping", () => {
  it("finds functions in the assembly, with their global line and local labels", () => {
    const blocks = asmFunctions(ASM);
    expect(blocks.get("add")).toEqual({ from: 2, to: 8 });
    expect(blocks.get("main")).toEqual({ from: 9, to: 12 });
    // main ends at `section .data`; data labels (`_counter: dd 0`) aren't functions.
    expect(blocks.has("counter")).toBe(false);
  });

  it("finds functions in the IR", () => {
    expect(irFunctions(IR)).toEqual(new Map([["add", { from: 1, to: 3 }], ["main", { from: 5, to: 7 }]]));
  });

  it("puts each function's registers under its header", () => {
    const text = irWithRegisters(IR, "fn add: t0.a=rdi t1.b=rsi t2=rcx\nfn main:");
    expect(text.split("\n").slice(0, 3)).toEqual(["fn add(t0.a:i32, t1.b:i32):", "    ; registers: t0.a=rdi t1.b=rsi t2=rcx", "    t2:i32 = t0.a + t1.b"]);
    expect(text).not.toContain("registers: \n");
    expect(irWithRegisters(IR, null)).toBe(IR);
  });

  it("finds the function at a position in the source, and a function's definition", () => {
    const doc = "<define>\nfn add(a: i32, b: i32): i32 {\n    return a + b;\n}\nlet g: i32 = 1;\nfn main(): i32 { return add(1, 2); }\n<!define>\n";
    const state = EditorState.create({ doc, extensions: fractal() });
    ensureSyntaxTree(state, state.doc.length, 5000);
    expect(functionAt(state, doc.indexOf("a + b"))).toBe("add");
    expect(functionAt(state, doc.indexOf("add(1"))).toBe("main");
    expect(functionAt(state, doc.indexOf("let g"))).toBe(null);
    expect(functionDefinition(state, "main")).toBe(doc.indexOf("main"));
    expect(functionDefinition(state, "nope")).toBe(null);
  });
});
