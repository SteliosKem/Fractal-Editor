import { invoke } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import type { Buffer } from "../editor/buffer";
import type { CompareView } from "../editor/compare";
import { ago } from "./agent-panel";

/** An earlier version of a file (src-tauri/src/history.rs). */
export interface Version {
  id: number;
  /** Milliseconds since the Unix epoch. */
  time: number;
  source: "saved" | "autoSaved" | "before" | "replaced";
  size: number;
}

const WHY: Record<Version["source"], string> = {
  saved: "saved",
  autoSaved: "auto-saved",
  before: "before a change",
  replaced: "after Replace All",
};

/** How a version shows in the menu: "14:03 · 5 min ago, saved". */
export function versionLabel({ time, source }: Version, now = Date.now()): string {
  const date = new Date(time);
  const clock = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const today = date.toDateString() === new Date(now).toDateString();
  const when = today
    ? `${clock} · ${ago(time, now)}`
    : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${clock}`;
  return `${when}, ${WHY[source]}`;
}

/**
 * File › Local History…: an earlier version of the file (left, chosen from
 * a menu) beside the text in the editor. Single changes can be copied over,
 * or the whole version restored; both are edits, so undo takes them back.
 */
export async function showLocalHistory(buffer: Buffer, compare: CompareView): Promise<void> {
  const path = buffer.path;
  const versions = path ? await invoke<Version[]>("history_versions", { path }) : [];
  const textOf = (v: Version) => invoke<string>("history_text", { path, id: v.id });
  const current = buffer.state.doc.toString();

  // The newest version is usually what's in the editor: start at the first that isn't.
  let first: { version: Version; text: string } | null = null;
  for (const version of versions) {
    const text = await textOf(version).catch(() => null);
    if (text === null || text === current) continue;
    first = { version, text };
    break;
  }
  if (!first) {
    await message(`There are no earlier versions of “${buffer.name}” yet. One is kept each time you save it.`, {
      title: "Local History",
      kind: "info",
    });
    return;
  }

  const select = document.createElement("select");
  select.className = "compare-version";
  select.title = "Version to compare with";
  for (const version of versions) {
    const option = document.createElement("option");
    option.value = String(version.id);
    option.textContent = versionLabel(version);
    select.append(option);
  }
  const restore = document.createElement("button");
  restore.className = "compare-restore";
  restore.textContent = "Restore";
  restore.title = "Put this whole version in the editor (undo takes it back)";

  let shown = "";
  const show = (version: Version, text: string, focus: boolean) => {
    shown = text;
    select.value = String(version.id);
    compare.open(
      buffer,
      text,
      { left: `${buffer.name} — ${versionLabel(version)}`, right: `${buffer.name} — Now` },
      { tools: [select, restore], revertTitle: "Put this back as in the earlier version", focus },
    );
  };
  select.addEventListener("change", () => {
    const version = versions.find((v) => String(v.id) === select.value);
    if (!version) return;
    void textOf(version).then(
      (text) => {
        if (select.value !== String(version.id) || compare.active !== buffer) return; // moved on meanwhile
        show(version, text, false);
        select.focus();
      },
      (err) => void message(String(err), { title: "Local History", kind: "error" }),
    );
  });
  restore.addEventListener("click", () => {
    buffer.setText(shown);
    compare.close();
  });
  show(first.version, first.text, true);
}
