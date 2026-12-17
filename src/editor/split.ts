import { Annotation, EditorState, type Extension, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Buffer } from "./buffer";

/** Marks changes copied between the split view and its buffer (so they aren't echoed back). */
const mirrored = Annotation.define<boolean>();

export interface SplitDeps {
  /** Extensions for a buffer's text (base, settings, language). */
  extensions(buffer: Buffer): Extension[];
  /** Something to show in the header changed (buffer, dirty state). */
  changed(): void;
}

/**
 * The second editor (View › Split Editor): its own view and selection on
 * any open buffer — the same one as the main editor included. Edits in
 * either are copied to the other, so the buffer stays the one source of
 * truth for saving, dirty state and checking.
 */
export class SplitPane {
  view: EditorView | null = null;
  buffer: Buffer | null = null;
  private unlisten: (() => void) | null = null;

  constructor(
    private readonly parent: HTMLElement,
    private readonly deps: SplitDeps,
  ) {}

  get isOpen() {
    return !!this.view;
  }

  /** Show `buffer` in the split (opening it if needed). */
  show(buffer: Buffer) {
    this.detach();
    this.buffer = buffer;
    const state = EditorState.create({
      doc: buffer.state.doc,
      selection: buffer.state.selection,
      extensions: [this.deps.extensions(buffer), EditorView.updateListener.of((u) => this.onUpdate(u.transactions))],
    });
    if (this.view) this.view.setState(state);
    else this.view = new EditorView({ state, parent: this.parent });
    const listener = (tr: Transaction) => {
      if (tr.annotation(mirrored) || !this.view) return;
      this.view.dispatch({ changes: tr.changes, annotations: mirrored.of(true) });
    };
    buffer.listeners.add(listener);
    this.unlisten = () => buffer.listeners.delete(listener);
    this.deps.changed();
  }

  /** Settings changed: rebuild with the same text and selection. */
  reconfigure() {
    if (this.buffer && this.view) {
      const scroll = this.view.scrollDOM.scrollTop;
      const selection = this.view.state.selection;
      this.show(this.buffer);
      this.view?.dispatch({ selection });
      if (this.view) this.view.scrollDOM.scrollTop = scroll;
    }
  }

  close() {
    this.detach();
    this.view?.destroy();
    this.view = null;
    this.buffer = null;
    this.deps.changed();
  }

  private detach() {
    this.unlisten?.();
    this.unlisten = null;
  }

  private onUpdate(transactions: readonly Transaction[]) {
    const buffer = this.buffer;
    if (!buffer) return;
    let edited = false;
    for (const tr of transactions) {
      if (!tr.docChanged || tr.annotation(mirrored)) continue;
      buffer.dispatch({ changes: tr.changes, annotations: mirrored.of(true) });
      edited = true;
    }
    if (edited) this.deps.changed();
  }
}
