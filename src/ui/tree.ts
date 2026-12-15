import { listDir, type DirEntry } from "../fs";
import { icon } from "./icons";

interface TreeCallbacks {
  openFile(path: string): void;
  openFolder(): void;
}

interface VisibleRow {
  entry: DirEntry;
  depth: number;
  parent: string | null;
}

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const expandedKey = (root: string) => `expanded:${root}`;

/**
 * The project navigator: a lazy file tree. Folders are listed by Rust when
 * expanded and refreshed when the workspace watcher reports a change.
 * Keyboard: ↑/↓ move, → expand / first child, ← collapse / parent, ⏎ open.
 */
export class FileTree {
  private root: string | null = null;
  private children = new Map<string, DirEntry[]>();
  private expanded = new Set<string>();
  /** The highlighted row: follows the active tab, moved by the keyboard. */
  private selected: string | null = null;
  private lastActive: string | null = null;
  private rows: VisibleRow[] = [];

  constructor(
    private el: HTMLElement,
    private callbacks: TreeCallbacks,
  ) {
    el.addEventListener("click", (e) => this.onClick(e));
    el.addEventListener("keydown", (e) => this.onKeyDown(e));
    this.render();
  }

  get rootPath() {
    return this.root;
  }

  /** Show `path` as the workspace root. Throws if it can't be listed. */
  async setRoot(path: string | null) {
    this.children.clear();
    this.expanded.clear();
    this.root = path;
    if (path) {
      this.children.set(path, await listDir(path));
      this.expanded.add(path);
      await this.restoreExpanded(path);
    }
    this.render();
  }

  /** Highlight the file shown in the editor (when it changes). */
  setActive(path: string | null) {
    if (path === this.lastActive) return;
    this.lastActive = path;
    this.selected = path;
    this.render();
    this.scrollSelectedIntoView();
  }

  /** Re-list folders whose contents changed on disk. */
  async refresh(dirs: string[] | "all") {
    if (!this.root) return;
    const targets = dirs === "all" ? [...this.expanded] : dirs.filter((d) => this.expanded.has(d));
    if (targets.length === 0) return;
    await Promise.all(
      targets.map(async (dir) => {
        try {
          this.children.set(dir, await listDir(dir));
        } catch {
          // The folder itself is gone; its parent's refresh drops the row.
          this.expanded.delete(dir);
          this.children.delete(dir);
        }
      }),
    );
    this.render();
  }

  focus() {
    this.el.focus();
  }

  // ---------- Expansion ----------

  private async toggle(path: string, open = !this.expanded.has(path)) {
    if (!open) {
      this.expanded.delete(path);
    } else {
      this.children.set(path, await listDir(path));
      this.expanded.add(path);
    }
    this.saveExpanded();
    this.render();
  }

  private saveExpanded() {
    if (!this.root) return;
    const list = [...this.expanded].filter((p) => p !== this.root);
    localStorage.setItem(expandedKey(this.root), JSON.stringify(list));
  }

  private async restoreExpanded(root: string) {
    let saved: string[] = [];
    try {
      saved = JSON.parse(localStorage.getItem(expandedKey(root)) ?? "[]");
    } catch {
      return;
    }
    await Promise.all(
      saved.map(async (dir) => {
        try {
          this.children.set(dir, await listDir(dir));
          this.expanded.add(dir);
        } catch {
          // folder no longer exists
        }
      }),
    );
  }

  // ---------- Input ----------

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest("button[data-action=open-folder]")) return this.callbacks.openFolder();
    const row = target.closest<HTMLElement>(".tree-row");
    if (!row) return;
    const path = row.dataset.path!;
    this.selected = path;
    if (row.dataset.dir === "true") void this.toggle(path);
    else {
      this.render();
      this.callbacks.openFile(path);
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    if (!this.rows.length) return;
    let index = this.rows.findIndex((r) => r.entry.path === this.selected);
    const row = this.rows[index];
    const select = (i: number) => {
      this.selected = this.rows[Math.max(0, Math.min(i, this.rows.length - 1))].entry.path;
      this.render();
      this.scrollSelectedIntoView();
    };

    switch (e.key) {
      case "ArrowDown":
        select(index < 0 ? 0 : index + 1);
        break;
      case "ArrowUp":
        select(index < 0 ? 0 : index - 1);
        break;
      case "ArrowRight":
        if (!row?.entry.is_dir) return;
        if (!this.expanded.has(row.entry.path)) void this.toggle(row.entry.path, true);
        else select(index + 1);
        break;
      case "ArrowLeft":
        if (!row) return;
        if (row.entry.is_dir && this.expanded.has(row.entry.path) && row.parent !== null) {
          void this.toggle(row.entry.path, false);
        } else if (row.parent) {
          index = this.rows.findIndex((r) => r.entry.path === row.parent);
          select(index);
        }
        break;
      case "Enter":
      case " ":
        if (!row) return;
        if (row.entry.is_dir) void this.toggle(row.entry.path);
        else this.callbacks.openFile(row.entry.path);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  // ---------- Rendering ----------

  private scrollSelectedIntoView() {
    this.el.querySelector(".tree-row.selected")?.scrollIntoView({ block: "nearest" });
  }

  private render() {
    this.el.replaceChildren();
    this.rows = [];
    if (!this.root) {
      const empty = document.createElement("div");
      empty.className = "tree-empty";
      empty.innerHTML = `<div>No Folder Open</div><button data-action="open-folder">Open Folder…</button>`;
      this.el.append(empty);
      return;
    }
    const root = { name: baseName(this.root), path: this.root, is_dir: true, ignored: false };
    this.renderRow(root, 0, null, false);
  }

  private renderRow(entry: DirEntry, depth: number, parent: string | null, parentIgnored: boolean) {
    const ignored = entry.ignored || parentIgnored;
    const open = entry.is_dir && this.expanded.has(entry.path);
    this.rows.push({ entry, depth, parent });

    const row = document.createElement("div");
    row.className =
      "tree-row" +
      (parent === null ? " root" : "") +
      (entry.path === this.selected ? " selected" : "") +
      (ignored ? " ignored" : "");
    row.dataset.path = entry.path;
    row.dataset.dir = String(entry.is_dir);
    row.style.paddingLeft = `${4 + depth * 14}px`;

    const chevron = icon("chevron");
    chevron.className = "chevron";
    if (!entry.is_dir) chevron.classList.add("none");
    if (open) chevron.classList.add("open");

    const name = document.createElement("span");
    name.className = "name";
    name.textContent = entry.name;

    row.append(chevron, icon(entry.is_dir ? "folder" : "file", entry.is_dir ? "folder" : ""), name);
    this.el.append(row);

    if (open) {
      for (const child of this.children.get(entry.path) ?? []) {
        this.renderRow(child, depth + 1, entry.path, ignored);
      }
    }
  }
}
