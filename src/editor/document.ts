import { Compartment, EditorState, Text } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";
import { message } from "@tauri-apps/plugin-dialog";
import { coreExtensions } from "./setup";
import { languageFor } from "../language";
import type { Snapshot } from "../recovery";
import {
  pickFileToSave,
  watchFile,
  writeFile,
  type Encoding,
  type LineEnding,
  type LoadedFile,
} from "../fs";

export const baseName = (path: string | null) =>
  path ? path.split(/[\\/]/).filter(Boolean).pop()! : "Untitled";

const defaultLineEnding: LineEnding = navigator.userAgent.includes("Windows") ? "crlf" : "lf";

/**
 * The single open buffer: an EditorView plus the file it belongs to and how
 * that file is stored on disk. When tabs arrive, this becomes one
 * EditorState per tab swapped into the view.
 */
export class DocumentEditor {
  readonly view: EditorView;
  /** Identifies the loaded buffer (e.g. for crash-recovery snapshots); new on every load. */
  id: string = crypto.randomUUID();
  path: string | null = null;
  encoding: Encoding = "utf8";
  lineEnding: LineEnding = defaultLineEnding;
  /** The file was deleted or moved away by another program. */
  missingOnDisk = false;
  /** Transient status ("Saved", "Reloaded"); cleared by the next edit. */
  note: string | null = null;

  private saved: Text = Text.empty;
  private savedLineEnding: LineEnding = defaultLineEnding;
  private watched: string | null = null;
  private language = new Compartment();

  constructor(
    parent: HTMLElement,
    private onUpdate: () => void,
  ) {
    this.view = new EditorView({ state: this.createState("", null), parent });
  }

  get name() {
    return baseName(this.path);
  }

  /** The buffer differs from what was last read from or written to disk. */
  get hasEdits() {
    return !this.view.state.doc.eq(this.saved) || this.lineEnding !== this.savedLineEnding;
  }

  /** Closing now would lose something. */
  get dirty() {
    return this.hasEdits || this.missingOnDisk;
  }

  cursor() {
    const head = this.view.state.selection.main.head;
    const line = this.view.state.doc.lineAt(head);
    return { line: line.number, col: head - line.from + 1 };
  }

  /** Show `file` (or an empty buffer for `null`) as a freshly opened document. */
  load(path: string | null, file: LoadedFile | null) {
    this.id = crypto.randomUUID();
    this.path = path;
    this.encoding = file?.encoding ?? "utf8";
    this.lineEnding = this.savedLineEnding = file?.line_ending ?? defaultLineEnding;
    this.missingOnDisk = false;
    this.note = null;
    this.view.setState(this.createState(file?.text ?? "", path));
    this.saved = this.view.state.doc;
    this.watch(path);
    this.onUpdate();
    this.view.focus();
  }

  /**
   * Replace the contents with a newer version from disk. Only the changed
   * range is replaced, so the cursor and scroll position stay put, and the
   * reload is undoable.
   */
  reloadFromDisk(file: LoadedFile) {
    const current = this.view.state.doc.toString();
    const next = file.text;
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
      this.view.dispatch({ changes: { from: start, to: endCurrent, insert: next.slice(start, endNext) } });
    }
    this.encoding = file.encoding;
    this.lineEnding = this.savedLineEnding = file.line_ending;
    this.saved = this.view.state.doc;
    this.missingOnDisk = false;
    this.note = "Reloaded";
    this.onUpdate();
  }

  /**
   * Restore unsaved text from a crash-recovery snapshot on top of the file's
   * current version on disk (`disk`, or `null` if it's untitled or gone).
   * The restore is a normal edit, so undo goes back to the disk version.
   */
  restore(snapshot: Snapshot, disk: LoadedFile | null) {
    this.load(snapshot.path, disk);
    this.missingOnDisk = snapshot.path !== null && disk === null;
    this.encoding = snapshot.encoding;
    this.lineEnding = snapshot.line_ending;
    const doc = this.view.state.doc;
    if (doc.toString() !== snapshot.text) {
      this.view.dispatch({ changes: { from: 0, to: doc.length, insert: snapshot.text } });
    }
    this.note = "Restored";
    this.onUpdate();
  }

  setMissingOnDisk(missing: boolean) {
    this.missingOnDisk = missing;
    this.onUpdate();
  }

  toggleLineEnding() {
    this.lineEnding = this.lineEnding === "crlf" ? "lf" : "crlf";
    this.onUpdate();
  }

  /** Save to the current path, or prompt for one. Returns false if cancelled. */
  async save(): Promise<boolean> {
    return this.path ? this.saveTo(this.path) : this.saveAs();
  }

  async saveAs(): Promise<boolean> {
    const path = await pickFileToSave(this.path ?? undefined);
    if (!path) return false;
    await this.saveTo(path);
    this.view.dispatch({ effects: this.language.reconfigure(languageFor(path)) });
    return true;
  }

  /**
   * Ask what to do with unsaved changes. Resolves to true if it's OK to
   * proceed (saved or discarded), false if the user cancelled.
   */
  async confirmDiscard(): Promise<boolean> {
    if (!this.dirty) return true;
    const choice = await message(
      `Do you want to save the changes you made to "${this.name}"?\n\nYour changes will be lost if you don't save them.`,
      { title: "Unsaved Changes", kind: "warning", buttons: { yes: "Save", no: "Don't Save", cancel: "Cancel" } },
    );
    if (choice === "Save" || choice === "Yes") return this.save();
    return choice === "Don't Save" || choice === "No";
  }

  /** Run a CodeMirror command against the view (used by menu items). */
  run(command: Command) {
    this.view.focus();
    command(this.view);
  }

  private async saveTo(path: string): Promise<boolean> {
    const snapshot = this.view.state.doc;
    const lineEnding = this.lineEnding;
    await writeFile(path, snapshot.toString(), this.encoding, lineEnding);
    this.path = path;
    this.saved = snapshot;
    this.savedLineEnding = lineEnding;
    this.missingOnDisk = false;
    this.note = "Saved";
    this.watch(path);
    this.onUpdate();
    return true;
  }

  private watch(path: string | null) {
    if (path === this.watched) return;
    this.watched = path;
    watchFile(path).catch((err) => console.warn("watch failed:", err));
  }

  private createState(text: string, path: string | null) {
    return EditorState.create({
      doc: text,
      extensions: [
        coreExtensions(),
        this.language.of(languageFor(path)),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) this.note = null;
          if (u.docChanged || u.selectionSet) this.onUpdate();
        }),
      ],
    });
  }
}
