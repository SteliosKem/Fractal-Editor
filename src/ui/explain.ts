import { invoke } from "@tauri-apps/api/core";

const $ = (id: string) => document.getElementById(id)!;

/** What an error code means, as `Fractal explain <code> --json` says. */
export interface Explanation {
  code: string;
  title: string;
  explanation: string;
}

let close: (() => void) | null = null;

/**
 * A sheet with what an error code (E0010, W0001) means: its title and the
 * compiler's explanation, with an example and the usual fix. Esc, Done or a
 * click outside closes it.
 */
export async function showExplanation(code: string, compilerSetting: string) {
  close?.();
  const sheet = $("explain");
  const title = $("explain-title");
  const body = $("explain-body");
  title.textContent = code;
  body.textContent = "Loading…";
  body.classList.remove("explain-problem");
  const opener = document.activeElement as HTMLElement | null;
  sheet.hidden = false;
  $("explain-done").focus();

  const done = () => {
    sheet.hidden = true;
    sheet.removeEventListener("keydown", key);
    sheet.removeEventListener("mousedown", outside);
    $("explain-done").removeEventListener("click", done);
    close = null;
    opener?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      done();
    }
  };
  const outside = (e: MouseEvent) => {
    if (e.target === sheet) done();
  };
  sheet.addEventListener("keydown", key);
  sheet.addEventListener("mousedown", outside);
  $("explain-done").addEventListener("click", done);
  close = done;

  try {
    const found = await invoke<Explanation>("fractal_explain", { setting: compilerSetting, code });
    if (close !== done) return; // closed, or another code asked for meanwhile
    title.textContent = `${found.code}: ${found.title}`;
    body.textContent = found.explanation;
  } catch (e) {
    if (close !== done) return;
    body.textContent = String(e);
    body.classList.add("explain-problem");
  }
}
