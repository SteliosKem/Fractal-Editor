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

  constructor(private readonly actions: HistoryActions) {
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
    const key = `${this.actions.root()}|${this.path}|${head}`;
    if (key !== this.loadedFor) await this.reload();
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
    this.generation++;
    this.commits = [];
    this.done = false;
    this.open.clear();
    this.list.replaceChildren();
    this.loadedFor = "";
    if (!root) return;
    await this.more();
    this.loadedFor = `${root}|${this.path}|${this.commits[0]?.hash ?? ""}`;
  }

  private async more() {
    const root = this.actions.root();
    const generation = this.generation;
    if (!root || this.loadingGeneration === generation || this.done) return;
    this.loadingGeneration = generation;
    try {
      const page = await invoke<Commit[]>("git_log", { root, skip: this.commits.length, limit: PAGE, path: this.path });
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
    const copy = document.createElement("button");
    copy.className = "git-icon-button git-copy";
    copy.title = "Copy the commit hash";
    copy.textContent = "Copy";
    copy.addEventListener("click", (e) => {
      e.stopPropagation();
      void navigator.clipboard?.writeText(commit.hash);
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy"), 1200);
    });
    head.append(subject, meta, copy);
    head.addEventListener("click", () => void this.toggle(commit, box));
    box.append(head);
    return box;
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
    box.append(list);
    const files = await invoke<CommitFile[]>("git_commit_files", { root, hash: commit.hash }).catch(() => []);
    if (!files.length) {
      list.textContent = commit.parents.length > 1 ? "A merge commit (no changes of its own)." : "No file changes.";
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
