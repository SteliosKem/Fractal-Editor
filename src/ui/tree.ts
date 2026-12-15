import { listDir, type DirEntry } from "../fs";
import { icon } from "./icons";

interface TreeCallbacks {
  openFile(path: string): void;
  openFolder(): void;
}

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * Lazy file tree for the navigator. Children are fetched from Rust when a
 * folder is expanded (re-fetched each time, so it stays reasonably fresh
 * until a file watcher lands).
 */
export class FileTree {
  private root: string | null = null;
  private children = new Map<string, DirEntry[]>();
  private expanded = new Set<string>();
  private active: string | null = null;

  constructor(
    private el: HTMLElement,
    private callbacks: TreeCallbacks,
  ) {
    el.addEventListener("click", (e) => this.onClick(e));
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
    }
    this.render();
  }

  setActive(path: string | null) {
    if (path === this.active) return;
    this.active = path;
    this.render();
  }

  private async toggle(path: string) {
    if (this.expanded.has(path)) {
      this.expanded.delete(path);
    } else {
      this.children.set(path, await listDir(path));
      this.expanded.add(path);
    }
    this.render();
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest("button[data-action=open-folder]")) return this.callbacks.openFolder();
    const row = target.closest<HTMLElement>(".tree-row");
    if (!row) return;
    const path = row.dataset.path!;
    if (row.dataset.dir === "true") void this.toggle(path);
    else this.callbacks.openFile(path);
  }

  private render() {
    this.el.replaceChildren();
    if (!this.root) {
      const empty = document.createElement("div");
      empty.className = "tree-empty";
      empty.innerHTML = `<div>No Folder Open</div><button data-action="open-folder">Open Folder…</button>`;
      this.el.append(empty);
      return;
    }
    this.renderRow({ name: baseName(this.root), path: this.root, is_dir: true }, 0, true);
  }

  private renderRow(entry: DirEntry, depth: number, isRoot = false) {
    const open = entry.is_dir && this.expanded.has(entry.path);
    const row = document.createElement("div");
    row.className = "tree-row" + (isRoot ? " root" : "") + (entry.path === this.active ? " active" : "");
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
      for (const child of this.children.get(entry.path) ?? []) this.renderRow(child, depth + 1);
    }
  }
}
