import { decode, encodeValue, frameVariables, parseType, type DebugMap, type ReadMemory, type TypeSource, type ValueNode } from "./values";
import { conditionHolds, evaluateExpression, formatLogMessage, show } from "./expressions";
import type { BreakpointOptions } from "./breakpoints";

/**
 * A debugging session, over the Debug Adapter Protocol (lldb-dap on macOS,
 * gdb on Windows, through the Rust side). It launches the `-g` build, sends the breakpoints, follows
 * stops, and reads the call stack and the variables (through the compiler's
 * debug map, as the program has no DWARF variable information).
 */

export type DebugState = "idle" | "starting" | "running" | "stopped" | "ended";

export interface Frame {
  id: number;
  name: string;
  /** The source file (null for code without line information, e.g. C). */
  path: string | null;
  line: number;
}

export interface DebugEvent {
  session: number;
  event: string;
  body: Record<string, unknown> | null;
}

export interface DebugDeps {
  start(): Promise<{ session: number; capabilities: Record<string, unknown> }>;
  request<T = Record<string, unknown>>(command: string, args: Record<string, unknown>): Promise<T>;
  stop(): Promise<void>;
  /** Subscribe to the adapter's events; returns the unsubscribe. */
  listen(handler: (e: DebugEvent) => void): Promise<() => void>;
  /** Every breakpoint: 1-based lines per .frc file. */
  breakpoints(): Map<string, number[]>;
  /** Lines in `path` where the debugger couldn't place a breakpoint. */
  setUnverified(path: string, lines: number[]): void;
  /** Show where the program is stopped (null: clear it). */
  showExecution(path: string | null, line: number | null): void;
  /** The program's output, and the debugger's messages. */
  output(text: string, kind: "stdout" | "stderr" | "info"): void;
  /** The program's classes and enums (for showing values). */
  types(): TypeSource;
  /** A breakpoint's condition / log message (1-based line), if it has any. */
  breakpointOptions?(path: string, line: number): BreakpointOptions | null;
  /** Anything changed (state, stack, variables). */
  changed(): void;
}

const LEVELS = 64;

/**
 * A source path as the editor writes it: gdb gives Windows paths with
 * forward slashes (`C:/src/main.frc`).
 */
export function localPath(path: string) {
  return /^[A-Za-z]:\//.test(path) ? path.replace(/\//g, "\\") : path;
}

/**
 * gdb's own messages, which its adapter sends as the program's output:
 * not shown.
 */
const ADAPTER_CHATTER = [
  /^No source file named .*\.$/,
  /^Breakpoint \d+ \(.*\) pending\.$/,
  /^\[(New )?Thread .*\]$/,
  /^\[Thread .* exited with code \d+\]$/,
  /^\[Inferior \d+ \(process \d+\) exited.*\]$/,
];

/** `text` without gdb's own messages (whole lines only). */
export function withoutChatter(text: string) {
  return text
    .split(/(?<=\n)/)
    .filter((line) => !ADAPTER_CHATTER.some((re) => re.test(line.replace(/\r?\n$/, ""))))
    .join("");
}


/**
 * The debug map's function for a frame. LLDB names a frame after the
 * nearest symbol, and a loop's label is one: `main.While1` is in `main`,
 * `Counter.add.EndIf3` in `Counter.add`. The longest matching name wins.
 */
export function functionOf(map: DebugMap, frameName: string) {
  const name = frameName.replace(/^_/, "");
  let best: DebugMap["functions"][number] | undefined;
  for (const f of map.functions) {
    if ((name === f.name || name.startsWith(f.name + ".")) && (!best || f.name.length > best.name.length)) best = f;
  }
  return best;
}

/** A watch expression and its value at the last stop. */
export interface WatchResult {
  expression: string;
  /** The value (objects, arrays and pointers expand), or null with `error`. */
  node: ValueNode | null;
  error: string | null;
}

export class DebugSession {
  state: DebugState = "idle";
  /** Why it stopped ("breakpoint", "step", …) or how it ended. */
  reason = "";
  frames: Frame[] = [];
  selected = 0;
  variables: ValueNode[] = [];
  /** The program's globals, read at each stop. */
  globals: ValueNode[] = [];
  /** Watch expressions, evaluated at each stop (setWatches). */
  watches: string[] = [];
  watchResults: WatchResult[] = [];
  /** Where each global is (asked once per session); null: not found. */
  private globalAddresses = new Map<string, bigint | null>();
  private session = 0;
  private threadId = 1;
  /** Breakpoints the adapter has given an id: where they are. */
  private placed = new Map<number, { path: string; line: number }>();
  /** How many times each breakpoint (path:line) was hit with its condition holding, this session. */
  private hits = new Map<string, number>();
  /** What the adapter can do (`initialize`'s answer). */
  private capabilities: Record<string, unknown> = {};
  /** Ids of breakpoints gdb set as pending (before the program loaded). */
  private pending = new Set<number>();
  /** Per file, the lines the adapter couldn't place a breakpoint on. */
  private unverified = new Map<string, Set<number>>();
  private map: DebugMap | null = null;

