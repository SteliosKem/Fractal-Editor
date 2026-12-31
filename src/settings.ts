import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Mirrors `Settings` in src-tauri/src/settings.rs (settings.json). */
export interface Settings {
  theme: "system" | "light" | "dark";
  /** Windows 11: what shows behind the navigator and agent panel (src-tauri/src/backdrop.rs). */
  windowBackdrop: "mica" | "acrylic" | "none";
  /** Menu commands' shortcuts the user changed: command id → accelerator, "" for none (src-tauri/src/menu.rs). */
  keyBindings: Record<string, string>;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  tabSize: number;
  insertSpaces: boolean;
  wordWrap: boolean;
  lineNumbers: boolean;
  highlightActiveLine: boolean;
  autoCloseBrackets: boolean;
  codeFolding: boolean;
  trimTrailingWhitespace: boolean;
  insertFinalNewline: boolean;
  largeFileMb: number;
  /** Fractal compiler: a path, or a name looked up on PATH; empty = "Fractal". */
  fractalCompiler: string;
  /** When to check Fractal files with the compiler. */
  fractalDiagnostics: "whileTyping" | "onSave" | "off";
  /** Single .frc files use the standard library (`--std`); projects decide in build_config.json. */
  fractalStdForFiles: boolean;
  /** Claude Code for the agent panel; empty = look it up. */
  claudePath: string;
  /** The code overview down the right edge. */
  minimap: boolean;
  /** Vertical lines showing indentation levels. */
  indentGuides: boolean;
  /** Keep the enclosing function / class header visible while scrolling. */
  stickyScroll: boolean;
  /** Fractal: inferred types and parameter names shown in the code. */
  inlayHints: boolean;
  /** Fractal: what costs time in loops, shown in the code (`--performance-notes`). */
  performanceNotes: boolean;
  showWhitespace: "none" | "trailing" | "all";
  /** A vertical line at this column (0 = none). */
  ruler: number;
  /** Re-indent and tidy the file when saving. */
  formatOnSave: boolean;
  /** When edited files save themselves (src/autosave.ts). */
  autoSave: "off" | "afterDelay" | "onFocusChange";
  /** Keep earlier versions of saved files (File › Local History). */
  localHistory: boolean;
}

export const defaultSettings: Settings = {
  theme: "system",
  windowBackdrop: "mica",
  keyBindings: {},
  fontFamily: "",
  fontSize: 13,
  lineHeight: 1.55,
  tabSize: 4,
  insertSpaces: true,
  wordWrap: false,
  lineNumbers: true,
  highlightActiveLine: true,
  autoCloseBrackets: true,
  codeFolding: true,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  largeFileMb: 5,
  fractalCompiler: "",
  fractalDiagnostics: "whileTyping",
  fractalStdForFiles: true,
  claudePath: "",
  minimap: true,
  indentGuides: true,
  stickyScroll: true,
  inlayHints: true,
  performanceNotes: false,
  showWhitespace: "none",
  ruler: 0,
  formatOnSave: false,
  autoSave: "off",
  localHistory: true,
};

interface SettingsInfo {
  settings: Settings;
  path: string;
  error: string | null;
}

/**
 * Load settings, apply them, and re-apply whenever settings.json changes.
 * Returns the file's path (opened by Settings…).
 */
export async function watchSettings(
  apply: (settings: Settings) => void,
  onError: (message: string) => void,
): Promise<string> {
  void listen<Settings>("settings-changed", (e) => apply(e.payload));
  void listen<string>("settings-error", (e) => onError(e.payload));
  const info = await invoke<SettingsInfo>("get_settings");
  apply(info.settings);
  if (info.error) onError(info.error);
  return info.path;
}

/** Change and save some settings (e.g. View › Increase Font Size). */
export const updateSettings = (patch: Partial<Settings>) => invoke<Settings>("update_settings", { patch });
