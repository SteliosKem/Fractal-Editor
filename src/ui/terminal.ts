import { XtermPane } from "./xterm";

/**
 * The Terminal tab: the user's shell. It starts the first time the tab is
 * shown, in the workspace folder; after it exits, any key starts a new one.
 */
export class TerminalView extends XtermPane {
  private exited = false;
  private starting = false;

  constructor(
    el: HTMLElement,
    private cwd: () => string | null,
  ) {
    super(el);
  }

  override show() {
    super.show();
    if (!this.running && !this.exited) void this.start();
    this.focus();
  }

  /** Kill the shell and start a fresh one. */
  async restart() {
    await this.kill();
    this.exited = false;
    this.clear();
    await this.start();
  }

  protected override input(data: string) {
    if (this.exited) void this.restart();
    else super.input(data);
  }

  private async start() {
    if (this.starting) return;
    this.starting = true;
    try {
      const exit = this.spawn(undefined, this.cwd());
      this.starting = false;
      const code = await exit;
      this.exited = true;
      this.write(`\r\n\x1b[2m[Process exited with code ${code ?? "unknown"}. Press any key to start a new shell.]\x1b[0m\r\n`);
    } catch (err) {
      this.exited = true;
      this.write(`\x1b[31m${String(err)}\x1b[0m\r\n\x1b[2m[Press any key to try again.]\x1b[0m\r\n`);
    } finally {
      this.starting = false;
    }
  }
}

/**
 * The Output tab: build output and the program being run. Runs one command
 * at a time; while it runs, typing goes to it (so programs can read input).
 */
export class OutputView extends XtermPane {
  /** Run `command` in `cwd`, showing its output; resolves with its exit code. */
  run(command: string[], cwd: string | null): Promise<number | null> {
    return this.spawn(command, cwd);
  }

  /** Print a line (ANSI allowed). */
  line(text = "") {
    this.write(`${text}\r\n`);
  }
}
