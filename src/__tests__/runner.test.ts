// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../settings";
import type { ReportedTest, RunnerDeps } from "../runner";

const invoke = vi.fn(async (_cmd: string, _args?: any): Promise<unknown> => undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));

const { Runner } = await import("../runner");

let files: Record<string, string>;
let compiler: { path: string | null; problem: string | null; missing: string[]; tests?: boolean };
let lines: string[];
let runs: { command: string[]; cwd: string | null }[];
let exitCode: number;
let deps: RunnerDeps;
const running = vi.fn();
const finished = vi.fn();

const report = (tests: Partial<ReportedTest>[], success = true) =>
  JSON.stringify({ success, tests: tests.map((t) => ({ file: "/w/math.frc", status: "passed", ...t })) });

beforeEach(() => {
  files = {};
  compiler = { path: "/bin/Fractal", problem: null, missing: [], tests: true };
  lines = [];
  runs = [];
  exitCode = 0;
  running.mockClear();
  finished.mockClear();
  invoke.mockReset().mockImplementation(async (cmd: string, args?: any) => {
    if (cmd === "find_fractal_compiler") return compiler;
    if (cmd === "fractal_build_dir") return "/cache/math";
    if (cmd === "read_file") {
      if (!(args.path in files)) throw new Error("not found");
      return { text: files[args.path], encoding: "utf8", line_ending: "lf" };
    }
    return undefined;
  });
  deps = {
    editor: { active: { path: "/w/math.frc" }, buffers: [] } as any,
    output: {
      clear: () => {},
      line: (text = "") => void lines.push(text),
      run: async (command: string[], cwd: string | null) => {
        runs.push({ command, cwd });
        return exitCode;
      },
      linkLocations: () => {},
      focus: () => {},
      kill: async () => {},
    } as any,
    workspace: () => null,
    settings: () => defaultSettings,
    reveal: async () => {},
    showOutput: () => {},
    changed: () => {},
    testsRunning: running,
    testsFinished: finished,
  };
});

const text = () => lines.join("\n").replace(/\x1b\[\d+m/g, "");

describe("Product › Test", () => {
  it("runs a file's tests and reports how they went", async () => {
    files["/cache/math/test-report.json"] = report([{ name: "adds" }, { name: "subtracts", status: "failed", exitCode: 1 }]);
    exitCode = 1;
    const runner = new Runner(deps);
    await runner.test();
    expect(runs).toEqual([
      {
        command: ["/bin/Fractal", "test", "-f", "/w/math.frc", "-o", "/cache/math", "--std", "--report", "/cache/math/test-report.json"],
        cwd: "/w",
      },
    ]);
    expect(running).toHaveBeenCalledWith(expect.objectContaining({ kind: "file" }), null);
    expect(finished.mock.calls[0][2].map((t: ReportedTest) => t.name)).toEqual(["adds", "subtracts"]);
    expect(runner.state).toBe("failed");
    expect(runner.message).toBe("1 Test Failed");
    expect(text()).toContain("✗ 1 of 2 Tests Failed");
  });

  it("runs one test of a project", async () => {
    deps.workspace = () => "/p";
    files["/p/build_config.json"] = JSON.stringify({ Name: "app", BuildPath: "build" });
    files["/p/build/intermediate/test-report.json"] = report([{ name: "adds" }, { name: "other", status: "notRun" }]);
    const runner = new Runner(deps);
    await runner.test("adds");
    expect(runs[0].command).toEqual([
      "/bin/Fractal",
      "test",
      "--report",
      "/p/build/intermediate/test-report.json",
      "--filter",
      "adds",
      "--exact",
    ]);
    expect(runs[0].cwd).toBe("/p");
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({ kind: "project" }), "adds", expect.any(Array));
    expect(runner.state).toBe("succeeded");
    expect(runner.message).toBe("Test Passed");
  });

  it("says when the tests didn't build", async () => {
    files["/cache/math/test-report.json"] = report([], false);
    exitCode = 1;
    const runner = new Runner(deps);
    await runner.test();
    expect(finished).toHaveBeenCalledWith(expect.anything(), null, null);
    expect(runner.message).toBe("Build Failed");
  });

  it("needs a compiler that runs tests", async () => {
    compiler.tests = false;
    const runner = new Runner(deps);
    await runner.test();
    expect(runs).toEqual([]);
    expect(text()).toContain("can't run tests");
    expect(runner.state).toBe("failed");
  });

  it("says when there are no tests", async () => {
    files["/cache/math/test-report.json"] = report([]);
    const runner = new Runner(deps);
    await runner.test();
    expect(text()).toContain("No tests ran");
    expect(runner.message).toBe("No Tests");
  });
});

describe("Product › Clean Build Folder", () => {
  const cleans = () => invoke.mock.calls.filter(([cmd]) => cmd === "fractal_clean_build").map(([, args]) => args);

  it("a single file: deletes its folder in the cache", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "fractal_clean_build" ? "/cache/math" : undefined));
    const runner = new Runner(deps);
    await runner.clean();
    expect(cleans()).toEqual([{ root: null, file: "/w/math.frc" }]);
    expect(lines.join("\n")).toContain("deleted /cache/math");
    expect(runner.message).toBe("Clean Finished");
  });

  it("a project: names the project root, and says when nothing was built", async () => {
    files["/w/build_config.json"] = JSON.stringify({ Name: "app" });
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: any) => (cmd === "fractal_clean_build" ? null : plain(cmd, args)));
    const runner = new Runner({ ...deps, workspace: () => "/w" });
    await runner.clean();
    expect(cleans()).toEqual([{ root: "/w", file: null }]);
    expect(lines.join("\n")).toContain("nothing was built for app");
  });

  it("a folder it won't delete: Clean Failed with the reason", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "fractal_clean_build") throw "The build folder (/) isn't inside the project, so it wasn't deleted.";
      if (cmd === "fractal_build_dir") return "/cache/math";
    });
    const runner = new Runner(deps);
    await runner.clean();
    expect(runner.message).toBe("Clean Failed");
    expect(lines.join("\n")).toContain("isn't inside the project");
  });
});
