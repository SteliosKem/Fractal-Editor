import { invoke } from "@tauri-apps/api/core";
import type { LibraryFile } from "./std-library";
import type { ProjectSymbol } from "./symbols";
import { symbolsIn } from "./workspace-symbols";

/** A package of a project: Fractal code from a git repository (`Fractal packages`). */
export interface Package {
  name: string;
  git: string;
  /** The tag, branch or commit asked for. */
  rev: string | null;
  /** The commit fractal.lock pins. */
  commit: string | null;
  /** The package that needs it, when the project doesn't list it itself. */
  neededBy: string | null;
  fetched: boolean;
  files: LibraryFile[];
}

/** The definitions in a project's packages, marked with their package. */
export function packageSymbols(packages: Package[]): ProjectSymbol[] {
  // Package files only have definitions: none has a file function.
  return packages.flatMap((p) => p.files.flatMap((f) => symbolsIn(f.path, f.text, true).map((s) => ({ ...s, package: p.name }))));
}

/**
 * The open project's packages: their definitions for completion, Quick Help
 * and member lists, whether or not the code uses them yet. Listed again when
 * the project's `packages` stamp changes (added, removed or fetched).
 */
export class ProjectPackages {
  private symbols: ProjectSymbol[] = [];
  private loadedFor: string | null = null;

  all(): ProjectSymbol[] {
    return this.symbols;
  }

  async load(project: { root: string; packages?: string | null } | null, setting: string): Promise<void> {
    const key = project?.packages ? JSON.stringify([project.root, project.packages, setting]) : null;
    if (key === this.loadedFor) return;
    this.loadedFor = key;
    // Another project's (or a removed package's) definitions don't linger.
    if (!key || !project) {
      this.symbols = [];
      return;
    }
    const packages = await invoke<Package[]>("fractal_packages", { root: project.root, setting }).catch(() => [] as Package[]);
    if (this.loadedFor === key) this.symbols = packageSymbols(packages);
  }
}
