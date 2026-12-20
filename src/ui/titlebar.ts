import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { formatShortcut } from "./palette";
import LOGO from "../../src-tauri/icons/app-icon.svg?raw";

/** The app menu as Rust describes it (menu_tree): what the page draws on Windows. */
export type MenuNode =
  | { kind: "submenu"; title: string; items: MenuNode[] }
  | { kind: "item"; id: string; title: string; shortcut: string | null; enabled: boolean }
  | { kind: "separator" };

/** An item of a menu the page shows (the menu bar's, or a context menu). */
export type MenuEntry =
  | { kind: "item"; title: string; shortcut?: string | null; enabled?: boolean; run: () => void }
  | { kind: "submenu"; title: string; items: MenuEntry[] }
  | { kind: "separator" };

/** Keys the browser handles itself (clipboard, select all): shown in the menu, not bound. */
const BROWSER_KEYS = new Set(["cut", "copy", "paste", "select-all"]);

// ---------- Shortcuts ----------

/** An accelerator ("CmdOrCtrl+Shift+F") as the keys to match. */
export interface KeyCombo {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

const KEY_ALIASES: Record<string, string> = {
  backslash: "\\",
  return: "enter",
  plus: "=",
  equal: "=",
  minus: "-",
  comma: ",",
  period: ".",
  slash: "/",
  backquote: "`",
  quote: "'",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
  esc: "escape",
};

/** "CmdOrCtrl+Shift+]" → Ctrl + Shift + "]" (Cmd is Ctrl off macOS). */
export function parseAccelerator(accelerator: string): KeyCombo | null {
  const parts = accelerator.split("+");
  // "CmdOrCtrl++" would be a plus key; none of the menu's use it.
  const key = parts.pop()?.toLowerCase();
  if (!key) return null;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return {
    ctrl: ["ctrl", "control", "cmd", "command", "cmdorctrl", "commandorcontrol"].some((m) => mods.has(m)),
    shift: mods.has("shift"),
    alt: mods.has("alt") || mods.has("option"),
    key: KEY_ALIASES[key] ?? key,
  };
}

const CODE_KEYS: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Period: ".",
  Comma: ",",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Equal: "=",
  Minus: "-",
  Enter: "enter",
  NumpadEnter: "enter",
  Backspace: "backspace",
  Delete: "delete",
  Escape: "escape",
  Tab: "tab",
  Space: "space",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

/** The key an event is for, as accelerators name it (by position: Shift+] is still "]"). */
export function eventKey(e: Pick<KeyboardEvent, "code" | "key">): string {
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (/^F\d{1,2}$/.test(e.code)) return e.code.toLowerCase();
  return CODE_KEYS[e.code] ?? e.key.toLowerCase();
}

export function matches(combo: KeyCombo, e: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">) {
  return (
    combo.ctrl === (e.ctrlKey || e.metaKey) && combo.shift === e.shiftKey && combo.alt === e.altKey && combo.key === eventKey(e)
  );
}

// ---------- Drawing menus ----------

const SUBMENU_ARROW =
  '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * One open dropdown (and its open submenu). Keyboard: ↑ ↓ move, → opens a
 * submenu, ← closes it (or moves to the previous menu of the bar), Enter
 * chooses, Escape closes.
 */
class Dropdown {
  readonly el: HTMLElement;
  private rows: { el: HTMLElement; entry: MenuEntry }[] = [];
  private active = -1;
  private child: Dropdown | null = null;

