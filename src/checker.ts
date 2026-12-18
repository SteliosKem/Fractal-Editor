import { invoke } from "@tauri-apps/api/core";
import { setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { withFixAction } from "./agent/fix";
import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Buffer } from "./editor/buffer";
import type { BufferEvent, TabbedEditor } from "./editor/tabbed";
import { syntaxDiagnostics } from "./language/fractal";
import type { Settings } from "./settings";

/** Pause after typing before checking with the compiler. */
const TYPING_DELAY_MS = 900;
/** Syntax-only checks (no compiler) are cheap, so they run sooner. */
const SYNTAX_DELAY_MS = 300;

interface CompilerDiagnostic {
  severity: "error" | "warning";
  message: string;
  line: number;
  col: number;
  len: number;
  /** The pass that reported it: lexer, parser, analyzer, codegen (JSON output only). */
  stage?: string;
  /** Related places in the file, e.g. where a name was first defined. */
  notes?: { message: string; line: number; col: number }[];
}

interface CheckResult {
  compiler: string | null;
  diagnostics: CompilerDiagnostic[];
  failure: string | null;
  problem: string | null;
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
      link.textContent = `line ${note.line}`;
      link.title = "Go there";
      link.addEventListener("mousedown", (e) => {
        e.preventDefault();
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

export function toDiagnostics(found: CompilerDiagnostic[], doc: Text): Diagnostic[] {
  return found.map((d) => {
    const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
    const from = Math.min(line.from + d.col, line.to);
    return {
      from,
      to: Math.min(from + d.len, line.to),
      severity: d.severity,
      message: d.message,
      source: d.stage ? `Fractal ${d.stage}` : "Fractal",
      ...(d.notes?.length ? { renderMessage: renderWithNotes(d) } : {}),
    };
  });
}

/**
 * Checks Fractal buffers with the compiler (via Rust) and shows the issues
 * in the editor: when a file opens or is saved, and — depending on the
 * `fractalDiagnostics` setting — shortly after typing stops. Without a
 * compiler it falls back to syntax errors from the grammar.
 */
export class FractalChecker {
  status: CheckerStatus = { compiler: undefined, failure: null, problem: null, checkedAt: null };
  private timers = new Map<string, number>();
  private running = new Set<string>();
  private again = new Set<string>();

  constructor(
    private editor: TabbedEditor,
    private settings: () => Settings,
    private onStatus: () => void,
  ) {}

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
      const doc = buffer.state.doc;
      const result = await invoke<CheckResult>("check_fractal", { text: doc.toString(), path: buffer.path });
      this.status = { compiler: result.compiler, failure: result.failure, problem: result.problem, checkedAt: new Date() };
      // Closed, edited meanwhile (a newer check is coming), or turned off: drop it.
      if (!this.editor.buffers.includes(buffer) || buffer.state.doc !== doc) return;
      if (this.settings().fractalDiagnostics === "off") return;
      const diagnostics = result.compiler ? toDiagnostics(result.diagnostics, doc) : syntaxDiagnostics(buffer.state);
      if (result.failure) return; // keep the previous issues rather than clearing them
      buffer.dispatch(setDiagnostics(buffer.state, withFixAction(diagnostics)));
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
