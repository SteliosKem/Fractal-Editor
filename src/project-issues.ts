import { invoke } from "@tauri-apps/api/core";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { forEachDiagnostic } from "@codemirror/lint";
import { fractal, syntaxDiagnostics } from "./language/fractal";
import type { Buffer } from "./editor/buffer";
import type { Settings } from "./settings";
import { diagnosticCode, inProject, type ProjectCheckResult, type ProjectInfo } from "./checker";

export interface IssueCount {
  errors: number;
  warnings: number;
}

/** One problem, wherever it is (1-based line, 0-based column). */
export interface ProjectIssue {
  severity: "error" | "warning";
  message: string;
  line: number;
  col: number;
  /** The compiler's error code (E0010), which `Fractal explain` explains. */
  code?: string;
}

interface CheckResult {
  compiler: string | null;
  diagnostics: { severity: string; message: string; line: number; col: number; code?: string }[];
  failure: string | null;
}

const isProblem = (s: string): s is "error" | "warning" => s === "error" || s === "warning";

function countOf(issues: ProjectIssue[]): IssueCount {
  return countSeverities(issues.map((i) => i.severity));
}

export interface ProjectIssuesDeps {
  root(): string | null;
  buffers(): Buffer[];
  settings(): Settings;
  read(path: string): Promise<string | null>;
  /** Counts changed (redraw the navigator). */
  changed(): void;
  /** The Fractal project the workspace is (its files are checked together), if any. */
  project(): ProjectInfo | null;
  /** Ask for a check of the whole project (its results come back through `projectChecked`). */
  checkProject(project: ProjectInfo): void;
}

const MAX_FILES = 300;
const isFractal = (path: string | null): path is string => !!path && /\.frc$/i.test(path);

/** Count errors and warnings by severity. */
export function countSeverities(severities: string[]): IssueCount {
  let errors = 0;
  let warnings = 0;
  for (const s of severities) {
    if (s === "error") errors++;
    else if (s === "warning") warnings++;
  }
  return { errors, warnings };
}

/** Add a file's count to every folder above it (up to `root`). */
export function folderTotals(files: Map<string, IssueCount>, root: string): Map<string, IssueCount> {
  const out = new Map<string, IssueCount>();
  for (const [path, count] of files) {
    if (!count.errors && !count.warnings) continue;
    for (let dir = path.slice(0, path.lastIndexOf("/")); dir.length >= root.length && dir.startsWith(root); dir = dir.slice(0, dir.lastIndexOf("/"))) {
      const total = out.get(dir) ?? { errors: 0, warnings: 0 };
      total.errors += count.errors;
      total.warnings += count.warnings;
      out.set(dir, total);
      if (dir === root) break;
    }
  }
  return out;
}

/**
 * Errors and warnings per file for the navigator. Open files use their live
 * results (the editor's checks). In a Fractal project, one check of the whole
 * project gives every file's problems; other .frc files are checked in the
 * background — one at a time, and only when their text changed.
 */
export class ProjectIssues {
  /** Background results for files that aren't open. */
  private closed = new Map<string, { text: string; issues: ProjectIssue[] }>();
  /** The last project check: every source file's problems, plus build_config.json's. */
  private fromProject = new Map<string, ProjectIssue[]>();
  /** Every file's problems (open files from the editor, others from the background). */
  private issues = new Map<string, ProjectIssue[]>();
  private files = new Map<string, IssueCount>();
  private folders = new Map<string, IssueCount>();
  private signature = "";
  private timer: number | undefined;
  private generation = 0;

  constructor(private readonly deps: ProjectIssuesDeps) {}

  count(path: string, isDir: boolean): IssueCount | null {
    const c = (isDir ? this.folders : this.files).get(path);
    return c && (c.errors || c.warnings) ? c : null;
  }

