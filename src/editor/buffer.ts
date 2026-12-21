import { Compartment, EditorState, StateEffect, Text, type Transaction, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { message } from "@tauri-apps/plugin-dialog";
import { languageFor, loadLanguage } from "../language";
import { formatChange } from "./format";
import { pickFileToSave, writeFile, type Encoding, type LineEnding, type LoadedFile } from "../fs";
import type { Snapshot } from "../recovery";
import type { Settings } from "../settings";

export const baseName = (path: string | null) =>
  path ? path.split(/[\\/]/).filter(Boolean).pop()! : "Untitled";

export const defaultLineEnding: LineEnding = navigator.userAgent.includes("Windows") ? "crlf" : "lf";

/** What a buffer needs from the editor that hosts it. */
export interface BufferHost {
  readonly view: EditorView;
  readonly language: Compartment;
  readonly settings: Settings;
  isActive(buffer: Buffer): boolean;
  createState(text: string, path: string | null, large: boolean): EditorState;
  /** Something visible about a buffer changed (name, dirty, status…). */
  changed(): void;
  /** A buffer's path changed (Save As). */
  pathChanged(buffer: Buffer): void;
  /** A background buffer's text changed (the visible one is reported by the view). */
  edited(buffer: Buffer): void;
  /** A buffer was written to disk. */
  saved(buffer: Buffer): void;
}

/**
 * One open document (a tab): its EditorState plus the file it belongs to
 * and how that file is stored on disk. The active buffer's state lives in
 * the shared EditorView and is mirrored back into `state` on every update.
 */
export class Buffer {
  /** Stable for the life of the tab (used for crash-recovery snapshots). */
  readonly id: string = crypto.randomUUID();
  path: string | null;
  encoding: Encoding;
  lineEnding: LineEnding;
  /** The file was deleted or moved away by another program. */
  missingOnDisk = false;
  /** Transient status ("Saved", "Reloaded"); cleared by the next edit. */
  note: string | null = null;
  state: EditorState;
  /** Scroll position to restore when the tab is shown again. */
  scroll: StateEffect<unknown> | null = null;

  /** Very large file: opened with expensive editor features turned off. */
  readonly large: boolean;
  /** A picture (src/ui/image-view.ts): no text, never edited or saved. */
  readonly image: boolean;
  /** Counts the times the picture changed on disk. */
  revision = 0;

  private saved: Text;
  private savedLineEnding: LineEnding;
  private untitledName: string;
  /** The last write, so that two of them (a save during an auto-save) don't overlap. */
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    private host: BufferHost,
    path: string | null,
    file: LoadedFile | null,
    options: {
      /** "Untitled", "Untitled 2"… for buffers without a path. */
      untitledName?: string;
      /** Opened with expensive features off (see configExtensions). */
      large?: boolean;
      /** A picture, not text. */
      image?: boolean;
    } = {},
  ) {
    this.path = path;
    this.untitledName = options.untitledName ?? "Untitled";
    this.large = options.large ?? false;
    this.image = options.image ?? false;
    this.encoding = file?.encoding ?? "utf8";
    this.lineEnding = this.savedLineEnding = file?.line_ending ?? defaultLineEnding;
    this.state = host.createState(file?.text ?? "", path, this.large);
    this.saved = this.state.doc;
    this.loadLanguage();
  }

  /** Set the language for the current path (and fetch a fuller one if there is one). */
  private applyLanguage() {
    this.dispatch({ effects: this.host.language.reconfigure(this.large ? [] : languageFor(this.path)) });
    this.loadLanguage();
  }

  /** Languages other than Fractal and NASM arrive a moment later (lazy-loaded). */
  private loadLanguage() {
    const path = this.path;
    if (this.large || !path) return;
    void loadLanguage(path)
      .then((language) => {
        if (language && this.path === path) this.dispatch({ effects: this.host.language.reconfigure(language) });
      })
      .catch((err) => console.warn(`Couldn't load highlighting for ${path}:`, err));
  }

  get name() {
    return this.path ? baseName(this.path) : this.untitledName;
  }

  /** The buffer differs from what was last read from or written to disk. */
  get hasEdits() {
    return !this.image && (!this.state.doc.eq(this.saved) || this.lineEnding !== this.savedLineEnding);
  }

  /** Closing now would lose something. */
  get dirty() {
    return this.hasEdits || (this.missingOnDisk && !this.image);
  }

  /** Told about every change to the text (e.g. a split view showing this buffer too). */
  readonly listeners = new Set<(tr: Transaction) => void>();

  /** Report transactions applied to this buffer (by the host for the visible one). */
  notify(transactions: readonly Transaction[]) {
    if (!this.listeners.size) return;
    for (const tr of transactions) if (tr.docChanged) for (const l of this.listeners) l(tr);
  }

  /** Apply a transaction, whether or not this buffer is the one on screen. */
  dispatch(spec: TransactionSpec) {
    if (this.host.isActive(this)) return this.host.view.dispatch(spec);
    const tr = this.state.update(spec);
    this.state = tr.state;
    if (tr.docChanged) {
      this.host.edited(this);
      this.notify([tr]);
    }
  }

  /**
   * Replace the contents with a newer version from disk. Only the changed
   * range is replaced, so the cursor and scroll position stay put, and the
   * reload is undoable.
   */
  reloadFromDisk(file: LoadedFile) {
    this.setText(file.text);
    this.encoding = file.encoding;
    this.lineEnding = this.savedLineEnding = file.line_ending;
    this.saved = this.state.doc;
    this.missingOnDisk = false;
    this.note = "Reloaded";
    this.host.changed();
  }

  /** The picture changed on disk. */
  reloadImage() {
    this.revision++;
    this.missingOnDisk = false;
    this.note = "Reloaded";
    this.host.changed();
  }

  /** Change the text to `next` as one undoable edit of only the part that differs. */
  setText(next: string) {
    const current = this.state.doc.toString();
    let start = 0;
    const max = Math.min(current.length, next.length);
    while (start < max && current.charCodeAt(start) === next.charCodeAt(start)) start++;
    let endCurrent = current.length;
    let endNext = next.length;
    while (
      endCurrent > start &&
      endNext > start &&
      current.charCodeAt(endCurrent - 1) === next.charCodeAt(endNext - 1)
    ) {
      endCurrent--;
      endNext--;
    }
    if (start !== endCurrent || start !== endNext) {
      this.dispatch({ changes: { from: start, to: endCurrent, insert: next.slice(start, endNext) } });
    }
  }

  /**
   * Apply unsaved text from a crash-recovery snapshot on top of what's
   * loaded (the disk version). It's a normal edit, so undo goes back.
   */
  restore(snapshot: Snapshot, missingOnDisk: boolean) {
    this.missingOnDisk = missingOnDisk;
    this.encoding = snapshot.encoding;
    this.lineEnding = snapshot.line_ending;
    const doc = this.state.doc;
    if (doc.toString() !== snapshot.text) {
      this.dispatch({ changes: { from: 0, to: doc.length, insert: snapshot.text } });
    }
    this.note = "Restored";
    this.host.changed();
  }

  /** The file was renamed or moved (not by saving): follow it. */
  moveTo(path: string) {
    this.path = path;
    this.applyLanguage();
    this.host.changed();
  }

  setMissingOnDisk(missing: boolean) {
    this.missingOnDisk = missing;
    this.host.changed();
  }

  toggleLineEnding() {
    this.lineEnding = this.lineEnding === "crlf" ? "lf" : "crlf";
    this.host.changed();
  }

  /** Save to the current path, or prompt for one. Returns false if cancelled. */
  async save(): Promise<boolean> {
    if (this.image) return true;
    return this.path ? this.saveTo(this.path) : this.saveAs();
  }

  /** Save by itself: the text as it is (no formatting or trimming mid-typing). */
  async autoSave(): Promise<boolean> {
    if (!this.path || !this.hasEdits || this.missingOnDisk) return false;
    return this.saveTo(this.path, true);
  }

  async saveAs(): Promise<boolean> {
    if (this.image) return false;
    const path = await pickFileToSave(this.path ?? this.untitledName);
    if (!path) return false;
    await this.saveTo(path);
    this.applyLanguage();
    return true;
  }

  /**
   * Ask what to do with unsaved changes before closing. Resolves to true if
   * it's OK to proceed (saved or discarded), false if the user cancelled.
   */
  async confirmClose(): Promise<boolean> {
    if (this.host.settings.autoSave !== "off") await this.autoSave().catch(() => false); // or else ask
    if (!this.dirty) return true;
    const choice = await message(
      `Do you want to save the changes you made to "${this.name}"?\n\nYour changes will be lost if you don't save them.`,
      { title: "Unsaved Changes", kind: "warning", buttons: { yes: "Save", no: "Don't Save", cancel: "Cancel" } },
    );
    if (choice === "Save" || choice === "Yes") return this.save();
    return choice === "Don't Save" || choice === "No";
  }

  /** Apply the on-save settings (format, trim trailing whitespace, final newline) as an edit. */
  private prepareForSave() {
    const { trimTrailingWhitespace, insertFinalNewline, formatOnSave } = this.host.settings;
    if (formatOnSave && !this.large) {
      const format = formatChange(this.state);
      if (format) this.dispatch(format);
    }
    const doc = this.state.doc;
    const changes: { from: number; to?: number; insert?: string }[] = [];
    if (trimTrailingWhitespace) {
      for (let n = 1; n <= doc.lines; n++) {
        const line = doc.line(n);
        const trailing = /[ \t]+$/.exec(line.text);
        if (trailing) changes.push({ from: line.from + trailing.index, to: line.to });
      }
    }
    if (insertFinalNewline && doc.length > 0 && doc.sliceString(doc.length - 1) !== "\n") {
      changes.push({ from: doc.length, insert: "\n" });
    }
    if (changes.length) this.dispatch({ changes });
  }

  private saveTo(path: string, auto = false): Promise<boolean> {
    const save = this.writing.then(() => this.write(path, auto));
    this.writing = save.catch(() => {});
    return save;
  }

  private async write(path: string, auto: boolean): Promise<boolean> {
    if (!auto) this.prepareForSave();
    const snapshot = this.state.doc;
    const lineEnding = this.lineEnding;
    await writeFile(path, snapshot.toString(), this.encoding, lineEnding, auto);
    const moved = path !== this.path;
    this.path = path;
    this.saved = snapshot;
    this.savedLineEnding = lineEnding;
    this.missingOnDisk = false;
    this.note = auto ? "Auto-Saved" : "Saved";
    if (moved) this.host.pathChanged(this);
    this.host.saved(this);
    this.host.changed();
    return true;
  }
}
