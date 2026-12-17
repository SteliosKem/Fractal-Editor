import { invoke } from "@tauri-apps/api/core";
import { icons } from "./icons";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface MenuCommand {
  id: string;
  title: string;
  /** Menu names it's under, e.g. ["Source Control"]. */
  path: string[];
  /** As in the menu: "CmdOrCtrl+Shift+F". */
  shortcut: string | null;
  enabled: boolean;
}

const IS_MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

/** "CmdOrCtrl+Shift+F" → "⇧⌘F" on macOS, "Ctrl+Shift+F" elsewhere. */
export function formatShortcut(accelerator: string, mac = IS_MAC): string {
  const parts = accelerator.split("+");
  const key = parts.pop() ?? "";
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const has = (...names: string[]) => names.some((n) => mods.has(n));
  const keyName: Record<string, [string, string]> = {
    enter: ["↩", "Enter"],
    return: ["↩", "Enter"],
    backspace: ["⌫", "Backspace"],
    delete: ["⌦", "Delete"],
    escape: ["⎋", "Esc"],
    left: ["←", "Left"],
    right: ["→", "Right"],
    up: ["↑", "Up"],
    down: ["↓", "Down"],
    arrowleft: ["←", "Left"],
    arrowright: ["→", "Right"],
    arrowup: ["↑", "Up"],
    arrowdown: ["↓", "Down"],
    space: ["Space", "Space"],
    tab: ["⇥", "Tab"],
  };
  const k = keyName[key.toLowerCase()]?.[mac ? 0 : 1] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (mac) {
    // macOS order: ⌃ ⌥ ⇧ ⌘
    return (
      (has("ctrl", "control") ? "⌃" : "") +
      (has("alt", "option") ? "⌥" : "") +
      (has("shift") ? "⇧" : "") +
      (has("cmdorctrl", "cmd", "command", "super", "commandorcontrol") ? "⌘" : "") +
      k
    );
  }
  const names = [
    has("ctrl", "control", "cmdorctrl", "commandorcontrol") && "Ctrl",
    has("alt", "option") && "Alt",
    has("shift") && "Shift",
    has("super", "cmd", "command") && "Super",
  ].filter(Boolean);
  return [...names, k].join("+");
}

/**
 * How well `query` matches `text`: the query's characters in order, with
 * bonuses for word starts and runs. null = no match. Also returns the
 * matched positions (to bold them).
 */
export function fuzzyScore(query: string, text: string): { score: number; positions: number[] } | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  const t = text.toLowerCase();
  if (!q) return { score: 0, positions: [] };
  const isWordStart = (i: number) => i === 0 || /[\s›/\-_(]/.test(t[i - 1]);
  /** Can q[k..] still match from position `from` (greedily)? */
  const fits = (k: number, from: number) => {
    for (; k < q.length; k++) {
      from = t.indexOf(q[k], from);
      if (from < 0) return false;
      from++;
    }
    return true;
  };
  const positions: number[] = [];
  let score = 0;
  let from = 0;
  for (let k = 0; k < q.length; k++) {
    const ch = q[k];
    let at = t.indexOf(ch, from);
    if (at < 0) return null;
    // Prefer this character at the start of a word ("fiw" → Find In Workspace), if the rest still fits.
    for (let i = at; i >= 0 && !isWordStart(at); i = t.indexOf(ch, i + 1)) {
      if (isWordStart(i) && fits(k + 1, i + 1)) {
        at = i;
        break;
      }
    }
    const wordStart = isWordStart(at);
    const run = positions.length > 0 && positions[positions.length - 1] === at - 1;
    score += 1 + (wordStart ? 6 : 0) + (run ? 4 : 0) - Math.min(at - from, 10) * 0.2;
    positions.push(at);
    from = at + 1;
  }
  return { score, positions };
}

