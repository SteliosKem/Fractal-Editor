import { StateField, type EditorState, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";

/**
 * Merge-conflict helpers: git's conflict markers
 *
 *     <<<<<<< HEAD            (current: your branch)
 *     …
 *     ||||||| base            (optional, with merge.conflictStyle=diff3)
 *     …
 *     =======
 *     …                       (incoming)
 *     >>>>>>> other-branch
 *
 * are tinted, and a bar above each conflict offers Accept Current /
 * Accept Incoming / Accept Both / Compare. Choosing is an ordinary edit.
 */

export interface Conflict {
  /** Start of the <<<<<<< line, and end of the >>>>>>> line (including its newline). */
  from: number;
  to: number;
  ours: { from: number; to: number; label: string };
  base: { from: number; to: number } | null;
  theirs: { from: number; to: number; label: string };
  /** Line starts of the marker lines (for styling). */
  markers: number[];
}

/** Find the conflicts in a document (complete ones only). */
export function findConflicts(doc: Text): Conflict[] {
  const out: Conflict[] = [];
  let open: { from: number; label: string; oursFrom: number; baseFrom?: number; oursTo?: number; markers: number[] } | null = null;
  let sep: { theirsFrom: number; baseTo?: number } | null = null;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const text = line.text;
    const next = Math.min(line.to + 1, doc.length);
    if (text.startsWith("<<<<<<<")) {
      open = { from: line.from, label: text.slice(7).trim(), oursFrom: next, markers: [line.from] };
      sep = null;
    } else if (open && !sep && text.startsWith("|||||||")) {
      open.oursTo = line.from;
      open.baseFrom = next;
      open.markers.push(line.from);
    } else if (open && !sep && text.startsWith("=======") && text.trim() === "=======") {
      if (open.oursTo === undefined) open.oursTo = line.from;
      sep = { theirsFrom: next, baseTo: open.baseFrom !== undefined ? line.from : undefined };
      open.markers.push(line.from);
    } else if (open && sep && text.startsWith(">>>>>>>")) {
      open.markers.push(line.from);
      out.push({
        from: open.from,
        to: next === line.to ? line.to : next,
        ours: { from: open.oursFrom, to: open.oursTo!, label: open.label || "Current" },
        base: open.baseFrom !== undefined ? { from: open.baseFrom, to: sep.baseTo! } : null,
        theirs: { from: sep.theirsFrom, to: line.from, label: text.slice(7).trim() || "Incoming" },
        markers: open.markers,
      });
      open = null;
      sep = null;
    }
  }
  return out;
}

/** The text that replaces a conflict for each choice. */
export function resolution(doc: Text, c: Conflict, choice: "ours" | "theirs" | "both"): string {
  const ours = doc.sliceString(c.ours.from, c.ours.to);
  const theirs = doc.sliceString(c.theirs.from, c.theirs.to);
  const text = choice === "ours" ? ours : choice === "theirs" ? theirs : ours + theirs;
  // Keep the newline that followed the >>>>>>> line out of the chosen text's way.
  const endsAtLineEnd = c.to === doc.length && !doc.sliceString(c.to - 1, c.to).endsWith("\n");
  return endsAtLineEnd ? text.replace(/\n$/, "") : text;
}

/** Replace the conflict at `pos` with the chosen side(s). */
export function resolveConflict(view: EditorView, pos: number, choice: "ours" | "theirs" | "both"): boolean {
  const c = view.state.field(conflictField, false)?.find((x) => pos >= x.from && pos <= x.to);
  if (!c) return false;
  view.dispatch({ changes: { from: c.from, to: c.to, insert: resolution(view.state.doc, c, choice) }, userEvent: "input.conflict" });
  return true;
}

/** Number of conflicts left in a state (0 when none or not tracked). */
export function conflictCount(state: EditorState): number {
  return state.field(conflictField, false)?.length ?? 0;
}

const MAX_CHARS = 2_000_000;

