// Stands in for the Rust backend so the real frontend can run in a browser
// (Playwright). Opens one Fractal file whose check reports an error, and
// fakes a shell for the terminal.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { defaultSettings } from "../src/settings";

export const SOURCE = "<define>\nfn main(): i32 {\n    let x: i32 = 5;\n    return undefinedName;\n}\n<!define>\n";

interface TestHooks {
  /** Everything written to the terminal (keystrokes). */
  terminalWrites: string[];
  /** Emit an app event, e.g. a menu command: emit("menu", "undo"). */
  emit: typeof emit;
}
const hooks: TestHooks = { terminalWrites: [], emit };
(window as unknown as { __test: TestHooks }).__test = hooks;

let opened = false;
let shell: { onmessage: (data: ArrayBuffer) => void } | null = null;
let line = "";
const encoder = new TextEncoder();
const send = (text: string) => shell?.onmessage(encoder.encode(text).buffer as ArrayBuffer);

mockWindows("main");
mockIPC(
  (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "get_settings":
        return { settings: defaultSettings, path: "/tmp/settings.json", error: null };
      case "take_pending_opens":
        if (opened) return [];
        opened = true;
        return [{ path: "/p/main.frc", is_dir: false }];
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
      // A fake shell: echoes what's typed, "runs" a line on Enter.
      case "terminal_spawn":
        shell = a.onData as typeof shell;
        setTimeout(() => send("fake-shell$ "), 10);
        return 1;
      case "terminal_write": {
        const data = String(a.data);
        hooks.terminalWrites.push(data);
        if (data === "\r") {
          send(`\r\nran: ${line}\r\nfake-shell$ `);
          line = "";
        } else {
          line += data;
          send(data);
        }
        return null;
      }
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);
