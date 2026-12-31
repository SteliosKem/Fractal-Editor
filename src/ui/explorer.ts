import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, drawSelection, type DecorationSet } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { searchKeymap } from "@codemirror/search";
import { syntaxHighlighting } from "@codemirror/language";
import type { Buffer } from "../editor/buffer";
import { baseTheme, xcodeHighlight } from "../editor/theme";
import { findBar } from "../editor/findbar";
import { nasm } from "../language/nasm";
import { asmFunctions, functionAt, functionDefinition, irFunctions, irLanguage, irWithRegisters, lineChunks, sourceLineAt, type Block } from "../explorer/map";
import { icons } from "./icons";

/** What `fractal_explore` returns. */
export interface ExploreResult {
  compiler: string | null;
  problem: string | null;
  failure: string | null;
  success: boolean;
  asm: string | null;
  ir: string | null;
  registers: string | null;
  diagnostics: { severity: "error" | "warning"; message: string; line: number }[];
  /** How the compiler's line markers name this file. */
  markerFile?: string | null;
  /** The first error in another file of the project, when this one has none. */
  elsewhere?: string | null;
}

/** What the compiler does with the code: each can be turned off in the bar. */
export interface ExploreOptions {
  optimize: boolean;
  regalloc: boolean;
  boundsChecks: boolean;
  contracts: boolean;
}

export interface ExplorerDeps {
  /** The main editor's file. */
  active(): Buffer | null;
  explore(text: string, path: string | null, options: ExploreOptions): Promise<ExploreResult>;
  /** Put the main editor's cursor at `pos` in `buffer` (clicking a function in the output). */
  reveal(buffer: Buffer, pos: number): void;
  /** The function a file's top-level code compiles to: `main` (main file) or one named after the file. */
  fileFunction(path: string | null): string | null;
  /** The pane opened or closed. */
  visibilityChanged(open: boolean): void;
}

type View = "asm" | "ir";

/** Pause after typing before compiling again. */
const DELAY_MS = 700;
const VIEW_KEY = "explorerView";
/** Where each option is remembered, and its button. */
const OPTIONS: Record<keyof ExploreOptions, { key: string; button: string }> = {
  optimize: { key: "explorerOptimize", button: "explorer-optimize" },
  regalloc: { key: "explorerRegalloc", button: "explorer-regalloc" },
  boundsChecks: { key: "explorerBounds", button: "explorer-bounds" },
  contracts: { key: "explorerContracts", button: "explorer-contracts" },
};

const $ = (id: string) => document.getElementById(id)!;

// ---------- Highlighting the cursor's function and line ----------

/** The cursor's function (light) and its line's chunks (stronger). */
interface Current {
  fn: Block | null;
  lines: Block[];
}

const setCurrent = StateEffect.define<Current>();

const currentLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCurrent)) value = blockDecorations(tr.state.doc, e.value);
    return tr.docChanged ? Decoration.none : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const functionLine = Decoration.line({ class: "cm-explorer-function" });
const currentLine = Decoration.line({ class: "cm-explorer-current" });

function blockDecorations(doc: Text, current: Current): DecorationSet {
  const marked = new Map<number, Decoration>();
  const mark = (block: Block, decoration: Decoration) => {
    for (let n = Math.max(1, block.from); n <= Math.min(block.to, doc.lines); n++) marked.set(n, decoration);
  };
  if (current.fn) mark(current.fn, functionLine);
  for (const block of current.lines) mark(block, currentLine);
  const builder = new RangeSetBuilder<Decoration>();
  for (const n of [...marked.keys()].sort((a, b) => a - b)) builder.add(doc.line(n).from, doc.line(n).from, marked.get(n)!);
  return builder.finish();
}

/**
 * The Compiler Explorer (View › Compiler Explorer, ⌥⌘E): the assembly or the
 * IR the compiler makes from the open Fractal file, rebuilt as you type. The
 * function the cursor is in is highlighted in the output, and the
 * instructions for the cursor's line more strongly (from the compiler's
 * `; line N` markers); clicking an instruction goes to its source line.
 */
export class CompilerExplorer {
  private readonly pane = $("explorer-pane");
  private readonly note = $("explorer-note");
  private readonly status = $("explorer-status");
  /** The read-only output view, made the first time there's output to show. */
  private outputView: EditorView | null = null;
  private view: View = localStorage.getItem(VIEW_KEY) === "ir" ? "ir" : "asm";
  private readonly options: ExploreOptions = { optimize: true, regalloc: true, boundsChecks: true, contracts: true };
  /** The last result that compiled, for the buffer it came from. */
  private last: { buffer: Buffer; result: ExploreResult } | null = null;
  /** The doc the shown (or pending) result is for. */
  private requested: { buffer: Buffer; doc: Text } | null = null;
  /** The latest result, compiled or not. */
  private latest: ExploreResult | null = null;
  private compiling = false;
  private timer: number | undefined;
  private generation = 0;
  private blocks = new Map<string, Block>();
  /** Source line -> output chunks, from the compiler's `; line N` markers. */
  private chunks = new Map<number, Block[]>();
  /** What's highlighted: "function|line". */
  private currentKey: string | null = null;

