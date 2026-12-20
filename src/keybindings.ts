/**
 * Key bindings: the user's shortcuts for menu commands (settings.json
 * `keyBindings`: command id → accelerator, "" for none). Rust applies them
 * to the menu (menu.rs); this turns a key press into an accelerator for
 * the Settings › Key Bindings recorder.
 */

/** The parts of a keydown event a shortcut is made of. */
export interface KeyPress {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const NAMED: Record<string, string> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Space: "Space",
  Backspace: "Backspace",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Insert: "Insert",
  Escape: "Escape",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/** The key itself, by its position (so Shift+1 is "1", not "!"), or null. */
function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Num${code.slice(6)}`;
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return NAMED[code] ?? null;
}

/**
 * The accelerator for a key press ("CmdOrCtrl+Shift+K"), or null while
 * only modifiers are down or the key can't be a shortcut. A shortcut needs
 * ⌘ / Ctrl or ⌥ / Alt, except function keys. The platform's command key
 * (⌘ on macOS, Ctrl elsewhere) is written CmdOrCtrl, as in the menu.
 */
export function acceleratorFor(e: KeyPress, mac: boolean): string | null {
  const key = keyName(e.code);
  if (!key) return null;
  const command = mac ? e.metaKey : e.ctrlKey;
  const control = mac && e.ctrlKey;
  if (!command && !control && !e.altKey && !/^F\d/.test(key)) return null;
  const parts: string[] = [];
  if (command) parts.push("CmdOrCtrl");
  if (control) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** The same shortcut written two ways ("Cmd+Shift+K" and "shift+cmdorctrl+k") compare equal. */
export function sameShortcut(a: string, b: string, mac: boolean): boolean {
  const norm = (s: string) => {
    const parts = s.split("+").map((p) => p.trim().toLowerCase());
    const key = parts.pop() ?? "";
    const mods = parts.map((p) =>
      ["cmdorctrl", "commandorcontrol"].includes(p) || (mac ? ["cmd", "command", "super", "meta"] : ["ctrl", "control"]).includes(p)
        ? "primary"
        : p === "option"
          ? "alt"
          : p === "control"
            ? "ctrl"
            : p,
    );
    return [...new Set(mods)].sort().join("+") + "+" + key;
  };
  return !!a && !!b && norm(a) === norm(b);
}
