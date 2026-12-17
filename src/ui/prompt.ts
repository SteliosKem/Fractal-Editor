const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface PromptOptions {
  title: string;
  placeholder?: string;
  value?: string;
  confirm: string;
  /** An optional checkbox under the field. */
  checkbox?: { label: string; checked: boolean };
}

/**
 * A small sheet asking for one line of text (and optionally a checkbox).
 * Resolves with the answer, or null if cancelled (Esc / Cancel / click outside).
 */
export function prompt(options: PromptOptions): Promise<{ value: string; checked: boolean } | null> {
  const el = $("prompt");
  const input = $<HTMLInputElement>("prompt-input");
  const check = $<HTMLInputElement>("prompt-check");
  const form = el.querySelector("form")!;
  $("prompt-title").textContent = options.title;
  input.placeholder = options.placeholder ?? "";
  input.value = options.value ?? "";
  $("prompt-ok").textContent = options.confirm;
  $("prompt-check-row").hidden = !options.checkbox;
  $("prompt-check-label").textContent = options.checkbox?.label ?? "";
  check.checked = options.checkbox?.checked ?? false;
  el.hidden = false;
  input.focus();
  input.select();

  return new Promise((resolve) => {
    const done = (answer: { value: string; checked: boolean } | null) => {
      el.hidden = true;
      form.removeEventListener("submit", submit);
      $("prompt-cancel").removeEventListener("click", cancel);
      el.removeEventListener("keydown", key);
      el.removeEventListener("mousedown", outside);
      resolve(answer);
    };
    const submit = (e: Event) => {
      e.preventDefault();
      done({ value: input.value, checked: check.checked });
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
    $("prompt-cancel").addEventListener("click", cancel);
    el.addEventListener("keydown", key);
    el.addEventListener("mousedown", outside);
  });
}
