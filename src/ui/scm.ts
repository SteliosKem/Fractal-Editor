import { invoke } from "@tauri-apps/api/core";
import { decorationOf, isStaged, isUnstaged, type GitFile, type GitState } from "../git";
import { fileIcon } from "./fileicons";
import { icon, icons } from "./icons";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface ScmActions {
  workspace(): string | null;
  open(path: string): void;
  /** Show the file side by side with its last commit. */
  compare(path: string): void;
  /** Ask a yes / no question; resolves true for yes. */
  confirm(message: string, title: string, yes: string): Promise<boolean>;
  error(message: string): void;
  /** Move an untracked file to the Trash (discarding it). */
  trash(path: string): Promise<void>;
  /** Save edited files before committing (resolves false if cancelled). */
  saveAll(): Promise<boolean>;
}

/**
 * The Source Control navigator (⌘2): the branch with Pull / Push, a commit
 * box, and the changed files in two groups — staged and not — with Stage,
 * Unstage and Discard on each (and for each whole group).
 */
export class SourceControlView {
  private readonly list = $("git-changes");
  private readonly empty = $("git-empty");
  private readonly message = $<HTMLTextAreaElement>("git-message");
  private readonly commitButton = $<HTMLButtonElement>("git-commit");
  private busy = false;

  constructor(
    private readonly git: GitState,
    private readonly actions: ScmActions,
  ) {
    $("git-pull").append(icon("arrowDown"));
    $("git-push").append(icon("arrowUp"));
    $("git-refresh").append(icon("refresh"));
    $("git-pull").addEventListener("click", () => void this.sync("pull"));
    $("git-push").addEventListener("click", () => void this.sync("push"));
    $("git-refresh").addEventListener("click", () => void this.git.refresh());
    this.commitButton.addEventListener("click", () => void this.commit());
    this.message.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void this.commit();
      }
    });
    this.message.addEventListener("input", () => this.updateCommitButton());
    this.render();
  }

  focus() {
    this.message.focus();
  }

  render() {
    const status = this.git.status;
    const workspace = this.actions.workspace();
    this.list.replaceChildren();
    $("git-commit-box").hidden = !status;
    for (const id of ["git-pull", "git-push", "git-refresh"]) $(id).hidden = !status;

    if (!status) {
      $("git-branch").textContent = "";
      this.empty.hidden = false;
      this.empty.replaceChildren();
      const text = document.createElement("div");
      text.textContent = workspace ? "This folder isn't a Git repository." : "Open a folder to use source control.";
      this.empty.append(text);
      if (workspace) {
        const init = document.createElement("button");
        init.textContent = "Initialize Repository";
        init.addEventListener("click", () => void this.run(() => invoke("git_init", { dir: workspace })));
        this.empty.append(init);
      }
      return;
    }

    const branch = $("git-branch");
    branch.replaceChildren(icon("branch"), status.branch ?? `(detached at ${status.commit ?? "?"})`);
    branch.title =
      (status.upstream ? `Tracking ${status.upstream}` : "No upstream branch (Push publishes it to origin)") +
      " — click to switch or create a branch";
    $("git-pull").title = status.behind ? `Pull ${status.behind} commit${status.behind === 1 ? "" : "s"}` : "Pull";
    $("git-push").title = status.ahead ? `Push ${status.ahead} commit${status.ahead === 1 ? "" : "s"}` : "Push";
    for (const [id, n] of [["git-pull", status.behind], ["git-push", status.ahead]] as const) {
      $(id).querySelector(".count")?.remove();
      if (n) {
        const count = document.createElement("span");
        count.className = "count";
        count.textContent = String(n);
        $(id).append(count);
      }
    }

    const staged = status.files.filter(isStaged);
    const unstaged = status.files.filter(isUnstaged);
    this.empty.hidden = staged.length + unstaged.length > 0;
    if (!this.empty.hidden) {
      this.empty.textContent = status.commit ? "No changes since the last commit." : "No files yet — add some, then commit.";
    }
    if (staged.length) this.list.append(this.group("Staged Changes", staged, true, status.root));
    if (unstaged.length) this.list.append(this.group("Changes", unstaged, false, status.root));
    this.updateCommitButton();
  }

  private updateCommitButton() {
    const status = this.git.status;
    const anything = !!status?.files.length || $<HTMLInputElement>("git-amend").checked;
    this.commitButton.disabled = this.busy || !anything || !this.message.value.trim();
  }

  private group(title: string, files: GitFile[], staged: boolean, root: string): HTMLElement {
    const box = document.createElement("div");
    box.className = "git-group";
    const head = document.createElement("div");
    head.className = "git-group-head";
    const name = document.createElement("span");
    name.textContent = `${title}`;
    const count = document.createElement("span");
    count.className = "git-count";
    count.textContent = String(files.length);
    head.append(name, count);
    const paths = files.map((f) => f.path);
    if (staged) {
      head.append(this.button("minus", "Unstage All", () => this.run(() => invoke("git_unstage", { root, paths }))));
    } else {
      head.append(
        this.button("discard", "Discard All Changes…", () => this.discard(files)),
        this.button("plus", "Stage All", () => this.run(() => invoke("git_stage", { root, paths }))),
      );
    }
    box.append(head);

    for (const file of files) {
      const row = document.createElement("div");
      const decoration = staged
        ? decorationOf({ ...file, worktree: "." })
        : decorationOf({ ...file, index: file.index === "?" ? "?" : "." });
      row.className = `git-file git-${decoration?.kind ?? "modified"}`;
      const rel = file.path.slice(root.length + 1);
      const slash = rel.lastIndexOf("/");
      const fileName = document.createElement("span");
      fileName.className = "name";
      fileName.textContent = rel.slice(slash + 1);
      const dir = document.createElement("span");
      dir.className = "dir";
      dir.textContent = slash > 0 ? rel.slice(0, slash) : "";
      const letter = document.createElement("span");
      letter.className = "git-badge";
      letter.textContent = decoration?.letter ?? "";
      const buttons = document.createElement("span");
      buttons.className = "git-row-buttons";
      if (decoration?.kind !== "deleted") buttons.append(this.button("file", "Open File", () => this.actions.open(file.path)));
      if (staged) {
        buttons.append(this.button("minus", "Unstage", () => this.run(() => invoke("git_unstage", { root, paths: [file.path] }))));
      } else {
        buttons.append(
          this.button("discard", "Discard Changes…", () => this.discard([file])),
          this.button("plus", "Stage", () => this.run(() => invoke("git_stage", { root, paths: [file.path] }))),
        );
      }
      row.append(fileIcon(fileName.textContent ?? ""), fileName, dir, buttons, letter);
      row.title = `${file.path}\nClick to compare with the last commit`;
      row.addEventListener("click", () => {
        if (decoration?.kind === "deleted") return;
        if (file.index === "?") this.actions.open(file.path); // new: nothing to compare with
        else this.actions.compare(file.path);
      });
      box.append(row);
    }
    return box;
  }

  private button(name: keyof typeof icons, title: string, onClick: () => unknown) {
    const b = document.createElement("button");
    b.className = "git-icon-button";
    b.title = title;
    b.append(icon(name));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      void onClick();
    });
    return b;
  }

  /** Run a Git action, then refresh; errors are shown. */
  private async run(action: () => Promise<unknown>) {
    if (this.busy) return;
    this.busy = true;
    try {
      await action();
    } catch (err) {
      this.actions.error(String(err));
    } finally {
      this.busy = false;
      await this.git.refresh();
      this.render();
    }
  }

  private async discard(files: GitFile[]) {
    const root = this.git.status?.root;
    if (!root) return;
    const names = files.map((f) => f.path.slice(root.length + 1));
    const what = files.length === 1 ? `“${names[0]}”` : `${files.length} files`;
    const untracked = files.filter((f) => f.index === "?");
    const ok = await this.actions.confirm(
      `Discard the changes to ${what}?` +
        (untracked.length ? `\n\nNew files (${untracked.length}) will be moved to the Trash.` : "") +
        "\n\nThis can't be undone.",
      "Discard Changes",
      "Discard",
    );
    if (!ok) return;
    await this.run(async () => {
      const tracked = files.filter((f) => f.index !== "?").map((f) => f.path);
      if (tracked.length) await invoke("git_discard", { root, paths: tracked });
      for (const f of untracked) await this.actions.trash(f.path);
    });
  }

  private async commit() {
    const status = this.git.status;
    const message = this.message.value.trim();
    if (!status || !message || this.busy) return;
    if (!(await this.actions.saveAll())) return;
    await this.git.refresh();
    const fresh = this.git.status!;
    const amend = $<HTMLInputElement>("git-amend").checked;
    const staged = fresh.files.filter(isStaged);
    let stageFirst: string[] = [];
    if (!staged.length && !amend) {
      const changed = fresh.files.filter(isUnstaged);
      if (!changed.length) return this.actions.error("There's nothing to commit.");
      // Like Xcode / VS Code: nothing staged means "commit everything".
      const ok = await this.actions.confirm(
        `Nothing is staged. Stage all ${changed.length} changed file${changed.length === 1 ? "" : "s"} and commit them?`,
        "Commit",
        "Stage All & Commit",
      );
      if (!ok) return;
      stageFirst = changed.map((f) => f.path);
    }
    let summary = "";
    await this.run(async () => {
      if (stageFirst.length) await invoke("git_stage", { root: fresh.root, paths: stageFirst });
      summary = await invoke<string>("git_commit", { root: fresh.root, message, amend });
    });
    if (summary) {
      this.message.value = "";
      $<HTMLInputElement>("git-amend").checked = false;
      this.updateCommitButton();
      this.flash(`Committed ${summary}`);
    }
  }

  /** Pull, push or fetch (from the buttons or the Source Control menu). */
  async sync(action: "pull" | "push" | "fetch") {
    const root = this.git.status?.root;
    if (!root) return this.actions.error("This folder isn't a Git repository.");
    const button = action === "fetch" ? null : $<HTMLButtonElement>(action === "pull" ? "git-pull" : "git-push");
    button?.classList.add("busy");
    try {
      await this.run(() => invoke<string>("git_sync", { root, action }));
    } finally {
      button?.classList.remove("busy");
    }
  }

  private flash(text: string) {
    const note = document.createElement("div");
    note.className = "git-flash";
    note.textContent = text;
    this.list.prepend(note);
    setTimeout(() => note.remove(), 4000);
  }
}
