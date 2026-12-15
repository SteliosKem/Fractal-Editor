import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface OpenRequest {
  path: string;
  is_dir: boolean;
}

export const readFile = (path: string) => invoke<string>("read_file", { path });

export const writeFile = (path: string, contents: string) =>
  invoke<void>("write_file", { path, contents });

export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });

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
