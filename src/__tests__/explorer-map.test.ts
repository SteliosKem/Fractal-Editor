import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { asmFunctions, functionAt, functionDefinition, irFunctions, irWithRegisters, lineChunks, sourceLineAt } from "../explorer/map";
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

  it("maps source lines to output chunks from the compiler's line markers", () => {
    // Captured from the compiler (December 2026, with line markers).
    const asm = [
      "section .text", //  1
      "global _sum", //  2
      "_sum:", //  3
      "    ; line 2", //  4
      "    push rbp", //  5
      "    ; line 5", //  6
      ".While1:", //  7
      "    cmp rcx, rbx", //  8
      "    jge .EndWhile2", //  9
      "    ; line 6", // 10
      "    add rsi, rdi", // 11
      "    ; line 5", // 12
      "    jmp .While1", // 13
      ".EndWhile2:", // 14
      "    ; line 9", // 15
      "    ret", // 16
      "global _main", // 17
      "_main:", // 18
      "    ; line 11", // 19
      "    ret", // 20
      "section .data", // 21
    ].join("\n");
    const chunks = lineChunks(asm);
    // Chunks start at their marker. A local label (.EndWhile2) stays in the
    // chunk; a loop's line has two chunks.
    expect(chunks.get(5)).toEqual([{ from: 6, to: 9 }, { from: 12, to: 14 }]);
    expect(chunks.get(2)).toEqual([{ from: 4, to: 5 }]);
    // A chunk ends at the next function.
    expect(chunks.get(9)).toEqual([{ from: 15, to: 16 }]);
    expect(chunks.get(11)).toEqual([{ from: 19, to: 20 }]);
    expect(sourceLineAt(chunks, 11)).toBe(6);
    expect(sourceLineAt(chunks, 2)).toBe(null);
    // IR: blank lines between functions end chunks too.
    const ir = "fn f():\n    ; line 3\n    t0:i32 = 1\n\nfn g():\n    ; line 7\n    return 0";
    expect(lineChunks(ir)).toEqual(new Map([[3, [{ from: 2, to: 3 }]], [7, [{ from: 6, to: 7 }]]]));
    // Older compilers: no markers.
    expect(lineChunks(IR).size).toBe(0);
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

// A project's assembly (December 2026): markers name their file, methods are `Class.method`.
const PROJECT_ASM = `section .text
global _Vec.len
_Vec.len:
    ; line 2 app.frc
    mov eax, [rdi]
    ret
global _main
_main:
    ; line 4 app.frc
    mov dword [rbp-8], 3
    ; line 5 app.frc
    call _Vec.len
    call _square
    ret
global _square
_square:
    ; line 1 lib/square.frc
    ; line 2 lib/square.frc
    imul edi, edi
    ret
`;

describe("projects", () => {
  it("finds methods as Class.method", () => {
    expect([...asmFunctions(PROJECT_ASM).keys()]).toEqual(["Vec.len", "main", "square"]);
    expect([...irFunctions("fn Vec.len(t0.this:i64):\n    return 1\n\nfn main():\n    return 0").keys()]).toEqual(["Vec.len", "main"]);
  });

  it("keeps only this file's line markers", () => {
    const app = lineChunks(PROJECT_ASM, "app.frc");
    expect([...app.keys()]).toEqual([2, 4, 5]);
    expect(app.get(5)).toEqual([{ from: 11, to: 14 }]);
    const square = lineChunks(PROJECT_ASM, "lib/square.frc");
    expect([...square.keys()]).toEqual([1, 2]);
    expect(square.get(2)).toEqual([{ from: 18, to: 20 }]);
    // Old markers without a file still count.
    expect([...lineChunks("_f:\n    ; line 3\n    ret\n", "app.frc").keys()]).toEqual([3]);
  });

  it("names methods and a file's top-level code like the compiler", () => {
    const doc = "<define>\nclass Vec {\n    public len(): i32 { return 1; }\n}\n<!define>\nlet v: Vec;\nreturn v.len();\n";
    const state = EditorState.create({ doc, extensions: [fractal()] });
    ensureSyntaxTree(state, doc.length, 5000);
    expect(functionAt(state, doc.indexOf("return 1"), "main")).toBe("Vec.len");
    expect(functionAt(state, doc.indexOf("v.len()"), "main")).toBe("main");
    expect(functionAt(state, doc.indexOf("v.len()"), "square")).toBe("square");
    expect(functionDefinition(state, "Vec.len")).toBe(doc.indexOf("len()"));
    expect(functionDefinition(state, "main", "main")).toBe(doc.indexOf("let v"));
  });
});