  constructor(
    entries: MenuEntry[],
    private readonly done: () => void,
    readonly parent: Dropdown | null = null,
  ) {
    this.el = document.createElement("div");
    this.el.className = "menu-dropdown";
    this.el.setAttribute("role", "menu");
    for (const entry of entries) {
      if (entry.kind === "separator") {
        const sep = document.createElement("div");
        sep.className = "menu-separator";
        this.el.append(sep);
        continue;
      }
      const row = document.createElement("div");
      row.className = "menu-row";
      row.setAttribute("role", "menuitem");
      const title = document.createElement("span");
      title.className = "menu-title";
      title.textContent = entry.title.replace(/&/g, "");
      const end = document.createElement("span");
      end.className = "menu-shortcut";
      if (entry.kind === "submenu") end.innerHTML = SUBMENU_ARROW;
      else if (entry.shortcut) end.textContent = formatShortcut(entry.shortcut, false);
      row.append(title, end);
      const enabled = entry.kind === "submenu" || entry.enabled !== false;
      if (!enabled) row.classList.add("disabled");
      const index = this.rows.length;
      row.addEventListener("mouseenter", () => this.highlight(index, true));
      row.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus where it was
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        this.choose(index);
      });
      this.rows.push({ el: row, entry });
      this.el.append(row);
    }
  }

  /** Show it with its top-left at (x, y), kept inside the window. */
  place(x: number, y: number, alignRightTo?: number) {
    document.body.append(this.el);
    const { width, height } = this.el.getBoundingClientRect();
    const maxX = window.innerWidth - width - 4;
    const left = x > maxX && alignRightTo !== undefined ? alignRightTo - width : Math.min(x, maxX);
    this.el.style.left = `${Math.max(4, left)}px`;
    this.el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
  }

  highlight(index: number, fromMouse = false) {
    if (index === this.active && fromMouse) return;
    this.rows[this.active]?.el.classList.remove("active");
    this.active = index;
    const row = this.rows[index];
    if (!row) return;
    row.el.classList.add("active");
    row.el.scrollIntoView({ block: "nearest" });
    // Hovering a submenu opens it; another row closes the open one.
    if (this.child && this.child !== null) this.closeChild();
    if (fromMouse && row.entry.kind === "submenu") this.openChild(index);
  }

  private openChild(index: number) {
    const row = this.rows[index];
    if (row?.entry.kind !== "submenu") return;
    this.closeChild();
    const rect = row.el.getBoundingClientRect();
    this.child = new Dropdown(row.entry.items, this.done, this);
    this.child.place(rect.right - 2, rect.top - 5, rect.left + 2);
  }

  closeChild() {
    this.child?.close();
    this.child = null;
  }

  close() {
    this.closeChild();
    this.el.remove();
  }

  private choose(index: number) {
    const row = this.rows[index];
    if (!row || row.el.classList.contains("disabled")) return;
    if (row.entry.kind === "submenu") {
      this.openChild(index);
      this.child?.move(1);
      return;
    }
    if (row.entry.kind === "item") {
      const run = row.entry.run;
      this.done();
      run();
    }
  }

  /** The deepest open dropdown (keys go to it). */
  deepest(): Dropdown {
    return this.child ? this.child.deepest() : this;
  }

  move(step: number) {
    if (!this.rows.length) return;
    let i = this.active;
    for (let n = 0; n < this.rows.length; n++) {
      i = (i + step + this.rows.length) % this.rows.length;
      if (!this.rows[i].el.classList.contains("disabled")) break;
    }
    this.highlight(i);
  }

  /** A key for this dropdown; false if it's for the menu bar (← / → at the edges). */
  key(e: KeyboardEvent): boolean {
    switch (e.key) {
      case "ArrowDown":
        this.move(1);
        return true;
      case "ArrowUp":
        this.move(-1);
        return true;
      case "ArrowRight":
        if (this.rows[this.active]?.entry.kind === "submenu") {
          this.openChild(this.active);
          this.child?.move(1);
          return true;
        }
        return false;
      case "ArrowLeft":
        if (this.parent) {
          this.parent.closeChild();
          return true;
        }
        return false;
      case "Enter":
      case " ":
        this.choose(this.active);
        return true;
      default:
        return true;
    }
  }

  contains(target: Node): boolean {
    return this.el.contains(target) || !!this.child?.contains(target);
  }
}

let openMenu: { dropdown: Dropdown; onClose: () => void } | null = null;

function closeOpenMenu() {
  if (!openMenu) return;
  const { dropdown, onClose } = openMenu;
  openMenu = null;
  dropdown.close();
  onClose();
}

