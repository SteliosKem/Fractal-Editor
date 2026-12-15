import { listDir, type DirEntry } from "../fs";
import { isWithin } from "../paths";
import { icon } from "./icons";

export type NewItemKind = "file" | "folder";

interface TreeCallbacks {
  openFile(path: string): void;
  openFolder(): void;
  /** Create the item on disk; resolves to its path, rejects with a message. */
  create(kind: NewItemKind, dir: string, name: string): Promise<string>;
  /** Rename on disk; resolves to the new path, rejects with a message. */
  rename(path: string, name: string): Promise<string>;
  /** Confirm and delete (move to Trash); resolves to false if cancelled. */
  remove(entry: DirEntry): Promise<boolean>;
  /** Right-click on a row (or on empty space: `null`). */
  contextMenu(entry: DirEntry | null): void;
  /** Report an error that can't be shown inline. */
  error(message: string): void;
}

/** The inline name field, for a new item or a rename. */
interface NameEdit {
  mode: "create" | "rename";
  kind: NewItemKind;
  /** Folder the name lives in. */
  dir: string;
  /** Rename only: the item being renamed. */
  path?: string;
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
 * Keyboard: ↑/↓ move, → expand / first child, ← collapse / parent, ⏎ open,
 * F2 rename, ⌘⌫ / Delete move to Trash.
 */
export class FileTree {
  private root: string | null = null;
  private children = new Map<string, DirEntry[]>();
  private expanded = new Set<string>();
  /** The highlighted row: follows the active tab, moved by the keyboard. */
  private selected: string | null = null;
  private lastActive: string | null = null;
  private rows: VisibleRow[] = [];
  private edit: NameEdit | null = null;
  /** Set while re-rendering, so moving the name field doesn't count as leaving it. */
  private rendering = false;

  constructor(
    private el: HTMLElement,
    private callbacks: TreeCallbacks,
  ) {
    el.addEventListener("click", (e) => this.onClick(e));
    el.addEventListener("keydown", (e) => this.onKeyDown(e));
    el.addEventListener("contextmenu", (e) => this.onContextMenu(e));
    this.render();
  }

  get rootPath() {
    return this.root;
  }

  /** Show `path` as the workspace root. Throws if it can't be listed. */
  async setRoot(path: string | null) {
    this.children.clear();
    this.expanded.clear();
    this.edit = null;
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

  // ---------- New / rename / delete ----------

  /**
   * Show a name field for a new file or folder in `dir` — by default the
   * selected folder, the selected file's folder, or the root.
   */
  async startCreate(kind: NewItemKind, dir = this.targetDir()) {
    if (!this.root || !dir) return;
    this.cancelEdit(false);
    if (!this.expanded.has(dir)) {
      this.children.set(dir, await listDir(dir));
      this.expanded.add(dir);
      this.saveExpanded();
    }
    this.beginEdit({ mode: "create", kind, dir });
  }

  /** Rename `path` in place (F2 or the context menu). */
  startRename(path = this.selected) {
    const row = this.rows.find((r) => r.entry.path === path);
    if (!row || row.parent === null) return; // not the workspace root
    this.cancelEdit(false);
    this.selected = row.entry.path;
    const name = row.entry.name;
    const input = this.beginEdit({
      mode: "rename",
      kind: row.entry.is_dir ? "folder" : "file",
      dir: row.parent,
      path: row.entry.path,
    });
    input.value = name;
    // Like Finder: select the name without its extension.
    const dot = row.entry.is_dir ? -1 : name.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : name.length);
  }

  /** Ask, then move `path` to the Trash. */
  async deletePath(path = this.selected) {
    const index = this.rows.findIndex((r) => r.entry.path === path);
    const row = this.rows[index];
    if (!row || row.parent === null) return;
    if (!(await this.callbacks.remove(row.entry))) return;

    // Select the row that takes its place (or the one above).
    const after = this.rows.slice(index + 1).find((r) => !isWithin(r.entry.path, row.entry.path));
    this.selected = (after ?? this.rows[index - 1])?.entry.path ?? null;
    for (const dir of [...this.expanded]) if (isWithin(dir, row.entry.path)) this.expanded.delete(dir);
    for (const dir of [...this.children.keys()]) if (isWithin(dir, row.entry.path)) this.children.delete(dir);
    this.saveExpanded();
    await this.refresh([row.parent]);
    this.el.focus();
  }