  constructor(private readonly deps: ExplorerDeps) {
    for (const button of document.querySelectorAll<HTMLButtonElement>("#explorer-views button")) {
      button.addEventListener("click", () => {
        this.view = button.dataset.view as View;
        localStorage.setItem(VIEW_KEY, this.view);
        this.render();
      });
    }
    for (const [name, { key, button: id }] of Object.entries(OPTIONS) as [keyof ExploreOptions, { key: string; button: string }][]) {
      const button = $(id);
      this.options[name] = localStorage.getItem(key) !== "off";
      button.classList.toggle("on", this.options[name]);
      button.addEventListener("click", () => {
        this.options[name] = !this.options[name];
        localStorage.setItem(key, this.options[name] ? "on" : "off");
        button.classList.toggle("on", this.options[name]);
        this.compileSoon(0);
      });
    }
    $("explorer-close").innerHTML = icons.close;
    $("explorer-close").addEventListener("click", () => this.toggle(false));
  }

  private get output(): EditorView {
    if (!this.outputView) {
      this.outputView = new EditorView({ parent: $("explorer-body"), state: this.outputState("", []) });
      this.outputView.dom.addEventListener("mousedown", (e) => this.clickedOutput(e));
    }
    return this.outputView;
  }

  get isOpen() {
    return !this.pane.hidden;
  }

  toggle(open = !this.isOpen) {
    if (open === this.isOpen) return;
    this.pane.hidden = !open;
    this.deps.visibilityChanged(open);
    if (open) {
      this.requested = null;
      this.sync();
    } else {
      clearTimeout(this.timer);
      this.generation++;
    }
  }

  /** The main editor changed (text, selection or file): recompile or re-highlight. */
  sync() {
    if (!this.isOpen) return;
    const buffer = this.deps.active();
    if (!buffer || !isFractal(buffer.path)) {
      this.requested = null;
      this.render();
      return;
    }
    const r = this.requested;
    if (!r || r.buffer !== buffer) {
      if (r && r.buffer !== buffer) this.latest = null;
      this.compileSoon(0);
    }
    else if (r.doc !== buffer.state.doc) this.compileSoon(DELAY_MS);
    this.highlightCurrent();
  }

  private compileSoon(delay: number) {
    clearTimeout(this.timer);
    const buffer = this.deps.active();
    if (!buffer || !isFractal(buffer.path)) return this.render();
    this.requested = { buffer, doc: buffer.state.doc };
    this.compiling = true;
    this.renderStatus();
    this.timer = window.setTimeout(() => void this.compile(buffer), delay);
  }

  private async compile(buffer: Buffer) {
    const generation = ++this.generation;
    const doc = buffer.state.doc;
    let result: ExploreResult;
    try {
      result = await this.deps.explore(doc.toString(), buffer.path, { ...this.options });
    } catch (e) {
      result = { compiler: null, problem: null, failure: String(e), success: false, asm: null, ir: null, registers: null, diagnostics: [] };
    }
    if (generation !== this.generation || !this.isOpen) return; // a newer compile started, or closed
    if (result.success) this.last = { buffer, result };
    this.latest = result;
    this.compiling = false;
    this.render();
  }

  private renderStatus() {
    const failed = this.latest && !this.latest.success ? this.latest : null;
    const errors = failed ? failed.diagnostics.filter((d) => d.severity === "error").length : 0;
    const elsewhere = !errors && !!failed?.elsewhere;
    this.status.className = this.compiling || (!errors && !elsewhere) ? "" : "error";
    this.status.textContent = this.compiling
      ? "Compiling…"
      : errors
        ? errors === 1
          ? "1 error"
          : `${errors} errors`
        : elsewhere
          ? "Error in another file"
          : "";
  }

  // ---------- Rendering ----------

