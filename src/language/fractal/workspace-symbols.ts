import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { invoke } from "@tauri-apps/api/core";
import { fractalLanguage } from ".";
import { fileFunction, outline, type OutlineItem, type ProjectSymbol } from "./symbols";

/** A definition somewhere in the workspace's Fractal files. */
export type WorkspaceSymbol = ProjectSymbol;

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The definitions in one file's text (flattened outline). A file other than
 * a project's main file also defines a function named after it (its code).
 */
export function symbolsIn(path: string, text: string, isMain = false): WorkspaceSymbol[] {
  const state = EditorState.create({ doc: text, extensions: fractalLanguage });
  ensureSyntaxTree(state, state.doc.length, 2000);
  const out: WorkspaceSymbol[] = [];
  const add = (item: OutlineItem, container: string | null) => {
    const line = state.doc.lineAt(item.from);
    out.push({
      name: item.name,
      kind: item.kind,
      path,
      line: line.number,
      col: item.from - line.from,
      detail: item.detail,
      container,
      type: item.type,
      private: item.private,
      fileLocal: item.fileLocal,
    });
    for (const child of item.children) add(child, item.name);
  };
  for (const item of outline(state)) add(item, null);
  const code = isMain ? null : fileFunction(state, baseName(path));
  if (code) out.push({ ...code, kind: "function", path, container: null, private: false });
  return out;
}

const MAX_FILES = 500;

/**
 * Symbols across the workspace's .frc files (Open Quickly, and definitions
 * from other files of a project). Files are re-read each time it's asked
 * (cheap) but only re-parsed when their text changed; open files use the
 * editor's text, unsaved edits included.
 */
export class WorkspaceSymbols {
  private cache = new Map<string, { text: string; main: boolean; symbols: WorkspaceSymbol[] }>();
  private last: WorkspaceSymbol[] = [];

  constructor(
    private readonly read: (path: string) => Promise<string | null>,
    private readonly openText: (path: string) => string | null,
    /** Whether a file is its project's main file (its code is the program, not a function). */
    private readonly isMain: (path: string) => boolean = () => false,
  ) {}

  /** The symbols found by the last `all()` (for synchronous lookups). */
  snapshot(): WorkspaceSymbol[] {
    return this.last;
  }

  async all(): Promise<WorkspaceSymbol[]> {
    const paths = await invoke<string[]>("workspace_files", { extension: "frc", limit: MAX_FILES }).catch(() => []);
    const out: WorkspaceSymbol[] = [];
    const seen = new Set<string>();
    for (const path of paths) {
      seen.add(path);
      const text = this.openText(path) ?? (await this.read(path));
      if (text === null) continue;
      const main = this.isMain(path);
      let entry = this.cache.get(path);
      if (!entry || entry.text !== text || entry.main !== main) {
        entry = { text, main, symbols: symbolsIn(path, text, main) };
        this.cache.set(path, entry);
      }
      out.push(...entry.symbols);
    }
    for (const path of this.cache.keys()) if (!seen.has(path)) this.cache.delete(path);
    this.last = out;
    return out;
  }
}
