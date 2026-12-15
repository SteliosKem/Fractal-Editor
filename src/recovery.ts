import { invoke } from "@tauri-apps/api/core";
import type { DocumentEditor } from "./editor/document";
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
 * Periodically writes a snapshot of the buffer while it has unsaved changes,
 * and removes it once the buffer is clean again. Snapshots of a clean exit
 * are deleted by the Rust side; anything left behind means a crash.
 */
export function startSnapshots(editor: DocumentEditor) {
  let snapshotId: string | null = null;
  let lastDoc: unknown = null;
  let lastLineEnding: LineEnding | null = null;

  async function tick() {
    const doc = editor.view.state.doc;

    // A different buffer was loaded, or this one became clean: drop the old snapshot.
    if (snapshotId && (snapshotId !== editor.id || !editor.dirty)) {
      await deleteSnapshot(snapshotId);
      snapshotId = null;
      lastDoc = null;
    }
    if (!editor.dirty) return;
    if (snapshotId === editor.id && doc === lastDoc && editor.lineEnding === lastLineEnding) return;

    await writeSnapshot({
      id: editor.id,
      path: editor.path,
      text: doc.toString(),
      encoding: editor.encoding,
      line_ending: editor.lineEnding,
    });
    snapshotId = editor.id;
    lastDoc = doc;
    lastLineEnding = editor.lineEnding;
  }

  setInterval(() => tick().catch((err) => console.warn("snapshot failed:", err)), SNAPSHOT_INTERVAL_MS);
}
