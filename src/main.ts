import { redo, undo } from "@codemirror/commands";
import { findNext, findPrevious, gotoLine, openSearchPanel } from "@codemirror/search";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { DocumentEditor, baseName } from "./editor/document";
import {
  encodingLabel,
  pickFileToOpen,
  pickFolder,
  readFile,
  takePendingOpens,
  type DiskChange,
} from "./fs";
import { discardRecovered, listRecovered, startSnapshots } from "./recovery";
import { FileTree } from "./ui/tree";
import { icon, icons } from "./ui/icons";

const isMac = navigator.userAgent.includes("Mac");
document.documentElement.classList.toggle("mac", isMac);

const $ = (id: string) => document.getElementById(id)!;
const appWindow = getCurrentWindow();
const ui = {
  app: $("app"),
  projectName: $("project-name"),
  projectSubtitle: $("project-subtitle"),
  activityName: $("activity-name"),
  activityStatus: $("activity-status"),
  jumpbar: $("jumpbar"),
  statusPos: $("status-pos"),
  statusEncoding: $("status-encoding"),
  statusLineEnding: $("status-line-ending"),
  toggleSidebar: $("toggle-sidebar"),
  resizer: $("sidebar-resizer"),
};

/** Show errors from any async action in a native dialog instead of losing them. */
async function guard(action: () => unknown) {
  try {
    await action();
  } catch (err) {
    await message(String(err), { title: "Fractal Editor", kind: "error" });
  }
}

// ---------- Editor + navigator ----------

const editor = new DocumentEditor($("editor"), refresh);
const tree = new FileTree($("navigator"), {
  openFile: (path) => void guard(() => openPath(path)),
  openFolder: () => void guard(openFolderDialog),
});

let lastTitle = "";

function refresh() {
  const { name, dirty, path, hasEdits } = editor;
  const workspace = tree.rootPath;

  const title = `${name}${dirty ? " — Edited" : ""}`;
  if (title !== lastTitle) {
    lastTitle = title;
    void appWindow.setTitle(title); // used by Mission Control / Window menu
  }

  ui.projectName.textContent = workspace ? baseName(workspace) : "Fractal Editor";
  ui.projectSubtitle.textContent = path ? name : "No File";
  ui.activityName.textContent = name;
  ui.activityStatus.textContent = editor.missingOnDisk
    ? "Deleted on Disk"
    : hasEdits
      ? "Edited"
      : (editor.note ?? "Ready");
  ui.statusEncoding.textContent = encodingLabel[editor.encoding];
  ui.statusLineEnding.textContent = editor.lineEnding.toUpperCase();

  const { line, col } = editor.cursor();
  ui.statusPos.textContent = `Line: ${line}  Col: ${col}`;

  renderJumpbar(workspace, path);
  tree.setActive(path);
}

/** Xcode-style breadcrumb: workspace › folders › file. */
let lastCrumbs = "";
function renderJumpbar(workspace: string | null, path: string | null) {
  const key = `${workspace}|${path}`;
  if (key === lastCrumbs) return;
  lastCrumbs = key;

  let parts: string[];
  if (path && workspace && path.startsWith(workspace)) {
    parts = [baseName(workspace), ...path.slice(workspace.length).split(/[\\/]/).filter(Boolean)];
  } else {
    parts = [baseName(path)];
  }

  ui.jumpbar.replaceChildren();
  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    if (i > 0) {
      const sep = icon("chevron");
      sep.className = "sep";
      ui.jumpbar.append(sep);
    }
    const crumb = document.createElement("span");
    crumb.className = "crumb";
    const label = document.createElement("span");
    label.textContent = part;
    crumb.append(icon(last ? "file" : "folder", last ? "" : "folder"), label);
    ui.jumpbar.append(crumb);
  });
}

// ---------- File actions ----------

async function newFile() {
  if (await editor.confirmDiscard()) editor.load(null, null);
}

async function openPath(path: string) {
  if (path === editor.path) return editor.view.focus();
  if (!(await editor.confirmDiscard())) return;
  editor.load(path, await readFile(path));
}

async function openFileDialog() {
  const path = await pickFileToOpen();
  if (path) await openPath(path);
}

async function openWorkspace(path: string | null) {
  await tree.setRoot(path);
  if (path) localStorage.setItem("workspace", path);
  else localStorage.removeItem("workspace");
  lastCrumbs = "";
  refresh();
}

async function openFolderDialog() {
  const path = await pickFolder();
  if (path) await openWorkspace(path);
}

/** Drain paths the OS asked us to open. Folders become the workspace. */
async function handleOpenRequests(): Promise<boolean> {
  const requests = await takePendingOpens();
  const folder = requests.filter((r) => r.is_dir).pop();
  const file = requests.filter((r) => !r.is_dir).pop();
  if (folder) await openWorkspace(folder.path);
  if (file) await openPath(file.path);
  return requests.length > 0;
}

