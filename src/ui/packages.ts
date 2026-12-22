import type { Package } from "../language/fractal/packages";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface PackagesOptions {
  project: string;
  list(): Promise<Package[]>;
  /** Add (`what` is a git URL), remove (a name) or fetch; what the compiler said. Rejects with why it failed. */
  change(action: "add" | "remove" | "fetch", what?: string, rev?: string): Promise<string>;
}

/** "github.com/me/vec at v1 · 1a2b3c4d5e", or that it isn't fetched. */
export function describePackage(p: Package): string {
  const where = p.git.replace(/^[a-z+]+:\/\//i, "").replace(/\.git\/?$/, "");
  return [
    where + (p.rev ? ` at ${p.rev}` : ""),
    ...(p.fetched ? (p.commit ? [p.commit.slice(0, 10)] : []) : ["not fetched"]),
    ...(p.neededBy ? [`needed by ${p.neededBy}`] : []),
  ].join(" · ");
}

/**
 * Product › Packages: the project's packages, with a field to add one and
 * buttons to remove or fetch them. Resolves when it's closed. One change
 * runs at a time; closing waits for it, since stopping git halfway would
 * leave part of a clone.
 */
export function packagesSheet(options: PackagesOptions): Promise<void> {
  const el = $("packages");
  const form = el.querySelector("form")!;
  const url = $<HTMLInputElement>("pk-url");
  const rev = $<HTMLInputElement>("pk-rev");
  const list = $("pk-list");
  const status = $("pk-status");
  let busy = false;
  $("pk-title").textContent = `Packages — ${options.project}`;
  url.value = rev.value = "";
  status.textContent = "";
  list.replaceChildren();
  el.hidden = false;
  url.focus();

  const setBusy = (on: boolean, text = "") => {
    busy = on;
    for (const b of el.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) b.disabled = on;
    status.classList.remove("failed");
    status.textContent = text;
  };
  const fail = (error: unknown) => {
    status.classList.add("failed");
    status.textContent = String(error);
  };
  const row = (p: Package) => {
    const item = document.createElement("div");
    item.className = "pk-row";
    const text = document.createElement("div");
    text.className = "pk-text";
    const name = document.createElement("b");
    name.textContent = p.name;
    const detail = document.createElement("small");
    detail.textContent = describePackage(p);
    detail.title = [p.git, p.commit].filter(Boolean).join("\n");
    detail.classList.toggle("missing", !p.fetched);
    text.append(name, detail);
    item.append(text);
    // One that only another package needs goes when that one does.
    if (!p.neededBy) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${p.name}`);
      remove.addEventListener("click", () => void run("remove", `Removing ${p.name}…`, p.name));
      item.append(remove);
    }
    return item;
  };
  const show = async () => {
    const packages = await options.list();
    if (packages.length) list.replaceChildren(...packages.map(row));
    else {
      const empty = document.createElement("div");
      empty.className = "pk-empty";
      empty.textContent = "No packages yet. Add one by its git URL.";
      list.replaceChildren(empty);
    }
  };
  const run = async (action: "add" | "remove" | "fetch", doing: string, what?: string, version?: string) => {
    if (busy) return;
    setBusy(true, doing);
    let failure: unknown = null;
    let said = "";
    try {
      said = await options.change(action, what, version);
    } catch (e) {
      failure = e;
    }
    try {
      await show();
    } catch (e) {
      failure ??= e;
    }
    setBusy(false, said.split("\n").pop());
    if (failure !== null) fail(failure);
    else if (action === "add") url.value = rev.value = "";
    url.focus();
  };

  return new Promise((resolve) => {
    const done = () => {
      if (busy) return;
      el.hidden = true;
      form.removeEventListener("submit", submit);
      $("pk-done").removeEventListener("click", done);
      $("pk-fetch").removeEventListener("click", fetchAll);
      el.removeEventListener("keydown", key);
      el.removeEventListener("mousedown", outside);
      resolve();
    };
    const submit = (e: Event) => {
      e.preventDefault();
      const what = url.value.trim();
      if (!what) return url.focus();
      void run("add", `Adding ${what}…`, what, rev.value.trim() || undefined);
    };
    const fetchAll = () => void run("fetch", "Fetching packages…");
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      done();
    };
    const outside = (e: MouseEvent) => {
      if (e.target === el) done();
    };
    form.addEventListener("submit", submit);
    $("pk-done").addEventListener("click", done);
    $("pk-fetch").addEventListener("click", fetchAll);
    el.addEventListener("keydown", key);
    el.addEventListener("mousedown", outside);
    void show().catch(fail);
  });
}
