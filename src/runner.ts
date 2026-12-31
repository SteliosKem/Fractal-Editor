import { invoke } from "@tauri-apps/api/core";
import { type CompilerInfo, missingToolsMessage } from "./build-tools";
import type { TabbedEditor } from "./editor/tabbed";
import { baseName } from "./editor/buffer";
import { isFractalFile } from "./checker";
import { fileSize, readFile } from "./fs";
import { isWithin } from "./paths";
import type { Settings } from "./settings";
import type { OutputView } from "./ui/terminal";
import type { OutputLocation } from "./ui/xterm";
import type { TestResult } from "./language/fractal/tests";

export type RunnerState = "idle" | "building" | "succeeded" | "failed" | "running" | "finished" | "stopped";

/** What Build compiles. */
export interface BuildTarget {
  /** A project (folder with build_config.json) or a single .frc file. */
  kind: "project" | "file";
  name: string;
  /** Where the compiler runs. */
  cwd: string;
  /** Compiler arguments (after the compiler itself). */
  args: string[];
  /** The program the build produces. */
  executable: string;
  /** Where relative file names in compiler output live. */
  sourceDir: string;
}

interface BuildConfig {
  Name?: string;
  SourcePath?: string;
  BuildPath?: string;
}

const isWindows = navigator.userAgent.includes("Windows");
const sep = isWindows ? "\\" : "/";
const join = (...parts: string[]) => parts.filter(Boolean).join(sep).replace(/[\\/]+/g, sep);
const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));

const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const RESET = "\x1b[0m";

export interface RunnerDeps {
  editor: TabbedEditor;
  output: OutputView;
  workspace: () => string | null;
  settings: () => Settings;
  /** Open a file and select a 1-based line / 0-based column. */
  reveal: (path: string, line: number, col: number) => Promise<void>;
  /** Show the Output tab. */
  showOutput: () => void;
  /** Run a debug build in the debugger (Product › Debug); resolves when the session ends. */
  debug?: (target: BuildTarget, map: unknown) => Promise<void>;
  /** State changed (toolbar status, buttons). */
  changed: () => void;
  /**
   * Product › Test: `only` (or every test) is about to run; then how they
   * went (null if the run didn't say, e.g. the tests didn't build).
   */
  testsRunning?: (target: BuildTarget, only: TestChoice | null) => void;
  testsFinished?: (target: BuildTarget, only: TestChoice | null, tests: ReportedTest[] | null) => void;
}

/** One test, by its name, or one example, by its text. */
export interface TestChoice {
  name: string;
  example: boolean;
}

/** A test or example in the compiler's report (`Fractal test --report`). */
export interface ReportedTest extends TestResult, TestChoice {
  file: string | null;
}

interface TestReport {
  success?: boolean;
  tests?: (TestResult & { name: string; file: string | null })[];
  examples?: (TestResult & { text: string; file: string | null })[];
}

