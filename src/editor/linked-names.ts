import { Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, type DecorationSet } from "@codemirror/view";

/**
 * Names edited together (Edit All in Scope across files): the occurrences in
 * one buffer, kept in step with its edits. Typing at either end of a name
 * extends it, and a name deleted down to nothing keeps its place, so the
 * ranges always cover the current text of each occurrence. In the buffer
 * being typed in, moving the cursor off every name or pressing Escape ends
 * it there; the app mirrors the text into the other buffers.
 */

export interface LinkedRange {
  from: number;
  to: number;
}

interface Value {
  ranges: LinkedRange[];
  /** The buffer the user types in (the others follow it). */
  source: boolean;
}

/** Start (ranges) or end (null) linked names in a buffer. */
export const setLinkedNames = StateEffect.define<{ ranges: LinkedRange[]; source: boolean } | null>();

const mark = Decoration.mark({ class: "cm-linked-name" });

export const linkedNamesField = StateField.define<Value | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setLinkedNames)) return e.value && { ranges: [...e.value.ranges].sort((a, b) => a.from - b.from), source: e.value.source };
    }
    if (!value) return null;
    let ranges = value.ranges;
    if (tr.docChanged) {
      ranges = ranges.map((r) => {
        const from = tr.changes.mapPos(r.from, -1);
        return { from, to: Math.max(from, tr.changes.mapPos(r.to, 1)) };
      });
    }
    // In the buffer being typed in, leaving the names ends it.
    if (value.source && tr.selection) {
      const head = tr.state.selection.main.head;
      if (!ranges.some((r) => head >= r.from && head <= r.to)) return null;
    }
    return ranges === value.ranges ? value : { ...value, ranges };
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value): DecorationSet =>
      value ? Decoration.set(value.ranges.filter((r) => r.to > r.from).map((r) => mark.range(r.from, r.to))) : Decoration.none,
    ),
});

/** The linked names in a view's state (null when none). */
export function linkedNames(state: EditorState): Value | null {
  return state.field(linkedNamesField, false) ?? null;
}

const theme = EditorView.baseTheme({
  ".cm-linked-name": { outline: "1px solid var(--accent, #0a84ff)", borderRadius: "2px" },
});

/** Escape ends linked editing (before Escape's usual "back to one cursor"). */
const escape = Prec.highest(keymap.of([
  {
    key: "Escape",
    run: (view) => {
      if (!view.state.field(linkedNamesField, false)) return false;
      view.dispatch({ effects: setLinkedNames.of(null) });
      return false; // let Escape also do its usual thing (e.g. back to one cursor)
    },
  },
]));

export function linkedNamesExtension(): Extension {
  return [linkedNamesField, theme, escape];
}
