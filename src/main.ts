import { Compartment, Text } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { EditorState, EditorView, coreExtensions } from "./editor/setup";
import { languageFor } from "./language";
import { pickFileToOpen, pickFileToSave, readFile, writeFile } from "./fs";

/** State for the single open buffer. Becomes a list when tabs arrive. */
const doc = {
  path: null as string | null,
  saved: Text.empty,
};

const language = new Compartment();
const statusFile = document.getElementById("status-file")!;
const statusPos = document.getElementById("status-pos")!;

const fileName = (path: string | null) => (path ? path.split(/[\\/]/).pop()! : "untitled");
const isDirty = () => !view.state.doc.eq(doc.saved);

function refreshTitle() {
  const name = fileName(doc.path) + (isDirty() ? " •" : "");
  statusFile.textContent = doc.path ?? "untitled";
  void getCurrentWindow().setTitle(`${name} — Fractal Editor`);
}

function refreshCursor(state: EditorState) {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  statusPos.textContent = `Ln ${line.number}, Col ${head - line.from + 1}`;
}

function loadBuffer(path: string | null, text: string) {
  doc.path = path;
  view.setState(createState(text, path));
  doc.saved = view.state.doc;
  refreshTitle();
  refreshCursor(view.state);
  view.focus();
}

async function guard<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch (err) {
    await message(String(err), { title: "Fractal Editor", kind: "error" });
  }
}

// TODO(plan step 2): confirm before discarding unsaved changes.
const newFile = () => loadBuffer(null, "");

const openFile = () =>
  guard(async () => {
    const path = await pickFileToOpen();
    if (path) loadBuffer(path, await readFile(path));
  });

const saveAs = () =>
  guard(async () => {
    const path = await pickFileToSave(doc.path ?? undefined);
    if (!path) return;
    doc.path = path;
    await saveFile();
    view.dispatch({ effects: language.reconfigure(languageFor(path)) });
  });

async function saveFile(): Promise<void> {
  if (!doc.path) return void (await saveAs());
  await guard(async () => {
    const snapshot = view.state.doc;
    await writeFile(doc.path!, snapshot.toString());
    doc.saved = snapshot;
    refreshTitle();
  });
}

const run = (fn: () => unknown) => () => (void fn(), true);

function createState(text: string, path: string | null) {
  return EditorState.create({
    doc: text,
    extensions: [
      keymap.of([
        { key: "Mod-n", run: run(newFile) },
        { key: "Mod-o", run: run(openFile) },
        { key: "Mod-s", run: run(saveFile) },
        { key: "Mod-Shift-s", run: run(saveAs) },
      ]),
      coreExtensions(),
      language.of(languageFor(path)),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) refreshTitle();
        if (u.selectionSet || u.docChanged) refreshCursor(u.state);
      }),
    ],
  });
}

const view = new EditorView({
  state: createState("", null),
  parent: document.getElementById("editor")!,
});

refreshTitle();
view.focus();