  private unlisten: (() => void) | null = null;
  private initialized: (() => void) | null = null;
  /** Bumped on each stop: older variable reads are dropped. */
  private generation = 0;
  private endWaiters: (() => void)[] = [];

  /** Resolves when the current (or next) session ends. */
  ended(): Promise<void> {
    return new Promise((resolve) => this.endWaiters.push(resolve));
  }

  constructor(private deps: DebugDeps) {}

  get active() {
    return this.state === "starting" || this.state === "running" || this.state === "stopped";
  }

  /** Debug `program` (a `-g` build), with its debug map. */
  async launch(program: string, cwd: string, map: DebugMap | null) {
    if (this.active) await this.terminate();
    this.map = map;
    this.frames = [];
    this.variables = [];
    this.globals = [];
    this.watchResults = [];
    this.globalAddresses.clear();
    this.hits.clear();
    this.capabilities = {};
    this.placed.clear();
    this.pending.clear();
    this.unverified.clear();
    this.set("starting", "");
    this.unlisten?.();
    // Events that come before start() returns (gdb sends `initialized`
    // right after answering `initialize`) wait until the session's id is known.
    let early: DebugEvent[] | null = [];
    this.unlisten = await this.deps.listen((e) => {
      if (early) early.push(e);
      else if (e.session === this.session) void this.onEvent(e);
    });
    const ready = new Promise<void>((resolve) => (this.initialized = resolve));
    try {
      const started = await this.deps.start();
      this.session = started.session;
      this.capabilities = started.capabilities ?? {};
      const waiting = early;
      early = null;
      for (const e of waiting) if (e.session === this.session) void this.onEvent(e);
      // The adapter answers `launch` only after configurationDone.
      // The debug information says "assembly", which recent LLDBs refuse to evaluate
      // expressions in (the globals' addresses): use C. gdb ignores the setting.
      const preRunCommands = ["settings set target.language c"];
      const launched = this.deps.request("launch", { program, cwd, args: [], stopOnEntry: false, preRunCommands });
      await ready;
      for (const [path, lines] of this.deps.breakpoints()) await this.sendBreakpoints(path, lines);
      await this.deps.request("configurationDone", {});
      await launched;
      // The program has loaded: a breakpoint still pending isn't in it.
      for (const id of this.pending) this.resolved(id, false);
      this.pending.clear();
      if (this.state === "starting") this.set("running", "");
    } catch (err) {
      this.deps.output(`${String(err)}\n`, "stderr");
      await this.end("failed");
    }
  }

  /** Breakpoints in `path` changed (during a session). */
  async updateBreakpoints(path: string, lines: number[]) {
    if (this.active && this.state !== "starting") await this.sendBreakpoints(path, lines).catch(() => undefined);
  }

  private async sendBreakpoints(path: string, lines: number[]) {
    const body = await this.deps.request<{ breakpoints?: { id?: number; verified?: boolean; reason?: string }[] }>("setBreakpoints", {
      source: { path },
      breakpoints: lines.map((line) => ({ line })),
    });
    for (const [id, at] of this.placed) {
      if (at.path === path) {
        this.placed.delete(id);
        this.pending.delete(id);
      }
    }
    const unverified = new Set<number>();
    lines.forEach((line, i) => {
      const placed = body.breakpoints?.[i];
      if (!placed || placed.verified) return;
      // gdb sets a breakpoint as pending until the program has loaded,
      // then sends a `breakpoint` event; once it has, pending is final.
      if (placed.reason === "pending" && placed.id !== undefined && this.state === "starting") this.pending.add(placed.id);
      else unverified.add(line);
    });
    body.breakpoints?.forEach((placed, i) => {
      if (placed.id !== undefined && i < lines.length) this.placed.set(placed.id, { path, line: lines[i] });
    });
    this.unverified.set(path, unverified);
    this.deps.setUnverified(path, [...unverified]);
  }

