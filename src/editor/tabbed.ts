import { reviewCompartment } from "./review";
import { gitCompartment } from "./gitgutter";
import { blameCompartment } from "./blame";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, type Command, type ViewUpdate } from "@codemirror/view";
import { setDiagnosticsEffect } from "@codemirror/lint";
import { message } from "@tauri-apps/plugin-dialog";
import { baseExtensions, configExtensions } from "./setup";
import { defaultSettings, type Settings } from "../settings";
import { languageFor } from "../language";
import { watchFiles, type LoadedFile } from "../fs";
import { Buffer, type BufferHost } from "./buffer";
import { isWithin } from "../paths";

export type BufferEvent = "opened" | "edited" | "saved" | "moved";

interface TabbedEditorEvents {
  /** Anything visible changed: tabs, active buffer, contents, cursor, issues. */
  changed(): void;
  /** A buffer got a new path (Save As). */
  pathChanged(buffer: Buffer): void;
  /** Lifecycle of a buffer's contents (e.g. to check it with a compiler). */
  bufferEvent?(buffer: Buffer, event: BufferEvent): void;
}

/**
 * The open tabs. One EditorView is shared; each Buffer owns an EditorState
 * that's swapped in when its tab is shown, so undo history, selection and
 * scroll position are kept per tab.
 */
export class TabbedEditor implements BufferHost {
  readonly view: EditorView;
  readonly language = new Compartment();
  /** Settings-driven extensions (see configExtensions). */
  readonly config = new Compartment();
  settings: Settings = defaultSettings;
  buffers: Buffer[] = [];
  active: Buffer | null = null;

  private watchedKey = "";
  private listener: Extension;

  constructor(
    parent: HTMLElement,
    private events: TabbedEditorEvents,
  ) {
    this.listener = EditorView.updateListener.of((u) => this.onViewUpdate(u));
    this.view = new EditorView({ parent });
    this.showActive();
  }

  // ---------- BufferHost ----------

  isActive(buffer: Buffer) {
    return this.active === buffer;
  }

  createState(text: string, path: string | null, large = false) {
    return EditorState.create({
      doc: text,
      extensions: [
        baseExtensions(),
        this.config.of(configExtensions(this.settings, large)),
        this.language.of(large ? [] : languageFor(path)),
        reviewCompartment.of([]),
        gitCompartment.of([]),
        blameCompartment.of([]),
        this.listener,
      ],
    });
  }

  /** Apply new settings to every open tab (and to tabs opened later). */
  applySettings(settings: Settings) {
    this.settings = settings;
    for (const buffer of this.buffers) {
      buffer.dispatch({ effects: this.config.reconfigure(configExtensions(settings, buffer.large)) });
    }
    this.view.requestMeasure(); // fonts and line height may have changed
    this.events.changed();
  }

  changed() {
    this.events.changed();
  }

  pathChanged(buffer: Buffer) {
    this.syncWatched();
    this.events.pathChanged(buffer);
    this.events.bufferEvent?.(buffer, "moved");
  }

  edited(buffer: Buffer) {
    this.events.bufferEvent?.(buffer, "edited");
  }

  saved(buffer: Buffer) {
    this.events.bufferEvent?.(buffer, "saved");
  }

  // ---------- Tabs ----------

  find(path: string) {
    return this.buffers.find((b) => b.path === path);
  }

  /** Open a loaded file in a new tab after the active one, and show it. */
  /** Open a tab; `activate: false` opens it behind the current one. */
  open(path: string, file: LoadedFile | null, large = false, activate = true): Buffer {
    return this.add(new Buffer(this, path, file, { large }), activate);
  }

  /** Open a picture in a tab (see ImageView). */
  openImage(path: string): Buffer {
    return this.add(new Buffer(this, path, null, { image: true, large: true }));
  }

  newUntitled(): Buffer {
    const taken = new Set(this.buffers.filter((b) => !b.path).map((b) => b.name));
    let name = "Untitled";
    for (let n = 2; taken.has(name); n++) name = `Untitled ${n}`;
    return this.add(new Buffer(this, null, null, { untitledName: name }));
  }

  activate(buffer: Buffer | null) {
    if (buffer === this.active) return this.focus();
    if (this.active) this.active.scroll = this.view.scrollSnapshot();
    this.active = buffer;
    this.showActive();
    this.events.changed();
  }

  /** Close a tab, asking about unsaved changes. Resolves false if cancelled. */
  async close(buffer: Buffer): Promise<boolean> {
    if (buffer.dirty) this.activate(buffer); // show what the prompt is about
    if (!(await buffer.confirmClose())) return false;
    this.remove(buffer);
    return true;
  }

  /** Cycle tabs by `delta` (1 = next, -1 = previous). */
  cycle(delta: number) {
    if (this.buffers.length < 2 || !this.active) return;
    const i = this.buffers.indexOf(this.active);
    this.activate(this.buffers[(i + delta + this.buffers.length) % this.buffers.length]);
  }

