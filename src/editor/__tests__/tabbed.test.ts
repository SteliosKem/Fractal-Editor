// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { undo } from "@codemirror/commands";
import type { LoadedFile } from "../../fs";

// jsdom has no layout; CodeMirror measures text after rendering.
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects = noRects;
Range.prototype.getBoundingClientRect = () => new DOMRect();

// ---- Tauri mocks ----
const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined);
const message = vi.fn(async (_msg: string, _opts?: unknown): Promise<string> => "Cancel");
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  message: (m: string, o?: unknown) => message(m, o),
  open: vi.fn(),
  save: vi.fn(),
}));

const { TabbedEditor } = await import("../tabbed");

const file = (text: string): LoadedFile => ({ text, encoding: "utf8", line_ending: "lf" });
const type = (editor: InstanceType<typeof TabbedEditor>, text: string) =>
  editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: text } });

let editor: InstanceType<typeof TabbedEditor>;
let changed: () => void;

beforeEach(() => {
  invoke.mockClear();
  message.mockReset();
  document.body.innerHTML = "<div id=host></div>";
  changed = vi.fn<() => void>();
  editor = new TabbedEditor(document.getElementById("host")!, { changed, pathChanged: vi.fn<() => void>() });
});

describe("TabbedEditor", () => {
  it("opens tabs after the active one and shows the new one", () => {
    const a = editor.open("/a.txt", file("A"));
    const c = editor.open("/c.txt", file("C"));
    editor.activate(a);
    const b = editor.open("/b.txt", file("B"));
    expect(editor.buffers.map((x) => x.name)).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(editor.active).toBe(b);
    expect(editor.view.state.doc.toString()).toBe("B");
    expect(c.state.doc.toString()).toBe("C");
  });

  it("keeps edits and undo history per tab", () => {
    const a = editor.open("/a.txt", file("A"));
    type(editor, "1");
    const b = editor.open("/b.txt", file("B"));
    type(editor, "2");
    expect(a.dirty && b.dirty).toBe(true);

    editor.activate(a);
    expect(editor.view.state.doc.toString()).toBe("A1");
    editor.run(undo);
    expect(a.state.doc.toString()).toBe("A");
    expect(a.dirty).toBe(false);
    expect(b.state.doc.toString()).toBe("B2");
  });

  it("closing the last tab leaves no editor", async () => {
    const a = editor.open("/a.txt", file("A"));
    expect(await editor.close(a)).toBe(true);
    expect(editor.active).toBeNull();
    expect(editor.buffers).toEqual([]);
    expect(editor.view.dom.hidden).toBe(true);
    expect(editor.view.state.doc.toString()).toBe("");
  });

  it("closing the active tab shows its right neighbour, else the left", async () => {
    const a = editor.open("/a.txt", file("A"));
    const b = editor.open("/b.txt", file("B"));
    const c = editor.open("/c.txt", file("C"));
    editor.activate(b);
    await editor.close(b);
    expect(editor.active).toBe(c);
    await editor.close(c);
    expect(editor.active).toBe(a);
    expect(editor.view.state.doc.toString()).toBe("A");
  });

  it("asks before closing a dirty tab and respects Cancel / Don't Save", async () => {
    const a = editor.open("/a.txt", file("A"));
    type(editor, "!");
    message.mockResolvedValueOnce("Cancel");
    expect(await editor.close(a)).toBe(false);
    expect(editor.buffers).toContain(a);

    message.mockResolvedValueOnce("Don't Save");
    expect(await editor.close(a)).toBe(true);
    expect(editor.buffers).toEqual([]);
  });

  it("reloads a background tab in place without making it dirty", () => {
    const a = editor.open("/a.txt", file("hello world"));
    editor.open("/b.txt", file("B"));
    a.reloadFromDisk(file("hello there world"));
    expect(a.state.doc.toString()).toBe("hello there world");
    expect(a.dirty).toBe(false);
    expect(editor.view.state.doc.toString()).toBe("B"); // the visible tab is untouched
  });

  it("names untitled tabs Untitled, Untitled 2, … reusing free names", async () => {
    const u1 = editor.newUntitled();
    const u2 = editor.newUntitled();
    expect([u1.name, u2.name]).toEqual(["Untitled", "Untitled 2"]);
    await editor.close(u1);
    expect(editor.newUntitled().name).toBe("Untitled");
  });

  it("reorders tabs", () => {
    const a = editor.open("/a.txt", file("A"));
    const b = editor.open("/b.txt", file("B"));
    const c = editor.open("/c.txt", file("C"));
    editor.move(a, 2);
    expect(editor.buffers).toEqual([b, c, a]);
  });

  it("watches exactly the open files", async () => {
    const a = editor.open("/a.txt", file("A"));
    editor.open("/b.txt", file("B"));
    editor.newUntitled();
    expect(invoke).toHaveBeenLastCalledWith("watch_files", { paths: ["/a.txt", "/b.txt"] });
    await editor.close(a);
    expect(invoke).toHaveBeenLastCalledWith("watch_files", { paths: ["/b.txt"] });
  });

  it("confirmCloseAll: one prompt for several dirty tabs; Discard proceeds", async () => {
    editor.open("/a.txt", file("A"));
    type(editor, "1");
    editor.open("/b.txt", file("B"));
    type(editor, "2");
    message.mockResolvedValueOnce("Discard Changes");
    expect(await editor.confirmCloseAll()).toBe(true);
    expect(message).toHaveBeenCalledTimes(1);

    message.mockResolvedValueOnce("Cancel");
    expect(await editor.confirmCloseAll()).toBe(false);
  });

  it("restores a crash snapshot as an undoable edit", () => {
    const a = editor.open("/a.txt", file("disk"));
    a.restore({ id: "x", path: "/a.txt", text: "unsaved", encoding: "utf8", line_ending: "lf", saved_at: 1 }, false);
    expect(a.state.doc.toString()).toBe("unsaved");
    expect(a.hasEdits).toBe(true);
    editor.run(undo);
    expect(a.state.doc.toString()).toBe("disk");
  });

  it("tabs follow a renamed file or folder", () => {
    const a = editor.open("/p/src/a.ts", file("A"));
    const other = editor.open("/p/srcx/b.ts", file("B")); // same prefix, different folder
    editor.pathMoved("/p/src", "/p/lib");
    expect(a.path).toBe("/p/lib/a.ts");
    expect(other.path).toBe("/p/srcx/b.ts");
    expect(invoke).toHaveBeenLastCalledWith("watch_files", { paths: ["/p/lib/a.ts", "/p/srcx/b.ts"] });
  });

  it("deleting closes clean tabs and keeps unsaved ones, marked deleted", () => {
    const clean = editor.open("/p/src/clean.ts", file("C"));
    const edited = editor.open("/p/src/edited.ts", file("E"));
    type(editor, "!");
    const outside = editor.open("/p/README.md", file("R"));
    editor.pathDeleted("/p/src");
    expect(editor.buffers).toEqual([edited, outside]);
    expect(edited.missingOnDisk).toBe(true);
    expect(edited.dirty).toBe(true);
    expect(editor.buffers).not.toContain(clean);
  });
});
