// Stands in for the Rust backend for the settings window (e2e/settings.e2e.mjs).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { defaultSettings, type Settings } from "../src/settings";

let settings: Settings = { ...defaultSettings };
const hooks = { patches: [] as Partial<Settings>[] };
(window as unknown as { __test: typeof hooks }).__test = hooks;

mockWindows("settings");
mockIPC((cmd, args) => {
  const a = (args ?? {}) as Record<string, unknown>;
  switch (cmd) {
    case "get_settings":
      return { settings, path: "/tmp/settings.json", error: null };
    case "update_settings": {
      const patch = a.patch as Partial<Settings>;
      hooks.patches.push(patch);
      settings = { ...settings, ...patch };
      return settings;
    }
    // As menu.rs reports them: the shortcut in effect, and the command's own.
    case "menu_commands": {
      const own: [string, string, string[], string | null][] = [
        ["find-in-workspace", "Find in Workspace…", ["Find"], "CmdOrCtrl+Shift+F"],
        ["toggle-console", "Show Console", ["View"], "CmdOrCtrl+Shift+Y"],
        ["git-pull", "Pull", ["Source Control"], null],
      ];
      return own.map(([id, title, path, shortcut]) => {
        const bound = settings.keyBindings[id];
        return { id, title, path, defaultShortcut: shortcut, shortcut: bound === undefined ? shortcut : bound || null, enabled: true };
      });
    }
    case "find_fractal_compiler":
      return { path: "/usr/local/bin/Fractal", problem: null, missing: [] };
    case "agent_find":
      return { path: "/usr/local/bin/claude", problem: null };
    default:
      return null;
  }
}, { shouldMockEvents: true });
