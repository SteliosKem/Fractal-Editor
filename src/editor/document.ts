import { Compartment, EditorState, Text } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";
import { ask } from "@tauri-apps/plugin-dialog";
import { coreExtensions } from "./setup";
import { languageFor } from "../language";
import { pickFileToSave, writeFile } from "../fs";

export const baseName = (path: string | null) =>
  path ? path.split(/[\\/]/).filter(Boolean).pop()! : "Untitled";

/**
 * The single open buffer: an EditorView plus the file it belongs to.
 * When tabs arrive, this becomes one EditorState per tab swapped into the view.
 */
export class DocumentEditor {
  readonly view: EditorView;
  path: string | null = null;
  /** Set after a save, cleared by the next edit or load (drives "Saved" status). */
  justSaved = false;
  private saved: Text = Text.empty;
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

  get dirty() {
    return !this.view.state.doc.eq(this.saved);
  }

  cursor() {
    const head = this.view.state.selection.main.head;
    const line = this.view.state.doc.lineAt(head);
    return { line: line.number, col: head - line.from + 1 };
  }

  load(path: string | null, text: string) {
    this.path = path;
    this.justSaved = false;
    this.view.setState(this.createState(text, path));
    this.saved = this.view.state.doc;
    this.onUpdate();
    this.view.focus();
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

  /** Resolve to true if it's OK to throw away the current buffer. */
  async confirmDiscard(): Promise<boolean> {
    if (!this.dirty) return true;
    return ask(`"${this.name}" has unsaved changes. Discard them?`, {
      title: "Unsaved Changes",
      kind: "warning",
      okLabel: "Discard",
      cancelLabel: "Cancel",
    });
  }

  /** Run a CodeMirror command against the view (used by menu items). */
  run(command: Command) {
    this.view.focus();
    command(this.view);
  }

  private async saveTo(path: string): Promise<boolean> {
    const snapshot = this.view.state.doc;
    await writeFile(path, snapshot.toString());
    this.path = path;
    this.saved = snapshot;
    this.justSaved = true;
    this.onUpdate();
    return true;
  }

  private createState(text: string, path: string | null) {
    return EditorState.create({
      doc: text,
      extensions: [
        coreExtensions(),
        this.language.of(languageFor(path)),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) this.justSaved = false;
          if (u.docChanged || u.selectionSet) this.onUpdate();
        }),
      ],
    });
  }
}
