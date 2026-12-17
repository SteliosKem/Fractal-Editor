import type { OutlineItem } from "../language/fractal/symbols";
import { kindBadge } from "./quickopen";
import { fuzzyScore } from "./palette";

/**
 * Document Items (Xcode's jump bar menu, ⌃6): the file's functions,
 * classes and their members, type to filter, ⏎ to jump. Shown under the
 * jump bar.
 */
export class DocumentItems {
  private readonly el: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLElement;
  private rows: { item: OutlineItem; depth: number; positions: number[] }[] = [];
  private items: OutlineItem[] = [];
  private current: OutlineItem | null = null;
  private selected = 0;
  private pick: (item: OutlineItem) => void = () => {};

  constructor(anchor: HTMLElement) {
    this.el = document.createElement("div");
    this.el.id = "doc-items";
    this.el.hidden = true;
    this.input = document.createElement("input");
    this.input.type = "text";
    this.input.placeholder = "Filter";
    this.input.spellcheck = false;
    this.list = document.createElement("div");
    this.list.className = "doc-items-list";
    this.el.append(this.input, this.list);
    anchor.append(this.el);

    this.input.addEventListener("input", () => {
      this.selected = 0;
      this.render();
    });
    this.input.addEventListener("keydown", (e) => {
      const n = this.rows.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (n) this.selected = (this.selected + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        this.render();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const row = this.rows[this.selected];
        if (row) this.choose(row.item);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.hide();
      }
    });
    document.addEventListener("mousedown", (e) => {
      if (!this.el.hidden && !this.el.contains(e.target as Node) && !(e.target as HTMLElement).closest?.("#jumpbar")) this.hide();
    });
  }

  get visible() {
    return !this.el.hidden;
  }

  show(items: OutlineItem[], current: OutlineItem | null, pick: (item: OutlineItem) => void) {
    this.items = items;
    this.current = current;
    this.pick = pick;
    this.input.value = "";
    this.el.hidden = false;
    this.render(true);
    this.input.focus();
  }

  hide() {
    this.el.hidden = true;
  }

  private choose(item: OutlineItem) {
    this.hide();
    this.pick(item);
  }

  private render(first = false) {
    const query = this.input.value.trim();
    const flat: { item: OutlineItem; depth: number; positions: number[] }[] = [];
    const walk = (items: OutlineItem[], depth: number) => {
      for (const item of items) {
        const m = query ? fuzzyScore(query, item.name) : { score: 0, positions: [] };
        if (m) flat.push({ item, depth: query ? 0 : depth, positions: m.positions });
        walk(item.children, depth + 1);
      }
    };
    walk(this.items, 0);
    this.rows = flat;
    if (first && this.current) this.selected = Math.max(0, flat.findIndex((r) => r.item === this.current));
    this.selected = Math.min(this.selected, Math.max(0, flat.length - 1));
    this.list.replaceChildren(
      ...flat.map((row, i) => {
        const el = document.createElement("div");
        el.className = "doc-item" + (i === this.selected ? " selected" : "") + (row.item === this.current ? " current" : "");
        el.style.paddingLeft = `${8 + row.depth * 16}px`;
        el.title = row.item.detail;
        const name = document.createElement("span");
        name.className = "doc-item-name";
        const marks = new Set(row.positions);
        [...row.item.name].forEach((ch, n) => {
          if (marks.has(n)) {
            const b = document.createElement("b");
            b.textContent = ch;
            name.append(b);
          } else name.append(ch);
        });
        el.append(kindBadge(row.item.kind), name);
        el.addEventListener("mousedown", (e) => {
          e.preventDefault();
          this.choose(row.item);
        });
        return el;
      }),
    );
    if (!flat.length) {
      const empty = document.createElement("div");
      empty.className = "doc-item empty";
      empty.textContent = this.items.length ? "No matches" : "No definitions in this file";
      this.list.append(empty);
    }
    this.list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }
}