/** Commands for a query, best first (recently used first when the query is empty). */
export function rankCommands(commands: MenuCommand[], query: string, recent: string[] = []) {
  const label = (c: MenuCommand) => c.title;
  if (!query.trim()) {
    const order = (c: MenuCommand) => {
      const i = recent.indexOf(c.id);
      return i < 0 ? recent.length : i;
    };
    return commands.map((c) => ({ command: c, positions: [] as number[] })).sort((a, b) => order(a.command) - order(b.command));
  }
  return commands
    .map((command) => {
      // Match the title first; fall back to "Menu › Title" (so "git pull" finds Source Control › Pull).
      const own = fuzzyScore(query, label(command));
      const full = own ? null : fuzzyScore(query, [...command.path, command.title].join(" › "));
      const hit = own ? { score: own.score + 5, positions: own.positions } : full ? { score: full.score, positions: [] } : null;
      return hit && { command, ...hit };
    })
    .filter((x): x is { command: MenuCommand; score: number; positions: number[] } => !!x)
    .sort((a, b) => b.score - a.score || a.command.title.localeCompare(b.command.title));
}

const RECENT_KEY = "recentCommands";

/** The command palette (⇧⌘P): every menu command by name, with its shortcut. */
export class CommandPalette {
  private readonly el = $("command-palette");
  private readonly input = $<HTMLInputElement>("command-input");
  private readonly results = $("command-results");
  private commands: MenuCommand[] = [];
  private shown: { command: MenuCommand; positions: number[] }[] = [];
  private selected = 0;

  constructor(private readonly run: (id: string) => void) {
    this.el.querySelector(".qo-icon")!.innerHTML = icons.search;
    this.input.addEventListener("input", () => {
      this.selected = 0;
      this.render();
    });
    this.input.addEventListener("keydown", (e) => {
      const n = this.shown.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (n) this.selected = (this.selected + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        this.render();
      } else if (e.key === "Enter") {
        e.preventDefault();
        this.choose(this.shown[this.selected]?.command);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.hide();
      }
    });
    this.el.addEventListener("mousedown", (e) => {
      if (e.target === this.el) this.hide();
    });
  }

  async show() {
    // Read the menu each time: items can be added, removed or disabled.
    this.commands = await invoke<MenuCommand[]>("menu_commands").catch(() => []);
    this.input.value = "";
    this.selected = 0;
    this.el.hidden = false;
    this.render();
    this.input.focus();
  }

  hide() {
    this.el.hidden = true;
  }

  get visible() {
    return !this.el.hidden;
  }

  private recent(): string[] {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    } catch {
      return [];
    }
  }

  private choose(command: MenuCommand | undefined) {
    if (!command || !command.enabled) return;
    this.hide();
    localStorage.setItem(RECENT_KEY, JSON.stringify([command.id, ...this.recent().filter((id) => id !== command.id)].slice(0, 8)));
    this.run(command.id);
  }

  private render() {
    this.shown = rankCommands(this.commands, this.input.value, this.recent()).slice(0, 60);
    this.selected = Math.min(this.selected, Math.max(0, this.shown.length - 1));
    this.results.replaceChildren(
      ...this.shown.map(({ command, positions }, i) => {
        const row = document.createElement("div");
        row.className = "qo-item cp-item" + (i === this.selected ? " selected" : "") + (command.enabled ? "" : " disabled");
        const title = document.createElement("span");
        title.className = "cp-title";
        const marks = new Set(positions);
        [...command.title].forEach((ch, n) => {
          if (marks.has(n)) {
            const b = document.createElement("b");
            b.textContent = ch;
            title.append(b);
          } else title.append(ch);
        });
        const where = document.createElement("span");
        where.className = "cp-path";
        where.textContent = command.path.join(" › ");
        row.append(title, where);
        if (command.shortcut) {
          const keys = document.createElement("kbd");
          keys.className = "cp-keys";
          keys.textContent = formatShortcut(command.shortcut);
          row.append(keys);
        }
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          this.choose(command);
        });
        return row;
      }),
    );
    if (!this.shown.length) {
      const empty = document.createElement("div");
      empty.className = "bp-empty";
      empty.textContent = "No commands match.";
      this.results.append(empty);
    }
    this.results.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }
}
