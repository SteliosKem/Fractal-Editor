/**
 * The editor's debug session against the real thing: the Fractal compiler
 * (FRACTAL_COMPILER) builds a -g program, and Xcode's lldb-dap runs it. The
 * session class, the path translation and the variable decoding are the
 * ones the app uses; only the transport (Tauri there) is replaced by a
 * small client here. Skipped without the compiler, lldb-dap, or macOS
 * Developer Tools access.
 */
import { describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DebugSession, type DebugDeps, type DebugEvent } from "../session";
import type { DebugMap, Layout, TypeSource, ValueNode } from "../values";

const compiler = process.env.FRACTAL_COMPILER ?? "";
const adapter = (() => {
  try {
    return execFileSync("xcrun", ["-f", "lldb-dap"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
})();
const allowed = (() => {
  try {
    return /enabled/.test(execFileSync("/usr/sbin/DevToolsSecurity", ["-status"], { encoding: "utf8" }));
  } catch {
    return false;
  }
})();
const ready = !!compiler && existsSync(compiler) && !!adapter && allowed;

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

/** A minimal Debug Adapter Protocol client over lldb-dap's stdio. */
function adapterClient() {
  const child = spawn(adapter, [], { stdio: ["pipe", "pipe", "ignore"] });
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

describe.skipIf(!ready)("the debugger with the real LLDB", () => {
  it("stops at a breakpoint, shows the variables, steps into a function and finishes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-lldb-"));
    const source = join(dir, "prog.frc");
    writeFileSync(source, SOURCE);
    execFileSync(compiler, ["-f", source, "-o", join(dir, "out"), "-g"], { stdio: "ignore" });
    const program = join(dir, "out", "prog");
    const map = JSON.parse(readFileSync(program + ".debug.json", "utf8")) as DebugMap;

    const client = adapterClient();
    const output: string[] = [];
    const shown: (string | null)[] = [];
    const deps: DebugDeps = {
      start: async () => ({ session: 1, capabilities: await client.request("initialize", { adapterID: "lldb", clientID: "test", pathFormat: "path", linesStartAt1: true, columnsStartAt1: true }) }),
      request: (command, args) => client.request(command, args),
      stop: async () => void (await client.request("disconnect", { terminateDebuggee: true }).catch(() => undefined)),
      listen: async (handler) => {
        client.listeners.push(handler);
        return () => void client.listeners.splice(client.listeners.indexOf(handler), 1);
      },
      breakpoints: () => new Map([[source, [17]]]), // let total = scale(&p, 2);
      setUnverified: () => {},
      showExecution: (path, line) => shown.push(path ? `${path.slice(path.lastIndexOf("/") + 1)}:${line}` : null),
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
    } finally {
      await session.terminate();
      client.child.kill();
    }
  }, 120000);
});