document.addEventListener(
  "mousedown",
  (e) => {
    if (openMenu && !openMenu.dropdown.contains(e.target as Node) && !(e.target as Element).closest?.("#menubar")) closeOpenMenu();
  },
  true,
);
window.addEventListener("blur", () => closeOpenMenu());
window.addEventListener("resize", () => closeOpenMenu());

/** A context menu drawn by the page at (x, y) (Windows: like the menu bar's). */
export function showMenu(entries: MenuEntry[], x: number, y: number, onClose: () => void = () => {}) {
  closeOpenMenu();
  const dropdown = new Dropdown(entries, closeOpenMenu);
  dropdown.place(x, y);
  dropdown.el.classList.add("context");
  openMenu = { dropdown, onClose };
}

// ---------- The title bar ----------

const ICONS = {
  minimize: '<svg viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" stroke-width="1"/></svg>',
  maximize: '<svg viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1"/></svg>',
  restore:
    '<svg viewBox="0 0 10 10"><path d="M2.5 2.5V0.5h7v7h-2" fill="none" stroke="currentColor" stroke-width="1"/><rect x="0.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1"/></svg>',
  close: '<svg viewBox="0 0 10 10"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" stroke-width="1"/></svg>',
};

/**
 * Windows' title bar, drawn by the page (the window has no frame): the app
 * icon, the menu bar, the window's title, and minimize / maximize / close.
 * Menu shortcuts are bound here too, since there's no native menu.
 */
export class TitleBar {
  private menus: { button: HTMLButtonElement; node: Extract<MenuNode, { kind: "submenu" }> }[] = [];
  private shortcuts: { combo: KeyCombo; id: string; enabled: boolean }[] = [];
  private current = -1;
  /** Alt was pressed and released alone: the menu bar has keyboard focus. */
  private altArmed = false;

  constructor(
    private readonly root: HTMLElement,
    /** Run a menu command by id (as the native menu's `menu` event would). */
    private readonly run: (id: string) => void,
  ) {
    root.hidden = false;
    document.documentElement.classList.add("custom-titlebar");
    root.querySelector<HTMLElement>("#titlebar-icon")!.innerHTML = LOGO;
    this.windowControls();
    document.addEventListener("keydown", (e) => this.keydown(e), true);
    document.addEventListener("keyup", (e) => this.keyup(e), true);
    void this.load();
  }

  /** Read the menu again (e.g. Open Recent changed). */
  async load() {
    const nodes = await invoke<MenuNode[]>("menu_tree").catch(() => [] as MenuNode[]);
    const bar = this.root.querySelector<HTMLElement>("#menubar")!;
    bar.replaceChildren();
    this.menus = [];
    this.shortcuts = [];
    for (const node of nodes) {
      if (node.kind !== "submenu") continue;
      const button = document.createElement("button");
      button.className = "menubar-item";
      button.textContent = node.title;
      button.setAttribute("role", "menuitem");
      const index = this.menus.length;
      button.addEventListener("mousedown", (e) => {
        e.preventDefault(); // don't take focus from the editor
        if (this.current === index) closeOpenMenu();
        else this.open(index);
      });
      button.addEventListener("mouseenter", () => {
        if (openMenu && this.current >= 0 && this.current !== index) this.open(index);
      });
      bar.append(button);
      this.menus.push({ button, node });
      this.collectShortcuts(node.items);
    }
  }

  private collectShortcuts(nodes: MenuNode[]) {
    for (const node of nodes) {
      if (node.kind === "submenu") this.collectShortcuts(node.items);
      else if (node.kind === "item" && node.shortcut && !BROWSER_KEYS.has(node.id)) {
        const combo = parseAccelerator(node.shortcut);
        if (combo) this.shortcuts.push({ combo, id: node.id, enabled: node.enabled });
      }
    }
  }

  private entries(nodes: MenuNode[]): MenuEntry[] {
    return nodes.map((node): MenuEntry => {
      if (node.kind === "separator") return node;
      if (node.kind === "submenu") return { kind: "submenu", title: node.title, items: this.entries(node.items) };
      return { kind: "item", title: node.title, shortcut: node.shortcut, enabled: node.enabled, run: () => this.run(node.id) };
    });
  }

