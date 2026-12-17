import { invoke } from "@tauri-apps/api/core";
import { decorationOf, isConflict, isStaged, isUnstaged, type GitFile, type GitState } from "../git";
import { fileIcon } from "./fileicons";
import { icon, icons } from "./icons";
import { HistoryView, type Commit, type CommitFile } from "./history";
import { prompt } from "./prompt";
import { ago } from "./agent-panel";

interface Operation {
  kind: "merge" | "rebase" | "cherry-pick" | "revert";
  incoming: string | null;
  message: string | null;
}

interface Stash {
  index: number;
  message: string;
  date: number;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface ScmActions {
  workspace(): string | null;
  open(path: string): void;
  /** Show the file side by side with its last commit. */
  compare(path: string): void;
  /** Show a file before and after a past commit. */
  compareCommit(commit: Commit, file: CommitFile): void;
  checkoutCommit(commit: Commit): void;
  branchFrom(commit: Commit): void;
  tagCommit(commit: Commit): void;
  cherryPick(commit: Commit): void;
  revertCommit(commit: Commit): void;
  /** Leave a past commit: make a branch here, or go back to a branch. */
  newBranch(): void;
  switchTo(branch: string): void;
  /** Ask a yes / no question; resolves true for yes. */
  confirm(message: string, title: string, yes: string): Promise<boolean>;
  error(message: string): void;
  /** Move an untracked file to the Trash (discarding it). */
  trash(path: string): Promise<void>;
  /** Save edited files before committing (resolves false if cancelled). */
  saveAll(): Promise<boolean>;
  /** Does the file (as open in the editor, else on disk) still have conflict markers? */
  hasConflictMarkers(path: string): Promise<boolean>;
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
  private mode: "changes" | "history" = "changes";
  private stashes: Stash[] = [];
  readonly history: HistoryView;

  constructor(
    private readonly git: GitState,
    private readonly actions: ScmActions,
  ) {
    this.history = new HistoryView({
      root: () => this.git.status?.root ?? null,
      compare: actions.compareCommit,
      checkout: actions.checkoutCommit,
      branchFrom: actions.branchFrom,
      tag: actions.tagCommit,
      cherryPick: actions.cherryPick,
      revert: actions.revertCommit,
    });
    for (const button of document.querySelectorAll<HTMLButtonElement>(".git-mode")) {
      button.addEventListener("click", () => this.setMode(button.dataset.mode as "changes" | "history"));
    }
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
    if (this.mode === "changes") this.message.focus();
  }

  /** Changes (the commit box and changed files) or History (commits). */
  setMode(mode: "changes" | "history") {
    this.mode = mode;
    for (const b of document.querySelectorAll<HTMLElement>(".git-mode")) b.classList.toggle("active", b.dataset.mode === mode);
    $("git-changes-view").hidden = mode !== "changes";
    $("git-history").hidden = mode !== "history";
    if (mode === "history") void this.history.refresh(this.git.status?.commit ?? null);
  }

  /** History filtered to one file. */
  showFileHistory(path: string) {
    this.setMode("history");
    void this.history.show(path);
  }

  render() {
    const status = this.git.status;
    const workspace = this.actions.workspace();
    this.list.replaceChildren();
    $("git-commit-box").hidden = !status;
    (document.querySelector(".git-modes") as HTMLElement).hidden = !status;
    $("git-history").hidden = !status || this.mode !== "history";
    $("git-changes-view").hidden = !!status && this.mode !== "changes";
    if (status && this.mode === "history") void this.history.refresh(status.commit);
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

    const conflicts = status.files.filter(isConflict);
    const staged = status.files.filter(isStaged);
    const unstaged = status.files.filter(isUnstaged);
    // (#git-empty is for "not a repository"; a clean tree gets a note at the top of the list.)
    this.empty.hidden = true;
    void this.renderDetached(status.root, status.branch === null ? status.commit : null);
    if (conflicts.length) this.list.append(this.conflictGroup(conflicts, status.root));
    void this.loadOperation(status.root, conflicts.length);
    if (staged.length + unstaged.length + conflicts.length === 0) {
      const note = document.createElement("div");
      note.className = "git-note";
      note.textContent = status.commit ? "No changes since the last commit." : "No files yet — add some, then commit.";
      this.list.append(note);
    }
    if (staged.length) this.list.append(this.group("Staged Changes", staged, true, status.root));
    if (unstaged.length) this.list.append(this.group("Changes", unstaged, false, status.root));
    const stashes = document.createElement("div");
    stashes.id = "git-stashes";
    this.list.append(stashes);
    this.renderStashes();
    void this.loadStashes(status.root);
    this.updateCommitButton();
  }

  // ---------- Not on a branch (a past commit checked out) ----------

  private detachedFor: string | null = null;

  private async renderDetached(root: string, commit: string | null) {
    const banner = $("git-detached");
    if (!commit) {
      banner.hidden = true;
      this.detachedFor = null;
      return;
    }
    if (this.detachedFor === commit && !banner.hidden) return;
    this.detachedFor = commit;
    const previous = await invoke<string | null>("git_previous_branch", { root }).catch(() => null);
    banner.replaceChildren();
    const text = document.createElement("div");
    text.className = "git-operation-text";
    const title = document.createElement("b");
    title.textContent = `Looking at ${commit} — not on a branch`;
    const detail = document.createElement("span");
    detail.textContent = "Commits made here won't be on any branch. To keep working from this version, create a branch.";
    text.append(title, detail);
    const buttons = document.createElement("div");
    buttons.className = "git-operation-buttons";
    if (previous) {
      const back = document.createElement("button");
      back.textContent = `Back to ${previous}`;
      back.addEventListener("click", () => this.actions.switchTo(previous));
      buttons.append(back);
    }
    const create = document.createElement("button");
    create.className = "primary";
    create.textContent = "Create Branch Here";
    create.addEventListener("click", () => this.actions.newBranch());
    buttons.append(create);
    banner.append(text, buttons);
    banner.hidden = false;
  }

  // ---------- Merges in progress ----------

  private operation: Operation | null = null;

  private async loadOperation(root: string, conflicts: number) {
    this.operation = await invoke<Operation | null>("git_operation", { root }).catch(() => null);
    const banner = $("git-operation");
    banner.hidden = !this.operation;
    banner.replaceChildren();
    const op = this.operation;
    if (!op) return;
    const branch = this.git.status?.branch ?? "HEAD";
    const what =
      op.kind === "merge"
        ? `Merging ${op.incoming ? `“${op.incoming}”` : "a branch"} into ${branch}`
        : op.kind === "rebase"
          ? `Rebasing ${branch}${op.incoming ? ` onto ${op.incoming}` : ""}`
          : op.kind === "cherry-pick"
            ? "Cherry-picking a commit"
            : "Reverting a commit";
    const text = document.createElement("div");
    text.className = "git-operation-text";
    const title = document.createElement("b");
    title.textContent = what;
    const detail = document.createElement("span");
    detail.textContent = conflicts
      ? `${conflicts} ${conflicts === 1 ? "file has" : "files have"} conflicts — resolve them, then mark them resolved.`
      : "No conflicts left. Continue to finish.";
    text.append(title, detail);
    const buttons = document.createElement("div");
    buttons.className = "git-operation-buttons";
    const abort = document.createElement("button");
    abort.textContent = "Abort";
    abort.title = `Stop the ${op.kind} and go back to how things were`;
    abort.addEventListener("click", () => void this.operationAction("abort"));
    const cont = document.createElement("button");
    cont.className = "primary";
    cont.textContent = "Continue";
    cont.disabled = conflicts > 0;
    cont.title = conflicts ? "Resolve the conflicts first" : `Finish the ${op.kind}`;
    cont.addEventListener("click", () => void this.operationAction("continue"));
    buttons.append(abort, cont);
    banner.append(text, buttons);
    // A merge's prepared message, ready to commit with.
    if (op.kind === "merge" && op.message && !this.message.value.trim()) {
      this.message.value = op.message;
      this.updateCommitButton();
    }
  }

  private async operationAction(action: "abort" | "continue") {
    const root = this.git.status?.root;
    const op = this.operation;
    if (!root || !op) return;
    if (action === "abort") {
      const ok = await this.actions.confirm(
        `Abort the ${op.kind}?\n\nFiles go back to how they were before it started; conflict resolutions are lost.`,
        `Abort ${op.kind[0].toUpperCase()}${op.kind.slice(1)}`,
        "Abort",
      );
      if (!ok) return;
    } else if (!(await this.actions.saveAll())) {
      return;
    }
    await this.run(() => invoke("git_operation_action", { root, kind: op.kind, action }));
    if (action === "continue" || action === "abort") {
      if (op.message && this.message.value === op.message) this.message.value = "";
      this.updateCommitButton();
    }
  }

  private conflictGroup(files: GitFile[], root: string): HTMLElement {
    const box = document.createElement("div");
    box.className = "git-group git-conflicts";
    const head = document.createElement("div");
    head.className = "git-group-head";
    const name = document.createElement("span");
    name.textContent = "Merge Conflicts";
    const count = document.createElement("span");
    count.className = "git-count";
    count.textContent = String(files.length);
    head.append(name, count);
    box.append(head);
    for (const file of files) {
      const rel = file.path.slice(root.length + 1);
      const slash = rel.lastIndexOf("/");
      const row = document.createElement("div");
      row.className = "git-file git-conflict";
      row.title = `${rel}\nClick to open and resolve`;
      const fileName = document.createElement("span");
      fileName.className = "name";
      fileName.textContent = rel.slice(slash + 1);
      const dir = document.createElement("span");
      dir.className = "dir";
      dir.textContent = slash > 0 ? rel.slice(0, slash) : "";
      const buttons = document.createElement("span");
      buttons.className = "git-row-buttons";
      buttons.append(this.button("check", "Mark Resolved (stage)", () => this.markResolved(file)));
      const letter = document.createElement("span");
      letter.className = "git-badge";
      letter.textContent = "!";
      row.append(fileIcon(fileName.textContent ?? ""), fileName, dir, buttons, letter);
      row.addEventListener("click", () => this.actions.open(file.path));
      box.append(row);
    }
    return box;
  }

  private async markResolved(file: GitFile) {
    const root = this.git.status?.root;
    if (!root) return;
    if (!(await this.actions.saveAll())) return;
    if (await this.actions.hasConflictMarkers(file.path)) {
      const ok = await this.actions.confirm(
        "This file still contains conflict markers (<<<<<<<). Mark it resolved anyway?",
        "Mark Resolved",
        "Mark Resolved",
      );
      if (!ok) return;
    }
    await this.run(() => invoke("git_stage", { root, paths: [file.path] }));
  }

  // ---------- Stash ----------

  private async loadStashes(root: string) {
    const list = await invoke<Stash[]>("git_stashes", { root }).catch(() => []);
    if (JSON.stringify(list) === JSON.stringify(this.stashes)) return;
    this.stashes = list;
    this.renderStashes();
  }

  private renderStashes() {
    const box = document.getElementById("git-stashes");
    const root = this.git.status?.root;
    if (!box || !root) return;
    box.replaceChildren();
    if (!this.stashes.length) return;
    box.className = "git-group";
    const head = document.createElement("div");
    head.className = "git-group-head";
    const name = document.createElement("span");
    name.textContent = "Stashes";
    const count = document.createElement("span");
    count.className = "git-count";
    count.textContent = String(this.stashes.length);
    head.append(name, count);
    box.append(head);
    for (const stash of this.stashes) {
      const row = document.createElement("div");
      row.className = "git-file git-stash";
      row.title = `stash@{${stash.index}} — ${new Date(stash.date * 1000).toLocaleString()}`;
      const label = document.createElement("span");
      label.className = "name";
      // "On main: message" / "WIP on main: abc subject": keep the readable part.
      label.textContent = stash.message.replace(/^(WIP )?[Oo]n [^:]+: /, "") || `stash@{${stash.index}}`;
      const when = document.createElement("span");
      when.className = "dir";
      when.textContent = ago(stash.date * 1000);
      const buttons = document.createElement("span");
      buttons.className = "git-row-buttons";
      const text = (t: string, title: string, run: () => unknown) => {
        const b = document.createElement("button");
        b.className = "git-text-button";
        b.textContent = t;
        b.title = title;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          void run();
        });
        return b;
      };
      buttons.append(
        text("Apply", "Apply the changes and keep the stash", () =>
          this.run(() => invoke("git_stash_action", { root, action: "apply", index: stash.index })),
        ),
        text("Pop", "Apply the changes and delete the stash", () =>
          this.run(() => invoke("git_stash_action", { root, action: "pop", index: stash.index })),
        ),
        text("Drop", "Delete the stash", () => this.dropStash(stash)),
      );
      row.append(icon("stash"), label, when, buttons);
      box.append(row);
    }
  }

  /** Put the working tree's changes aside (Source Control › Stash Changes…). */
  async stash() {
    const status = this.git.status;
    if (!status) return this.actions.error("This folder isn't a Git repository.");
    if (!status.files.length) return this.actions.error("There are no changes to stash.");
    if (!(await this.actions.saveAll())) return;
    const answer = await prompt({
      title: "Stash Changes",
      placeholder: "Message (optional)",
      confirm: "Stash",
      checkbox: { label: "Include new (untracked) files", checked: true },
    });
    if (!answer) return;
    await this.run(() =>
      invoke("git_stash_push", { root: status.root, message: answer.value, untracked: answer.checked }),
    );
  }

  private async dropStash(stash: Stash) {
    const root = this.git.status?.root;
    if (!root) return;
    const ok = await this.actions.confirm(
      `Delete the stash “${stash.message}”?\n\nIts changes will be lost.`,
      "Drop Stash",
      "Drop",
    );
    if (ok) await this.run(() => invoke("git_stash_action", { root, action: "drop", index: stash.index }));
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
        this.button("stash", "Stash Changes…", () => this.stash()),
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

  /** A short note at the top of the changes (e.g. "Committed …", "Merged …"). */
  flash(text: string) {
    const note = document.createElement("div");
    note.className = "git-flash";
    note.textContent = text;
    this.list.prepend(note);
    setTimeout(() => note.remove(), 4000);
  }
}
