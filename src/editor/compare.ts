import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { MergeView, getChunks, goToNextChunk, goToPreviousChunk } from "@codemirror/merge";
import { baseExtensions, configExtensions } from "./setup";
import { languageFor, loadLanguage } from "../language";
import type { Buffer } from "./buffer";
import type { Settings } from "../settings";
import { icon } from "../ui/icons";

/**
 * Side-by-side comparison (Xcode's "Compare with…"): the file as last
 * committed on the left (read-only) and the working copy on the right,
 * scrolled together. The right side edits the open buffer itself, and the
 * arrows between them copy a change back from the commit.
 */
export interface CompareDeps {
  settings(): Settings;
  /** The comparison closed (Done, Esc, or another tab). */
  closed(): void;
}

export interface CompareOptions {
  /** Controls for the bar, before Done (e.g. which version to compare with). */
  tools?: HTMLElement[];
  /** What the arrows between the sides say they do. */
  revertTitle?: string;
  /** Put the cursor in the working copy (default). */
  focus?: boolean;
}

export class CompareView {
  private merge: MergeView | null = null;
  private buffer: Buffer | null = null;
  private readonly body: HTMLElement;
  private readonly title: HTMLElement;
  private readonly count: HTMLElement;
  private readonly tools: HTMLElement;
  private readonly language = new Compartment();
  /** Set while copying edits between the right side and the buffer (so they aren't echoed back). */
  private syncing = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly deps: CompareDeps,
  ) {
    const bar = document.createElement("div");
    bar.className = "compare-bar";
    this.title = document.createElement("div");
    this.title.className = "compare-title";
    this.count = document.createElement("span");
    this.count.className = "compare-count";
    this.tools = document.createElement("span");
    this.tools.className = "compare-tools";
    const prev = navButton("Previous Change", true, () => this.go(-1));
    const next = navButton("Next Change", false, () => this.go(1));
    const done = document.createElement("button");
    done.className = "compare-done";
    done.textContent = "Done";
    done.title = "Close the comparison (Esc)";
    done.addEventListener("click", () => this.close());
    bar.append(this.title, this.count, prev, next, this.tools, done);
    this.body = document.createElement("div");
    this.body.className = "compare-body";
    el.append(bar, this.body);
    el.hidden = true;
  }

  /** The buffer being compared, if the comparison is showing. */
  get active(): Buffer | null {
    return this.merge ? this.buffer : null;
  }

  get isOpen(): boolean {
    return !!this.merge;
  }

  /** The tab the comparison was opened over (it closes when another one shows). */
  shownOver: Buffer | null = null;

  /**
   * Compare two fixed texts, both read-only (e.g. a file before and after a
   * past commit). `path` picks the language.
   */
  openTexts(path: string, left: string, right: string, labels: { left: string; right: string }, over: Buffer | null) {
    this.close(false);
    this.buffer = null;
    this.shownOver = over;
    const readOnly = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
    const shared = (): Extension[] => [
      baseExtensions(),
      configExtensions(this.deps.settings(), false),
      this.language.of(languageFor(path)),
      keymap.of([{ key: "Escape", run: () => (this.close(), true) }]),
      readOnly,
    ];
    this.merge = new MergeView({
      a: { doc: left, extensions: shared() },
      b: { doc: right, extensions: [shared(), EditorView.updateListener.of(() => this.updateCount())] },
      parent: this.body,
      highlightChanges: true,
      gutter: true,
    });
    this.titleFor(labels);
    this.el.hidden = false;
    this.updateCount();
    void loadLanguage(path).then((ext) => {
      if (!ext || !this.merge) return;
      for (const view of [this.merge.a, this.merge.b]) view.dispatch({ effects: this.language.reconfigure(ext) });
    });
    requestAnimationFrame(() => {
      if (this.merge) goToNextChunk(this.merge.b);
      this.merge?.b.focus();
    });
  }

  open(buffer: Buffer, base: string, labels: { left: string; right: string }, options: CompareOptions = {}) {
    this.close(false);
    this.tools.replaceChildren(...(options.tools ?? []));
    this.buffer = buffer;
    this.shownOver = buffer;
    const settings = this.deps.settings();
    const shared = (): Extension[] => [
      baseExtensions(),
      configExtensions(settings, false),
      this.language.of(languageFor(buffer.path)),
      keymap.of([{ key: "Escape", run: () => (this.close(), true) }]),
    ];
    this.merge = new MergeView({
      a: {
        doc: base,
        extensions: [shared(), EditorState.readOnly.of(true), EditorView.editable.of(false)],
      },
      b: {
        doc: buffer.state.doc,
        selection: buffer.state.selection,
        extensions: [
          shared(),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && this.buffer && !this.syncing) {
              this.syncing = true;
              this.buffer.dispatch({ changes: u.changes });
              this.syncing = false;
            }
            this.updateCount();
          }),
        ],
      },
      parent: this.body,
      revertControls: "a-to-b",
      renderRevertControl: () => {
        const b = document.createElement("button");
        b.className = "compare-revert";
        b.title = options.revertTitle ?? "Put this back as in the last commit";
        b.textContent = "→";
        return b;
      },
      highlightChanges: true,
      gutter: true,
    });
    this.titleFor(labels);
    this.el.hidden = false;
    this.updateCount();
    // Other languages arrive a moment later.
    void loadLanguage(buffer.path).then((ext) => {
      if (!ext || !this.merge || this.buffer !== buffer) return;
      for (const view of [this.merge.a, this.merge.b]) view.dispatch({ effects: this.language.reconfigure(ext) });
    });
    requestAnimationFrame(() => {
      if (this.merge) goToNextChunk(this.merge.b); // start at the first change
      if (options.focus !== false) this.merge?.b.focus();
    });
  }

  /** The buffer changed some other way (e.g. reloaded from disk): show it. */
  syncFromBuffer() {
    if (!this.merge || !this.buffer || this.syncing) return;
    const text = this.buffer.state.doc.toString();
    const b = this.merge.b;
    if (b.state.doc.toString() === text) return;
    this.syncing = true;
    b.dispatch({ changes: { from: 0, to: b.state.doc.length, insert: text } });
    this.syncing = false;
  }

  close(notify = true) {
    if (!this.merge) return;
    this.merge.destroy();
    this.merge = null;
    this.body.replaceChildren();
    this.tools.replaceChildren();
    this.el.hidden = true;
    if (notify) this.deps.closed();
  }

  private go(dir: 1 | -1) {
    if (!this.merge) return;
    (dir > 0 ? goToNextChunk : goToPreviousChunk)(this.merge.b);
    this.merge.b.focus();
  }

  private updateCount() {
    const n = this.merge ? (getChunks(this.merge.b.state)?.chunks.length ?? 0) : 0;
    this.count.textContent = n === 0 ? "No changes" : `${n} ${n === 1 ? "change" : "changes"}`;
  }

  private titleFor({ left, right }: { left: string; right: string }) {
    this.title.replaceChildren();
    const l = document.createElement("span");
    l.className = "compare-side";
    l.textContent = left;
    const r = document.createElement("span");
    r.className = "compare-side";
    r.textContent = right;
    const arrow = document.createElement("span");
    arrow.className = "compare-arrow";
    arrow.textContent = "↔";
    this.title.append(l, arrow, r);
  }
}

function navButton(title: string, back: boolean, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "compare-nav" + (back ? " back" : "");
  b.title = title;
  b.append(icon("chevron"));
  b.addEventListener("click", run);
  return b;
}
