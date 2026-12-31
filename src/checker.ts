import { isWithin } from "./paths";
import { invoke } from "@tauri-apps/api/core";
import { setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { withFixAction } from "./agent/fix";
import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Buffer } from "./editor/buffer";
import type { BufferEvent, TabbedEditor } from "./editor/tabbed";
import { setCompilerSymbols, syntaxDiagnostics, type CompilerSymbols } from "./language/fractal";
import { extractHints, missingArmsAction } from "./language/fractal/match-fixes";
import type { Settings } from "./settings";

/** Pause after typing before checking with the compiler. */
const TYPING_DELAY_MS = 900;
/** Syntax-only checks (no compiler) are cheap, so they run sooner. */
const SYNTAX_DELAY_MS = 300;

interface CompilerDiagnostic {
  /** hint: a performance note. */
  severity: "error" | "warning" | "hint";
  message: string;
  line: number;
  col: number;
  len: number;
  /** The pass that reported it: lexer, parser, analyzer, codegen (JSON output only). */
  stage?: string;
  /** The error code (E0010, W0001); `Fractal explain <code>` says what it means. */
  code?: string;
  /** Related places, e.g. where a name was first defined (`path` when in another file). */
  notes?: { message: string; line: number; col: number; path?: string }[];
}

/** A folder with build_config.json: its files are compiled together. */
export interface ProjectInfo {
  root: string;
  sourceDir: string;
  mainFile: string;
  name: string;
  /** Built with the standard library (`"Std": true`). */
  std: boolean;
  /** What it's built for (`"Architecture"`, e.g. x86_64-intel-win). */
  architecture?: string;
  /** Where the compiler writes the program (`<BuildPath>/intermediate`). */
  buildDir?: string;
  /** Changes when a package is added, removed or fetched (null without packages). */
  packages?: string | null;
}

export interface ProjectCheckResult {
  compiler: string | null;
  problem: string | null;
  failure: string | null;
  /** Every source file checked, with its problems. */
  files: { path: string; diagnostics: CompilerDiagnostic[] }[];
  /** Problems that aren't in a source file (no main file, a broken build_config.json…). */
  general: { severity: "error" | "warning"; message: string }[];
  success: boolean;
  /** Definitions, references and types for every file (compilers with --symbols). */
  symbols?: CompilerSymbols;
}

/** Whether `path` is one of the project's sources. */
export const inProject = (project: ProjectInfo, path: string) =>
  isWithin(path, project.sourceDir) && path !== project.sourceDir && isFractalFile(path);

let openLocation: (path: string, line: number, col: number) => void = () => {};
let explainCode: (code: string) => void = () => {};

/** How to show what an error code means (the code in an issue is a link). */
export function setExplainCode(explain: (code: string) => void) {
  explainCode = explain;
}

/** The error code of a compiler diagnostic (it's at the end of its source: "Fractal analyzer · E0010"). */
export function diagnosticCode(d: Pick<Diagnostic, "source">): string | undefined {
  return /· ([EW]\d{4})$/.exec(d.source ?? "")?.[1];
}

/** How to show a place in another file (notes that point at another file). */
export function setOpenLocation(open: (path: string, line: number, col: number) => void) {
  openLocation = open;
}

interface CheckResult {
  compiler: string | null;
  diagnostics: CompilerDiagnostic[];
  failure: string | null;
  problem: string | null;
  /** Definitions, references and types (compilers with --symbols). */
  symbols?: CompilerSymbols;
}

export interface CheckerStatus {
  /** Path of the compiler that ran; `null` if none is usable; `undefined` before the first check. */
  compiler: string | null | undefined;
  /** Why the last check didn't produce results (e.g. it timed out). */
  failure: string | null;
  /** Why no compiler is usable (not found, or outdated: doesn't report errors). */
  problem: string | null;
  /** When the last check finished. */
  checkedAt: Date | null;
}

export const isFractalFile = (path: string | null) => path !== null && /\.frc$/i.test(path);

/** Position of a 1-based line and a column in `doc` (clamped). */
function positionOf(doc: Text, line: number, col: number) {
  const l = doc.line(Math.min(Math.max(line, 1), doc.lines));
  return Math.min(l.from + col, l.to);
}

