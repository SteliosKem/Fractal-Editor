import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { invoke } from "@tauri-apps/api/core";
import { fractalLanguage } from ".";
import { outline, type OutlineItem, type SymbolKind } from "./symbols";

/** A definition somewhere in the workspace's Fractal files. */
export interface WorkspaceSymbol {
  name: string;
  kind: SymbolKind;
  path: string;
  /** 1-based line, 0-based column of the name. */
  line: number;
  col: number;
  detail: string;
  /** The class it belongs to (for fields and methods). */
  container: string | null;
}

/** The definitions in one file's text (flattened outline). */
export function symbolsIn(path: string, text: string): WorkspaceSymbol[] {
  const state = EditorState.create({ doc: text, extensions: fractalLanguage });
  ensureSyntaxTree(state, state.doc.length, 2000);
  const out: WorkspaceSymbol[] = [];
  const add = (item: OutlineItem, container: string | null) => {
    const line = state.doc.lineAt(item.from);
    out.push({ name: item.name, kind: item.kind, path, line: line.number, col: item.from - line.from, detail: item.detail, container });
    for (const child of item.children) add(child, item.name);
  };
  for (const item of outline(state)) add(item, null);
  return out;
}

const MAX_FILES = 500;

/**
 * Symbols across the workspace's .frc files (for Open Quickly). Files are
 * re-read each time it's asked (cheap) but only re-parsed when their text
 * changed; open files use the editor's text, unsaved edits included.
 */
export class WorkspaceSymbols {
  private cache = new Map<string, { text: string; symbols: WorkspaceSymbol[] }>();

  constructor(
    private readonly read: (path: string) => Promise<string | null>,
    private readonly openText: (path: string) => string | null,
  ) {}

  async all(): Promise<WorkspaceSymbol[]> {
    const paths = await invoke<string[]>("workspace_files", { extension: "frc", limit: MAX_FILES }).catch(() => []);
    const out: WorkspaceSymbol[] = [];
    const seen = new Set<string>();
    for (const path of paths) {
      seen.add(path);
      const text = this.openText(path) ?? (await this.read(path));
      if (text === null) continue;
      let entry = this.cache.get(path);
      if (!entry || entry.text !== text) {
        entry = { text, symbols: symbolsIn(path, text) };
        this.cache.set(path, entry);
      }
      out.push(...entry.symbols);
    }
    for (const path of this.cache.keys()) if (!seen.has(path)) this.cache.delete(path);
    return out;
  }
}
