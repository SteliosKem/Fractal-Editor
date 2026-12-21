import type { Buffer } from "./editor/buffer";
import type { TabbedEditor } from "./editor/tabbed";
import type { Settings } from "./settings";

/** How long typing has to stop before "after a delay" saves. */
export const AUTO_SAVE_DELAY_MS = 1000;

export interface AutoSaveDeps {
  settings(): Settings;
  /** Files never saved by themselves (half-typed settings would be applied). */
  excluded(path: string): boolean;
  /** Not now, e.g. while asking which version of a file to keep. */
  paused(): boolean;
}

/**
 * Settings › Files › Auto-save: writes edited files a moment after typing
 * stops, or when the focus leaves the editor (or the tab). Untitled files
 * and ones deleted on disk are left for the user to save.
 */
export class AutoSaver {
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Texts that couldn't be saved: tried again once they change. */
  private failed = new WeakMap<Buffer, unknown>();
  private lastActive: Buffer | null = null;

  constructor(
    private readonly editor: TabbedEditor,
    private readonly deps: AutoSaveDeps,
  ) {}

  /** A buffer was edited. */
  edited() {
    if (this.deps.settings().autoSave !== "afterDelay") return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.saveAll(), AUTO_SAVE_DELAY_MS);
  }

  /** The focus left the editor, or the window. */
  focusLeft() {
    if (this.deps.settings().autoSave === "onFocusChange") void this.saveAll();
  }

  /** Something changed on screen: another tab showing counts as leaving. */
  sync() {
    if (this.editor.active === this.lastActive) return;
    this.lastActive = this.editor.active;
    this.focusLeft();
  }

  private async saveAll() {
    for (const buffer of [...this.editor.buffers]) {
      if (this.deps.settings().autoSave === "off" || this.deps.paused()) return;
      if (!buffer.path || !buffer.hasEdits || buffer.missingOnDisk || this.deps.excluded(buffer.path)) continue;
      const doc = buffer.state.doc;
      if (this.failed.get(buffer) === doc) continue;
      try {
        await buffer.autoSave();
      } catch (err) {
        // Not a dialog: this runs while typing. It stays marked as edited.
        this.failed.set(buffer, doc);
        buffer.note = "Couldn't Auto-Save";
        console.warn(`auto-save ${buffer.path}:`, err);
      }
    }
  }
}