/** The message, and each note as "Note: … line N" (the line number jumps there). */
function renderWithNotes(d: CompilerDiagnostic) {
  return (view: EditorView) => {
    const el = document.createElement("span");
    el.className = "cm-diagnostic-with-notes";
    el.append(d.message);
    for (const note of d.notes ?? []) {
      const row = document.createElement("span");
      row.className = "cm-diagnostic-note";
      const link = document.createElement("a");
      link.className = "cm-diagnostic-note-link";
      const elsewhere = note.path;
      link.textContent = elsewhere ? `${elsewhere.slice(elsewhere.lastIndexOf("/") + 1)}, line ${note.line}` : `line ${note.line}`;
      link.title = "Go there";
      link.addEventListener("mousedown", (e) => {
        e.preventDefault();
        if (elsewhere) return openLocation(elsewhere, note.line, note.col);
        const at = positionOf(view.state.doc, note.line, note.col);
        view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
        view.focus();
      });
      row.append(`Note: ${note.message}, `, link);
      el.append(row);
    }
    return el;
  };
}

const errorMessages = (found: CompilerDiagnostic[]) => found.filter((d) => d.severity !== "hint").map((d) => d.message);

export function toDiagnostics(found: CompilerDiagnostic[], doc: Text): Diagnostic[] {
  return found.map((d) => {
    const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
    const from = Math.min(line.from + d.col, line.to);
    const fix = missingArmsAction(d.message, from);
    const code = d.code;
    const actions = [...(fix ? [fix] : []), ...(code ? [{ name: `Explain ${code}`, apply: () => explainCode(code) }] : [])];
    return {
      ...(actions.length ? { actions } : {}),
      from,
      to: Math.min(from + d.len, line.to),
      severity: d.severity,
      message: d.message,
      source: d.severity === "hint" ? "Fractal performance" : (d.stage ? `Fractal ${d.stage}` : "Fractal") + (d.code ? ` · ${d.code}` : ""),
      ...(d.notes?.length ? { renderMessage: renderWithNotes(d) } : {}),
    };
  });
}

/**
 * Checks Fractal buffers with the compiler (via Rust) and shows the issues
 * in the editor: when a file opens or is saved, and — depending on the
 * `fractalDiagnostics` setting — shortly after typing stops. Without a
 * compiler it falls back to syntax errors from the grammar.
 *
 * A file of a project (a folder with build_config.json) is checked with the
 * whole project, the open files' unsaved text included: definitions are
 * shared between its files, so on its own a call into another file would
 * be an error. One project check updates every open file of the project.
 */
export class FractalChecker {
  status: CheckerStatus = { compiler: undefined, failure: null, problem: null, checkedAt: null };
  private timers = new Map<string, number>();
  private running = new Set<string>();
  private again = new Set<string>();
  private projects = new Map<string, Promise<ProjectInfo | null>>();
  private projectRunning = new Set<string>();
  private projectAgain = new Set<string>();
  private projectTimers = new Map<string, number>();
  /** The last project check's symbols (every file of the project). */
  lastSymbols: CompilerSymbols | null = null;

  constructor(
    private editor: TabbedEditor,
    private settings: () => Settings,
    private onStatus: () => void,
    /** A project check finished (every file's problems, for the navigator). */
    private onProjectChecked: (project: ProjectInfo, result: ProjectCheckResult) => void = () => {},
    /** A check finished: its error messages, for a file on its own (project null) or a project. */
    private onMessages: (messages: string[], project: ProjectInfo | null) => void = () => {},
  ) {}

  /** The project a file belongs to (remembered; `forgetProjects` after changes on disk). */
  projectOf(path: string): Promise<ProjectInfo | null> {
    let found = this.projects.get(path);
    if (!found) {
      found = invoke<ProjectInfo | null>("fractal_project", { path }).catch(() => null);
      this.projects.set(path, found);
    }
    return found;
  }

  /** build_config.json files may have changed: look projects up again. */
  forgetProjects() {
    this.projects.clear();
  }

  /** Check a project soon (e.g. for the navigator, with no file of it open). */
  checkProjectSoon(project: ProjectInfo, delay = 0) {
    window.clearTimeout(this.projectTimers.get(project.root));
    this.projectTimers.set(
      project.root,
      window.setTimeout(() => {
        this.projectTimers.delete(project.root);
        void this.checkProject(project);
      }, delay),
    );
  }

