import { Compartment, RangeSet, StateEffect, StateField, Text, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, type DecorationSet } from "@codemirror/view";
import { Chunk } from "@codemirror/merge";
import type { Buffer } from "./buffer";

/**
 * Git change bars beside the line numbers: green for added lines, blue for
 * changed ones, a red wedge where lines were deleted — compared with the
 * file in HEAD. Clicking a bar shows the old text with a Revert button.
 */

/** Holds the gutter in every tab's state (empty: not in a repository / untracked). */
export const gitCompartment = new Compartment();

/** Don't diff files bigger than this on every keystroke. */
const MAX_DIFF_CHARS = 2_000_000;

interface GitDiff {
  base: Text;
  chunks: readonly Chunk[];
}

const setBase = StateEffect.define<Text>();
/** Open the old-text peek for the chunk starting at this position (or close: null). */
const setPeek = StateEffect.define<number | null>();

const diffField = StateField.define<GitDiff | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setBase)) return { base: e.value, chunks: build(e.value, tr.state.doc) };
    }
    if (value && tr.docChanged) return { base: value.base, chunks: build(value.base, tr.state.doc) };
    return value;
  },
});

function build(base: Text, doc: Text): readonly Chunk[] {
  if (base.length + doc.length > MAX_DIFF_CHARS) return [];
  return Chunk.build(base, doc);
}

export type LineChange = "added" | "modified" | "deleted";

/** The changed lines of a document (1-based), for tests and the gutter. */
export function lineChanges(state: EditorState): { line: number; kind: LineChange }[] {
  const diff = state.field(diffField, false);
  if (!diff) return [];
  const out: { line: number; kind: LineChange }[] = [];
  for (const chunk of diff.chunks) {
    const { first, last, kind } = span(state.doc, chunk);
    for (let line = first; line <= last; line++) out.push({ line, kind });
  }
  return out;
}