  /** Move a tab to a new position (drag to reorder). */
  move(buffer: Buffer, toIndex: number) {
    const from = this.buffers.indexOf(buffer);
    if (from < 0 || from === toIndex) return;
    this.buffers.splice(from, 1);
    this.buffers.splice(toIndex, 0, buffer);
    this.events.changed();
  }

  /**
   * Before quitting/closing the window: deal with every unsaved buffer.
   * Resolves true if it's OK to go ahead.
   */
  async confirmCloseAll(): Promise<boolean> {
    if (this.settings.autoSave !== "off") {
      for (const buffer of this.buffers) await buffer.autoSave().catch(() => false); // or else ask
    }
    const dirty = this.buffers.filter((b) => b.dirty);
    if (dirty.length === 0) return true;
    if (dirty.length === 1) {
      this.activate(dirty[0]);
      return dirty[0].confirmClose();
    }
    const choice = await message(
      `You have ${dirty.length} documents with unsaved changes. Do you want to review these changes before closing?\n\nIf you don't review your documents, all your changes will be lost.`,
      {
        title: "Unsaved Changes",
        kind: "warning",
        buttons: { yes: "Review Changes…", no: "Discard Changes", cancel: "Cancel" },
      },
    );
    if (choice === "Review Changes…" || choice === "Yes") {
      for (const buffer of dirty) {
        this.activate(buffer);
        if (!(await buffer.confirmClose())) return false;
      }
      return true;
    }
    return choice === "Discard Changes" || choice === "No";
  }

  /** Select `from`–`to` in the visible buffer and scroll it to the middle. */
  select(from: number, to: number) {
    if (!this.active) return;
    this.view.dispatch({
      selection: { anchor: from, head: to },
      effects: EditorView.scrollIntoView(from, { y: "center" }),
    });
    this.view.focus();
  }

  /** A file or folder was renamed: tabs inside it follow the new path. */
  pathMoved(from: string, to: string) {
    for (const buffer of this.buffers) {
      if (buffer.path && isWithin(buffer.path, from)) {
        buffer.moveTo(to + buffer.path.slice(from.length));
        this.events.bufferEvent?.(buffer, "moved");
      }
    }
    this.syncWatched();
    this.events.changed();
  }

  /**
   * A file or folder was deleted: close tabs inside it that have nothing
   * unsaved; keep the rest open, marked as deleted, so nothing is lost.
   */
  pathDeleted(path: string) {
    for (const buffer of [...this.buffers]) {
      if (!buffer.path || !isWithin(buffer.path, path)) continue;
      if (buffer.hasEdits) buffer.setMissingOnDisk(true);
      else this.remove(buffer);
    }
    this.syncWatched();
    this.events.changed();
  }

  /** Run a CodeMirror command on the visible buffer (used by menu items). */
  run(command: Command) {
    if (!this.active) return;
    this.view.focus();
    command(this.view);
  }

  // ---------- Internals ----------

  private add(buffer: Buffer, activate = true): Buffer {
    const at = this.active ? this.buffers.indexOf(this.active) + 1 : this.buffers.length;
    this.buffers.splice(at, 0, buffer);
    this.syncWatched();
    if (activate || !this.active) this.activate(buffer);
    else this.events.changed(); // a new tab to show
    this.events.bufferEvent?.(buffer, "opened");
    return buffer;
  }

  private remove(buffer: Buffer) {
    const i = this.buffers.indexOf(buffer);
    if (i < 0) return;
    this.buffers.splice(i, 1);
    if (this.active === buffer) {
      // Not activate(): the closed tab's scroll position doesn't need saving,
      // and with no tabs left there's nothing to switch to, only to clear.
      this.active = this.buffers[Math.min(i, this.buffers.length - 1)] ?? null;
      this.showActive();
    }
    this.syncWatched();
    this.events.changed();
  }

  private showActive() {
    const buffer = this.active;
    this.view.dom.hidden = !buffer || buffer.image;
    // An empty placeholder state when nothing is open frees the closed buffer.
    this.view.setState(buffer ? buffer.state : EditorState.create());
    if (buffer?.scroll) this.view.dispatch({ effects: buffer.scroll });
    if (buffer) this.focus();
  }

  /** The text editor, unless a picture is showing (which takes the focus itself). */
  private focus() {
    if (!this.active?.image) this.view.focus();
  }

  private onViewUpdate(u: ViewUpdate) {
    const buffer = this.active;
    if (!buffer) return;
    buffer.state = u.state;
    if (u.docChanged) buffer.notify(u.transactions);
    if (u.docChanged) {
      buffer.note = null;
      this.events.bufferEvent?.(buffer, "edited");
    }
    const issues = u.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect)));
    if (u.docChanged || u.selectionSet || issues) this.events.changed();
  }

  /** Tell Rust to watch exactly the files open in tabs. */
  private syncWatched() {
    const paths = [...new Set(this.buffers.flatMap((b) => (b.path ? [b.path] : [])))];
    const key = paths.join("\n");
    if (key === this.watchedKey) return;
    this.watchedKey = key;
    watchFiles(paths).catch((err) => console.warn("watch failed:", err));
  }
}
