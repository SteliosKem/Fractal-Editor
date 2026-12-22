import { invoke } from "@tauri-apps/api/core";
import type { ProjectSymbol } from "./symbols";
import { symbolsIn } from "./workspace-symbols";

/** One file of the standard library, as the compiler lists it. */
export interface LibraryFile {
  path: string;
  text: string;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The definitions in the library's files, marked as the library's. */
export function librarySymbols(files: LibraryFile[]): ProjectSymbol[] {
  // The library's files are all definitions: none has a file function.
  return files.flatMap((f) => symbolsIn(f.path, f.text, true).map((s) => ({ ...s, library: true })));
}

/** "Standard library · collections.frc", "C function · …" for C's, or "Package vec · vec.frc". */
export function librarySource(symbol: ProjectSymbol): string {
  const file = baseName(symbol.path);
  if (symbol.package) return `Package ${symbol.package} · ${file}`;
  return file === "c.frc" ? "C function · standard library" : `Standard library · ${file}`;
}

/**
 * The compiler's standard library (std/): its definitions for completion,
 * Quick Help and member lists, whether or not the current file uses it.
 */
export class StdLibrary {
  private symbols: ProjectSymbol[] = [];
  private topLevel = new Map<string, ProjectSymbol>();
  private loadedFor: string | null = null;
  private loading: Promise<void> | null = null;

  /** The library's definitions (empty until loaded, or without a compiler). */
  all(): ProjectSymbol[] {
    return this.symbols;
  }

  /** A top-level definition (function, class, enum, global) of the library. */
  find(name: string): ProjectSymbol | undefined {
    return this.topLevel.get(name);
  }

  /** The files the definitions come from. */
  get paths(): string[] {
    return [...new Set(this.symbols.map((s) => s.path))];
  }

  /** Read the library of the compiler `setting` names (again if the setting changed). */
  load(setting: string, force = false): Promise<void> {
    if (!force && this.loadedFor === setting && this.loading) return this.loading;
    this.loadedFor = setting;
    this.loading = invoke<LibraryFile[]>("fractal_std_library", { setting })
      .catch(() => [] as LibraryFile[])
      .then((files) => {
        if (this.loadedFor !== setting) return;
        this.set(files);
      });
    return this.loading;
  }

  /** Use these files (tests, and `load`). */
  set(files: LibraryFile[]) {
    this.symbols = librarySymbols(files);
    this.topLevel = new Map(this.symbols.filter((s) => s.container === null).map((s) => [s.name, s]));
  }
}

/**
 * Names a check reported as unknown (`Undefined name 'println'`,
 * `Unknown type 'List'`): the ones the library defines.
 */
export function missingLibraryNames(messages: string[], library: StdLibrary): string[] {
  const out = new Set<string>();
  for (const message of messages) {
    const m = /^(?:Undefined name|Unknown type|Unknown function|Undefined function) '([A-Za-z_]\w*)'/.exec(message);
    if (m && library.find(m[1])) out.add(m[1]);
  }
  return [...out];
}

/** How the editor learns that the library is (or isn't) on for the file being edited. */
interface LibraryHooks {
  /** Whether the active file is built with the library. */
  active(): boolean;
  /** A library name was completed into a file that doesn't use the library. */
  used(name: string): void;
}

let hooks: LibraryHooks = { active: () => true, used: () => {} };

export function setLibraryHooks(next: LibraryHooks) {
  hooks = next;
}

export function libraryHooks(): LibraryHooks {
  return hooks;
}
