import { RangeSet, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, type DecorationSet } from "@codemirror/view";

/**
 * Breakpoints (Xcode-style blue tabs in the gutter) and the line the
 * program is stopped on. A breakpoint is kept per line and follows edits;
 * clicking the gutter, or ⌘\, toggles it.
 */

class BreakpointMarker extends GutterMarker {
  constructor(readonly verified: boolean) {
    super();
  }
  eq(other: BreakpointMarker) {
    return other.verified === this.verified;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = this.verified ? "cm-breakpoint" : "cm-breakpoint unverified";
    el.title = this.verified ? "Breakpoint (click to remove)" : "Breakpoint (the debugger couldn't place it here)";
    return el;
  }
}

const marker = new BreakpointMarker(true);
/** Sizes the gutter; draws nothing. */
const spacer = new (class extends GutterMarker {
  toDOM() {
    return document.createElement("div");
  }
})();
const unverifiedMarker = new BreakpointMarker(false);

/** Toggle the breakpoint on the line at `pos`. */
export const toggleBreakpointEffect = StateEffect.define<number>();
/** Replace every breakpoint (e.g. restoring them). Positions are line starts. */
export const setBreakpointsEffect = StateEffect.define<number[]>();
/** Lines (1-based) the debugger couldn't place a breakpoint on. */
export const setUnverifiedEffect = StateEffect.define<number[]>();

interface Value {
  set: RangeSet<GutterMarker>;
  unverified: Set<number>;
}

function build(state: EditorState, starts: number[], unverified: Set<number>): RangeSet<GutterMarker> {
  const builder = new RangeSetBuilder<GutterMarker>();
  for (const at of [...new Set(starts)].sort((a, b) => a - b)) {
    if (at > state.doc.length) continue;
    const line = state.doc.lineAt(at);
    builder.add(line.from, line.from, unverified.has(line.number) ? unverifiedMarker : marker);
  }
  return builder.finish();
}

function starts(set: RangeSet<GutterMarker>): number[] {
  const out: number[] = [];
  set.between(0, Number.MAX_SAFE_INTEGER, (from) => void out.push(from));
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
        set = has ? set.update({ filter: (from) => from !== line.from }) : build(tr.state, [...starts(set), line.from], unverified);
      } else if (e.is(setBreakpointsEffect)) {
        set = build(tr.state, e.value, unverified);
      } else if (e.is(setUnverifiedEffect)) {
        unverified = new Set(e.value);
        set = build(tr.state, starts(set), unverified);
      }
    }
    return set === value.set && unverified === value.unverified ? value : { set, unverified };
  },
});

/** The 1-based lines with a breakpoint. */
export function breakpointLines(state: EditorState): number[] {
  const value = state.field(breakpointField, false);
  if (!value) return [];
  return [...new Set(starts(value.set).map((from) => state.doc.lineAt(from).number))];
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

/** Called with the new state whenever a buffer's breakpoints change (or move with edits). */
export function onBreakpointsChanged(listener: (state: EditorState) => void) {
  changedListener = listener;
}

const notify = EditorView.updateListener.of((u) => {
  const before = u.startState.field(breakpointField, false);
  const after = u.state.field(breakpointField, false);
  if (!after || before === after) return;
  // Only real changes: toggles, and edits that moved a breakpoint to another line.
  const lines = (s: EditorState) => breakpointLines(s).join(",");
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
        mousedown(view, line) {
          view.dispatch({ effects: toggleBreakpointEffect.of(line.from) });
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