  /** A breakpoint the adapter resolved later (or, pending, never did). */
  private resolved(id: number, verified: boolean) {
    const at = this.placed.get(id);
    if (!at) return;
    this.pending.delete(id);
    const lines = this.unverified.get(at.path) ?? new Set<number>();
    if (verified) lines.delete(at.line);
    else lines.add(at.line);
    this.unverified.set(at.path, lines);
    this.deps.setUnverified(at.path, [...lines]);
  }

  continue = () => this.resume("continue");
  stepOver = () => this.resume("next");
  stepInto = () => this.resume("stepIn");
  stepOut = () => this.resume("stepOut");

  async pause() {
    if (this.state === "running") await this.deps.request("pause", { threadId: this.threadId }).catch(() => undefined);
  }

  private async resume(command: string) {
    if (this.state !== "stopped") return;
    this.set("running", "");
    this.deps.showExecution(null, null);
    await this.deps.request(command, { threadId: this.threadId }).catch((err) => this.deps.output(`${String(err)}\n`, "stderr"));
  }

  /** Stop debugging (and the program). */
  async terminate() {
    if (!this.active) return;
    await this.deps.stop().catch(() => undefined);
    await this.end("stopped");
  }

  /** Show another frame of the call stack. */
  async selectFrame(index: number) {
    if (index < 0 || index >= this.frames.length) return;
    this.selected = index;
    const frame = this.frames[index];
    this.deps.showExecution(frame.path, frame.path ? frame.line : null);
    const generation = this.generation;
    const view = await this.frameView(frame, generation);
    if (!view || this.selected !== index) return; // went on, or another frame was picked meanwhile
    Object.assign(this, view);
    this.deps.changed();
  }

  private async onEvent(e: DebugEvent) {
    const body = (e.body ?? {}) as Record<string, unknown>;
    switch (e.event) {
      case "initialized":
        this.initialized?.();
        this.initialized = null;
        return;
      case "output": {
        const category = String(body.category ?? "console");
        const text = String(body.output ?? "");
        if (category !== "stdout" && category !== "stderr") return;
        const shown = withoutChatter(text);
        if (shown) this.deps.output(shown, category);
        return;
      }
      case "breakpoint": {
        const placed = (body.breakpoint ?? {}) as { id?: number; verified?: boolean; reason?: string };
        if (placed.id === undefined || body.reason === "removed") return;
        if (placed.verified) this.resolved(placed.id, true);
        else if (placed.reason !== "pending") this.resolved(placed.id, false);
        return;
      }
      case "stopped":
        this.threadId = Number(body.threadId ?? this.threadId);
        await this.stopped(String(body.reason ?? ""));
        return;
      case "continued":
        if (this.state === "stopped") this.set("running", "");
        return;
      case "exited":
        this.deps.output(`\nProgram exited with code ${String(body.exitCode ?? "?")}\n`, "info");
        return;
      case "terminated":
      case "ended":
        await this.end("ended");
        return;
    }
  }

  /**
   * The program stopped. At a breakpoint with a condition that doesn't
   * hold, one still ignored, or a logpoint, it goes on without showing the
   * stop. A breakpoint hit again says how many times.
   */
  private async stopped(reason: string) {
    const generation = ++this.generation;
    const frames = await this.fetchStack();
    if (generation !== this.generation) return;
    if (reason.includes("breakpoint") && (await this.passBreakpoint(frames))) return;
    // Show the first frame in Fractal code (a stop inside C shows its caller),
    // its values read before anything changes: never one frame with another's variables.
    const index = Math.max(0, frames.findIndex((f) => f.path));
    const view = await this.frameView(frames[index], generation);
    if (!view) return;
    this.frames = frames;
    this.selected = index;
    Object.assign(this, view);
    const frame = frames[index];
    if (frame) this.deps.showExecution(frame.path, frame.path ? frame.line : null);
    const hits = reason.includes("breakpoint") && frame?.path ? this.hitCount(frame.path, frame.line) : 0;
    this.set("stopped", hits > 1 ? `${reason}, hit ${hits} times` : reason);
  }

  /** How many times the breakpoint at `path`:`line` was hit this session (with its condition holding). */
  hitCount(path: string, line: number) {
    return this.hits.get(`${path}:${line}`) ?? 0;
  }

