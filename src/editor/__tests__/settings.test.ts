// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toggleComment } from "@codemirror/commands";
import { foldable, indentUnit } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import type { LoadedFile } from "../../fs";
import { defaultSettings } from "../../settings";

const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects = noRects;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: vi.fn(), open: vi.fn(), save: vi.fn() }));

const { TabbedEditor } = await import("../tabbed");

/** Whether line wrapping is on (EditorView.lineWrapping adds a content class). */
const wraps = (state: { facet: EditorView["state"]["facet"] }) =>
  state
    .facet(EditorView.contentAttributes)
    .some((attrs) => typeof attrs === "object" && String(attrs.class ?? "").includes("cm-lineWrapping"));

const file = (text: string): LoadedFile => ({ text, encoding: "utf8", line_ending: "lf" });
const code = "fn main() {\n    let x = 1;\n    if x {\n        go();\n    }\n}\n";

let editor: InstanceType<typeof TabbedEditor>;
beforeEach(() => {
  invoke.mockClear();
  document.body.innerHTML = "<div id=host></div>";
  editor = new TabbedEditor(document.getElementById("host")!, { changed: () => {}, pathChanged: () => {} });
});

describe("settings", () => {
  it("apply to every open tab, including background ones", () => {
    const a = editor.open("/a.rs", file(code));
    editor.open("/b.rs", file(code));
    editor.applySettings({ ...defaultSettings, tabSize: 2, insertSpaces: false, wordWrap: true });
    expect(a.state.tabSize).toBe(2);
    expect(a.state.facet(indentUnit)).toBe("\t");
    expect(wraps(a.state)).toBe(true);
  });

  it("apply to tabs opened afterwards", () => {
    editor.applySettings({ ...defaultSettings, tabSize: 8 });
    expect(editor.open("/a.rs", file(code)).state.tabSize).toBe(8);
  });
});

describe("folding", () => {
  it("folds indented blocks", () => {
    const { state } = editor.open("/a.rs", file(code));
    const line1 = state.doc.line(1);
    expect(foldable(state, line1.from, line1.to)).toEqual({ from: line1.to, to: state.doc.line(5).to });
    const line3 = state.doc.line(3);
    expect(foldable(state, line3.from, line3.to)).toEqual({ from: line3.to, to: state.doc.line(4).to });
    const line2 = state.doc.line(2);
    expect(foldable(state, line2.from, line2.to)).toBeNull();
  });

  it("is turned off by the setting and for large files", () => {
    editor.applySettings({ ...defaultSettings, wordWrap: true });
    const large = editor.open("/big.rs", file(code), true);
    const l = large.state.doc.line(1);
    expect(foldable(large.state, l.from, l.to)).toBeNull();
    expect(wraps(large.state)).toBe(false);

    expect(wraps(editor.open("/small.rs", file(code)).state)).toBe(true); // control

    editor.applySettings({ ...defaultSettings, codeFolding: false });
    const normal = editor.open("/a.rs", file(code));
    const n = normal.state.doc.line(1);
    expect(foldable(normal.state, n.from, n.to)).toBeNull();
  });
});

describe("saving", () => {
  it("trims trailing whitespace and adds a final newline when enabled", async () => {
    editor.applySettings({ ...defaultSettings, trimTrailingWhitespace: true, insertFinalNewline: true });
    const buffer = editor.open("/a.txt", file("one  \ntwo\t\nthree"));
    await buffer.save();
    expect(invoke).toHaveBeenCalledWith("write_file", expect.objectContaining({ contents: "one\ntwo\nthree\n" }));
    expect(buffer.state.doc.toString()).toBe("one\ntwo\nthree\n");
    expect(buffer.dirty).toBe(false);
  });

  it("leaves the text alone by default", async () => {
    const buffer = editor.open("/a.txt", file("one  \ntwo"));
    await buffer.save();
    expect(invoke).toHaveBeenCalledWith("write_file", expect.objectContaining({ contents: "one  \ntwo" }));
  });
});

describe("comments", () => {
  it.each([
    ["/a.py", "x = 1", "# x = 1"],
    ["/a.ts", "x = 1", "// x = 1"],
    ["/a.lua", "x = 1", "-- x = 1"],
    ["/Makefile", "all:", "# all:"],
  ])("toggle comment uses the file's syntax (%s)", (path, before, after) => {
    const buffer = editor.open(path, file(before));
    editor.run(toggleComment);
    expect(buffer.state.doc.toString()).toBe(after);
  });
});
