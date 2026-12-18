import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type ILink, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

/** ANSI colors in the spirit of Xcode's light and dark themes. */
const ANSI: Record<"light" | "dark", Partial<ITheme>> = {
  light: {
    black: "#262626", red: "#c41a16", green: "#007400", yellow: "#826b28", blue: "#0f68a0",
    magenta: "#9b2393", cyan: "#326d74", white: "#a6a6a6",
    brightBlack: "#5d6c79", brightRed: "#ff3b30", brightGreen: "#34c759", brightYellow: "#d0a000",
    brightBlue: "#0a84ff", brightMagenta: "#af52de", brightCyan: "#30b0c7", brightWhite: "#ffffff",
  },
  dark: {
    black: "#1f1f24", red: "#fc6a5d", green: "#67b7a4", yellow: "#d0bf69", blue: "#5dd8ff",
    magenta: "#fc5fa3", cyan: "#41a1c0", white: "#dfdfe0",
    brightBlack: "#6c7986", brightRed: "#ff8170", brightGreen: "#84d7c2", brightYellow: "#ffd479",
    brightBlue: "#6bdfff", brightMagenta: "#ff7ab2", brightCyan: "#7ad2e9", brightWhite: "#ffffff",
  },
};

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Exit handlers for running PTY sessions, by id (one app-wide listener). */
const exitHandlers = new Map<number, (code: number | null) => void>();
void listen<{ id: number; code: number | null }>("terminal-exit", (e) => {
  const handler = exitHandlers.get(e.payload.id);
  exitHandlers.delete(e.payload.id);
  handler?.(e.payload.code);
});

/** A clickable location found in the output (e.g. `main.frc 4:12:`). */
export interface OutputLocation {
  file: string;
  line: number;
  /** 0-based column. */
  col: number;
}

/** `main.frc:4:12` (current compilers, 1-based column) or `main.frc 4:12:` (older ones, 0-based). */
const LOCATION = /([\w./\\~-]+\.frc)(?: (\d+):(\d+):|:(\d+):(\d+))/g;

/**
 * xterm.js wired to Rust PTY sessions: theme and font follow the editor,
 * it fits its panel, and keystrokes go to whatever session is running.
 */
export class XtermPane {
  protected term: Terminal;
  protected session: number | null = null;
  private fit = new FitAddon();
  private opened = false;

  constructor(private el: HTMLElement) {
    this.term = new Terminal({
      cursorBlink: true,
      macOptionIsMeta: true,
      scrollback: 10000,
      fontFamily: css("--font-mono") || "monospace",
      fontSize: 12,
    });
    this.term.loadAddon(this.fit);
    this.term.onData((data) => this.input(data));
    this.term.onResize(({ cols, rows }) => {
      if (this.session !== null) void invoke("terminal_resize", { id: this.session, cols, rows }).catch(() => {});
    });
    new ResizeObserver(() => this.layout()).observe(el);
  }

  get running() {
    return this.session !== null;
  }

  /** The pane became visible: create it on first use and fit it. */
  show() {
    if (!this.opened) {
      this.term.open(this.el);
      this.opened = true;
      this.applyTheme();
    }
    this.layout();
  }

  focus() {
    this.term.focus();
  }

  /** Follow the app's theme and editor font. */
  applyTheme(fontFamily?: string, fontSize?: number) {
    const dark = document.documentElement.dataset.theme === "dark";
    this.term.options.theme = {
      ...ANSI[dark ? "dark" : "light"],
      background: css("--editor-bg"),
      foreground: css("--editor-fg"),
      cursor: css("--cursor"),
      cursorAccent: css("--editor-bg"),
      selectionBackground: css("--selection"),
    };
    if (fontFamily !== undefined) this.term.options.fontFamily = fontFamily;
    if (fontSize !== undefined) this.term.options.fontSize = Math.max(9, fontSize - 1);
    this.layout();
  }

  /** Make `file line:col` locations in the output clickable. */
  linkLocations(open: (location: OutputLocation) => void) {
    this.term.registerLinkProvider({
      provideLinks: (y, callback) => {
        const text = this.term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
        const links: ILink[] = [];
        for (const m of text.matchAll(LOCATION)) {
          const location = {
            file: m[1],
            line: Number(m[2] ?? m[4]),
            col: m[3] !== undefined ? Number(m[3]) : Math.max(0, Number(m[5]) - 1),
          };
          const start = m.index + 1;
          links.push({
            range: { start: { x: start, y }, end: { x: start + m[0].length - 1, y } },
            text: m[0],
            decorations: { underline: true, pointerCursor: true },
            activate: () => open(location),
          });
        }
        callback(links.length ? links : undefined);
      },
    });
  }

  /** Keystrokes: to the running session (subclasses may do more). */
  protected input(data: string) {
    if (this.session !== null) void invoke("terminal_write", { id: this.session, data }).catch(() => {});
  }

  /**
   * Start `command` (or the user's shell) in a PTY shown in this pane.
   * Resolves with its exit code when it ends.
   */
  protected spawn(command: string[] | undefined, cwd: string | null): Promise<number | null> {
    return new Promise((resolve, reject) => {
      const output = new Channel<ArrayBuffer>();
      output.onmessage = (data) => this.term.write(new Uint8Array(data));
      invoke<number>("terminal_spawn", {
        cwd,
        cols: this.term.cols,
        rows: this.term.rows,
        onData: output,
        command: command ?? null,
      }).then((id) => {
        this.session = id;
        exitHandlers.set(id, (code) => {
          if (this.session === id) this.session = null;
          resolve(code);
        });
      }, reject);
    });
  }

  /** Stop what's running. */
  async kill() {
    if (this.session !== null) await invoke("terminal_kill", { id: this.session }).catch(() => {});
  }

  write(text: string) {
    this.term.write(text);
  }

  clear() {
    this.term.reset();
  }

  private layout() {
    if (!this.opened || this.el.offsetParent === null) return; // hidden: nothing to measure
    try {
      this.fit.fit();
    } catch {
      // not laid out yet
    }
  }
}
