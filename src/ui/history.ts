import { invoke } from "@tauri-apps/api/core";
import { icon } from "./icons";
import { fileIcon } from "./fileicons";
import { ago } from "./agent-panel";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const PAGE = 100;

export interface Commit {
  hash: string;
  short: string;
  subject: string;
  body: string;
  author: string;
  email: string;
  date: number;
  refs: string[];
  parents: string[];
}

export interface CommitFile {
  path: string;
  orig: string | null;
  status: string;
}

export interface HistoryActions {
  root(): string | null;
  /** Show a file before and after a commit, side by side. */
  compare(commit: Commit, file: CommitFile): void;
  /** Check out this commit (not on a branch). */
  checkout(commit: Commit): void;
  /** Start a branch from this commit. */
  branchFrom(commit: Commit): void;
  tag(commit: Commit): void;
  /** Copy a commit from another branch onto the current one. */
  cherryPick(commit: Commit): void;
  /** Add a commit that undoes this one. */
  revert(commit: Commit): void;
}

/** How a ref shows: "HEAD -> main" is the current branch; "tag: v1" a tag. */
export function refBadge(ref: string): { text: string; kind: "head" | "branch" | "remote" | "tag" } {
  if (ref.startsWith("HEAD -> ")) return { text: ref.slice(8), kind: "head" };
  if (ref === "HEAD") return { text: "HEAD", kind: "head" };
  if (ref.startsWith("tag: ")) return { text: ref.slice(5), kind: "tag" };
  return { text: ref, kind: ref.includes("/") ? "remote" : "branch" };
}

/**
 * Source Control › History: commits newest first (more load on scroll),
 * for the repository or one file. Click a commit for its files; click a
 * file for that commit's change, side by side.
 */
export class HistoryView {
  private readonly list = $("git-history-list");
  private readonly filterEl = $("git-history-filter");
  private commits: Commit[] = [];
  private path: string | null = null;
  /** Bumped by every reload; older loads still in flight are dropped. */
  private generation = 0;
  private loadingGeneration = -1;
  private done = false;
  private loadedFor = "";
  private open = new Set<string>();
  /** Whose history: null = the current branch (HEAD), else a branch name. */
  private ref: string | null = null;
  private readonly refSelect = $<HTMLSelectElement>("git-history-ref");

  constructor(private readonly actions: HistoryActions) {
    this.refSelect.addEventListener("change", () => {
      this.ref = this.refSelect.value || null;
      void this.reload();
    });
    this.list.addEventListener("scroll", () => {
      if (this.list.scrollTop + this.list.clientHeight > this.list.scrollHeight - 200) void this.more();
    });
  }

  /** Show all history, or one file's. Reloads. */
  async show(path: string | null = this.path) {
    this.path = path;
    this.renderFilter();
    await this.reload();
  }

  /** The repository changed (e.g. a new commit): reload if the commits moved. */
  async refresh(head: string | null) {
    const key = `${this.actions.root()}|${this.path}|${this.ref}|${head}`;
    if (key !== this.loadedFor) await this.reload();
  }

  /** Fill the branch selector (the current branch first, then others). */
  private async loadRefs() {
    const root = this.actions.root();
    if (!root) return;
    const branches = await invoke<{ current: string | null; local: { name: string }[]; remote: { name: string }[] }>(
      "git_branches",
      { root },
    ).catch(() => null);
    if (!branches) return;
    const options: [string, string][] = [["", branches.current ? `${branches.current} (current)` : "Current commit"]];
    for (const b of branches.local) if (b.name !== branches.current) options.push([b.name, b.name]);
    for (const b of branches.remote) options.push([b.name, b.name]);
    if (this.ref && !options.some(([v]) => v === this.ref)) this.ref = null; // it was deleted
    this.refSelect.replaceChildren(
      ...options.map(([value, label]) => {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = label;
        return o;
      }),
    );
    this.refSelect.value = this.ref ?? "";
  }

  private renderFilter() {
    this.filterEl.hidden = !this.path;
    this.filterEl.replaceChildren();
    if (!this.path) return;
    const name = this.path.slice(this.path.lastIndexOf("/") + 1);
    const label = document.createElement("span");
    label.append(fileIcon(name), `History of ${name}`);
    const clear = document.createElement("button");
    clear.title = "Show all history";
    clear.append(icon("close"));
    clear.addEventListener("click", () => void this.show(null));
    this.filterEl.append(label, clear);
  }

  private async reload() {
    const root = this.actions.root();
    const wasOpen = new Set(this.open); // keep opened commits open (e.g. after tagging one)
    this.generation++;
    this.commits = [];
    this.done = false;
    this.open.clear();
    this.list.replaceChildren();
    this.loadedFor = "";
    if (!root) return;
    const generation = this.generation;
    await this.loadRefs();
    if (generation !== this.generation) return;
    await this.more();
    this.loadedFor = `${root}|${this.path}|${this.ref}|${this.commits[0]?.hash ?? ""}`;
    for (const commit of this.commits) {
      if (!wasOpen.has(commit.hash)) continue;
      const box = this.list.querySelector<HTMLElement>(`.git-commit[data-hash="${commit.hash}"]`);
      if (box) void this.toggle(commit, box);
    }
  }

