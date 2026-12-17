import { invoke } from "@tauri-apps/api/core";
import { icon, icons } from "./icons";
import { ago } from "./agent-panel";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface Branch {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  date: number;
  subject: string;
}

export interface Branches {
  current: string | null;
  local: Branch[];
  remote: Branch[];
}

export interface Tag {
  name: string;
  commit: string;
  annotated: boolean;
  message: string;
  date: number;
}

export interface BranchActions {
  /** The repository to work in (null: none). */
  root(): string | null;
  switchTo(name: string): Promise<void>;
  create(name: string): Promise<void>;
  rename(name: string): Promise<void>;
  /** Delete a local branch (asks first). */
  remove(name: string): Promise<void>;
  /** Check out a tag's commit (not on a branch). */
  checkoutTag(name: string): Promise<void>;
  deleteTag(name: string): Promise<void>;
  pushTag(name: string): Promise<void>;
  /** Merge a branch / tag into the current branch. */
  merge(name: string): Promise<void>;
  /** Rebase the current branch onto a branch / tag. */
  rebase(name: string): Promise<void>;
}

/** What choosing a row does. */
export type PickerMode = "switch" | "create" | "merge" | "rebase";

type Manage = "rename" | "remove" | "deleteTag" | "pushTag" | "merge" | "rebase";

type Row =
  | { kind: "create"; name: string }
  | { kind: "local" | "remote"; branch: Branch }
  | { kind: "tag"; tag: Tag };

/** Spaces aren't allowed in branch names; offer the dashed form instead. */
export function branchNameFrom(text: string): string {
  return text.trim().replace(/\s+/g, "-");
}

/** Rows for a filter: a "create" row when the name is new, then matching branches (local, remote) and tags. */
export function branchRows(branches: Branches, filter: string, tags: Tag[] = []): Row[] {
  const q = filter.trim().toLowerCase();
  const match = (b: Branch) => !q || b.name.toLowerCase().includes(q);
  const localNames = new Set(branches.local.map((b) => b.name));
  // A remote branch that already has a local branch of the same name is shown through that one.
  const remote = branches.remote.filter((b) => !localNames.has(b.name.slice(b.name.indexOf("/") + 1)));
  const rows: Row[] = [];
  const name = branchNameFrom(filter);
  const exists = localNames.has(name) || branches.remote.some((b) => b.name === name);
  if (name && !exists) rows.push({ kind: "create", name });
  rows.push(...branches.local.filter(match).map((branch) => ({ kind: "local" as const, branch })));
  rows.push(...remote.filter(match).map((branch) => ({ kind: "remote" as const, branch })));
  rows.push(...tags.filter((t) => !q || t.name.toLowerCase().includes(q)).map((tag) => ({ kind: "tag" as const, tag })));
  return rows;
}

/**
 * The branch picker (Source Control › Switch Branch…): type to filter local
 * and remote branches; ⏎ switches. A name that isn't a branch yet offers
 * to create it (from the current commit) and switch to it.
 */
export class BranchPicker {
  private readonly el = $("branch-picker");
  private readonly input = $<HTMLInputElement>("branch-input");
  private readonly results = $("branch-results");
  private branches: Branches = { current: null, local: [], remote: [] };
  private tags: Tag[] = [];
  private rows: Row[] = [];
  private selected = 0;
  private busy = false;
  private mode: PickerMode = "switch";

  constructor(private readonly actions: BranchActions) {
    this.el.querySelector(".qo-icon")!.innerHTML = icons.branch;
    this.input.addEventListener("input", () => {
      this.selected = 0;
      this.render();
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = this.rows.length;
        if (n) this.selected = (this.selected + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        this.render();
      } else if (e.key === "Enter") {
        e.preventDefault();
        void this.choose(this.rows[this.selected]);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.hide();
      } else if (e.key === "F2" || ((e.metaKey || e.ctrlKey) && e.key === "Backspace")) {
        const row = this.rows[this.selected];
        if (row?.kind === "tag" && e.key === "Backspace") {
          e.preventDefault();
          void this.manage("deleteTag", row.tag.name);
        } else if (row?.kind === "local") {
          e.preventDefault();
          void this.manage(e.key === "F2" ? "rename" : "remove", row.branch.name);
        }
      }
    });
    this.el.addEventListener("mousedown", (e) => {
      if (e.target === this.el) this.hide();
    });
  }

  get visible() {
    return !this.el.hidden;
  }

  /**
   * Open the picker. "switch" (default) switches; "create" starts with a new
   * name; "merge" / "rebase" pick the other branch for that.
   */
  async show(mode: PickerMode = this.mode) {
    this.mode = mode;
    const root = this.actions.root();
    if (!root) return;
    [this.branches, this.tags] = await Promise.all([
      invoke<Branches>("git_branches", { root }).catch(() => ({ current: null, local: [], remote: [] })),
      invoke<Tag[]>("git_tags", { root }).catch(() => []),
    ]);
    this.input.value = "";
    const current = this.branches.current ?? "the current commit";
    this.input.placeholder = {
      switch: "Switch to a branch, or type a new branch name",
      create: "Name of the new branch",
      merge: `Merge which branch into ${current}?`,
      rebase: `Rebase ${current} onto which branch?`,
    }[mode];
    this.selected = 0;
    this.el.hidden = false;
    this.render();
    this.input.focus();
  }

  hide() {
    this.el.hidden = true;
  }