  private async checkProject(project: ProjectInfo) {
    const key = project.root;
    if (this.projectRunning.has(key)) {
      this.projectAgain.add(key); // one at a time per project; run again when done
      return;
    }
    this.projectRunning.add(key);
    try {
      const buffers = this.editor.buffers.filter((b) => b.path && inProject(project, b.path));
      const sent = new Map(buffers.map((b) => [b, b.state.doc]));
      const result = await invoke<ProjectCheckResult>("check_fractal_project", {
        root: project.root,
        overlays: buffers.map((b) => ({ path: b.path, text: b.state.doc.toString() })),
      });
      this.status = { compiler: result.compiler, failure: result.failure, problem: result.problem, checkedAt: new Date() };
      if (this.settings().fractalDiagnostics === "off") return;
      if (result.failure) return; // keep the previous issues rather than clearing them
      const byPath = new Map(result.files.map((f) => [f.path, f.diagnostics]));
      for (const [buffer, doc] of sent) {
        // Closed, or edited meanwhile (a newer check is coming).
        if (!this.editor.buffers.includes(buffer) || buffer.state.doc !== doc) continue;
        const diagnostics = result.compiler
          ? toDiagnostics(byPath.get(buffer.path!) ?? [], doc)
          : syntaxDiagnostics(buffer.state);
        buffer.dispatch(setDiagnostics(buffer.state, [...withFixAction(diagnostics), ...extractHints(buffer.state)]));
        buffer.dispatch({ effects: setCompilerSymbols.of({ run: result.symbols ?? null, path: buffer.path }) });
      }
      this.lastSymbols = result.symbols ?? null;
      if (result.compiler) {
        this.onProjectChecked(project, result);
        this.onMessages(result.files.flatMap((f) => errorMessages(f.diagnostics)), project);
      }
    } catch (err) {
      this.status = { ...this.status, failure: String(err) };
    } finally {
      this.onStatus();
      this.projectRunning.delete(key);
      if (this.projectAgain.delete(key)) this.checkProjectSoon(project, TYPING_DELAY_MS);
    }
  }

  handle(buffer: Buffer, event: BufferEvent) {
    if (!isFractalFile(buffer.path)) {
      if (event === "moved") this.clear(buffer); // renamed away from .frc
      return;
    }
    const mode = this.settings().fractalDiagnostics;
    if (mode === "off") return;
    if (event !== "edited") return this.schedule(buffer, 0);
    if (this.status.compiler === null) return this.schedule(buffer, SYNTAX_DELAY_MS);
    if (mode === "whileTyping") this.schedule(buffer, TYPING_DELAY_MS);
  }

  /** Settings changed: check everything again (or clear, if turned off). */
  recheckAll() {
    const off = this.settings().fractalDiagnostics === "off";
    for (const buffer of this.editor.buffers) {
      if (!isFractalFile(buffer.path)) continue;
      if (off) this.clear(buffer);
      else this.schedule(buffer, 0);
    }
  }

  private schedule(buffer: Buffer, delay: number) {
    clearTimeout(this.timers.get(buffer.id));
    this.timers.set(
      buffer.id,
      window.setTimeout(() => {
        this.timers.delete(buffer.id);
        void this.run(buffer);
      }, delay),
    );
  }

  private clear(buffer: Buffer) {
    clearTimeout(this.timers.get(buffer.id));
    buffer.dispatch(setDiagnostics(buffer.state, []));
  }

  private async run(buffer: Buffer) {
    if (this.running.has(buffer.id)) {
      this.again.add(buffer.id); // one at a time per buffer; run again when done
      return;
    }
    this.running.add(buffer.id);
    try {
      const project = buffer.path ? await this.projectOf(buffer.path) : null;
      if (project && this.status.compiler !== null) return void this.checkProject(project);
      const doc = buffer.state.doc;
      const result = await invoke<CheckResult>("check_fractal", { text: doc.toString(), path: buffer.path });
      this.status = { compiler: result.compiler, failure: result.failure, problem: result.problem, checkedAt: new Date() };
      // Closed, edited meanwhile (a newer check is coming), or turned off: drop it.
      if (!this.editor.buffers.includes(buffer) || buffer.state.doc !== doc) return;
      if (this.settings().fractalDiagnostics === "off") return;
      const diagnostics = result.compiler ? toDiagnostics(result.diagnostics, doc) : syntaxDiagnostics(buffer.state);
      if (result.failure) return; // keep the previous issues rather than clearing them
      buffer.dispatch(setDiagnostics(buffer.state, [...withFixAction(diagnostics), ...extractHints(buffer.state)]));
      buffer.dispatch({ effects: setCompilerSymbols.of({ run: result.symbols ?? null, path: buffer.path }) });
      if (result.compiler) this.onMessages(errorMessages(result.diagnostics), null);
    } catch (err) {
      this.status = { ...this.status, failure: String(err) };
      this.onStatus();
    } finally {
      // After applying, so listeners see the new issues (background tabs too).
      this.onStatus();
      this.running.delete(buffer.id);
      if (this.again.delete(buffer.id)) this.schedule(buffer, TYPING_DELAY_MS);
    }
  }
}
