import { describe, expect, it, vi } from "vitest";
import { DebugSession, type DebugEvent } from "../session";
import type { BreakpointOptions } from "../breakpoints";
import type { DebugMap } from "../values";

const SOURCE = "/p/app.frc";
const map: DebugMap = {
  version: 1,
  functions: [{ name: "main", symbol: "main", file: SOURCE, line: 1, variables: [{ name: "i", type: "i32", line: 2, offset: -4, size: 4, indirect: false }] }],
  globals: [{ name: "counter", symbol: "counter", type: "i64", size: 8 }],
};

/** A fake debug adapter: one frame in main at line 5, rbp 0x7000, the global at 0x9000. */
function fakeAdapter(capabilities: Record<string, unknown> = { supportsWriteMemoryRequest: true }) {
  const memory = new Map<bigint, number>();
  const write = (address: bigint, size: number, value: bigint) => {
    for (let k = 0; k < size; k++) memory.set(address + BigInt(k), Number((value >> BigInt(8 * k)) & 0xffn));
  };
  let handler: (e: DebugEvent) => void = () => {};
  const requests: string[] = [];
  const output: string[] = [];
  let options: BreakpointOptions | null = null;
  const session = new DebugSession({
    start: async () => {
      setTimeout(() => handler({ session: 1, event: "initialized", body: null }));
      return { session: 1, capabilities };
    },
    request: async <T,>(command: string, args: Record<string, unknown>) => {
      requests.push(command === "evaluate" ? `evaluate ${String(args.expression)}` : command);
      const answer = (): unknown => {
        switch (command) {
          case "setBreakpoints":
            return { breakpoints: (args.breakpoints as unknown[]).map((_, k) => ({ id: k + 1, verified: true })) };
          case "stackTrace":
            return { stackFrames: [{ id: 1, name: "main", line: 5, source: { path: SOURCE } }] };
          case "evaluate":
            return args.expression === "$rbp" ? { result: "0x7000" } : args.expression === "(void*)&counter" ? { result: "(void *) 0x9000 <counter>" } : {};
          case "writeMemory": {
            const start = BigInt(String(args.memoryReference));
            [...atob(String(args.data))].forEach((c, k) => memory.set(start + BigInt(k), c.charCodeAt(0)));
            return {};
          }
          case "readMemory": {
            const start = BigInt(String(args.memoryReference));
            const bytes = Array.from({ length: Number(args.count) }, (_, k) => memory.get(start + BigInt(k)) ?? 0);
            return { data: btoa(String.fromCharCode(...bytes)) };
          }
          default:
            return {};
        }
      };
      return answer() as T;
    },
    stop: async () => {},
    listen: async (h) => {
      handler = h;
      return () => {};
    },
    breakpoints: () => new Map([[SOURCE, [5]]]),
    setUnverified: () => {},
    showExecution: () => {},
    output: (text) => void output.push(text),
    types: () => ({ classLayout: () => null, enumVariants: () => null, enumLayout: () => null }),
    breakpointOptions: (path, line) => (path === SOURCE && line === 5 ? options : null),
    changed: () => {},
  });
  return {
    session,
    requests,
    output,
    write,
    setOptions: (o: BreakpointOptions | null) => (options = o),
    hit: () => handler({ session: 1, event: "stopped", body: { reason: "breakpoint", threadId: 1 } }),
    continues: () => requests.filter((r) => r === "continue").length,
  };
}

async function started(capabilities?: Record<string, unknown>) {
  const a = fakeAdapter(capabilities);
  a.write(0x7000n - 4n, 4, 1n); // i = 1
  a.write(0x9000n, 8, 42n); // counter = 42
  await a.session.launch("/p/app", "/p", map);
  return a;
}

