// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../settings";
import type { ReportedTest, RunnerDeps } from "../runner";

const invoke = vi.fn(async (_cmd: string, _args?: any): Promise<unknown> => undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));

const { Runner, splitArguments } = await import("../runner");

let files: Record<string, string>;
let compiler: { path: string | null; problem: string | null; missing: string[]; tests?: boolean; runs_files?: boolean };
let lines: string[];
let runs: { command: string[]; cwd: string | null }[];
let exitCode: number;
let deps: RunnerDeps;
const running = vi.fn();
const finished = vi.fn();

const report = (tests: Partial<ReportedTest>[], success = true, examples: object[] = []) =>
  JSON.stringify({
    success,
    tests: tests.map((t) => ({ file: "/w/math.frc", status: "passed", ...t })),
    examples: examples.map((e) => ({ file: "/w/math.frc", status: "passed", ...e })),
  });

beforeEach(() => {
  files = {};
  compiler = { path: "/bin/Fractal", problem: null, missing: [], tests: true, runs_files: true };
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
    await runner.test({ name: "adds", example: false });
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
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({ kind: "project" }), { name: "adds", example: false }, expect.any(Array));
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

describe("examples in Product › Test", () => {
  it("counts them with the tests, and passes on what they gave", async () => {
    files["/cache/math/test-report.json"] = report([{ name: "adds" }], true, [{ text: "sq(3) == 9" }, { text: "sq(2) == 5", status: "failed", got: "4", expected: "5" }]);
    exitCode = 1;
    const runner = new Runner(deps);
    await runner.test();
    expect(text()).toContain("✗ 1 of 3 Tests and Examples Failed");
    expect(runner.message).toBe("1 Example Failed");
    expect(finished.mock.calls[0][2][2]).toMatchObject({ name: "sq(2) == 5", example: true, status: "failed", got: "4", expected: "5" });
  });

  it("runs only one, by its text", async () => {
    files["/cache/math/test-report.json"] = report([], true, [{ text: "sq(3) == 9" }]);
    const runner = new Runner(deps);
    await runner.test({ name: "sq(3) == 9", example: true });
    expect(runs[0].command.slice(-3)).toEqual(["--filter", "sq(3) == 9", "--exact"]);
    expect(text()).toContain("▸ Testing example sq(3) == 9");
    expect(runner.message).toBe("Example Passed");
  });
});

describe("Product › Run with Arguments", () => {
  it("splits what was typed like a shell", () => {
    expect(splitArguments("")).toEqual([]);
    expect(splitArguments(`  Ada "two words" --n 3 'it "is"' a\\ b "" x"y z" "q\\"" C:\\dir`)).toEqual(["Ada", "two words", "--n", "3", 'it "is"', "a b", "", "xy z", 'q"', "C:\\dir"]);
  });

  it("gives a file's expects their values", async () => {
    const runner = new Runner(deps);
    await runner.runWith(["Ada", "3"], true);
    expect(runs).toEqual([{ command: ["/bin/Fractal", "run", "--std", "/w/math.frc", "Ada", "3"], cwd: "/w" }]);
    expect(runner.message).toBe("Finished · exit code 0");
  });

  it("needs a compiler that has it", async () => {
    compiler.runs_files = false;
    const runner = new Runner(deps);
    await runner.runWith([], true);
    expect(runs).toEqual([]);
    expect(text()).toContain("needs `Fractal run <file>`");
  });

  it("builds any other program and puts them on its command line", async () => {
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: any) => (cmd === "file_size" ? 1 : plain(cmd, args)));
    const runner = new Runner(deps);
    await runner.runWith(["a", "b c"], false);
    expect(runs.map((r) => r.command)).toEqual([["/bin/Fractal", "-f", "/w/math.frc", "-o", "/cache/math", "--std"], ["/cache/math/math", "a", "b c"]]);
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
