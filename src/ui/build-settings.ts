const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The architectures the compiler builds for, as build_config.json names them. */
export const ARCHITECTURES = [
  { value: "x86_64-intel-win", label: "Windows (x86-64)" },
  { value: "x86_64-intel-mac", label: "macOS (x86-64)" },
] as const;

export interface BuildSettingsOptions {
  /** The project's name, or null for single files (outside a project). */
  project: string | null;
  /** The project's architecture (unused for single files: they build for this computer). */
  architecture: string;
  std: boolean;
  /** Where the program is written. */
  buildDir: string;
  /** The architecture of this computer, to warn about a program that won't run here. */
  host: string;
}

export interface BuildSettingsChoice {
  architecture: string;
  std: boolean;
}

/**
 * Product › Build Settings: the architecture a project builds for and
 * whether it uses the standard library (build_config.json), or, for single
 * files, whether they use the standard library. Resolves with the choice, or
 * null if cancelled.
 */
export function buildSettings(options: BuildSettingsOptions): Promise<BuildSettingsChoice | null> {
  const el = $("build-settings");
  const form = el.querySelector("form")!;
  const arch = $<HTMLSelectElement>("bs-arch");
  const std = $<HTMLInputElement>("bs-std");
  const note = $("bs-note");
  $("bs-title").textContent = options.project ? `Build Settings — ${options.project}` : "Build Settings — Single Files";
  arch.replaceChildren(
    ...ARCHITECTURES.map((a) => new Option(a.label, a.value)),
    // One the editor doesn't know stays as it is unless changed.
    ...(options.project && !ARCHITECTURES.some((a) => a.value === options.architecture) ? [new Option(options.architecture || "(not set)", options.architecture)] : []),
  );
  arch.value = options.project ? options.architecture : options.host;
  arch.disabled = !options.project;
  std.checked = options.std;
  $("bs-build").textContent = options.buildDir;
  $("bs-build").title = options.buildDir;
  const explain = () => {
    note.textContent = !options.project
      ? "Single files build for this computer. A project's build_config.json sets its architecture."
      : arch.value !== options.host
        ? "The program won't run on this computer: Run and Debug need a build for it."
        : "";
  };
  explain();
  el.hidden = false;
  (options.project ? arch : std).focus();

  return new Promise((resolve) => {
    const done = (answer: BuildSettingsChoice | null) => {
      el.hidden = true;
      form.removeEventListener("submit", submit);
      $("bs-cancel").removeEventListener("click", cancel);
      arch.removeEventListener("change", explain);
      el.removeEventListener("keydown", key);
      el.removeEventListener("mousedown", outside);
      resolve(answer);
    };
    const submit = (e: Event) => {
      e.preventDefault();
      done({ architecture: arch.value, std: std.checked });
    };
    const cancel = () => done(null);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        done(null);
      }
    };
    const outside = (e: MouseEvent) => {
      if (e.target === el) done(null);
    };
    form.addEventListener("submit", submit);
    $("bs-cancel").addEventListener("click", cancel);
    arch.addEventListener("change", explain);
    el.addEventListener("keydown", key);
    el.addEventListener("mousedown", outside);
  });
}