/** `Ada "two words" --n 3` as a shell reads it: quotes keep spaces, `\\` keeps the next character's meaning. */
export function splitArguments(text: string): string[] {
  const out: string[] = [];
  let word: string | null = null;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(text[i + 1] ?? "")) word += text[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== null) out.push(word);
      word = null;
    } else if (c === "\\" && /[\s"'\\]/.test(text[i + 1] ?? "")) word = (word ?? "") + text[++i];
    else word = (word ?? "") + c;
  }
  if (word !== null) out.push(word);
  return out;
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/**
 * Build and Run (Xcode's ⌘B / ⌘R): saves Fractal files, runs the compiler
 * — `Fractal build` for a project, `Fractal -f` for a single file — then the
 * program, all in the Output tab.
 */
export class Runner {
  state: RunnerState = "idle";
  /** Short status for the toolbar, e.g. "Build Succeeded". */
  message = "";
  private target: BuildTarget | null = null;
  /** Bumped by Stop and by each new run, so an old run stops after its current step. */
  private generation = 0;

  constructor(private deps: RunnerDeps) {
    deps.output.linkLocations((location) => void this.openLocation(location));
  }

  get busy() {
    return this.state === "building" || this.state === "running";
  }

  /** The build target: the workspace's project, else the active .frc file. */
  async findTarget(): Promise<BuildTarget | string> {
    const root = this.deps.workspace();
    if (root) {
      const text = await readFile(join(root, "build_config.json")).then(
        (file) => file.text,
        () => null,
      );
      if (text !== null) {
        let config: BuildConfig;
        try {
          config = JSON.parse(text) as BuildConfig;
        } catch (err) {
          return `build_config.json isn't valid JSON (${err instanceof Error ? err.message : String(err)}).`;
        }
        if (!config?.Name) return "build_config.json has no \"Name\".";
        return {
          kind: "project",
          name: config.Name,
          cwd: root,
          args: ["build"],
          executable: join(root, config.BuildPath ?? "build", "intermediate", config.Name + (isWindows ? ".exe" : "")),
          sourceDir: join(root, config.SourcePath ?? "src"),
        };
      }
    }
    const path = this.deps.editor.active?.path ?? null;
    if (isFractalFile(path)) {
      const outDir = await invoke<string>("fractal_build_dir", { path });
      const stem = baseName(path).replace(/\.frc$/i, "");
      return {
        kind: "file",
        name: baseName(path),
        cwd: dirOf(path!),
        // A single file uses the standard library if the setting says so (projects: build_config.json).
        args: ["-f", path!, "-o", outDir, ...(this.deps.settings().fractalStdForFiles ? ["--std"] : [])],
        executable: join(outDir, stem + (isWindows ? ".exe" : "")),
        sourceDir: dirOf(path!),
      };
    }
    return "Open a Fractal (.frc) file, or a project folder with build_config.json, to build it.";
  }

  /** Build with debug information (`-g`) and run the program in the debugger. */
  async debug() {
    await this.build(true, true);
  }

  /**
   * Product › Run with Arguments: a single file that starts with `expects`
   * gets them as its values (`Fractal run <file> …` converts them); any other
   * program gets them on its command line.
   */
  async runWith(programArgs: string[], expects: boolean) {
    if (!expects) return this.build(true, false, programArgs);
    if (this.busy) await this.stop();
    const generation = ++this.generation;
    const { output } = this.deps;
    output.clear();
    this.deps.showOutput();
    this.set("building", "Building…");
    const target = await this.findTarget();
    if (typeof target === "string") return this.fail(target.replace("to build it", "to run it"));
    this.target = target;
    const info = await invoke<CompilerInfo>("find_fractal_compiler", { setting: this.deps.settings().fractalCompiler });
    if (!info.path) return this.fail(info.problem ?? "The Fractal compiler wasn't found.");
    if (info.missing.length) return this.fail(missingToolsMessage(info.missing));
    if (!info.runs_files) return this.fail("This Fractal compiler can't run a file that has `expects`: it needs `Fractal run <file>`. Update it.");
    if (!(await this.saveFiles(target))) return this.fail("Run cancelled: a file couldn't be saved.");
    if (generation !== this.generation) return;

    const command = [info.path, "run", ...(target.args.includes("--std") ? ["--std"] : []), target.args[1], ...programArgs];
    output.line(`${BOLD}▸ Running ${target.name}${RESET}  ${DIM}${command.join(" ")}${RESET}`);
    this.set("running", `Running ${target.name}`);
    output.focus();
    const exit = await output.run(command, target.cwd).catch((err) => {
      output.line(`${RED}${String(err)}${RESET}`);
      return -1;
    });
    if (generation !== this.generation) return;
    output.line(`\r\n${DIM}Exited with code ${exit ?? "unknown"}${RESET}`);
    this.set("finished", `Finished · exit code ${exit ?? "?"}`);
  }

  /** Build, and run the program if `run` and the build succeeds (in the debugger if `debug`). */
  async build(run = false, debug = false, programArgs: string[] = []) {
    if (this.busy) await this.stop();
    const generation = ++this.generation;
    const { output } = this.deps;
    output.clear();
    this.deps.showOutput();
    this.set("building", "Building…");

    const found = await this.findTarget();
    if (typeof found === "string") return this.fail(found);
    // A debug build: every variable in memory, line information, a variable map.
    const target = debug ? { ...found, args: [...found.args, "-g"] } : found;
    this.target = target;

    const { path: compiler, problem, missing } = await invoke<CompilerInfo>("find_fractal_compiler", {
      setting: this.deps.settings().fractalCompiler,
    });
    if (!compiler) return this.fail(problem ?? "The Fractal compiler wasn't found.");
    if (missing.length) return this.fail(missingToolsMessage(missing));

    // Like Xcode: save edited files before building.
    if (!(await this.saveFiles(target))) return this.fail("Build cancelled: a file couldn't be saved.");
    if (generation !== this.generation) return;

    output.line(`${BOLD}▸ Building ${target.name}${RESET}  ${DIM}${[compiler, ...target.args].join(" ")}${RESET}`);
    const started = performance.now();
    const code = await output.run([compiler, ...target.args], target.cwd).catch((err) => {
      output.line(`${RED}${String(err)}${RESET}`);
      return -1;
    });
    if (generation !== this.generation) return; // stopped
    const seconds = ((performance.now() - started) / 1000).toFixed(1);

    if (code !== 0) {
      output.line(`${RED}${BOLD}✗ Build Failed${RESET}  ${DIM}exit code ${code ?? "unknown"} · ${seconds} s${RESET}`);
      return this.set("failed", "Build Failed");
    }
    output.line(`${GREEN}${BOLD}✓ Build Succeeded${RESET}  ${DIM}${seconds} s${RESET}`);
    if (!run) return this.set("succeeded", "Build Succeeded");

    if (!(await fileSize(target.executable).then(() => true, () => false))) {
      return this.fail(`The build didn't produce ${target.executable}.`);
    }
    output.line();
    if (debug && this.deps.debug) {
      const mapPath = target.executable.replace(/\.exe$/i, "") + ".debug.json";
      const map = await readFile(mapPath).then(
        (f) => JSON.parse(f.text) as unknown,
        () => null,
      );
      if (!map) output.line(`${DIM}No variable map (${baseName(mapPath)}): this compiler may not support -g fully.${RESET}`);
      output.line(`${BOLD}▸ Debugging ${baseName(target.executable)}${RESET}`);
      this.set("running", `Debugging ${baseName(target.executable)}`);
      await this.deps.debug(target, map);
      if (generation !== this.generation) return;
      return this.set("finished", "Debugging ended");
    }
    output.line(`${BOLD}▸ Running ${baseName(target.executable)}${RESET}${programArgs.length ? `  ${DIM}${programArgs.join(" ")}${RESET}` : ""}`);
    this.set("running", `Running ${baseName(target.executable)}`);
    this.deps.output.focus(); // so the program can read input
    const exit = await output.run([target.executable, ...programArgs], target.cwd).catch((err) => {
      output.line(`${RED}${String(err)}${RESET}`);
      return -1;
    });
    if (generation !== this.generation) return;
    output.line(`\r\n${DIM}Program exited with code ${exit ?? "unknown"}${RESET}`);
    this.set("finished", `Finished · exit code ${exit ?? "?"}`);
  }

  /**
   * Product › Test (Xcode's ⌘U): saves Fractal files, then `Fractal test`
   * builds the tests and examples and runs them (or only `only`) in the
   * Output tab. The results also go to the editor's gutter.
   */
  async test(only: TestChoice | null = null) {
    if (this.busy) await this.stop();
    const generation = ++this.generation;
    const { output } = this.deps;
    output.clear();
    this.deps.showOutput();
    this.set("building", "Building Tests…");

    const target = await this.findTarget();
    if (typeof target === "string") return this.fail(target.replace("to build it", "to test it"));
    this.target = target;

    const info = await invoke<CompilerInfo>("find_fractal_compiler", { setting: this.deps.settings().fractalCompiler });
    const compiler = info.path;
    if (!compiler) return this.fail(info.problem ?? "The Fractal compiler wasn't found.");
    if (info.missing.length) return this.fail(missingToolsMessage(info.missing));
    if (!info.tests) return this.fail("This Fractal compiler can't run tests: it needs `Fractal test` and `--report`. Update it.");

    if (!(await this.saveFiles(target))) return this.fail("Testing cancelled: a file couldn't be saved.");
    if (generation !== this.generation) return;

    // A project: `Fractal test`; a file: `Fractal test -f <file> -o <dir>`.
    const report = join(dirOf(target.executable), "test-report.json");
    const args = [
      "test",
      ...(target.kind === "project" ? [] : target.args),
      "--report",
      report,
      ...(only !== null ? ["--filter", only.name, "--exact"] : []),
    ];
    const one = only && (only.example ? `example ${only.name}` : `test "${only.name}"`);
    const what = one ?? `the tests of ${target.name}`;
    output.line(`${BOLD}▸ Testing ${what}${RESET}  ${DIM}${[compiler, ...args].join(" ")}${RESET}`);
    this.deps.testsRunning?.(target, only);
    this.set("running", one ? `Running ${one}` : "Testing…");
    const started = performance.now();
    const code = await output.run([compiler, ...args], target.cwd).catch((err) => {
      output.line(`${RED}${String(err)}${RESET}`);
      return -1;
    });
    if (generation !== this.generation) {
      this.deps.testsFinished?.(target, only, null);
      return; // stopped
    }
    const seconds = ((performance.now() - started) / 1000).toFixed(1);

    // The compiler writes the report whenever it finishes (0: passed, 1: a test failed or the build did).
    const doc =
      code === 0 || code === 1
        ? await readFile(report).then(
            (f) => JSON.parse(f.text) as TestReport,
            () => null,
          )
        : null;
    const tests: ReportedTest[] | null =
      doc?.success && doc.tests
        ? [
            ...doc.tests.map((t) => ({ ...t, example: false })),
            ...(doc.examples ?? []).map((e) => ({ ...e, name: e.text, example: true })),
          ]
        : null;
    this.deps.testsFinished?.(target, only, tests);

    if (!tests) {
      output.line(`${RED}${BOLD}✗ Build Failed${RESET}  ${DIM}exit code ${code ?? "unknown"} · ${seconds} s${RESET}`);
      return this.set("failed", "Build Failed");
    }
    const ran = tests.filter((t) => t.status !== "notRun");
    const failed = ran.filter((t) => t.status === "failed");
    if (!ran.length) {
      output.line(`${DIM}No tests ran. Write one inside <define>: test "name" { ... } or example f(2) == 4;${RESET}`);
      return this.set("finished", "No Tests");
    }
    /** "3 Tests", "1 Example", "4 Tests and Examples". */
    const count = (list: ReportedTest[]) => {
      const examples = list.filter((t) => t.example).length;
      if (examples && examples < list.length) return `${list.length} Tests and Examples`;
      return plural(list.length, examples ? "Example" : "Test");
    };
    if (failed.length) {
      output.line(`${RED}${BOLD}✗ ${failed.length} of ${count(ran)} Failed${RESET}  ${DIM}${seconds} s${RESET}`);
      return this.set("failed", `${count(failed)} Failed`);
    }
    output.line(`${GREEN}${BOLD}✓ ${ran.length > 1 ? `All ${count(ran)}` : ran[0].example ? "Example" : "Test"} Passed${RESET}  ${DIM}${seconds} s${RESET}`);
    this.set("succeeded", ran.length > 1 ? "Tests Passed" : ran[0].example ? "Example Passed" : "Test Passed");
  }

  /**
   * Product › Clean Build Folder (Xcode's ⇧⌘K): delete what was built for
   * the target, so the next build starts over. A project's
   * `<BuildPath>/intermediate`; a single file's folder in the app's cache.
   */
  async clean() {
    if (this.busy) await this.stop();
    const generation = ++this.generation;
    const { output } = this.deps;
    output.clear();
    this.deps.showOutput();
    const target = await this.findTarget();
    if (typeof target === "string") {
      output.line(`${RED}${BOLD}✗ ${target}${RESET}`);
      return this.set("failed", "Clean Failed");
    }
    const where = target.kind === "project" ? { root: target.cwd, file: null } : { root: null, file: target.args[1] };
    try {
      const removed = await invoke<string | null>("fractal_clean_build", where);
      if (generation !== this.generation) return;
      output.line(
        removed
          ? `${GREEN}${BOLD}✓ Clean Finished${RESET}  ${DIM}deleted ${removed}${RESET}`
          : `${GREEN}${BOLD}✓ Clean Finished${RESET}  ${DIM}nothing was built for ${target.name}${RESET}`,
      );
      this.set("succeeded", "Clean Finished");
    } catch (err) {
      if (generation !== this.generation) return;
      output.line(`${RED}${BOLD}✗ ${String(err)}${RESET}`);
      this.set("failed", "Clean Failed");
    }
  }

  /** Stop the build or the running program. */
  async stop() {
    if (!this.busy) return;
    this.generation++;
    await this.deps.output.kill();
    this.deps.output.line(`\r\n${DIM}Stopped.${RESET}`);
    this.set("stopped", "Stopped");
  }

  private async saveFiles(target: BuildTarget) {
    const scope = target.kind === "project" ? target.cwd : null;
    for (const buffer of this.deps.editor.buffers) {
      if (!buffer.hasEdits || !isFractalFile(buffer.path)) continue;
      if (scope && !isWithin(buffer.path!, scope)) continue;
      try {
        if (!(await buffer.save())) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  /** A `file line:col` link in the output: find the file and go there. */
  private async openLocation({ file, line, col }: OutputLocation) {
    const name = baseName(file);
    const candidates = [
      ...(/^([/\\]|[A-Za-z]:)/.test(file) ? [file] : []),
      ...this.deps.editor.buffers.filter((b) => b.path && baseName(b.path) === name).map((b) => b.path!),
      ...(this.target ? [join(this.target.sourceDir, file), join(this.target.cwd, file)] : []),
    ];
    for (const path of candidates) {
      if (await fileSize(path).then(() => true, () => false)) return this.deps.reveal(path, line, col);
    }
  }

  private fail(reason: string) {
    this.deps.output.line(`${RED}${BOLD}✗ ${reason}${RESET}`);
    this.set("failed", "Build Failed");
  }

  private set(state: RunnerState, message: string) {
    this.state = state;
    this.message = message;
    this.deps.changed();
  }
}