  /**
   * At a breakpoint: true if it went on — its condition is false, it's
   * still being ignored, or it's a logpoint. Counts the hit otherwise.
   */
  private async passBreakpoint(frames: Frame[]): Promise<boolean> {
    const frame = frames.find((f) => f.path);
    if (!frame?.path) return false;
    const options = this.deps.breakpointOptions?.(frame.path, frame.line) ?? null;
    const roots = options?.condition || options?.log ? await this.valuesAt(frame) : [];
    const where = `${frame.path.slice(Math.max(frame.path.lastIndexOf("/"), frame.path.lastIndexOf("\\")) + 1)}:${frame.line}`;
    if (options?.condition) {
      try {
        if (!(await conditionHolds(options.condition, roots))) return this.goOn();
      } catch (e) {
        this.deps.output(`The condition of the breakpoint at ${where} (${options.condition}) failed: ${e instanceof Error ? e.message : String(e)}. Stopped there.\n`, "stderr");
        return false;
      }
    }
    const key = `${frame.path}:${frame.line}`;
    const hits = (this.hits.get(key) ?? 0) + 1;
    this.hits.set(key, hits);
    if (options?.ignore && hits <= options.ignore) return this.goOn();
    if (!options?.log) return false;
    this.deps.output(`${await formatLogMessage(options.log, roots)}\n`, "info");
    return this.goOn();
  }

  /**
   * Set a variable (a number, bool or plain enum: a node with `editable`)
   * to `text`, by writing its memory; then read the frame again. Throws
   * with the reason if it can't.
   */
  async setValue(node: ValueNode, text: string) {
    if (this.state !== "stopped") throw new Error("The program isn't paused.");
    if (!node.editable) throw new Error(`${node.name} can't be set: only numbers, bools and enums without values can.`);
    const bytes = encodeValue(text, node.editable.type, this.deps.types());
    if (!this.capabilities.supportsWriteMemoryRequest) {
      throw new Error("This debugger can't change the program's memory (it has no writeMemory).");
    }
    let data = "";
    for (const b of bytes) data += String.fromCharCode(b);
    await this.deps.request("writeMemory", { memoryReference: "0x" + node.editable.address.toString(16), offset: 0, data: btoa(data) });
    await this.selectFrame(this.selected);
  }

  private async goOn() {
    await this.deps.request("continue", { threadId: this.threadId }).catch((err) => this.deps.output(`${String(err)}\n`, "stderr"));
    return true;
  }

  /** A frame's variables, then the globals (what expressions can name). */
  private async valuesAt(frame: Frame): Promise<ValueNode[]> {
    const fn = this.map ? functionOf(this.map, frame.name) : undefined;
    const rbp = fn ? await this.register(frame.id, "rbp") : null;
    const locals = fn && rbp !== null ? await frameVariables(fn, frame.line, rbp, this.deps.types(), this.reader()) : [];
    return [...locals, ...(await this.readGlobals(frame.id))];
  }

  /** The globals' values now (their addresses come from the symbols, asked once). */
  private async readGlobals(frameId: number): Promise<ValueNode[]> {
    const out: ValueNode[] = [];
    for (const g of this.map?.globals ?? []) {
      if (!this.globalAddresses.has(g.symbol)) this.globalAddresses.set(g.symbol, await this.symbolAddress(g.symbol, frameId));
      const address = this.globalAddresses.get(g.symbol);
      if (address === null || address === undefined) continue;
      const bytes = await this.reader()(address, Math.max(g.size, 1));
      out.push(bytes ? await decode(g.name, parseType(g.type), bytes, 0, address, this.deps.types(), this.reader()) : { name: g.name, type: g.type, value: "(unreadable)" });
    }
    return out;
  }

  private async symbolAddress(symbol: string, frameId: number): Promise<bigint | null> {
    // As the map writes it (`counter`; `_counter` on macOS), or as C would: LLDB adds the `_` itself.
    for (const expression of new Set([`(void*)&${symbol}`, `(void*)&${symbol.replace(/^_/, "")}`, `(void*)&_${symbol}`])) {
      const result = await this.deps
        .request<{ result?: string }>("evaluate", { expression, frameId, context: "watch" })
        .then((b) => /0x[0-9a-f]+/i.exec(String(b.result ?? ""))?.[0] ?? null)
        .catch(() => null);
      if (result) return BigInt(result);
    }
    return null;
  }

  /** Set the watch expressions (and evaluate them, if stopped). */
  async setWatches(watches: string[]) {
    this.watches = [...watches];
    if (this.state === "stopped") {
      const generation = this.generation;
      const results = await this.evaluateWatches([...this.variables, ...this.globals]);
      if (generation === this.generation) this.watchResults = results;
    }
    this.deps.changed();
  }