  /** Files with problems and their problems (in line order), files sorted by path. */
  all(): { path: string; issues: ProjectIssue[] }[] {
    return [...this.issues]
      .filter(([, list]) => list.length)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, issues]) => ({ path, issues: [...issues].sort((x, y) => x.line - y.line || x.col - y.col) }));
  }

  /** The whole project's errors and warnings. */
  totals(): IssueCount {
    let errors = 0;
    let warnings = 0;
    for (const c of this.files.values()) {
      errors += c.errors;
      warnings += c.warnings;
    }
    return { errors, warnings };
  }

  /** Re-read the open files' problems and recombine (cheap; call on editor changes). */
  update() {
    const issues = new Map<string, ProjectIssue[]>();
    for (const [path, entry] of this.closed) issues.set(path, entry.issues);
    for (const [path, list] of this.fromProject) issues.set(path, list);
    for (const buffer of this.deps.buffers()) {
      if (!isFractal(buffer.path)) continue;
      const list: ProjectIssue[] = [];
      const doc = buffer.state.doc;
      forEachDiagnostic(buffer.state, (d, from) => {
        if (!isProblem(d.severity)) return;
        const line = doc.lineAt(Math.min(from, doc.length));
        const code = diagnosticCode(d);
        list.push({ severity: d.severity, message: d.message, line: line.number, col: from - line.from, ...(code ? { code } : {}) });
      });
      issues.set(buffer.path, list);
    }
    const signature = [...issues]
      .map(([p, list]) => `${p}:${list.map((i) => `${i.severity}${i.line}:${i.col}${i.code ?? ""}${i.message}`).join(",")}`)
      .join("|");
    if (signature === this.signature) return;
    this.signature = signature;
    this.issues = issues;
    const files = new Map<string, IssueCount>();
    for (const [path, list] of issues) files.set(path, countOf(list));
    this.files = files;
    const root = this.deps.root();
    this.folders = root ? folderTotals(files, root) : new Map();
    this.deps.changed();
  }

  /** A project check finished: take every file's problems from it. */
  projectChecked(project: ProjectInfo, result: ProjectCheckResult) {
    if (this.deps.project()?.root !== project.root) return;
    const next = new Map<string, ProjectIssue[]>();
    for (const file of result.files) {
      next.set(
        file.path,
        file.diagnostics
          .filter((d) => isProblem(d.severity))
          .map((d) => ({ severity: d.severity, message: d.message, line: d.line, col: d.col, ...(d.code ? { code: d.code } : {}) })),
      );
    }
    // Problems outside the sources (no main file, a bad build_config.json) go on the config file.
    const general = result.general.map((g) => ({ severity: g.severity, message: g.message, line: 1, col: 0 }));
    if (general.length) next.set(`${project.root}/build_config.json`, general);
    this.fromProject = next;
    this.update();
  }

  /** Check the workspace's closed files soon (after edits on disk, a new folder, settings…). */
  scanSoon(delay = 800) {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.scan(), delay);
  }

  private async scan() {
    const generation = ++this.generation;
    const root = this.deps.root();
    if (!root || this.deps.settings().fractalDiagnostics === "off") {
      this.closed.clear();
      this.fromProject.clear();
      return this.update();
    }
    const project = this.deps.project();
    if (project) this.deps.checkProject(project);
    else this.fromProject.clear();
    const paths = await invoke<string[]>("workspace_files", { extension: "frc", limit: MAX_FILES }).catch(() => []);
    const open = new Set(this.deps.buffers().map((b) => b.path));
    // A project's sources come from the project check.
    const keep = new Set(paths.filter((p) => !open.has(p) && !(project && inProject(project, p))));
    for (const path of [...this.closed.keys()]) if (!keep.has(path)) this.closed.delete(path);
    for (const path of keep) {
      if (generation !== this.generation) return; // a newer scan started
      const text = await this.deps.read(path);
      if (text === null) {
        this.closed.delete(path);
        continue;
      }
      if (this.closed.get(path)?.text === text) continue;
      const issues = await this.check(path, text);
      if (generation !== this.generation) return;
      this.closed.set(path, { text, issues });
      this.update(); // show results as they arrive
    }
    this.update();
  }

  /** The compiler's problems, or (without a usable compiler) syntax errors from the grammar. */
  private async check(path: string, text: string): Promise<ProjectIssue[]> {
    const result = await invoke<CheckResult>("check_fractal", { text, path }).catch(() => null);
    if (result?.compiler && !result.failure) {
      return result.diagnostics
        .filter((d) => isProblem(d.severity))
        .map((d) => ({ severity: d.severity as "error" | "warning", message: d.message, line: d.line, col: d.col, ...(d.code ? { code: d.code } : {}) }));
    }
    const state = EditorState.create({ doc: text, extensions: fractal() });
    ensureSyntaxTree(state, state.doc.length, 2000);
    return syntaxDiagnostics(state)
      .filter((d) => isProblem(d.severity))
      .map((d) => {
        const line = state.doc.lineAt(d.from);
        return { severity: d.severity as "error" | "warning", message: d.message, line: line.number, col: d.from - line.from };
      });
  }
}
