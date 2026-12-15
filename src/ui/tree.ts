import { listDir, type DirEntry } from "../fs";
import { icon } from "./icons";

export type NewItemKind = "file" | "folder";

interface TreeCallbacks {
  openFile(path: string): void;
  openFolder(): void;
  /** Create the item on disk; resolves to its path, rejects with a message. */
  create(kind: NewItemKind, dir: string, name: string): Promise<string>;
  /** Report an error that can't be shown inline. */
  error(message: string): void;
}

/** The inline name field shown while creating a file or folder. */
interface Creating {
  kind: NewItemKind;
  dir: string;
  input: HTMLInputElement;
  error: HTMLElement;
  busy: boolean;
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
  private creating: Creating | null = null;
  /** Set while re-rendering, so moving the name field doesn't count as leaving it. */
  private rendering = false;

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

  // ---------- New file / folder ----------

  /**
   * Show a name field for a new file or folder in the selected folder (or
   * the selected file's folder, or the root). ⏎ creates it, Esc cancels.
   */
  async startCreate(kind: NewItemKind) {
    if (!this.root) return;
    this.cancelCreate(false);
    const dir = this.targetDir();
    if (!this.expanded.has(dir)) {
      this.children.set(dir, await listDir(dir));
      this.expanded.add(dir);
      this.saveExpanded();
    }

    const input = document.createElement("input");
    input.className = "tree-input";
    input.spellcheck = false;
    input.placeholder = kind === "file" ? "File name" : "Folder name";
    const error = document.createElement("div");
    error.className = "tree-error";
    const creating: Creating = { kind, dir, input, error, busy: false };
    this.creating = creating;

    input.addEventListener("input", () => this.showCreateError(this.nameProblem(input.value)));
    input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // not tree navigation
      if (e.key === "Enter") void this.submitCreate(false);
      if (e.key === "Escape") this.cancelCreate();
    });
    input.addEventListener("blur", () => {
      if (this.rendering || this.creating !== creating) return;
      // Clicking away keeps a typed name (like Finder), drops an empty one.
      if (input.value.trim()) void this.submitCreate(true);
      else this.cancelCreate(false);
    });

    this.render();
    input.focus();
  }

  private targetDir(): string {
    const row = this.rows.find((r) => r.entry.path === this.selected);
    if (!row) return this.root!;
    return row.entry.is_dir ? row.entry.path : (row.parent ?? this.root!);
  }

  /** Problems we can tell without asking the file system. */
  private nameProblem(raw: string): string | null {
    const name = raw.trim();
    if (!name) return null; // nothing typed yet: no complaint
    if (name === "." || name === "..") return "That name is reserved.";
    if (/[\\/]/.test(name)) return "Names can't contain slashes.";
    const siblings = this.children.get(this.creating?.dir ?? "") ?? [];
    if (siblings.some((e) => e.name === name)) return `“${name}” already exists.`;
    return null;
  }

  private showCreateError(message: string | null) {
    if (!this.creating) return;
    this.creating.error.textContent = message ?? "";
    this.creating.error.hidden = !message;
    this.creating.input.classList.toggle("invalid", Boolean(message));
  }

  private async submitCreate(fromBlur: boolean) {
    const creating = this.creating;
    if (!creating || creating.busy) return;
    const name = creating.input.value.trim();
    const problem = name ? this.nameProblem(name) : "A name is required.";
    if (problem) {
      if (fromBlur) {
        this.cancelCreate(false);
        this.callbacks.error(problem);
      } else this.showCreateError(problem);
      return;
    }

    creating.busy = true;
    try {
      const path = await this.callbacks.create(creating.kind, creating.dir, name);
      this.creating = null;
      this.children.set(creating.dir, await listDir(creating.dir));
      this.selected = path;
      this.render();
      this.scrollSelectedIntoView();
      if (creating.kind === "file") this.callbacks.openFile(path);
      else this.el.focus();
    } catch (err) {
      creating.busy = false;
      if (fromBlur) {
        this.cancelCreate(false);
        this.callbacks.error(String(err));
      } else {
        this.showCreateError(String(err));
        creating.input.focus();
      }
    }
  }

  private cancelCreate(refocus = true) {
    if (!this.creating) return;
    this.creating = null;
    this.render();
    if (refocus) this.el.focus();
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
    if (!row || row.classList.contains("creating")) return;
    const path = row.dataset.path!;
    this.selected = path;
    if (row.dataset.dir === "true") void this.toggle(path);
    else {
      this.render();
      this.callbacks.openFile(path);
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    if (e.target !== this.el || !this.rows.length) return;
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
    const input = this.creating?.input;
    const hadFocus = input !== undefined && document.activeElement === input;
    const selection = hadFocus ? [input.selectionStart, input.selectionEnd] : null;
    this.rendering = true;
    try {
      this.renderRows();
    } finally {
      if (hadFocus) {
        input.focus();
        input.setSelectionRange(selection![0], selection![1]);
      }
      this.rendering = false;
    }
  }

  private renderRows() {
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

  private renderCreateRow(depth: number) {
    const { kind, input, error } = this.creating!;
    const row = document.createElement("div");
    row.className = "tree-row creating";
    row.style.paddingLeft = `${4 + depth * 14}px`;
    const spacer = document.createElement("span");
    spacer.className = "chevron none";
    row.append(spacer, icon(kind === "folder" ? "folder" : "file", kind === "folder" ? "folder" : ""), input);
    error.style.marginLeft = `${36 + depth * 14}px`;
    error.hidden = !error.textContent;
    this.el.append(row, error);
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
      if (this.creating?.dir === entry.path) this.renderCreateRow(depth + 1);
      for (const child of this.children.get(entry.path) ?? []) {
        this.renderRow(child, depth + 1, entry.path, ignored);
      }
    }
  }
}
