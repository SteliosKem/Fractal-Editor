import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type ITheme } from "@xterm/xterm";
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

/**
 * The integrated terminal: xterm.js on top of a shell in a Rust PTY. The
 * shell starts the first time the terminal is shown, in the workspace
 * folder; when it exits, any key starts a new one.
 */
export class TerminalView {
  private term: Terminal;
  private fit = new FitAddon();
  private id: number | null = null;
  private opened = false;
  private starting = false;
  private exited = false;

  constructor(
    private el: HTMLElement,
    private cwd: () => string | null,
  ) {
    this.term = new Terminal({
      cursorBlink: true,
      allowProposedApi: false,
      macOptionIsMeta: true,
      scrollback: 5000,
      fontFamily: css("--font-mono") || "monospace",
      fontSize: 12,
    });
    this.term.loadAddon(this.fit);

    this.term.onData((data) => {
      if (this.exited) return void this.restart();
      if (this.id !== null) void invoke("terminal_write", { id: this.id, data }).catch(() => {});
    });
    this.term.onResize(({ cols, rows }) => {
      if (this.id !== null) void invoke("terminal_resize", { id: this.id, cols, rows }).catch(() => {});
    });
    void listen<{ id: number; code: number | null }>("terminal-exit", (e) => {
      if (e.payload.id !== this.id) return;
      this.id = null;
      this.exited = true;
      const code = e.payload.code ?? "unknown";
      this.term.write(`\r\n\x1b[2m[Process exited with code ${code}. Press any key to start a new shell.]\x1b[0m\r\n`);
    });
    new ResizeObserver(() => this.layout()).observe(el);
  }

  /** The terminal became visible: create it on first use and fit it. */
  show() {
    if (!this.opened) {
      this.term.open(this.el);
      this.opened = true;
      this.applyTheme();
    }
    this.layout();
    if (this.id === null && !this.exited) void this.start();
    this.term.focus();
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

  /** Kill the shell and start a fresh one. */
  async restart() {
    if (this.id !== null) await invoke("terminal_kill", { id: this.id }).catch(() => {});
    this.id = null;
    this.exited = false;
    this.term.reset();
    await this.start();
  }

  private layout() {
    if (!this.opened || this.el.offsetParent === null) return; // hidden: nothing to measure
    try {
      this.fit.fit();
    } catch {
      // not laid out yet
    }
  }

  private async start() {
    if (this.starting) return;
    this.starting = true;
    try {
      const output = new Channel<ArrayBuffer>();
      output.onmessage = (data) => this.term.write(new Uint8Array(data));
      this.id = await invoke<number>("terminal_spawn", {
        cwd: this.cwd(),
        cols: this.term.cols,
        rows: this.term.rows,
        onData: output,
      });
    } catch (err) {
      this.exited = true;
      this.term.write(`\x1b[31m${String(err)}\x1b[0m\r\n\x1b[2m[Press any key to try again.]\x1b[0m\r\n`);
    } finally {
      this.starting = false;
    }
  }
}
