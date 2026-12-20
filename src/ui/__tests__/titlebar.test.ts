// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));

const { eventKey, matches, parseAccelerator } = await import("../titlebar");

const key = (code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } = {}, key = "") => ({
  code,
  key,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: !!mods.meta,
});

describe("menu shortcuts in the page (Windows)", () => {
  it("read accelerators, Cmd meaning Ctrl", () => {
    expect(parseAccelerator("CmdOrCtrl+Shift+F")).toEqual({ ctrl: true, shift: true, alt: false, key: "f" });
    expect(parseAccelerator("Alt+Shift+CmdOrCtrl+Enter")).toEqual({ ctrl: true, shift: true, alt: true, key: "enter" });
    expect(parseAccelerator("CmdOrCtrl+Backslash")?.key).toBe("\\");
    expect(parseAccelerator("F6")).toEqual({ ctrl: false, shift: false, alt: false, key: "f6" });
    expect(parseAccelerator("Ctrl+CmdOrCtrl+E")).toEqual({ ctrl: true, shift: false, alt: false, key: "e" });
  });

  it("match keys by position, so Shift doesn't change the key", () => {
    expect(eventKey({ code: "BracketRight", key: "}" })).toBe("]");
    expect(eventKey({ code: "KeyF", key: "F" })).toBe("f");
    expect(eventKey({ code: "Digit1", key: "!" })).toBe("1");
    expect(eventKey({ code: "Backquote", key: "`" })).toBe("`");
    expect(matches(parseAccelerator("CmdOrCtrl+Shift+]")!, key("BracketRight", { ctrl: true, shift: true }, "}"))).toBe(true);
    expect(matches(parseAccelerator("CmdOrCtrl+F")!, key("KeyF", { ctrl: true, shift: true }))).toBe(false); // Shift too
    expect(matches(parseAccelerator("CmdOrCtrl+F")!, key("KeyF"))).toBe(false); // no Ctrl
    expect(matches(parseAccelerator("Ctrl+`")!, key("Backquote", { ctrl: true }))).toBe(true);
    expect(matches(parseAccelerator("CmdOrCtrl+=")!, key("Equal", { ctrl: true }))).toBe(true);
    expect(matches(parseAccelerator("F12")!, key("F12"))).toBe(true);
  });
});