  /** Open menu `index` of the bar (Open Recent and the like are read fresh). */
  async open(index: number, keyboard = false) {
    closeOpenMenu();
    const menu = this.menus[index];
    if (!menu) return;
    // The latest items (recent files, enabled state).
    const fresh = await invoke<MenuNode[]>("menu_tree").catch(() => null);
    const node = (fresh?.find((n) => n.kind === "submenu" && n.title === menu.node.title) as typeof menu.node | undefined) ?? menu.node;
    const dropdown = new Dropdown(this.entries(node.items), closeOpenMenu);
    const rect = menu.button.getBoundingClientRect();
    dropdown.place(rect.left, rect.bottom + 2);
    this.current = index;
    menu.button.classList.add("open");
    openMenu = {
      dropdown,
      onClose: () => {
        menu.button.classList.remove("open");
        if (this.current === index) this.current = -1;
      },
    };
    if (keyboard) dropdown.move(1);
  }

  private keydown(e: KeyboardEvent) {
    if (e.key !== "Alt") this.altArmed = false;
    if (openMenu) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        const deepest = openMenu.dropdown.deepest();
        if (deepest.parent) deepest.parent.closeChild();
        else closeOpenMenu();
        return;
      }
      const deepest = openMenu.dropdown.deepest();
      const handled = deepest.key(e);
      if (!handled && this.current >= 0 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        const step = e.key === "ArrowRight" ? 1 : -1;
        void this.open((this.current + step + this.menus.length) % this.menus.length, true);
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Alt+F opens File, and so on (the first letter of each menu).
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Key[A-Z]$/.test(e.code)) {
      const letter = e.code.slice(3);
      const index = this.menus.findIndex((m) => m.node.title.toUpperCase().startsWith(letter));
      if (index >= 0 && !this.shortcuts.some((s) => matches(s.combo, e))) {
        e.preventDefault();
        e.stopPropagation();
        void this.open(index, true);
        return;
      }
    }
    if (e.key === "F10" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      void this.open(0, true);
      return;
    }
    for (const shortcut of this.shortcuts) {
      if (shortcut.enabled && matches(shortcut.combo, e)) {
        e.preventDefault();
        e.stopPropagation();
        this.run(shortcut.id);
        return;
      }
    }
  }

  /** Alt on its own (pressed and released) opens the first menu, as in Windows apps. */
  private keyup(e: KeyboardEvent) {
    if (e.key === "Alt") {
      if (this.altArmed && !openMenu) void this.open(0, true);
      this.altArmed = false;
    }
  }

  private windowControls() {
    const appWindow = getCurrentWindow();
    const minimize = this.root.querySelector<HTMLButtonElement>("#win-minimize")!;
    const maximize = this.root.querySelector<HTMLButtonElement>("#win-maximize")!;
    const close = this.root.querySelector<HTMLButtonElement>("#win-close")!;
    minimize.innerHTML = ICONS.minimize;
    close.innerHTML = ICONS.close;
    const showMaximized = (maximized: boolean) => {
      maximize.innerHTML = maximized ? ICONS.restore : ICONS.maximize;
      maximize.title = maximized ? "Restore Down" : "Maximize";
      document.documentElement.classList.toggle("maximized", maximized);
    };
    showMaximized(false);
    const refresh = () => void appWindow.isMaximized().then(showMaximized, () => {});
    refresh();
    void appWindow.onResized(refresh).catch(() => {});
    minimize.addEventListener("click", () => void appWindow.minimize());
    maximize.addEventListener("click", () => void appWindow.toggleMaximize());
    // Through close requested, so unsaved changes are asked about.
    close.addEventListener("click", () => void appWindow.close());
    // Alt alone, then the bar: arm only when nothing else was pressed with it.
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Alt" && !e.repeat) this.altArmed = true;
      },
      true,
    );
  }

  /** The window's title, shown faintly in the bar. */
  setTitle(title: string) {
    const el = this.root.querySelector<HTMLElement>("#titlebar-title");
    if (el) el.textContent = title;
  }
}