/** React to another program changing the open file (Xcode-style). */
let resolvingConflict = false;
async function onDiskChange({ path, kind }: DiskChange) {
  if (path !== editor.path) return;
  if (kind === "deleted") return editor.setMissingOnDisk(true);
  if (kind === "restored") return editor.setMissingOnDisk(false);
  if (resolvingConflict) return;

  // No local edits: just pick up the new version.
  if (!editor.hasEdits) return editor.reloadFromDisk(await readFile(path));

  resolvingConflict = true;
  try {
    const choice = await message(
      `"${editor.name}" has been modified by another application.\n\nDo you want to keep your version or revert to the version on disk?`,
      { title: "File Changed on Disk", kind: "warning", buttons: { ok: "Revert", cancel: "Keep My Version" } },
    );
    if ((choice === "Revert" || choice === "Ok") && path === editor.path) {
      editor.reloadFromDisk(await readFile(path));
    }
  } finally {
    resolvingConflict = false;
  }
}

// ---------- Sidebar ----------

ui.toggleSidebar.innerHTML = icons.sidebar;

function toggleSidebar() {
  const hidden = ui.app.classList.toggle("sidebar-hidden");
  localStorage.setItem("sidebarHidden", String(hidden));
}

function setSidebarWidth(px: number) {
  const width = Math.round(Math.min(Math.max(px, 200), 480));
  ui.app.style.setProperty("--sidebar-width", `${width}px`);
  return width;
}

ui.toggleSidebar.addEventListener("click", toggleSidebar);

ui.resizer.addEventListener("pointerdown", (down) => {
  ui.resizer.setPointerCapture(down.pointerId);
  ui.app.classList.add("resizing");
  const move = (e: PointerEvent) => localStorage.setItem("sidebarWidth", String(setSidebarWidth(e.clientX)));
  ui.resizer.addEventListener("pointermove", move);
  ui.resizer.addEventListener(
    "pointerup",
    () => {
      ui.resizer.removeEventListener("pointermove", move);
      ui.app.classList.remove("resizing");
    },
    { once: true },
  );
});

// ---------- Native menu ----------

const menuActions: Record<string, () => unknown> = {
  new: newFile,
  open: openFileDialog,
  "open-folder": openFolderDialog,
  save: () => editor.save(),
  "save-as": () => editor.saveAs(),
  quit: () => appWindow.close(), // goes through onCloseRequested below
  undo: () => editor.run(undo),
  redo: () => editor.run(redo),
  find: () => editor.run(openSearchPanel),
  "find-next": () => editor.run(findNext),
  "find-previous": () => editor.run(findPrevious),
  "goto-line": () => editor.run(gotoLine),
  "toggle-sidebar": toggleSidebar,
};

void listen<string>("menu", (e) => void guard(() => menuActions[e.payload]?.()));
void listen("open-requested", () => void guard(handleOpenRequests));
void listen<DiskChange>("file-changed-on-disk", (e) => void guard(() => onDiskChange(e.payload)));

ui.statusLineEnding.addEventListener("click", () => editor.toggleLineEnding());

void appWindow.onCloseRequested(async (event) => {
  try {
    if (!(await editor.confirmDiscard())) event.preventDefault();
  } catch (err) {
    // e.g. the save failed: keep the window open and say why.
    event.preventDefault();
    await message(String(err), { title: "Fractal Editor", kind: "error" });
  }
});

// ---------- Crash recovery ----------

/** Offer to restore unsaved changes left by a run that didn't exit cleanly. */
async function offerRecovery() {
  const recovered = await listRecovered();
  if (recovered.length === 0) return;

  // One buffer for now: offer the newest. Older ones stay on disk and are
  // offered again next launch (until tabs can restore them all).
  const { source, snapshot } = recovered[0];
  const name = baseName(snapshot.path);
  const choice = await message(
    `Fractal Editor quit unexpectedly while "${name}" had unsaved changes.\n\nDo you want to restore them?`,
    { title: "Restore Unsaved Changes", kind: "warning", buttons: { ok: "Restore", cancel: "Don't Restore" } },
  );

  if (choice === "Restore" || choice === "Ok") {
    const disk = snapshot.path ? await readFile(snapshot.path).catch(() => null) : null;
    editor.restore(snapshot, disk);
    await discardRecovered(source);
  } else {
    await discardRecovered(null);
  }
}

// ---------- Startup ----------

async function start() {
  ui.app.classList.toggle("sidebar-hidden", localStorage.getItem("sidebarHidden") === "true");
  setSidebarWidth(Number(localStorage.getItem("sidebarWidth")) || 260);
  refresh();

  const saved = localStorage.getItem("workspace");
  if (saved) {
    // The folder may have moved or been deleted since last launch.
    await openWorkspace(saved).catch(() => openWorkspace(null));
  }
  await guard(offerRecovery);
  // Files/folders passed by the OS win over the restored workspace.
  await handleOpenRequests();
  startSnapshots(editor);
  editor.view.focus();
}

void guard(start);
