import { RangeSet, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, type DecorationSet } from "@codemirror/view";

/**
 * Breakpoints (Xcode-style blue tabs in the gutter) and the line the
 * program is stopped on. A breakpoint is kept per line and follows edits;
 * clicking the gutter, or ⌘\, toggles it. A breakpoint may have a
 * condition (it stops only when that holds) or a log message (a logpoint:
 * it prints and goes on), and be ignored the first N times it's hit;
 * right-click the gutter to set them.
 */

/** What a breakpoint does besides stopping (both evaluated by the editor; see expressions.ts). */
export interface BreakpointOptions {
  /** Stop only when this holds, e.g. `i == 3`. */
  condition?: string;
  /** A logpoint: print this (`{expression}` replaced by its value) and don't stop. */
  log?: string;
  /** Go on the first this many times it's hit (with its condition holding), as Xcode's "Ignore N times". */
  ignore?: number;
}

/** A breakpoint at a position (a line start), with its options. */
export interface BreakpointSpec extends BreakpointOptions {
  from: number;
}

/** A breakpoint as stored and sent to the debugger: a 1-based line, with its options. */
export interface BreakpointLine extends BreakpointOptions {
  line: number;
}

const clean = (o: BreakpointOptions): BreakpointOptions => ({
  ...(o.condition?.trim() ? { condition: o.condition.trim() } : {}),
  ...(o.log?.trim() ? { log: o.log.trim() } : {}),
  ...(o.ignore && o.ignore > 0 ? { ignore: Math.floor(o.ignore) } : {}),
});

class BreakpointMarker extends GutterMarker {
  constructor(
    readonly verified: boolean,
    readonly options: BreakpointOptions = {},
  ) {
    super();
  }
  eq(other: BreakpointMarker) {
    return (
      other.verified === this.verified &&
      other.options.condition === this.options.condition &&
      other.options.log === this.options.log &&
      other.options.ignore === this.options.ignore
    );
  }
  toDOM() {
    const el = document.createElement("div");
    const { condition, log, ignore } = this.options;
    el.className = "cm-breakpoint" + (this.verified ? "" : " unverified") + (log ? " logpoint" : condition || ignore ? " conditional" : "");
    const what = log ? `Logpoint: ${log}` : condition ? `Breakpoint when ${condition}` : "Breakpoint";
    const skip = ignore ? `, ignored the first ${ignore === 1 ? "time" : `${ignore} times`}` : "";
    el.title = this.verified
      ? `${what}${log && condition ? ` (when ${condition})` : ""}${skip}\nClick to remove, right-click to edit.`
      : `${what} (the debugger couldn't place it here)`;
    return el;
  }
}

/** Sizes the gutter; draws nothing. */
const spacer = new (class extends GutterMarker {
  toDOM() {
    return document.createElement("div");
  }
})();

/** Toggle the breakpoint on the line at `pos`. */
export const toggleBreakpointEffect = StateEffect.define<number>();
/** Replace every breakpoint (e.g. restoring them). Positions are line starts. */
export const setBreakpointsEffect = StateEffect.define<(number | BreakpointSpec)[]>();
/** Set the options of the breakpoint on the line at `from` (adding one if there's none). */
export const setBreakpointOptionsEffect = StateEffect.define<BreakpointSpec>();
/** Lines (1-based) the debugger couldn't place a breakpoint on. */
export const setUnverifiedEffect = StateEffect.define<number[]>();

interface Value {
  set: RangeSet<GutterMarker>;
  unverified: Set<number>;
}

function build(state: EditorState, specs: BreakpointSpec[], unverified: Set<number>): RangeSet<GutterMarker> {
  const builder = new RangeSetBuilder<GutterMarker>();
  const byLine = new Map<number, BreakpointSpec>();
  for (const spec of specs) {
    if (spec.from > state.doc.length) continue;
    byLine.set(state.doc.lineAt(spec.from).from, spec);
  }
  for (const [from, spec] of [...byLine].sort((a, b) => a[0] - b[0])) {
    const line = state.doc.lineAt(from);
    builder.add(from, from, new BreakpointMarker(!unverified.has(line.number), clean(spec)));
  }
  return builder.finish();
}

function specs(set: RangeSet<GutterMarker>): BreakpointSpec[] {
  const out: BreakpointSpec[] = [];
  set.between(0, Number.MAX_SAFE_INTEGER, (from, _to, marker) => void out.push({ from, ...(marker as BreakpointMarker).options }));
  return out;
}

export const breakpointField = StateField.define<Value>({
  create: () => ({ set: RangeSet.empty, unverified: new Set() }),
  update(value, tr) {
    let set = value.set.map(tr.changes);
    let unverified = value.unverified;
    for (const e of tr.effects) {
      if (e.is(toggleBreakpointEffect)) {
        const line = tr.state.doc.lineAt(e.value);
        let has = false;
        set.between(line.from, line.from, () => void (has = true));
        set = has ? set.update({ filter: (from) => from !== line.from }) : build(tr.state, [...specs(set), { from: line.from }], unverified);
      } else if (e.is(setBreakpointsEffect)) {
        set = build(tr.state, e.value.map((v) => (typeof v === "number" ? { from: v } : v)), unverified);
      } else if (e.is(setBreakpointOptionsEffect)) {
        const from = tr.state.doc.lineAt(e.value.from).from;
        set = build(tr.state, [...specs(set).filter((s) => s.from !== from), { ...e.value, from }], unverified);
      } else if (e.is(setUnverifiedEffect)) {
        unverified = new Set(e.value);
        set = build(tr.state, specs(set), unverified);
      }
    }
    return set === value.set && unverified === value.unverified ? value : { set, unverified };
  },
});