describe("debug session", () => {
  it("goes on past a breakpoint whose condition is false, and stops when it holds", async () => {
    const a = await started();
    a.setOptions({ condition: "i == 3" });
    a.hit();
    await vi.waitFor(() => expect(a.continues()).toBe(1));
    expect(a.session.state).toBe("running");

    a.write(0x7000n - 4n, 4, 3n);
    a.hit();
    await vi.waitFor(() => expect(a.session.state).toBe("stopped"));
    await vi.waitFor(() => expect(a.session.variables.map((v) => `${v.name}=${v.value}`)).toEqual(["i=3"]));
    expect(a.session.globals.map((v) => `${v.name}=${v.value}`)).toEqual(["counter=42"]);
    expect(a.continues()).toBe(1);
  });

  it("stops (and says why) when a condition can't be evaluated", async () => {
    const a = await started();
    a.setOptions({ condition: "missing > 1" });
    a.hit();
    await vi.waitFor(() => expect(a.session.state).toBe("stopped"));
    expect(a.output.join("")).toContain("No variable named 'missing' here");
  });

  it("prints a logpoint's message and goes on", async () => {
    const a = await started();
    a.setOptions({ log: "i={i}, counter={counter + 1}" });
    a.hit();
    await vi.waitFor(() => expect(a.continues()).toBe(1));
    expect(a.output).toContain("i=1, counter=43\n");
    // The symbol's address is asked once.
    a.hit();
    await vi.waitFor(() => expect(a.continues()).toBe(2));
    expect(a.requests.filter((r) => r === "evaluate (void*)&counter").length).toBe(1);
  });

  it("ignores a breakpoint the first N times, then says how often it was hit", async () => {
    const a = await started();
    a.setOptions({ ignore: 2 });
    a.hit();
    await vi.waitFor(() => expect(a.continues()).toBe(1));
    a.hit();
    await vi.waitFor(() => expect(a.continues()).toBe(2));
    a.hit();
    await vi.waitFor(() => expect(a.session.state).toBe("stopped"));
    expect(a.session.reason).toBe("breakpoint, hit 3 times");
    expect(a.session.hitCount(SOURCE, 5)).toBe(3);
  });

  it("counts only the hits where the condition holds", async () => {
    const a = await started();
    a.setOptions({ condition: "i == 3", ignore: 1 });
    a.hit(); // i == 1: not a hit
    await vi.waitFor(() => expect(a.continues()).toBe(1));
    a.write(0x7000n - 4n, 4, 3n);
    a.hit(); // the first hit: ignored
    await vi.waitFor(() => expect(a.continues()).toBe(2));
    a.hit();
    await vi.waitFor(() => expect(a.session.state).toBe("stopped"));
    expect(a.session.hitCount(SOURCE, 5)).toBe(2);
  });

  it("sets a variable by writing its memory, then shows the new value", async () => {
    const a = await started();
    a.hit();
    await vi.waitFor(() => expect(a.session.variables.map((v) => `${v.name}=${v.value}`)).toEqual(["i=1"]));
    await a.session.setValue(a.session.variables[0], "-7");
    expect(a.requests).toContain("writeMemory");
    expect(a.session.variables.map((v) => `${v.name}=${v.value}`)).toEqual(["i=-7"]);
    await a.session.setValue(a.session.globals[0], "0x10");
    expect(a.session.globals.map((v) => `${v.name}=${v.value}`)).toEqual(["counter=16"]);
    await expect(a.session.setValue(a.session.variables[0], "1.5")).rejects.toThrow("isn't a whole number");
    await expect(a.session.setValue(a.session.variables[0], "3000000000")).rejects.toThrow("doesn't fit in i32");
  });

  it("says so when the debugger can't write memory", async () => {
    const a = await started({});
    a.hit();
    await vi.waitFor(() => expect(a.session.variables.length).toBe(1));
    await expect(a.session.setValue(a.session.variables[0], "2")).rejects.toThrow("can't change the program's memory");
    expect(a.requests).not.toContain("writeMemory");
  });

  it("evaluates watch expressions at each stop", async () => {
    const a = await started();
    await a.session.setWatches(["i * 10", "counter", "nope"]);
    a.hit();
    await vi.waitFor(() => expect(a.session.watchResults.length).toBe(3));
    expect(a.session.watchResults.map((w) => w.node?.value ?? w.error)).toEqual(["10", "42", "No variable named 'nope' here"]);
    await a.session.setWatches(["counter - i"]);
    expect(a.session.watchResults.map((w) => w.node?.value)).toEqual(["41"]);
  });
});
