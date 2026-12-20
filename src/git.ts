import { relativeTo } from "./paths";
import { invoke } from "@tauri-apps/api/core";

export interface GitFile {
  path: string;
  orig: string | null;
  /** Status in the index (staged) and working tree: M A D R C T U, '.' unchanged, '?' untracked. */
  index: string;
  worktree: string;
}

export interface GitStatus {
  root: string;
  branch: string | null;
  commit: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFile[];
}

export type ChangeKind = "modified" | "added" | "deleted" | "untracked" | "renamed" | "conflict";

export interface Decoration {
  kind: ChangeKind;
  /** One letter for the navigator: M A D U R ! */
  letter: string;
}

const LETTER: Record<ChangeKind, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  untracked: "U",
  renamed: "R",
  conflict: "!",
};

function kindOf(code: string): ChangeKind | null {
  switch (code) {
    case "M":
    case "T":
      return "modified";
    case "A":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "U":
      return "conflict";
    case "?":
      return "untracked";
    default:
      return null;
  }
}

/** How a file shows: its working-tree change if any, else its staged one. */
export function decorationOf(file: GitFile): Decoration | null {
  const kind =
    file.index === "U" || file.worktree === "U" ? "conflict" : (kindOf(file.worktree) ?? kindOf(file.index));
  return kind ? { kind, letter: LETTER[kind] } : null;
}

/** An unresolved merge conflict. */
export function isConflict(file: GitFile): boolean {
  return file.index === "U" || file.worktree === "U";
}

/** Changes in the index (staged) vs only in the working tree (conflicts are neither). */
export function isStaged(file: GitFile): boolean {
  return !isConflict(file) && file.index !== "." && file.index !== "?";
}
export function isUnstaged(file: GitFile): boolean {
  return !isConflict(file) && (file.worktree !== "." || file.index === "?");
}

/**
 * The open folder's Git state, refreshed on demand (file changes, saves,
 * focus, after Git actions). Refreshes are coalesced and never overlap.
 */
export class GitState {
  status: GitStatus | null = null;
  private byPath = new Map<string, GitFile>();
  private dirty = new Set<string>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: number | undefined;

  constructor(
    private readonly workspace: () => string | null,
    private readonly changed: (state: GitState) => void,
  ) {}

  /** Refresh soon (several calls in a row become one). */
  refreshSoon(delay = 150) {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), delay);
  }

  async refresh(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        const dir = this.workspace();
        const status = dir ? await invoke<GitStatus | null>("git_status", { dir }).catch(() => null) : null;
        this.apply(status);
      } while (this.again);
    })().finally(() => (this.running = null));
    return this.running;
  }

  private apply(status: GitStatus | null) {
    const before = JSON.stringify(this.status);
    this.status = status;
    this.byPath = new Map((status?.files ?? []).map((f) => [f.path, f]));
    // Folders that contain changes (up to the repository root).
    this.dirty = new Set();
    for (const file of status?.files ?? []) {
      let dir = file.path;
      while (status && dir.length > status.root.length) {
        dir = dir.slice(0, dir.lastIndexOf("/"));
        if (this.dirty.has(dir)) break;
        this.dirty.add(dir);
      }
    }
    if (JSON.stringify(status) !== before) this.changed(this);
  }

  file(path: string): GitFile | undefined {
    return this.byPath.get(path);
  }

  decoration(path: string, isDir: boolean): Decoration | null {
    if (isDir) return this.dirty.has(path) ? { kind: "modified", letter: "" } : null;
    const file = this.byPath.get(path);
    return file ? decorationOf(file) : null;
  }

  /** Is `path` inside the repository (so it has a HEAD version to compare)? */
  inRepo(path: string): boolean {
    return !!this.status && relativeTo(path, this.status.root) !== null;
  }
}