  private async more() {
    const root = this.actions.root();
    const generation = this.generation;
    if (!root || this.loadingGeneration === generation || this.done) return;
    this.loadingGeneration = generation;
    try {
      const page = await invoke<Commit[]>("git_log", {
        root,
        skip: this.commits.length,
        limit: PAGE,
        path: this.path,
        rev: this.ref,
      });
      if (generation !== this.generation) return; // a newer reload took over
      if (page.length < PAGE) this.done = true;
      this.commits.push(...page);
      for (const commit of page) this.list.append(this.row(commit));
      if (!this.commits.length) {
        const empty = document.createElement("div");
        empty.className = "git-history-empty";
        empty.textContent = this.path ? "No commits touch this file." : "No commits yet.";
        this.list.append(empty);
      }
    } catch (err) {
      if (generation !== this.generation) return;
      const error = document.createElement("div");
      error.className = "git-history-empty";
      error.textContent = String(err);
      this.list.append(error);
      this.done = true;
    } finally {
      if (this.loadingGeneration === generation) this.loadingGeneration = -1;
    }
  }

  private row(commit: Commit): HTMLElement {
    const box = document.createElement("div");
    box.className = "git-commit";
    box.dataset.hash = commit.hash;
    const head = document.createElement("div");
    head.className = "git-commit-head";
    head.title = [commit.subject, commit.body, "", `${commit.author} <${commit.email}>`, new Date(commit.date * 1000).toLocaleString(), commit.hash]
      .filter((l, i) => l || i === 2)
      .join("\n");
    const subject = document.createElement("div");
    subject.className = "git-commit-subject";
    for (const ref of commit.refs) {
      const badge = refBadge(ref);
      const tag = document.createElement("span");
      tag.className = `git-ref ${badge.kind}`;
      tag.textContent = badge.text;
      subject.append(tag);
    }
    subject.append(commit.subject);
    const meta = document.createElement("div");
    meta.className = "git-commit-meta";
    meta.textContent = `${commit.short} · ${commit.author} · ${ago(commit.date * 1000)}`;
    head.append(subject, meta);
    head.addEventListener("click", () => void this.toggle(commit, box));
    box.append(head);
    return box;
  }

  /** Check Out / Branch… / Tag… / Copy, shown when a commit is opened. */
  private commitActions(commit: Commit): HTMLElement {
    const actions = document.createElement("div");
    actions.className = "git-commit-actions";
    const action = (text: string, title: string, run: (b: HTMLButtonElement) => void) => {
      const b = document.createElement("button");
      b.className = "git-text-button";
      b.textContent = text;
      b.title = title;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        run(b);
      });
      actions.append(b);
    };
    // Another branch's commit can be copied over; one of yours can be undone.
    if (this.ref) action("Cherry-Pick", "Copy this commit onto your current branch", () => this.actions.cherryPick(commit));
    else action("Revert", "Add a commit that undoes this one", () => this.actions.revert(commit));
    action("Check Out", "Look at the project as it was at this commit (not on a branch)", () => this.actions.checkout(commit));
    action("Branch…", "Start a new branch from this commit", () => this.actions.branchFrom(commit));
    action("Tag…", "Tag this commit", () => this.actions.tag(commit));
    action("Copy", "Copy the commit hash", (b) => {
      void navigator.clipboard?.writeText(commit.hash);
      b.textContent = "Copied";
      setTimeout(() => (b.textContent = "Copy"), 1200);
    });
    return actions;
  }

  private async toggle(commit: Commit, box: HTMLElement) {
    const existing = box.querySelector(".git-commit-files");
    if (existing) {
      existing.remove();
      box.classList.remove("open");
      this.open.delete(commit.hash);
      return;
    }
    const root = this.actions.root();
    if (!root) return;
    box.classList.add("open");
    this.open.add(commit.hash);
    const list = document.createElement("div");
    list.className = "git-commit-files";
    list.append(this.commitActions(commit));
    box.append(list);
    const files = await invoke<CommitFile[]>("git_commit_files", { root, hash: commit.hash }).catch(() => []);
    if (!files.length) {
      const note = document.createElement("div");
      note.className = "git-commit-note";
      note.textContent = commit.parents.length > 1 ? "A merge commit (no changes of its own)." : "No file changes.";
      list.append(note);
      return;
    }
    for (const file of files) {
      const rel = file.path.slice(root.length + 1);
      const slash = rel.lastIndexOf("/");
      const row = document.createElement("div");
      row.className = `git-file git-${statusKind(file.status)}`;
      row.title = file.orig ? `${file.orig.slice(root.length + 1)} → ${rel}` : rel;
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = rel.slice(slash + 1);
      const dir = document.createElement("span");
      dir.className = "dir";
      dir.textContent = slash > 0 ? rel.slice(0, slash) : "";
      const letter = document.createElement("span");
      letter.className = "git-badge";
      letter.textContent = file.status;
      row.append(fileIcon(name.textContent ?? ""), name, dir, letter);
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        this.actions.compare(commit, file);
      });
      list.append(row);
    }
  }
}

function statusKind(status: string): string {
  switch (status) {
    case "A":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return "modified";
  }
}