  private beginEdit(spec: Pick<NameEdit, "mode" | "kind" | "dir" | "path">): HTMLInputElement {
    const input = document.createElement("input");
    input.className = "tree-input";
    input.spellcheck = false;
    input.placeholder = spec.kind === "file" ? "File name" : "Folder name";
    const error = document.createElement("div");
    error.className = "tree-error";
    const edit: NameEdit = { ...spec, input, error, busy: false };
    this.edit = edit;

    input.addEventListener("input", () => this.showEditError(this.nameProblem(input.value)));
    input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // not tree navigation
      if (e.key === "Enter") void this.submitEdit(false);
      if (e.key === "Escape") this.cancelEdit();
    });
    input.addEventListener("blur", () => {
      if (this.rendering || this.edit !== edit) return;
      // Clicking away keeps a typed name (like Finder), drops an empty one.
      if (input.value.trim()) void this.submitEdit(true);
      else this.cancelEdit(false);
    });

    this.render();
    input.focus();
    return input;
  }

  private targetDir(): string | null {
    const row = this.rows.find((r) => r.entry.path === this.selected);
    if (!row) return this.root;
    return row.entry.is_dir ? row.entry.path : (row.parent ?? this.root);
  }

  /** Problems we can tell without asking the file system. */
  private nameProblem(raw: string): string | null {
    const name = raw.trim();
    if (!name) return null; // nothing typed yet: no complaint
    if (name === "." || name === "..") return "That name is reserved.";
    if (/[\\/]/.test(name)) return "Names can't contain slashes.";
    const siblings = this.children.get(this.edit?.dir ?? "") ?? [];
    if (siblings.some((e) => e.name === name && e.path !== this.edit?.path)) return `“${name}” already exists.`;
    return null;
  }

  private showEditError(message: string | null) {
    if (!this.edit) return;
    this.edit.error.textContent = message ?? "";
    this.edit.error.hidden = !message;
    this.edit.input.classList.toggle("invalid", Boolean(message));
  }

  private async submitEdit(fromBlur: boolean) {
    const edit = this.edit;
    if (!edit || edit.busy) return;
    const name = edit.input.value.trim();
    if (edit.mode === "rename" && name === baseName(edit.path!)) return this.cancelEdit(!fromBlur);

    const problem = name ? this.nameProblem(name) : "A name is required.";
    if (problem) return this.failEdit(problem, fromBlur);

    edit.busy = true;
    try {
      const path =
        edit.mode === "create"
          ? await this.callbacks.create(edit.kind, edit.dir, name)
          : await this.callbacks.rename(edit.path!, name);
      if (edit.mode === "rename") this.movePaths(edit.path!, path);
      this.edit = null;
      this.children.set(edit.dir, await listDir(edit.dir));
      this.selected = path;
      this.render();
      this.scrollSelectedIntoView();
      if (edit.mode === "create" && edit.kind === "file") this.callbacks.openFile(path);
      else if (!fromBlur) this.el.focus();
    } catch (err) {
      edit.busy = false;
      this.failEdit(String(err), fromBlur);
    }
  }

  /** Inline while the field is in use; after clicking away, drop it and report. */
  private failEdit(message: string, fromBlur: boolean) {
    if (fromBlur) {
      this.cancelEdit(false);
      this.callbacks.error(message);
    } else {
      this.showEditError(message);
      this.edit?.input.focus();
    }
  }

  private cancelEdit(refocus = true) {
    if (!this.edit) return;
    this.edit = null;
    this.render();
    if (refocus) this.el.focus();
  }

  /** After a rename: re-key expanded folders, cached listings and the selection. */
  private movePaths(from: string, to: string) {
    const move = (p: string) => (isWithin(p, from) ? to + p.slice(from.length) : p);
    this.expanded = new Set([...this.expanded].map(move));
    this.children = new Map(
      [...this.children].map(([dir, entries]) => [move(dir), entries.map((e) => ({ ...e, path: move(e.path) }))]),
    );
    if (this.selected) this.selected = move(this.selected);
    if (this.lastActive) this.lastActive = move(this.lastActive);
    this.saveExpanded();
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

  private rowAt(target: EventTarget | null): VisibleRow | undefined {
    const el = (target as HTMLElement | null)?.closest<HTMLElement>(".tree-row");
    if (!el || el.classList.contains("editing")) return undefined;
    return this.rows.find((r) => r.entry.path === el.dataset.path);
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest("button[data-action=open-folder]")) return this.callbacks.openFolder();
    if (target.closest(".tree-input")) return;
    const row = this.rowAt(target);
    if (!row) return;
    this.selected = row.entry.path;
    if (row.entry.is_dir) void this.toggle(row.entry.path);
    else {
      this.render();
      this.callbacks.openFile(row.entry.path);
    }
  }

  private onContextMenu(e: MouseEvent) {
    e.preventDefault(); // no WebKit "Reload / Inspect" menu
    if (!this.root || (e.target as HTMLElement).closest(".tree-input")) return;
    const row = this.rowAt(e.target);
    if (row) {
      this.selected = row.entry.path;
      this.render();
    }
    this.callbacks.contextMenu(row?.entry ?? null);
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
      case "F2":
        this.startRename();
        break;
      case "Delete":
        void this.deletePath();
        break;
      case "Backspace":
        if (!(e.metaKey || e.ctrlKey)) return;
        void this.deletePath();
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
    const input = this.edit?.input;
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
    const { kind, input } = this.edit!;
    const row = document.createElement("div");
    row.className = "tree-row editing";
    row.style.paddingLeft = `${4 + depth * 14}px`;
    const spacer = document.createElement("span");
    spacer.className = "chevron none";
    row.append(spacer, icon(kind === "folder" ? "folder" : "file", kind === "folder" ? "folder" : ""), input);
    this.el.append(row);
    this.appendEditError(depth);
  }

  private appendEditError(depth: number) {
    const { error } = this.edit!;
    error.style.marginLeft = `${36 + depth * 14}px`;
    error.hidden = !error.textContent;
    this.el.append(error);
  }

  private renderRow(entry: DirEntry, depth: number, parent: string | null, parentIgnored: boolean) {
    const ignored = entry.ignored || parentIgnored;
    const open = entry.is_dir && this.expanded.has(entry.path);
    const renaming = this.edit?.mode === "rename" && this.edit.path === entry.path;
    this.rows.push({ entry, depth, parent });

    const row = document.createElement("div");
    row.className =
      "tree-row" +
      (parent === null ? " root" : "") +
      (entry.path === this.selected && !renaming ? " selected" : "") +
      (ignored ? " ignored" : "") +
      (renaming ? " editing" : "");
    row.dataset.path = entry.path;
    row.dataset.dir = String(entry.is_dir);
    row.style.paddingLeft = `${4 + depth * 14}px`;

    const chevron = icon("chevron");
    chevron.className = "chevron";
    if (!entry.is_dir) chevron.classList.add("none");
    if (open) chevron.classList.add("open");

    let name: HTMLElement;
    if (renaming) {
      name = this.edit!.input;
    } else {
      name = document.createElement("span");
      name.className = "name";
      name.textContent = entry.name;
    }

    row.append(chevron, icon(entry.is_dir ? "folder" : "file", entry.is_dir ? "folder" : ""), name);
    this.el.append(row);
    if (renaming) this.appendEditError(depth);

    if (open) {
      if (this.edit?.mode === "create" && this.edit.dir === entry.path) this.renderCreateRow(depth + 1);
      for (const child of this.children.get(entry.path) ?? []) {
        this.renderRow(child, depth + 1, entry.path, ignored);
      }
    }
  }
}