const conflictField = StateField.define<Conflict[]>({
  create: (state) => scan(state),
  update: (value, tr) => (tr.docChanged ? scan(tr.state) : value),
});

function scan(state: EditorState): Conflict[] {
  const doc = state.doc;
  if (doc.length > MAX_CHARS) return [];
  // Cheap check first: most files never have markers.
  const iter = doc.iterLines();
  let seen = false;
  for (let r = iter.next(); !r.done; r = iter.next()) {
    if (r.value.startsWith("<<<<<<<")) {
      seen = true;
      break;
    }
  }
  return seen ? findConflicts(doc) : [];
}

class ConflictBar extends WidgetType {
  constructor(
    readonly pos: number,
    readonly index: number,
    readonly total: number,
    readonly ours: string,
    readonly theirs: string,
  ) {
    super();
  }
  eq(o: ConflictBar) {
    return o.pos === this.pos && o.index === this.index && o.total === this.total && o.ours === this.ours && o.theirs === this.theirs;
  }
  toDOM(view: EditorView) {
    const bar = document.createElement("div");
    bar.className = "cm-conflict-bar";
    const label = document.createElement("span");
    label.className = "cm-conflict-label";
    label.textContent = this.total > 1 ? `Merge conflict ${this.index} of ${this.total}` : "Merge conflict";
    bar.append(label);
    const button = (text: string, title: string, run: () => void, kind = "") => {
      const b = document.createElement("button");
      b.className = `cm-conflict-button ${kind}`;
      b.textContent = text;
      b.title = title;
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        run();
      });
      bar.append(b);
    };
    button("Accept Current", `Keep ${this.ours}'s version`, () => resolveConflict(view, this.pos, "ours"), "ours");
    button("Accept Incoming", `Take ${this.theirs}'s version`, () => resolveConflict(view, this.pos, "theirs"), "theirs");
    button("Accept Both", "Keep both, current first", () => resolveConflict(view, this.pos, "both"));
    button("Compare", "Show the two sides side by side", () => {
      const c = view.state.field(conflictField).find((x) => x.from === this.pos);
      if (!c) return;
      const doc = view.state.doc;
      window.dispatchEvent(
        new CustomEvent("conflict-compare", {
          detail: {
            ours: doc.sliceString(c.ours.from, c.ours.to),
            theirs: doc.sliceString(c.theirs.from, c.theirs.to),
            oursLabel: c.ours.label,
            theirsLabel: c.theirs.label,
          },
        }),
      );
    });
    return bar;
  }
  ignoreEvent() {
    return true;
  }
}

const conflictDecorations = EditorView.decorations.compute([conflictField], (state): DecorationSet => {
  const conflicts = state.field(conflictField);
  if (!conflicts.length) return Decoration.none;
  const doc = state.doc;
  const ranges: Range<Decoration>[] = [];
  const lines = (from: number, to: number, cls: string) => {
    if (to <= from) return;
    for (let pos = from; pos < to; ) {
      const line = doc.lineAt(pos);
      ranges.push(Decoration.line({ class: cls }).range(line.from));
      pos = line.to + 1;
    }
  };
  conflicts.forEach((c, i) => {
    ranges.push(
      Decoration.widget({
        widget: new ConflictBar(c.from, i + 1, conflicts.length, c.ours.label, c.theirs.label),
        block: true,
        side: -1,
      }).range(c.from),
    );
    for (const m of c.markers) ranges.push(Decoration.line({ class: "cm-conflict-marker" }).range(m));
    lines(c.ours.from, c.ours.to, "cm-conflict-ours");
    if (c.base) lines(c.base.from, c.base.to, "cm-conflict-base");
    lines(c.theirs.from, c.theirs.to, "cm-conflict-theirs");
  });
  return Decoration.set(ranges, true);
});

/** Conflict tinting and actions; part of every editor (cheap when there are no markers). */
export function conflictHelpers(): Extension {
  return [conflictField, conflictDecorations];
}
