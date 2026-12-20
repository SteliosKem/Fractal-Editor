import { describe, expect, it } from "vitest";
import { acceleratorFor, sameShortcut, type KeyPress } from "../keybindings";

const press = (code: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  key: "",
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("key bindings", () => {
  it("writes the platform's command key as CmdOrCtrl", () => {
    expect(acceleratorFor(press("KeyK", { metaKey: true, shiftKey: true }), true)).toBe("CmdOrCtrl+Shift+K");
    expect(acceleratorFor(press("KeyK", { ctrlKey: true, shiftKey: true }), false)).toBe("CmdOrCtrl+Shift+K");
    // ⌃ on a Mac stays Ctrl.
    expect(acceleratorFor(press("KeyJ", { ctrlKey: true, metaKey: true }), true)).toBe("CmdOrCtrl+Ctrl+J");
  });

  it("takes the key by position, and names special keys as the menu does", () => {
    expect(acceleratorFor(press("Digit1", { ctrlKey: true, shiftKey: true }), false)).toBe("CmdOrCtrl+Shift+1");
    expect(acceleratorFor(press("Slash", { ctrlKey: true }), false)).toBe("CmdOrCtrl+/");
    expect(acceleratorFor(press("ArrowUp", { altKey: true }), false)).toBe("Alt+Up");
    expect(acceleratorFor(press("F5"), false)).toBe("F5");
    expect(acceleratorFor(press("F5", { shiftKey: true }), false)).toBe("Shift+F5");
  });

  it("needs a modifier (but function keys), and a key that isn't one", () => {
    expect(acceleratorFor(press("KeyA"), false)).toBeNull();
    expect(acceleratorFor(press("KeyA", { shiftKey: true }), false)).toBeNull();
    expect(acceleratorFor(press("ControlLeft", { ctrlKey: true }), false)).toBeNull();
    expect(acceleratorFor(press("KeyA", { metaKey: true }), false)).toBeNull(); // the Windows key isn't Ctrl
  });

  it("compares shortcuts however they're written", () => {
    expect(sameShortcut("CmdOrCtrl+Shift+K", "shift+cmdorctrl+k", false)).toBe(true);
    expect(sameShortcut("Ctrl+Shift+K", "CmdOrCtrl+Shift+K", false)).toBe(true);
    expect(sameShortcut("Ctrl+Shift+K", "CmdOrCtrl+Shift+K", true)).toBe(false);
    expect(sameShortcut("Cmd+K", "CmdOrCtrl+K", true)).toBe(true);
    expect(sameShortcut("", "", false)).toBe(false);
  });
});
