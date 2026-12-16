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
  /** Make the fake compiler fail with an error, or the program never exit. */
  buildFails: boolean;
  programHangs: boolean;
  /** Commands run in the Output pane, and files saved. */
  commands: string[][];
  saved: string[];
}
const hooks: TestHooks = {
  terminalWrites: [],
  emit,
  buildFails: false,
  programHangs: false,
  commands: [],
  saved: [],
};
(window as unknown as { __test: TestHooks }).__test = hooks;

let opened = false;
type Sink = { onmessage: (data: ArrayBuffer) => void };
let shell: Sink | null = null;
let shellId = 0;
let nextId = 1;
let line = "";
const encoder = new TextEncoder();
const sendTo = (sink: Sink | null, text: string) => sink?.onmessage(encoder.encode(text).buffer as ArrayBuffer);
const send = (text: string) => sendTo(shell, text);
/** The PTY session ends (as Rust reports it). */
const exit = (id: number, code: number | null) => setTimeout(() => void emit("terminal-exit", { id, code }), 20);

/** Fake compiler and program, run in the Output pane. */
function runCommand(id: number, sink: Sink, command: string[]) {
  hooks.commands.push(command);
  if (command[0] === "/fake/Fractal") {
    if (hooks.buildFails) {
      setTimeout(() => {
        sendTo(sink, "\x1b[91mError\x1b[0m: Undefined name 'undefinedName'\r\nmain.frc 4:11:  return undefinedName;\r\n");
        exit(id, 1);
      }, 20);
    } else exit(id, 0);
    return;
  }
  setTimeout(() => sendTo(sink, "Hello from Fractal!\r\n"), 20);
  if (!hooks.programHangs) exit(id, 0);
}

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
        return SOURCE.length; // also: "the build produced the program"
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
      case "find_fractal_compiler":
        return { path: "/fake/Fractal", problem: null };
      case "fractal_build_dir":
        return "/cache/builds/main";
      case "write_file":
        hooks.saved.push(String(a.path));
        return null;
      case "terminal_kill":
        exit(Number(a.id), null);
        return null;
      // Commands (build, run) go to the Output pane; otherwise a fake shell
      // that echoes what's typed and "runs" a line on Enter.
      case "terminal_spawn": {
        const id = nextId++;
        if (Array.isArray(a.command)) {
          runCommand(id, a.onData as Sink, a.command as string[]);
          return id;
        }
        shell = a.onData as Sink;
        shellId = id;
        setTimeout(() => send("fake-shell$ "), 10);
        return id;
      }
      case "terminal_write": {
        if (Number(a.id) !== shellId) return null;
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
