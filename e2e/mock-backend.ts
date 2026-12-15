// Stands in for the Rust backend so the real frontend can run in a browser
// (Playwright). Opens one Fractal file whose check reports an error.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { defaultSettings } from "../src/settings";

export const SOURCE = "<define>\nfn main(): i32 {\n    let x: i32 = 5;\n    return undefinedName;\n}\n<!define>\n";

mockWindows("main");
mockIPC((cmd, args) => {
  const a = args as Record<string, unknown>;
  switch (cmd) {
    case "get_settings":
      return { settings: defaultSettings, path: "/tmp/settings.json", error: null };
    case "take_pending_opens":
      return (window as unknown as { __opened?: boolean }).__opened
        ? []
        : ((window as unknown as { __opened?: boolean }).__opened = true, [{ path: "/p/main.frc", is_dir: false }]);
    case "file_size":
      return SOURCE.length;
    case "read_file":
      return { text: SOURCE, encoding: "utf8", line_ending: "lf" };
    case "check_fractal":
      return {
        compiler: "/fake/Fractal",
        diagnostics: [{ severity: "error", message: "Undefined name 'undefinedName'", line: 4, col: 11, len: 13 }],
        failure: null,
        problem: null,
      };
    case "list_recovered":
    case "list_dir":
      return [];
    case "plugin:event|listen":
      return Math.floor(Math.random() * 1e9);
    default:
      void a;
      return null;
  }
});
