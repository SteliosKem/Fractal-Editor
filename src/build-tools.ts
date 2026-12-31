// The programs a Fractal build needs besides the compiler (shared by the
// runner and the settings window, so it imports nothing).

const isWindows = navigator.userAgent.includes("Windows");

/** What `find_fractal_compiler` answers (src-tauri/src/fractal.rs). */
export interface CompilerInfo {
  path: string | null;
  problem: string | null;
  /** Programs the compiler runs to build ("nasm", "gcc") that aren't on PATH. */
  missing: string[];
  /** It runs tests (`Fractal test` and `--report`). */
  tests?: boolean;
  /** It runs a file with values for its `expects` (`Fractal run <file> [args]`). */
  runs_files?: boolean;
}

/** Why a build can't work without `missing` (nasm assembles, gcc links), and how to get them. */
export function missingToolsMessage(missing: string[], windows = isWindows): string {
  const names = missing.join(" and ");
  const what = `Building needs ${names}, which ${missing.length > 1 ? "aren't" : "isn't"} on PATH`;
  const how = missing.map((tool) =>
    tool === "nasm"
      ? windows
        ? "nasm: winget install NASM.NASM"
        : "nasm: brew install nasm"
      : windows
        ? "gcc: a MinGW-w64 gcc, e.g. winget install BrechtSanders.WinLibs.POSIX.UCRT"
        : "gcc: xcode-select --install",
  );
  return `${what} (the compiler assembles with nasm and links with gcc). Install ${how.join("; ")}.`;
}
