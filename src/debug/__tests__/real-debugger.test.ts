/**
 * The editor's debug session against the real thing: the Fractal compiler
 * (FRACTAL_COMPILER) builds a -g program, and the debug adapter the app uses
 * runs it: Xcode's lldb-dap on macOS, gdb (-i=dap) on Windows. The
 * session class, the path translation and the variable decoding are the
 * ones the app uses; only the transport (Tauri there) is replaced by a
 * small client here. Skipped without the compiler, the adapter, or macOS
 * Developer Tools access.
 */
import { describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DebugSession, type DebugDeps, type DebugEvent } from "../session";
import type { DebugMap, Layout, TypeSource, ValueNode } from "../values";

const compiler = process.env.FRACTAL_COMPILER ?? "";
const windows = process.platform === "win32";
/** The adapter and its arguments, as debugger.rs starts it. */
const adapter = (() => {
  try {
    if (windows) {
      const gdb = execFileSync("where", ["gdb"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
      // gdb's Python library, as debugger.rs's python_home finds it.
      const home = dirname(dirname(gdb));
      return {
        program: gdb,
        args: ["-q", "-i=dap", "-iex", "set print thread-events off", "-iex", "unset environment PYTHONHOME"],
        env: existsSync(join(home, "lib")) ? { PYTHONHOME: home } : {},
      };
    }
    return { program: execFileSync("xcrun", ["-f", "lldb-dap"], { encoding: "utf8" }).trim(), args: [], env: {} };
  } catch {
    return null;
  }
})();
const allowed = (() => {
  if (windows) return true;
  try {
    return /enabled/.test(execFileSync("/usr/sbin/DevToolsSecurity", ["-status"], { encoding: "utf8" }));
  } catch {
    return false;
  }
})();
const ready = !!compiler && existsSync(compiler) && !!adapter?.program && allowed;

const SOURCE = `<define>
class Point {
    public x: i32;
    public y: f64;
    public tag: u8;
}
enum Shape { Circle(i64), Empty }
fn scale(p: (Point), k: i32): i32 {
    let doubled = p->x * k;
    return doubled;
}
<!define>
let p = Point { x: 4, y: 2.5, tag: 'A' };
let s = Shape.Circle(9);
let name: str = "fractal";
let values: [i32, 3] = [7, 8, 9];
let total = scale(&p, 2);
return total;
`;

/** A minimal Debug Adapter Protocol client over the adapter's stdio. */
function adapterClient() {
  const child = spawn(adapter!.program, adapter!.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: { ...process.env, ...adapter!.env } });
  let seq = 1;
  let buffer = Buffer.alloc(0);
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  const listeners: ((e: DebugEvent) => void)[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const header = buffer.indexOf("\r\n\r\n");
      if (header < 0) return;
      const length = Number(/Content-Length: (\d+)/.exec(buffer.subarray(0, header).toString())?.[1]);
      if (buffer.length < header + 4 + length) return;
      const message = JSON.parse(buffer.subarray(header + 4, header + 4 + length).toString());
      buffer = buffer.subarray(header + 4 + length);
      if (message.type === "response") pending.get(message.request_seq)?.(message);
      if (message.type === "event") for (const l of listeners) l({ session: 1, event: message.event, body: message.body });
    }
  });
  const request = <T,>(command: string, args: Record<string, unknown>) =>
    new Promise<T>((resolve, reject) => {
      const n = seq++;
      pending.set(n, (m) =>
        m.success === false ? reject(new Error(`${command}: ${JSON.stringify(m.body ?? m.message)}`)) : resolve((m.body ?? {}) as T),
      );
      const body = JSON.stringify({ seq: n, type: "request", command, arguments: args });
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    });
  return { child, request, listeners };
}

/** The compiler's symbols for the program's classes and enums (as debugTypes() in main.ts). */
function typesFrom(path: string): TypeSource {
  const out = execFileSync(compiler, ["-f", path, "-o", join(path, "..", "check"), "--check", "--symbols"], { encoding: "utf8" });
  const definitions = JSON.parse(out).symbols.definitions as { kind: string; name: string; container?: string; signature?: string; layout?: Layout }[];
  const layout = (kind: string, name: string) => definitions.find((d) => d.kind === kind && d.name === name)?.layout ?? null;
  return {
    classLayout: (name) => layout("class", name),
    enumLayout: (name) => layout("enum", name),
    enumVariants: (name) =>
      definitions.some((d) => d.kind === "enum" && d.name === name)
        ? definitions
            .filter((d) => d.kind === "enumerator" && d.container === name)
            .map((d) => {
              const m = /^\w+(?:\((.*)\))?\s*=\s*(-?\d+)$/.exec(d.signature ?? "");
              return { name: d.name, value: m ? Number(m[2]) : 0, carries: m?.[1] ?? null };
            })
        : null,
  };
}

