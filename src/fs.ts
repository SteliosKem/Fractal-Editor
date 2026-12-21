import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
  /** Matched by a .gitignore: shown dimmed, left out of search. */
  ignored: boolean;
}

/** Directories whose listing changed (`all`: refresh everything). */
export interface WorkspaceChange {
  dirs: string[];
  all: boolean;
}

export interface OpenRequest {
  path: string;
  is_dir: boolean;
}

export type Encoding = "utf8" | "utf8-bom" | "utf16-le" | "utf16-be" | "latin1";
export type LineEnding = "lf" | "crlf" | "cr";

export const encodingLabel: Record<Encoding, string> = {
  utf8: "UTF-8",
  "utf8-bom": "UTF-8 with BOM",
  "utf16-le": "UTF-16 LE",
  "utf16-be": "UTF-16 BE",
  latin1: "Latin-1",
};

export interface LoadedFile {
  /** Contents with line endings normalized to `\n`. */
  text: string;
  encoding: Encoding;
  line_ending: LineEnding;
}

/** A change to the open file made by another program. */
export interface DiskChange {
  path: string;
  kind: "modified" | "deleted" | "restored";
}

export const readFile = (path: string) => invoke<LoadedFile>("read_file", { path });

/** Size in bytes (to warn before opening a large file). */
export const fileSize = (path: string) => invoke<number>("file_size", { path });

/** `auto`: saved by itself (a run of these is one version in the local history). */
export const writeFile = (path: string, contents: string, encoding: Encoding, lineEnding: LineEnding, auto = false) =>
  invoke<void>("write_file", { path, contents, encoding, lineEnding, auto });

/** Watch exactly these files for external changes. Changes arrive as `file-changed-on-disk`. */
export const watchFiles = (paths: string[]) => invoke<void>("watch_files", { paths });

export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });

/** Create an empty file / a folder named `name` in `dir`. Fails if it exists. */
export const createFile = (dir: string, name: string) => invoke<string>("create_file", { dir, name });
export const createFolder = (dir: string, name: string) => invoke<string>("create_folder", { dir, name });

/** Rename in place; resolves to the new path. Never replaces another file. */
export const renamePath = (path: string, name: string) => invoke<string>("rename_path", { path, name });
/** Move into folder `dir`, keeping the name; resolves to the new path. */
export const movePath = (path: string, dir: string) => invoke<string>("move_path", { path, dir });
/** Move to the Trash / Recycle Bin. */
export const trashPath = (path: string) => invoke<void>("trash_path", { path });
/** Show in Finder / Explorer. */
export const revealPath = (path: string) => invoke<void>("reveal_path", { path });

/** Tell Rust which folder is open (for .gitignore, watching, indexing). */
export const setWorkspace = (root: string | null) => invoke<void>("set_workspace", { root });

/** Paths the OS asked us to open (CLI args, Finder "Open With…"). */
export const takePendingOpens = () => invoke<OpenRequest[]>("take_pending_opens");

export async function pickFileToOpen(): Promise<string | null> {
  const result = await open({ multiple: false, directory: false });
  return typeof result === "string" ? result : null;
}

export async function pickFolder(): Promise<string | null> {
  const result = await open({ multiple: false, directory: true });
  return typeof result === "string" ? result : null;
}

export const pickFileToSave = (defaultPath?: string) => save({ defaultPath });
