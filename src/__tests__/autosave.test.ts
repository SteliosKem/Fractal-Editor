// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedFile } from "../fs";
import { defaultSettings, type Settings } from "../settings";

Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();
const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined);
const message = vi.fn(async (): Promise<string> => "Cancel");
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: () => message(), open: vi.fn(), save: vi.fn() }));

const { TabbedEditor } = await import("../editor/tabbed");
const { AutoSaver, AUTO_SAVE_DELAY_MS } = await import("../autosave");

const file = (text: string): LoadedFile => ({ text, encoding: "utf8", line_ending: "lf" });
const saves = () => invoke.mock.calls.filter(([c]) => c === "write_file").map(([, a]) => a as { path: string; contents: string; auto: boolean });

let editor: InstanceType<typeof TabbedEditor>;
let saver: InstanceType<typeof AutoSaver>;
let paused: boolean;
const set = (patch: Partial<Settings>) => editor.applySettings({ ...defaultSettings, ...patch });
const type = (text: string) => editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: text } });

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset().mockResolvedValue(undefined);
  message.mockClear();
  paused = false;
  document.body.innerHTML = "<div id=host></div>";
  editor = new TabbedEditor(document.getElementById("host")!, {
    changed: () => {},
    pathChanged: () => {},
    bufferEvent: (_b, event) => event === "edited" && saver.edited(),
  });
  saver = new AutoSaver(editor, { settings: () => editor.settings, excluded: (p) => p.endsWith("settings.json"), paused: () => paused });
});
afterEach(() => vi.useRealTimers());

describe("auto-save", () => {
  it("is off by default", async () => {
    editor.open("/a.txt", file(""));
    type("x");
    saver.focusLeft();
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves()).toEqual([]);
  });

  it("saves once typing stops, as typed", async () => {
    set({ autoSave: "afterDelay", trimTrailingWhitespace: true });
    const buffer = editor.open("/a.txt", file(""));
    type("a");
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS - 100);
    type("b  ");
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS - 100);
    expect(saves()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(saves()).toMatchObject([{ path: "/a.txt", contents: "ab  ", auto: true }]);
    expect(buffer.dirty).toBe(false);
  });

  it("leaves alone untitled, deleted and excluded files, and waits while paused", async () => {
    set({ autoSave: "afterDelay" });
    editor.newUntitled();
    type("x");
    editor.open("/settings.json", file("{}"));
    type("x");
    editor.open("/gone.txt", file("")).setMissingOnDisk(true);
    type("x");
    await vi.advanceTimersByTimeAsync(5000);
    editor.open("/a.txt", file(""));
    paused = true;
    type("x");
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves()).toEqual([]);
  });

  it("saves when the focus or the tab changes", async () => {
    set({ autoSave: "onFocusChange" });
    const a = editor.open("/a.txt", file(""));
    const b = editor.open("/b.txt", file(""));
    saver.sync();
    type("x");
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves()).toEqual([]);
    editor.activate(a);
    saver.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(saves().map((s) => s.path)).toEqual(["/b.txt"]);
    expect(b.dirty).toBe(false);
    type("y");
    saver.focusLeft();
    await vi.advanceTimersByTimeAsync(0);
    expect(saves().map((s) => s.path)).toEqual(["/b.txt", "/a.txt"]);
  });

  it("doesn't retry a failed save until the text changes, and asks when closing", async () => {
    set({ autoSave: "onFocusChange" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockImplementation(async (cmd) => {
      if (cmd === "write_file") throw "read-only";
    });
    const buffer = editor.open("/a.txt", file(""));
    type("x");
    saver.focusLeft();
    await vi.advanceTimersByTimeAsync(0);
    saver.focusLeft();
    await vi.advanceTimersByTimeAsync(0);
    expect(saves()).toHaveLength(1);
    expect(buffer.dirty).toBe(true);
    expect(await editor.close(buffer)).toBe(false);
    expect(message).toHaveBeenCalledOnce();
  });

  it("saves instead of asking when closing", async () => {
    set({ autoSave: "afterDelay" });
    const buffer = editor.open("/a.txt", file(""));
    type("x");
    expect(await editor.close(buffer)).toBe(true);
    expect(saves()).toHaveLength(1);
    expect(message).not.toHaveBeenCalled();
  });
});