  private async evaluateWatches(roots: ValueNode[]): Promise<WatchResult[]> {
    const results: WatchResult[] = [];
    for (const expression of this.watches) {
      try {
        const result = await evaluateExpression(expression, roots);
        results.push({
          expression,
          node: "node" in result ? { ...result.node, name: expression } : { name: expression, type: "", value: show(result.value) },
          error: null,
        });
      } catch (e) {
        results.push({ expression, node: null, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return results;
  }

  private async fetchStack(): Promise<Frame[]> {
    const body = await this.deps
      .request<{ stackFrames?: { id: number; name: string; line: number; source?: { path?: string } }[] }>("stackTrace", {
        threadId: this.threadId,
        startFrame: 0,
        levels: LEVELS,
      })
      .catch(() => ({ stackFrames: [] }));
    return (body.stackFrames ?? []).map((f) => ({
      id: f.id,
      // `main.While1` (a loop's label) is shown as the function, `main`.
      name: (this.map && functionOf(this.map, f.name)?.name) ?? f.name,
      path: f.source?.path && /\.frc$/i.test(f.source.path) ? localPath(f.source.path) : null,
      line: f.line,
    }));
  }

  /**
   * What the Variables view shows at a frame (its variables through the
   * debug map, the globals, the watches), all read before any is shown.
   * Null if the program went on meanwhile.
   */
  private async frameView(frame: Frame | undefined, generation: number) {
    const fn = frame && this.map ? functionOf(this.map, frame.name) : undefined;
    const globals = frame ? await this.readGlobals(frame.id) : [];
    if (generation !== this.generation) return null;
    const rbp = frame && fn ? await this.register(frame.id, "rbp") : null;
    if (generation !== this.generation) return null;
    const variables = frame && fn && rbp !== null ? await frameVariables(fn, frame.line, rbp, this.deps.types(), this.reader()) : [];
    if (generation !== this.generation) return null;
    const watchResults = await this.evaluateWatches([...variables, ...globals]);
    if (generation !== this.generation) return null;
    return { globals, variables, watchResults };
  }

  /** A register of a frame (e.g. its rbp). */
  private async register(frameId: number, name: string): Promise<bigint | null> {
    const parse = (text: unknown) => {
      const m = /0x[0-9a-f]+/i.exec(String(text ?? ""));
      return m ? BigInt(m[0]) : null;
    };
    const evaluated = await this.deps
      .request<{ result?: string }>("evaluate", { expression: `$${name}`, frameId, context: "watch" })
      .then((b) => parse(b.result))
      .catch(() => null);
    if (evaluated !== null) return evaluated;
    // lldb-dap's "Registers" scope lists them too.
    const scopes = await this.deps
      .request<{ scopes?: { name: string; variablesReference: number }[] }>("scopes", { frameId })
      .catch(() => ({ scopes: [] }));
    const registers = scopes.scopes?.find((s) => /register/i.test(s.name));
    if (!registers) return null;
    const find = async (reference: number, depth: number): Promise<bigint | null> => {
      const vars = await this.deps
        .request<{ variables?: { name: string; value: string; variablesReference: number }[] }>("variables", { variablesReference: reference })
        .catch(() => ({ variables: [] }));
      for (const v of vars.variables ?? []) {
        if (v.name === name) return parse(v.value);
      }
      for (const v of vars.variables ?? []) {
        if (depth > 0 && v.variablesReference) {
          const found = await find(v.variablesReference, depth - 1);
          if (found !== null) return found;
        }
      }
      return null;
    };
    return find(registers.variablesReference, 1);
  }

  /** Read the stopped program's memory (DAP readMemory). */
  private reader(): ReadMemory {
    return async (address, count) => {
      const body = await this.deps
        .request<{ data?: string }>("readMemory", { memoryReference: "0x" + address.toString(16), offset: 0, count })
        .catch(() => null);
      if (!body?.data) return null;
      const raw = atob(body.data);
      const bytes = new Uint8Array(count);
      for (let i = 0; i < Math.min(count, raw.length); i++) bytes[i] = raw.charCodeAt(i);
      return bytes;
    };
  }

  private async end(reason: string) {
    if (this.state === "ended" || this.state === "idle") return;
    this.generation++;
    this.frames = [];
    this.variables = [];
    this.globals = [];
    this.watchResults = [];
    this.deps.showExecution(null, null);
    this.unlisten?.();
    this.unlisten = null;
    this.set("ended", reason);
    for (const resolve of this.endWaiters.splice(0)) resolve();
  }

  private set(state: DebugState, reason: string) {
    this.state = state;
    this.reason = reason;
    this.deps.changed();
  }
}
