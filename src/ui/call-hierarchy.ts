import type { CallGroup, CallSite } from "../language/fractal/calls";
import type { CompilerDefinition } from "../language/fractal/compiler-symbols";
import { icon } from "./icons";

export type CallDirection = "incoming" | "outgoing";

export interface CallSource {
  /** Who calls `definition` (incoming) or what it calls (outgoing). */
  calls(definition: CompilerDefinition, direction: CallDirection): CallGroup[];
  /** Show a call in the editor. */
  open(path: string, site: CallSite): void;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The call hierarchy, shown in the Find navigator: the function, then its
 * callers (or what it calls), each expandable to theirs. Clicking a row shows
 * the call; a function already above it in the tree (recursion) isn't
 * expanded again.
 */
export class CallHierarchyView {
  readonly el: HTMLElement;
  private tree: HTMLElement;
  private selected: HTMLElement | null = null;
  private rows = new WeakMap<HTMLElement, { group: CallGroup; ancestors: number[]; depth: number }>();

  constructor(
    private source: CallSource,
    private root: CompilerDefinition,
    private rootLabel: string,
    private direction: CallDirection,
    /** The summary line changes with the direction. */
    private onSummary: (text: string) => void,
  ) {
    this.el = document.createElement("div");
    this.el.className = "call-hierarchy";

    const bar = document.createElement("div");
    bar.className = "call-direction";
    for (const [dir, text] of [
      ["incoming", "Callers"],
      ["outgoing", "Callees"],
    ] as const) {
      const b = document.createElement("button");
      b.className = "find-toggle call-direction-button";
      b.dataset.direction = dir;
      b.textContent = text;
      b.addEventListener("click", () => this.show(dir));
      bar.append(b);
    }
    this.tree = document.createElement("div");
    this.tree.className = "call-tree";
    this.tree.tabIndex = 0;
    this.tree.setAttribute("role", "tree");
    this.tree.setAttribute("aria-label", "Call hierarchy");
    this.tree.addEventListener("click", (e) => this.onClick(e));
    this.tree.addEventListener("keydown", (e) => this.onKey(e));
    this.el.append(bar, this.tree);
  }

  /** Show callers or callees of the root (call once it is on show). */
  show(direction: CallDirection) {
    this.direction = direction;
    for (const b of this.el.querySelectorAll<HTMLElement>(".call-direction-button")) b.classList.toggle("on", b.dataset.direction === direction);
    this.tree.replaceChildren();
    this.selected = null;
    const groups = this.source.calls(this.root, direction);
    const count = groups.length;
    const what = direction === "incoming" ? (count === 1 ? "caller" : "callers") : count === 1 ? "function called" : "functions called";
    this.onSummary(`${count} ${what} ${direction === "incoming" ? "of" : "by"} ${this.rootLabel}`);
    if (!count) {
      const empty = document.createElement("div");
      empty.className = "call-empty";
      empty.textContent = direction === "incoming" ? "Nothing calls it (as of the last check)." : "It calls nothing (as of the last check).";
      this.tree.append(empty);
    }
    for (const g of groups) this.tree.append(this.row(g, [this.root.id], 0));
  }

  private row(group: CallGroup, ancestors: number[], depth: number): HTMLElement {
    const item = document.createElement("div");
    item.className = "call-item";
    const row = document.createElement("div");
    row.className = "call-row";
    row.setAttribute("role", "treeitem");
    row.style.paddingLeft = `${6 + depth * 14}px`;
    const recursive = group.definition !== null && ancestors.includes(group.definition.id);
    const expandable = group.definition !== null && !recursive;

    const chevron = document.createElement("span");
    chevron.className = "chevron";
    if (expandable) {
      chevron.append(icon("chevron"));
      row.setAttribute("aria-expanded", "false");
    }
    const name = document.createElement("span");
    name.className = "call-name";
    name.textContent = group.label;
    const detail = document.createElement("span");
    detail.className = "call-detail";
    const first = group.sites[0];
    const times = group.sites.length > 1 ? ` · ${group.sites.length} calls` : "";
    detail.textContent = `${baseName(group.path)}:${first.line}${times}${recursive ? " · recursive" : ""}`;
    row.title = group.sites.map((s) => `${baseName(group.path)}:${s.line}:${s.col + 1}`).join("\n");
    row.append(chevron, name, detail);
    item.append(row);
    this.rows.set(row, { group, ancestors, depth });
    return item;
  }

  private expand(row: HTMLElement, open: boolean) {
    const info = this.rows.get(row);
    if (!info || row.getAttribute("aria-expanded") === null) return;
    const item = row.parentElement!;
    let children = item.querySelector<HTMLElement>(":scope > .call-children");
    if (open && !children) {
      children = document.createElement("div");
      children.className = "call-children";
      const groups = this.source.calls(info.group.definition!, this.direction);
      const ancestors = [...info.ancestors, info.group.definition!.id];
      for (const g of groups) children.append(this.row(g, ancestors, info.depth + 1));
      if (!groups.length) {
        const empty = document.createElement("div");
        empty.className = "call-empty";
        empty.style.paddingLeft = `${20 + (info.depth + 1) * 14}px`;
        empty.textContent = this.direction === "incoming" ? "No callers" : "No calls";
        children.append(empty);
      }
      item.append(children);
    }
    if (children) children.hidden = !open;
    row.setAttribute("aria-expanded", String(open));
    row.querySelector(".chevron")?.classList.toggle("open", open);
  }

  private select(row: HTMLElement | null) {
    this.selected?.classList.remove("selected");
    this.selected = row;
    if (!row) return;
    row.classList.add("selected");
    row.scrollIntoView({ block: "nearest" });
  }

  private openRow(row: HTMLElement) {
    const info = this.rows.get(row);
    if (!info) return;
    this.select(row);
    this.source.open(info.group.path, info.group.sites[0]);
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>(".call-row");
    if (!row) return;
    if (target.closest(".chevron")) {
      this.select(row);
      this.expand(row, row.getAttribute("aria-expanded") !== "true");
      return;
    }
    this.openRow(row);
  }

  /** Rows on show, top to bottom. */
  private visibleRows() {
    return [...this.tree.querySelectorAll<HTMLElement>(".call-row")].filter((r) => !r.closest(".call-children[hidden]"));
  }

  private onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const rows = this.visibleRows();
    const at = this.selected ? rows.indexOf(this.selected) : -1;
    const row = at >= 0 ? rows[at] : null;
    const go = (n: number) => this.select(rows[Math.min(Math.max(n, 0), rows.length - 1)] ?? null);
    switch (e.key) {
      case "ArrowDown":
        go(at + 1);
        break;
      case "ArrowUp":
        go(at - 1);
        break;
      case "ArrowRight":
        if (row?.getAttribute("aria-expanded") === "false") this.expand(row, true);
        else if (row?.getAttribute("aria-expanded") === "true") go(at + 1);
        break;
      case "ArrowLeft":
        if (row?.getAttribute("aria-expanded") === "true") this.expand(row, false);
        else if (row) this.select(row.parentElement!.parentElement!.closest<HTMLElement>(".call-item")?.querySelector<HTMLElement>(":scope > .call-row") ?? row);
        break;
      case "Enter":
        if (row) this.openRow(row);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
}