  private render() {
    for (const button of document.querySelectorAll<HTMLButtonElement>("#explorer-views button")) {
      button.classList.toggle("on", button.dataset.view === this.view);
    }
    const buffer = this.deps.active();
    if (!buffer || !isFractal(buffer.path)) {
      this.compiling = false;
      this.latest = null;
      this.renderStatus();
      return this.show(null, "Open a Fractal file (.frc) to see what it compiles to.");
    }
    this.renderStatus();
    const latest = this.latest;
    if (!latest) return this.show(null, null);
    if (latest.problem) return this.show(null, latest.problem);
    if (latest.failure) return this.show(null, latest.failure);

    const last = this.last?.buffer === buffer ? this.last.result : null;
    let note: string | null = null;
    if (!latest.success) {
      const errors = latest.diagnostics.filter((d) => d.severity === "error");
      const first = errors[0];
      const what = first
        ? `Line ${first.line}: ${first.message}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ""}`
        : latest.elsewhere
          ? `The project doesn't compile: ${latest.elsewhere}`
          : "It doesn't compile.";
      note = last ? `${what} — showing the last version that compiled.` : what;
    }
    const shown = latest.success ? latest : last;
    this.pane.classList.toggle("stale", !latest.success && !!last);
    if (!shown) return this.show(null, note);
    if (this.view === "asm") this.show(shown.asm ?? "", note, "asm");
    else if (shown.ir) this.show(irWithRegisters(shown.ir, shown.registers), note, "ir");
    else this.show(null, "This compiler doesn't print its IR (it needs a version with -v IR output).");
  }

  private shownKey = "";

  private show(text: string | null, note: string | null, kind?: View) {
    this.note.hidden = !note;
    this.note.textContent = note ?? "";
    $("explorer-body").hidden = text === null;
    if (text === null) return;
    // The same output (a project's) reads differently from each of its files.
    const markerFile = (this.latest?.success ? this.latest : this.last?.result)?.markerFile ?? null;
    const key = `${kind}\n${markerFile}\n${text}`;
    if (key !== this.shownKey) {
      this.shownKey = key;
      const scroll = this.output.scrollDOM.scrollTop;
      this.output.setState(this.outputState(text, kind === "ir" ? [irLanguage] : [nasm()]));
      this.output.scrollDOM.scrollTop = scroll;
      this.blocks = kind === "ir" ? irFunctions(text) : asmFunctions(text);
      this.chunks = lineChunks(text, markerFile);
      this.currentKey = null;
    }
    this.highlightCurrent();
  }

  private outputState(text: string, language: Extension[]) {
    return EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        drawSelection(),
        EditorState.readOnly.of(true),
        keymap.of([...defaultKeymap, ...searchKeymap]),
        findBar(),
        baseTheme,
        syntaxHighlighting(xcodeHighlight),
        currentLines,
        language,
      ],
    });
  }

  /**
   * Highlight the output of the function the cursor is in, and more strongly
   * the instructions for the cursor's line (with a compiler that writes line
   * markers), bringing them into view.
   */
  private highlightCurrent() {
    const buffer = this.deps.active();
    if (!buffer || $("explorer-body").hidden || !this.outputView) return;
    const head = buffer.state.selection.main.head;
    const name = functionAt(buffer.state, head, this.deps.fileFunction(buffer.path));
    const sourceLine = buffer.state.doc.lineAt(head).number;
    const key = `${name}|${sourceLine}`;
    if (key === this.currentKey) return;
    const sameFunction = this.currentKey?.startsWith(`${name}|`) ?? false;
    this.currentKey = key;
    const fn = name ? (this.blocks.get(name) ?? null) : null;
    const lines = this.chunks.get(sourceLine) ?? [];
    const effects: StateEffect<unknown>[] = [setCurrent.of({ fn, lines })];
    const doc = this.output.state.doc;
    if (lines.length && lines[0].from <= doc.lines) {
      // Within a function, scroll only as far as needed.
      const at = doc.line(lines[0].from).from;
      effects.push(EditorView.scrollIntoView(at, sameFunction ? { y: "nearest", yMargin: 24 } : { y: "start", yMargin: 24 }));
    } else if (fn && fn.from <= doc.lines && !sameFunction) {
      effects.push(EditorView.scrollIntoView(doc.line(fn.from).from, { y: "start", yMargin: 24 }));
    }
    this.output.dispatch({ effects });
  }

  /**
   * Clicking an instruction puts the editor's cursor on the source line it
   * came from; without line markers, on its function's definition.
   */
  private clickedOutput(e: MouseEvent) {
    const pos = this.output.posAtCoords({ x: e.clientX, y: e.clientY });
    const buffer = this.deps.active();
    if (pos === null || !buffer) return;
    const line = this.output.state.doc.lineAt(pos).number;
    const source = sourceLineAt(this.chunks, line);
    if (source !== null && source <= buffer.state.doc.lines) {
      const target = buffer.state.doc.line(source);
      return this.deps.reveal(buffer, target.from + (/^\s*/.exec(target.text)?.[0].length ?? 0));
    }
    for (const [name, block] of this.blocks) {
      if (line < block.from || line > block.to) continue;
      const at = functionDefinition(buffer.state, name, this.deps.fileFunction(buffer.path));
      if (at !== null) this.deps.reveal(buffer, at);
      return;
    }
  }
}

const isFractal = (path: string | null) => path !== null && /\.frc$/i.test(path);