async function flatten(nodes: ValueNode[], depth = 1): Promise<string[]> {
  const out: string[] = [];
  for (const n of nodes) {
    out.push(`${n.name} = ${n.value}`);
    if (n.children && depth > 0) out.push(...(await flatten(await n.children(), depth - 1)).map((l) => "  " + l));
  }
  return out;
}

describe.skipIf(!ready)("the debugger with the real adapter", () => {
  it("stops at a breakpoint, shows the variables, steps into a function and finishes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-lldb-"));
    const source = join(dir, "prog.frc");
    writeFileSync(source, SOURCE);
    execFileSync(compiler, ["-f", source, "-o", join(dir, "out"), "-g"], { stdio: "ignore" });
    const program = join(dir, "out", windows ? "prog.exe" : "prog");
    const map = JSON.parse(readFileSync(join(dir, "out", "prog.debug.json"), "utf8")) as DebugMap;

    const client = adapterClient();
    const output: string[] = [];
    const shown: (string | null)[] = [];
    const unverified = new Map<string, number[]>();
    const deps: DebugDeps = {
      start: async () => ({ session: 1, capabilities: await client.request("initialize", { adapterID: windows ? "gdb" : "lldb", clientID: "test", pathFormat: "path", linesStartAt1: true, columnsStartAt1: true }) }),
      request: (command, args) => client.request(command, args),
      stop: async () => void (await client.request("disconnect", { terminateDebuggee: true }).catch(() => undefined)),
      listen: async (handler) => {
        client.listeners.push(handler);
        return () => void client.listeners.splice(client.listeners.indexOf(handler), 1);
      },
      breakpoints: () => new Map([[source, [17]]]), // let total = scale(&p, 2);
      setUnverified: (path, lines) => unverified.set(path, lines),
      showExecution: (path, line) => shown.push(path ? `${path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)}:${line}` : null),
      output: (text) => output.push(text),
      types: () => typesFrom(source),
      changed: () => {},
    };
    const session = new DebugSession(deps);
    const until = async (check: () => boolean, ms = 30000) => {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) throw new Error(`timed out (state ${session.state}, shown ${shown.join(" ")}, output ${JSON.stringify(output.join(""))}, reason ${session.reason})`);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    try {
      const ended = session.ended();
      await session.launch(program, dir, map);
      await until(() => session.state === "stopped" && session.variables.length > 0);
      expect(session.frames[0]).toMatchObject({ name: "main", path: source, line: 17 });
      expect(shown[shown.length - 1]).toBe("prog.frc:17");
      expect(unverified.get(source) ?? []).toEqual([]);
      expect(await flatten(session.variables)).toEqual([
        "p = Point { … }",
        "  x = 4",
        "  y = 2.5",
        "  tag = 65 'A'",
        "s = Shape.Circle(9)",
        "  value = 9",
        'name = "fractal"',
        "values = 3 elements",
        "  [0] = 7",
        "  [1] = 8",
        "  [2] = 9",
      ]);

      // Into scale(): its parameters, through the pointer.
      await session.stepInto();
      await until(() => session.state === "stopped" && session.frames[0]?.name === "scale" && session.variables.length > 0);
      expect(session.frames.map((f) => f.name).slice(0, 2)).toEqual(["scale", "main"]);
      const inScale = await flatten(session.variables);
      expect(inScale[0]).toMatch(/^p = 0x/);
      expect(inScale).toContain("k = 2");

      // The caller's frame still shows main's variables.
      await session.selectFrame(1);
      expect((await flatten(session.variables, 0))[0]).toBe("p = Point { … }");

      await session.continue();
      await ended;
      expect(output.join("")).toContain("exited with code 8");
      // Only the program's output and the editor's own message: no gdb chatter.
      expect(output.join("").trim()).toBe("Program exited with code 8");
    } finally {
      await session.terminate();
      client.child.kill();
    }
  }, 120000);

  it("reads globals, skips a breakpoint until its condition holds, logs, and watches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-dbg-cond-"));
    const source = join(dir, "loop.frc");
    // Line 8 runs once per turn of the loop.
    writeFileSync(source, `<define>
let counter: i64 = 100;
<!define>

let i: i32 = 0;
let sum: i64 = 0;
while i < 5 => {
    sum = sum + i;
    counter = counter + 1;
    i = i + 1;
}
return 0;
`);
    execFileSync(compiler, ["-f", source, "-o", join(dir, "out"), "-g"], { stdio: "ignore" });
    const program = join(dir, "out", windows ? "loop.exe" : "loop");
    const map = JSON.parse(readFileSync(join(dir, "out", "loop.debug.json"), "utf8")) as DebugMap;
    const client = adapterClient();
    const output: string[] = [];
    const options = new Map<number, { condition?: string; log?: string }>([
      [8, { condition: "i == 3" }],
      [9, { log: "counter={counter}, sum={sum}" }],
    ]);
    const session = new DebugSession({
      start: async () => ({ session: 1, capabilities: await client.request("initialize", { adapterID: windows ? "gdb" : "lldb", clientID: "test", pathFormat: "path", linesStartAt1: true, columnsStartAt1: true }) }),
      request: (command, args) => client.request(command, args),
      stop: async () => void (await client.request("disconnect", { terminateDebuggee: true }).catch(() => undefined)),
      listen: async (handler) => {
        client.listeners.push(handler);
        return () => void client.listeners.splice(client.listeners.indexOf(handler), 1);
      },
      breakpoints: () => new Map([[source, [8, 9]]]),
      breakpointOptions: (_path, line) => options.get(line) ?? null,
      setUnverified: () => {},
      showExecution: () => {},
      output: (text) => output.push(text),
      types: () => typesFrom(source),
      changed: () => {},
    });
    const until = async (check: () => boolean, ms = 30000) => {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) throw new Error(`timed out (state ${session.state}, output ${JSON.stringify(output.join(""))})`);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    try {
      const ended = session.ended();
      await session.setWatches(["sum * 2", "counter - 100"]);
      await session.launch(program, dir, map);
      await until(() => session.state === "stopped" && session.variables.length > 0);
      // Stopped only when i == 3: the logpoint on line 9 ran for i = 0, 1, 2.
      expect((await flatten(session.variables, 0))).toEqual(["i = 3", "sum = 3"]);
      expect(await flatten(session.globals, 0)).toEqual(["counter = 103"]);
      expect(session.watchResults.map((w) => w.node?.value ?? w.error)).toEqual(["6", "3"]);
      expect(output.join("")).toContain("counter=100, sum=0\ncounter=101, sum=1\ncounter=102, sum=3\n");
      options.clear();
      await session.continue();
      await until(() => session.state === "stopped" || session.state === "ended");
      // Without options, line 9 now stops.
      expect(session.frames[0]?.line).toBe(9);
      await session.terminate();
      await ended;
    } finally {
      await session.terminate();
      client.child.kill();
    }
  }, 120000);

  it("ignores a breakpoint the first times, and sets a variable the program then uses", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-dbg-set-"));
    const source = join(dir, "count.frc");
    writeFileSync(source, `<define>
let counter: i64 = 100;
<!define>

let i: i32 = 0;
let sum: i64 = 0;
while i < 6 => {
    sum = sum + i;
    counter = counter + 1;
    i = i + 1;
}
return 0;
`);
    execFileSync(compiler, ["-f", source, "-o", join(dir, "out"), "-g"], { stdio: "ignore" });
    const program = join(dir, "out", windows ? "count.exe" : "count");
    const map = JSON.parse(readFileSync(join(dir, "out", "count.debug.json"), "utf8")) as DebugMap;
    const client = adapterClient();
    const output: string[] = [];
    const session = new DebugSession({
      start: async () => ({ session: 1, capabilities: await client.request("initialize", { adapterID: windows ? "gdb" : "lldb", clientID: "test", pathFormat: "path", linesStartAt1: true, columnsStartAt1: true }) }),
      request: (command, args) => client.request(command, args),
      stop: async () => void (await client.request("disconnect", { terminateDebuggee: true }).catch(() => undefined)),
      listen: async (handler) => {
        client.listeners.push(handler);
        return () => void client.listeners.splice(client.listeners.indexOf(handler), 1);
      },
      breakpoints: () => new Map([[source, [8]]]),
      breakpointOptions: (_path, line) => (line === 8 ? { ignore: 2 } : null),
      setUnverified: () => {},
      showExecution: () => {},
      output: (text) => output.push(text),
      types: () => typesFrom(source),
      changed: () => {},
    });
    const until = async (check: () => boolean, ms = 30000) => {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) throw new Error(`timed out (state ${session.state}, output ${JSON.stringify(output.join(""))})`);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    try {
      await session.launch(program, dir, map);
      await until(() => session.state === "stopped" && session.variables.length > 0);
      // The first two turns went by: i == 2, the third hit.
      expect(await flatten(session.variables, 0)).toEqual(["i = 2", "sum = 1"]);
      expect(session.reason).toBe("breakpoint, hit 3 times");
      const i = session.variables.find((v) => v.name === "i")!;
      const counter = session.globals.find((g) => g.name === "counter")!;
      // Skip ahead: the program goes on from i = 4, and counter starts over.
      await session.setValue(i, "4");
      await session.setValue(counter, "0");
      expect(await flatten(session.variables, 0)).toEqual(["i = 4", "sum = 1"]);
      expect(await flatten(session.globals, 0)).toEqual(["counter = 0"]);
      await session.continue();
      await until(() => session.state === "stopped" && session.variables.some((v) => v.value === "5"));
      expect(await flatten(session.variables, 0)).toEqual(["i = 5", "sum = 5"]);
      expect(await flatten(session.globals, 0)).toEqual(["counter = 1"]);
      expect(session.reason).toBe("breakpoint, hit 4 times");
    } finally {
      await session.terminate();
      client.child.kill();
    }
  }, 120000);
});