  private render() {
    this.rows = branchRows(this.branches, this.input.value, this.tags);
    if (this.mode === "merge" || this.mode === "rebase") {
      // Pick something to integrate: no "create", and not the branch you're on.
      this.rows = this.rows.filter((r) => r.kind !== "create" && !(r.kind === "local" && r.branch.name === this.branches.current));
    }
    this.selected = Math.min(this.selected, Math.max(0, this.rows.length - 1));
    this.results.replaceChildren();
    let section = "";
    this.rows.forEach((row, i) => {
      const heading =
        row.kind === "create" ? "" : row.kind === "local" ? "Branches" : row.kind === "remote" ? "Remote Branches" : "Tags";
      if (heading && heading !== section) {
        section = heading;
        const h = document.createElement("div");
        h.className = "bp-section";
        h.textContent = heading;
        this.results.append(h);
      }
      const item = document.createElement("div");
      item.className = "qo-item bp-item" + (i === this.selected ? " selected" : "");
      const text = document.createElement("div");
      text.className = "qo-text";
      const name = document.createElement("div");
      name.className = "qo-name";
      const detail = document.createElement("div");
      detail.className = "qo-dir";
      if (row.kind === "create") {
        item.append(icon("plus"));
        name.textContent = `Create branch “${row.name}”`;
        detail.textContent = `From ${this.branches.current ?? "the current commit"}, and switch to it`;
      } else if (row.kind === "tag") {
        const t = row.tag;
        item.append(icon("tag"));
        name.textContent = t.name;
        detail.textContent = [t.message, t.commit, t.date ? ago(t.date * 1000) : ""].filter(Boolean).join(" · ") + " — check out this version";
      } else {
        const b = row.branch;
        item.append(icon("branch"));
        name.textContent = b.name;
        const current = row.kind === "local" && b.name === this.branches.current;
        if (current) {
          const tag = document.createElement("span");
          tag.className = "bp-current";
          tag.textContent = "current";
          name.append(tag);
        }
        const sync = [b.ahead ? `↑${b.ahead}` : "", b.behind ? `↓${b.behind}` : "", b.gone ? "remote deleted" : ""]
          .filter(Boolean)
          .join(" ");
        detail.textContent = [b.subject, b.date ? ago(b.date * 1000) : "", sync].filter(Boolean).join(" · ");
        if (row.kind === "remote") detail.textContent = `Track it as “${b.name.slice(b.name.indexOf("/") + 1)}” · ${detail.textContent}`;
      }
      text.append(name, detail);
      item.append(text);
      if (row.kind !== "create" && (this.mode === "switch" || this.mode === "create")) {
        const buttons = document.createElement("span");
        buttons.className = "bp-buttons";
        const target = row.kind === "tag" ? row.tag.name : row.branch.name;
        const current = this.branches.current;
        const button = (iconName: "pencil" | "trash" | "arrowUp" | "merge" | "rebase", title: string, action: Manage) => {
          const b = document.createElement("button");
          b.className = "bp-button";
          b.title = title;
          b.append(icon(iconName));
          b.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            void this.manage(action, target);
          });
          buttons.append(b);
        };
        const isCurrent = row.kind === "local" && row.branch.name === current;
        if (current && !isCurrent) {
          button("merge", `Merge into ${current}…`, "merge");
          button("rebase", `Rebase ${current} onto this…`, "rebase");
        }
        if (row.kind === "tag") {
          button("arrowUp", "Push Tag to origin", "pushTag");
          button("trash", "Delete Tag… (⌘⌫)", "deleteTag");
        } else if (row.kind === "local") {
          button("pencil", "Rename Branch… (F2)", "rename");
          if (!isCurrent) button("trash", "Delete Branch… (⌘⌫)", "remove");
        }
        item.append(buttons);
      }
      item.addEventListener("mousedown", (e) => {
        e.preventDefault();
        void this.choose(row);
      });
      this.results.append(item);
    });
    if (!this.rows.length) {
      const empty = document.createElement("div");
      empty.className = "bp-empty";
      empty.textContent = "No branches match.";
      this.results.append(empty);
    }
  }

  /** Rename / delete a branch or delete / push a tag, then come back to the (updated) list. */
  private async manage(action: Manage, name: string) {
    if (this.busy) return;
    if (action === "remove" && name === this.branches.current) return;
    this.busy = true;
    const filter = this.input.value;
    this.hide(); // the question sheets sit below the picker
    try {
      await {
        rename: this.actions.rename,
        remove: this.actions.remove,
        deleteTag: this.actions.deleteTag,
        pushTag: this.actions.pushTag,
        merge: this.actions.merge,
        rebase: this.actions.rebase,
      }[action](name);
    } finally {
      this.busy = false;
    }
    if (action === "merge" || action === "rebase") return; // done with the picker
    await this.show();
    this.input.value = filter;
    this.render();
  }

  private async choose(row: Row | undefined) {
    if (!row || this.busy) return;
    if (this.mode !== "merge" && this.mode !== "rebase" && row.kind === "local" && row.branch.name === this.branches.current) {
      return this.hide();
    }
    this.busy = true;
    this.hide();
    const name = row.kind === "create" ? row.name : row.kind === "tag" ? row.tag.name : row.branch.name;
    try {
      if (this.mode === "merge") await this.actions.merge(name);
      else if (this.mode === "rebase") await this.actions.rebase(name);
      else if (row.kind === "create") await this.actions.create(row.name);
      else if (row.kind === "tag") await this.actions.checkoutTag(row.tag.name);
      else await this.actions.switchTo(row.branch.name);
    } finally {
      this.busy = false;
    }
  }
}