/** The lines a chunk covers in the current document, and what kind of change it is. */
function span(doc: Text, chunk: Chunk) {
  const inserted = chunk.toB > chunk.fromB;
  const removed = chunk.toA > chunk.fromA;
  const kind: LineChange = inserted && removed ? "modified" : inserted ? "added" : "deleted";
  const first = doc.lineAt(Math.min(chunk.fromB, doc.length)).number;
  const last = inserted ? doc.lineAt(Math.max(chunk.fromB, Math.min(chunk.toB, doc.length) - 1)).number : first;
  return { first, last, kind };
}

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: LineChange) {
    super();
  }
  eq(other: ChangeMarker) {
    return other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-git-${this.kind}`;
    el.title =
      this.kind === "deleted"
        ? "Lines deleted here — click to see them"
        : `${this.kind === "added" ? "Added" : "Changed"} since the last commit — click to compare`;
    return el;
  }
}

const markers = { added: new ChangeMarker("added"), modified: new ChangeMarker("modified"), deleted: new ChangeMarker("deleted") };

/** The chunk at a position (for clicks on its bar). */
function chunkAt(state: EditorState, pos: number): Chunk | undefined {
  const diff = state.field(diffField, false);
  const line = state.doc.lineAt(pos).number;
  return diff?.chunks.find((c) => {
    const { first, last } = span(state.doc, c);
    return line >= first && line <= last;
  });
}

const peekField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPeek)) return e.value;
    if (value !== null && tr.docChanged) return null; // positions moved: close it
    return value;
  },
});

class PeekWidget extends WidgetType {
  constructor(
    readonly old: string,
    readonly kind: LineChange,
    readonly from: number,
  ) {
    super();
  }
  eq(other: PeekWidget) {
    return other.old === this.old && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("div");
    box.className = "cm-git-peek";
    const head = document.createElement("div");
    head.className = "cm-git-peek-head";
    const title = document.createElement("span");
    title.textContent =
      this.kind === "added" ? "Added since the last commit" : this.kind === "deleted" ? "Deleted lines" : "Before (last commit)";
    const revert = document.createElement("button");
    revert.textContent = this.kind === "added" ? "Remove" : "Revert";
    revert.title = "Put this back as it is in the last commit";
    revert.addEventListener("mousedown", (e) => {
      e.preventDefault();
      revertChunkAt(view, this.from);
    });
    const compare = document.createElement("button");
    compare.textContent = "Compare";
    compare.title = "Show the whole file side by side with the last commit";
    compare.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ effects: setPeek.of(null) });
      window.dispatchEvent(new CustomEvent("git-compare"));
    });
    const close = document.createElement("button");
    close.textContent = "Close";
    close.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ effects: setPeek.of(null) });
    });
    head.append(title, compare, revert, close);
    box.append(head);
    if (this.old) {
      const pre = document.createElement("pre");
      pre.className = "cm-git-peek-old";
      pre.textContent = this.old.replace(/\n$/, "");
      box.append(pre);
    }
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

const peekDecorations = EditorView.decorations.compute([peekField, diffField], (state): DecorationSet => {
  const at = state.field(peekField);
  const diff = state.field(diffField, false);
  const chunk = at === null || !diff ? undefined : chunkAt(state, at);
  if (!chunk || !diff) return Decoration.none;
  const { last, kind } = span(state.doc, chunk);
  const old = diff.base.sliceString(chunk.fromA, Math.min(chunk.toA, diff.base.length));
  const line = state.doc.line(last);
  return Decoration.set([
    Decoration.widget({ widget: new PeekWidget(old, kind, chunk.fromB), block: true, side: 1 }).range(line.to),
  ]);
});

/** Put the chunk at `pos` back as it is in HEAD (an ordinary, undoable edit). */
export function revertChunkAt(view: EditorView, pos: number): boolean {
  const diff = view.state.field(diffField, false);
  const chunk = diff && chunkAt(view.state, pos);
  if (!diff || !chunk) return false;
  const doc = view.state.doc;
  view.dispatch({
    changes: {
      from: chunk.fromB,
      to: Math.min(chunk.toB, doc.length),
      insert: diff.base.sliceString(chunk.fromA, Math.min(chunk.toA, diff.base.length)),
    },
    effects: setPeek.of(null),
  });
  return true;
}

const changeGutter = gutter({
  class: "cm-git-gutter",
  markers(view) {
    const diff = view.state.field(diffField, false);
    if (!diff) return RangeSet.empty;
    const doc = view.state.doc;
    const ranges = [];
    for (const chunk of diff.chunks) {
      const { first, last, kind } = span(doc, chunk);
      for (let n = first; n <= last; n++) ranges.push(markers[kind].range(doc.line(n).from));
    }
    return RangeSet.of(ranges, true);
  },
  domEventHandlers: {
    mousedown(view, line) {
      const chunk = chunkAt(view.state, line.from);
      if (!chunk) return false;
      const open = view.state.field(peekField) !== null && chunkAt(view.state, view.state.field(peekField)!) === chunk;
      view.dispatch({ effects: setPeek.of(open ? null : chunk.fromB) });
      return true;
    },
  },
});

export function gitExtension(base: string): Extension {
  return [diffField.init((state) => ({ base: Text.of(base.split("\n")), chunks: build(Text.of(base.split("\n")), state.doc) })), peekField, peekDecorations, changeGutter];
}

/** Compare `buffer` with `base` (its HEAD text), or stop comparing (null). */
export function setGitBase(buffer: Buffer, base: string | null) {
  const current = buffer.state.field(diffField, false);
  if (base === null) {
    if (current) buffer.dispatch({ effects: gitCompartment.reconfigure([]) });
    return;
  }
  if (current) {
    if (current.base.toString() !== base) buffer.dispatch({ effects: setBase.of(Text.of(base.split("\n"))) });
  } else {
    buffer.dispatch({ effects: gitCompartment.reconfigure(gitExtension(base)) });
  }
}
