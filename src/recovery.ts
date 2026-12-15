import { invoke } from "@tauri-apps/api/core";
import type { Text } from "@codemirror/state";
import type { TabbedEditor } from "./editor/tabbed";
import type { Encoding, LineEnding } from "./fs";

/** How often unsaved changes are snapshotted for crash recovery. */
const SNAPSHOT_INTERVAL_MS = 5000;

export interface Snapshot {
  id: string;
  path: string | null;
  text: string;
  encoding: Encoding;
  line_ending: LineEnding;
  /** Milliseconds since the Unix epoch. */
  saved_at: number;
}

export interface Recovered {
  /** Opaque handle for `discardRecovered`. */
  source: string;
  snapshot: Snapshot;
}

const writeSnapshot = (snapshot: Omit<Snapshot, "saved_at">) => invoke<void>("write_snapshot", { snapshot });
const deleteSnapshot = (id: string) => invoke<void>("delete_snapshot", { id });

/** Snapshots left by a previous run that didn't exit cleanly, newest first. */
export const listRecovered = () => invoke<Recovered[]>("list_recovered");

/** Delete one recovered snapshot, or all of them with `null`. */
export const discardRecovered = (source: string | null) => invoke<void>("discard_recovered", { source });

/**
 * Periodically writes a snapshot of every tab with unsaved changes, and
 * removes it once the tab is clean or closed. Snapshots of a clean exit are
 * deleted by the Rust side; anything left behind means a crash.
 */
export function startSnapshots(editor: TabbedEditor) {
  /** Buffers with a snapshot on disk, and what it contained. */
  const written = new Map<string, { doc: Text; lineEnding: LineEnding }>();

  async function tick() {
    for (const id of [...written.keys()]) {
      const buffer = editor.buffers.find((b) => b.id === id);
      if (!buffer || !buffer.dirty) {
        await deleteSnapshot(id);
        written.delete(id);
      }
    }
    for (const buffer of editor.buffers) {
      if (!buffer.dirty) continue;
      const last = written.get(buffer.id);
      if (last && last.doc === buffer.state.doc && last.lineEnding === buffer.lineEnding) continue;
      await writeSnapshot({
        id: buffer.id,
        path: buffer.path,
        text: buffer.state.doc.toString(),
        encoding: buffer.encoding,
        line_ending: buffer.lineEnding,
      });
      written.set(buffer.id, { doc: buffer.state.doc, lineEnding: buffer.lineEnding });
    }
  }

  setInterval(() => tick().catch((err) => console.warn("snapshot failed:", err)), SNAPSHOT_INTERVAL_MS);
}
