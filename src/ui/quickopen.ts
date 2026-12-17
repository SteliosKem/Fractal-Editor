import { invoke } from "@tauri-apps/api/core";
import { fileIcon } from "./fileicons";

export interface QuickOpenItem {
  path: string;
  /** Shown text: workspace-relative path (or full path outside it). */
  relative: string;
  /** Matched character (code point) indices into `relative` (or into the symbol's name). */
  indices: number[];
  /** A symbol in the file (Open Quickly finds those too), with where it is. */
  symbol?: { name: string; kind: string; detail: string; container: string | null; line: number; col: number };
}

/** One letter per kind, as in Xcode's symbol icons. */
export const KIND_LETTER: Record<string, string> = {
  function: "ƒ",
  method: "M",
  class: "C",
  field: "P",
  variable: "V",
  constant: "K",
  parameter: "p",
};

export function kindBadge(kind: string): HTMLElement {
  const badge = document.createElement("span");
  badge.className = `sym-badge kind-${kind}`;
  badge.textContent = KIND_LETTER[kind] ?? "?";
  badge.title = kind;
  return badge;
}

const LIMIT = 50;

/**
 * Xcode's Open Quickly: a floating panel that fuzzy-matches workspace files
 * (matching runs in Rust). Empty query shows `suggestions()` (recent files).
 */
export class QuickOpen {
  private overlay: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLElement;
  private items: QuickOpenItem[] = [];
  private selected = 0;
  private seq = 0;
  private returnFocus: HTMLElement | null = null;

  constructor(
    root: HTMLElement,
    private open: (path: string, line?: number, col?: number) => void,
    private suggestions: () => QuickOpenItem[],
    /** Symbols matching a query (workspace-wide), best first. */
    private symbols: (query: string) => Promise<QuickOpenItem[]> = async () => [],
  ) {
    this.overlay = root;
    this.input = root.querySelector("#quick-open-input")!;
    this.list = root.querySelector("#quick-open-results")!;

    this.input.addEventListener("input", () => void this.update());
    this.input.addEventListener("keydown", (e) => this.onKeyDown(e));
    this.overlay.addEventListener("mousedown", (e) => {
      if (e.target === this.overlay) this.hide(); // click outside the panel
    });
    this.list.addEventListener("mousemove", (e) => {
      const i = this.indexAt(e.target);
      if (i >= 0 && i !== this.selected) this.select(i);
    });
    this.list.addEventListener("click", (e) => {
      const i = this.indexAt(e.target);
      if (i >= 0) this.choose(i);
    });
  }

  get visible() {
    return !this.overlay.hidden;
  }

  show() {
    this.returnFocus = document.activeElement as HTMLElement | null;
    this.overlay.hidden = false;
    this.input.select();
    this.input.focus();
    void this.update();
  }

  hide(restoreFocus = true) {
    this.overlay.hidden = true;
    this.seq++; // drop any in-flight results
    if (restoreFocus) this.returnFocus?.focus();
  }

  private async update() {
    const seq = ++this.seq;
    const query = this.input.value.trim();
    let items: QuickOpenItem[];
    if (query) {
      const [found, matched] = await Promise.all([
        invoke<QuickOpenItem[] | null>("quick_open", { query, limit: LIMIT }).catch(() => null),
        this.symbols(query).catch(() => null),
      ]);
      const files = found ?? [];
      const symbols = matched ?? [];
      // A name typed as such ("main", "Point") wants the symbol; "main.frc" or "src/" the file.
      const fileish = /[./\\]/.test(query);
      const strong = symbols.filter((s) => s.symbol!.name.toLowerCase().startsWith(query.toLowerCase()));
      const rest = symbols.filter((s) => !strong.includes(s));
      items = fileish ? [...files, ...strong, ...rest] : [...strong, ...files, ...rest];
    } else {
      items = this.suggestions();
    }
    if (seq !== this.seq) return; // a newer keystroke already answered
    this.items = items;
    this.selected = 0;
    this.render();
  }

  private onKeyDown(e: KeyboardEvent) {
    switch (e.key) {
      case "ArrowDown":
        this.select(Math.min(this.selected + 1, this.items.length - 1));
        break;
      case "ArrowUp":
        this.select(Math.max(this.selected - 1, 0));
        break;
      case "Enter":
        if (this.items.length) this.choose(this.selected);
        break;
      case "Escape":
        this.hide();
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  private choose(i: number) {
    const item = this.items[i];
    this.hide(false);
    this.open(item.path, item.symbol?.line, item.symbol?.col);
  }

  private indexAt(target: EventTarget | null) {
    const row = (target as HTMLElement | null)?.closest<HTMLElement>(".qo-item");
    return row ? Number(row.dataset.index) : -1;
  }

  private select(i: number) {
    this.selected = i;
    this.list.querySelectorAll(".qo-item").forEach((row, j) => row.classList.toggle("selected", j === i));
    this.list.querySelector(".qo-item.selected")?.scrollIntoView({ block: "nearest" });
  }

  private render() {
    this.list.replaceChildren(
      ...this.items.map((item, i) => {
        if (item.symbol) return this.symbolRow(item, i);
        const chars = Array.from(item.relative);
        const slash = chars.lastIndexOf("/");
        const matched = new Set(item.indices);

        const row = document.createElement("div");
        row.className = "qo-item" + (i === this.selected ? " selected" : "");
        row.dataset.index = String(i);
        const text = document.createElement("div");
        text.className = "qo-text";
        text.append(highlight(chars, slash + 1, chars.length, matched, "qo-name"));
        if (slash > 0) text.append(highlight(chars, 0, slash, matched, "qo-dir"));
        row.append(fileIcon(item.relative.slice(item.relative.lastIndexOf("/") + 1)), text);
        return row;
      }),
    );
    this.list.hidden = this.items.length === 0;
  }

  private symbolRow(item: QuickOpenItem, i: number) {
    const s = item.symbol!;
    const row = document.createElement("div");
    row.className = "qo-item qo-symbol" + (i === this.selected ? " selected" : "");
    row.dataset.index = String(i);
    row.title = s.detail;
    const text = document.createElement("div");
    text.className = "qo-text";
    const chars = Array.from(s.name);
    text.append(highlight(chars, 0, chars.length, new Set(item.indices), "qo-name"));
    const where = document.createElement("span");
    where.className = "qo-dir";
    where.textContent = `${s.container ? `${s.container} · ` : ""}${item.relative}:${s.line}`;
    text.append(where);
    row.append(kindBadge(s.kind), text);
    return row;
  }
}

/** chars[from..to] as a span, matched characters wrapped in <b>. */
function highlight(chars: string[], from: number, to: number, matched: Set<number>, className: string) {
  const span = document.createElement("span");
  span.className = className;
  for (let i = from; i < to; i++) {
    if (matched.has(i)) {
      const b = document.createElement("b");
      b.textContent = chars[i];
      span.append(b);
    } else {
      span.append(chars[i]);
    }
  }
  return span;
}
