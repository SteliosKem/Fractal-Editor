import { invoke } from "@tauri-apps/api/core";
import { baseName } from "./editor/buffer";
import { isWithin } from "./paths";

const SESSION_KEY = "session";
const RECENT_KEY = "recentFiles";
const MAX_RECENT = 10;

/** Open tabs (file-backed only) and the active one, restored on launch. */
export interface Session {
  tabs: string[];
  active: string | null;
}

export function loadSession(): Session {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "");
    if (Array.isArray(session.tabs)) return session;
  } catch {
    // missing or corrupt: start fresh
  }
  return { tabs: [], active: null };
}

let lastSession = "";
export function saveSession(session: Session) {
  const json = JSON.stringify(session);
  if (json === lastSession) return;
  lastSession = json;
  localStorage.setItem(SESSION_KEY, json);
}

// ---------- Recent files (File › Open Recent) ----------

export function recentFiles(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function setRecent(list: string[]) {
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  syncRecentMenu();
}

export function addRecent(path: string) {
  setRecent([path, ...recentFiles().filter((p) => p !== path)].slice(0, MAX_RECENT));
}

export function removeRecent(path: string) {
  setRecent(recentFiles().filter((p) => p !== path));
}

/** A file or folder was renamed: keep recent entries pointing at it. */
export function moveRecent(from: string, to: string) {
  setRecent(recentFiles().map((p) => (isWithin(p, from) ? to + p.slice(from.length) : p)));
}

/** A file or folder was deleted: forget recent entries inside it. */
export function forgetRecent(path: string) {
  setRecent(recentFiles().filter((p) => !isWithin(p, path)));
}

export function clearRecent() {
  setRecent([]);
}

/** Push the list into the native menu. Labels are "name — parent folder". */
export function syncRecentMenu() {
  const files = recentFiles().map((path) => {
    const parent = baseName(path.slice(0, path.length - baseName(path).length));
    return { path, label: parent ? `${baseName(path)} — ${parent}` : baseName(path) };
  });
  invoke("set_recent_files", { files }).catch((err) => console.warn("recent menu:", err));
}

// ---------- Recent projects (folders), for the welcome screen ----------

const RECENT_FOLDERS_KEY = "recentFolders";

export function recentFolders(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_FOLDERS_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export function addRecentFolder(path: string) {
  const list = [path, ...recentFolders().filter((p) => p !== path)].slice(0, MAX_RECENT);
  localStorage.setItem(RECENT_FOLDERS_KEY, JSON.stringify(list));
}

export function removeRecentFolder(path: string) {
  localStorage.setItem(RECENT_FOLDERS_KEY, JSON.stringify(recentFolders().filter((p) => p !== path)));
}