/** The 1-based lines with a breakpoint. */
export function breakpointLines(state: EditorState): number[] {
  return breakpointsOf(state).map((b) => b.line);
}

/** Every breakpoint: its 1-based line and options. */
export function breakpointsOf(state: EditorState): BreakpointLine[] {
  const value = state.field(breakpointField, false);
  if (!value) return [];
  const out = new Map<number, BreakpointLine>();
  for (const { from, ...options } of specs(value.set)) {
    const line = state.doc.lineAt(from).number;
    out.set(line, { line, ...options });
  }
  return [...out.values()];
}

/** The breakpoint on the line at `pos`, if there is one. */
export function breakpointAt(state: EditorState, pos: number): BreakpointLine | null {
  const line = state.doc.lineAt(pos).number;
  return breakpointsOf(state).find((b) => b.line === line) ?? null;
}

// ---------- The execution point ----------

/** The line the program is stopped on in this file (1-based), or null. */
export const setExecutionLine = StateEffect.define<number | null>();

const executionLine = Decoration.line({ class: "cm-execution-line" });

const executionField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setExecutionLine)) {
        if (e.value === null || e.value > tr.state.doc.lines) return Decoration.none;
        return Decoration.set(executionLine.range(tr.state.doc.line(e.value).from));
      }
    }
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

const executionMarker = new (class extends GutterMarker {
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-execution-arrow";
    return el;
  }
})();

const theme = EditorView.baseTheme({
  ".cm-breakpoint-gutter": { width: "18px", cursor: "default" },
  ".cm-breakpoint-gutter .cm-gutterElement": { position: "relative" },
  ".cm-breakpoint": {
    position: "absolute",
    left: "1px",
    right: "0",
    top: "1px",
    bottom: "1px",
    background: "#2f7bf6",
    clipPath: "polygon(0 0, 72% 0, 100% 50%, 72% 100%, 0 100%)",
    borderRadius: "2px 0 0 2px",
  },
  ".cm-breakpoint.unverified": { background: "color-mix(in srgb, #2f7bf6 40%, transparent)" },
  // A condition: a white dot in the tab. A logpoint: purple, as it doesn't stop.
  ".cm-breakpoint.conditional::after": {
    content: '""',
    position: "absolute",
    left: "5px",
    top: "calc(50% - 2px)",
    width: "4px",
    height: "4px",
    borderRadius: "50%",
    background: "white",
  },
  ".cm-breakpoint.logpoint": { background: "#a259ff" },
  ".cm-breakpoint.logpoint.unverified": { background: "color-mix(in srgb, #a259ff 40%, transparent)" },
  // Over the current-line highlight too.
  ".cm-line.cm-execution-line, .cm-line.cm-execution-line.cm-activeLine": {
    background: "color-mix(in srgb, #34c759 22%, transparent)",
  },
  ".cm-execution-arrow": {
    position: "absolute",
    left: "1px",
    right: "0",
    top: "2px",
    bottom: "2px",
    background: "#34c759",
    clipPath: "polygon(0 0, 65% 0, 100% 50%, 65% 100%, 0 100%)",
    zIndex: "1", // over the line's breakpoint
  },
});

let changedListener: (state: EditorState) => void = () => {};
let menuListener: (view: EditorView, pos: number) => void = () => {};

/** Called when the gutter is right-clicked, with the line's start (to edit a breakpoint there). */
export function onBreakpointMenu(listener: (view: EditorView, pos: number) => void) {
  menuListener = listener;
}

/** Called with the new state whenever a buffer's breakpoints change (or move with edits). */
export function onBreakpointsChanged(listener: (state: EditorState) => void) {
  changedListener = listener;
}

const notify = EditorView.updateListener.of((u) => {
  const before = u.startState.field(breakpointField, false);
  const after = u.state.field(breakpointField, false);
  if (!after || before === after) return;
  // Only real changes: toggles, options, and edits that moved a breakpoint to another line.
  const lines = (s: EditorState) => JSON.stringify(breakpointsOf(s));
  if (!before || lines(u.startState) !== lines(u.state) || before.set !== after.set) changedListener(u.state);
});

/** The breakpoint gutter (click toggles) and the execution point. */
export function breakpoints(): Extension {
  return [
    breakpointField,
    notify,
    executionField,
    gutter({
      class: "cm-breakpoint-gutter",
      markers: (view) => {
        const set = view.state.field(breakpointField).set;
        const exec = view.state.field(executionField);
        if (!exec.size) return set;
        // The arrow is drawn over any breakpoint on that line (both stay).
        const arrowAt = exec.iter().from;
        return set.update({ add: [executionMarker.range(arrowAt)], sort: true });
      },
      initialSpacer: () => spacer,
      renderEmptyElements: true, // every line can be clicked
      domEventHandlers: {
        mousedown(view, line, event) {
          if ((event as MouseEvent).button !== 0) return false;
          view.dispatch({ effects: toggleBreakpointEffect.of(line.from) });
          return true;
        },
        contextmenu(view, line, event) {
          event.preventDefault();
          menuListener(view, line.from);
          return true;
        },
      },
    }),
    theme,
  ];
}

/** Toggle Breakpoint (⌘\): on the cursor's line. */
export function toggleBreakpoint(view: EditorView): boolean {
  if (!view.state.field(breakpointField, false)) return false;
  view.dispatch({ effects: toggleBreakpointEffect.of(view.state.selection.main.head) });
  return true;
}
