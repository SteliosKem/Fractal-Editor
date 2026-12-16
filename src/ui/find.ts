import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { icon } from "./icons";
import { fileIcon } from "./fileicons";

interface LineMatch {
  line: number;
  col: number;
  col_end: number;
  preview: string;
  ranges: [number, number][];
}

interface FileMatches {
  path: string;
  relative: string;
  matches: LineMatch[];
}

interface SearchDone {
  id: number;
  files: number;
  matches: number;
  truncated: boolean;
  cancelled: boolean;
}

export interface SearchOptions {
  case_sensitive: boolean;
  whole_word: boolean;
  regex: boolean;
}

/** Where a clicked result should take the editor. */
export interface MatchLocation {
  path: string;
  line: number;
  col: number;
  colEnd: number;
}

const OPTIONS_KEY = "findOptions";
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/**
 * Find in Workspace (Xcode's Find navigator). Searching runs in Rust and
 * streams results back; starting a new search cancels the previous one.
 */
export class FindNavigator {
  private input: HTMLInputElement;
  private summary: HTMLElement;
  private results: HTMLElement;
  private searchId = 0;
  private options: SearchOptions = { case_sensitive: false, whole_word: false, regex: false };
  private locations = new WeakMap<HTMLElement, MatchLocation>();

  constructor(
    el: HTMLElement,
    private openMatch: (location: MatchLocation) => void,
  ) {
    this.input = el.querySelector("#find-input")!;
    this.summary = el.querySelector("#find-summary")!;
    this.results = el.querySelector("#find-results")!;

    try {
      Object.assign(this.options, JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}"));
    } catch {
      // keep defaults
    }
    for (const button of el.querySelectorAll<HTMLButtonElement>(".find-toggle")) {
      const option = button.dataset.option as keyof SearchOptions;
      button.classList.toggle("on", this.options[option]);
      button.addEventListener("click", () => {
        this.options[option] = !this.options[option];
        button.classList.toggle("on", this.options[option]);
        localStorage.setItem(OPTIONS_KEY, JSON.stringify(this.options));
        if (this.input.value) void this.search();
      });
    }

    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void this.search();
      if (e.key === "Escape") this.input.blur();
    });
    this.results.addEventListener("click", (e) => this.onClick(e));

    void listen<{ id: number; files: FileMatches[] }>("search-results", (e) => {
      if (e.payload.id === this.searchId) e.payload.files.forEach((f) => this.appendFile(f));
    });
    void listen<SearchDone>("search-done", (e) => {
      if (e.payload.id === this.searchId) this.finish(e.payload);
    });
  }

  /** Focus the field, optionally pre-filled (e.g. with the editor selection). */
  focus(prefill?: string) {
    if (prefill) this.input.value = prefill;
    this.input.focus();
    this.input.select();
  }

  /** Forget results (e.g. the workspace changed). */
  clear() {
    this.searchId++;
    void invoke("cancel_search");
    this.results.replaceChildren();
    this.summary.textContent = "";
  }

  async search() {
    const query = this.input.value;
    this.clear();
    if (!query) return;
    const id = this.searchId;
    this.summary.textContent = "Searching…";
    try {
      await invoke("search_workspace", { id, options: { query, ...this.options } });
    } catch (err) {
      if (id === this.searchId) this.summary.textContent = String(err);
    }
  }

  private finish({ files, matches, truncated, cancelled }: SearchDone) {
    if (cancelled) return;
    this.summary.textContent =
      matches === 0
        ? "No results"
        : `${plural(matches, "result")} in ${plural(files, "file")}` + (truncated ? " (showing the first)" : "");
  }

  private appendFile(file: FileMatches) {
    const group = document.createElement("div");
    group.className = "find-file";

    const header = document.createElement("div");
    header.className = "find-file-header";
    const chevron = icon("chevron");
    chevron.className = "chevron open";
    const name = document.createElement("span");
    name.className = "name";
    const slash = file.relative.lastIndexOf("/");
    name.textContent = file.relative.slice(slash + 1);
    const dir = document.createElement("span");
    dir.className = "dir";
    dir.textContent = slash > 0 ? file.relative.slice(0, slash) : "";
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = String(file.matches.length);
    header.append(chevron, fileIcon(name.textContent ?? ""), name, dir, count);

    const list = document.createElement("div");
    list.className = "find-matches";
    for (const match of file.matches) {
      const row = document.createElement("div");
      row.className = "find-match";
      row.title = `Line ${match.line}`;
      let at = 0;
      for (const [start, end] of match.ranges) {
        row.append(match.preview.slice(at, start));
        const mark = document.createElement("mark");
        mark.textContent = match.preview.slice(start, end);
        row.append(mark);
        at = end;
      }
      row.append(match.preview.slice(at));
      this.locations.set(row, { path: file.path, line: match.line, col: match.col, colEnd: match.col_end });
      list.append(row);
    }

    group.append(header, list);
    this.results.append(group);
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const header = target.closest<HTMLElement>(".find-file-header");
    if (header) {
      const collapsed = header.parentElement!.classList.toggle("collapsed");
      header.querySelector(".chevron")!.classList.toggle("open", !collapsed);
      return;
    }
    const row = target.closest<HTMLElement>(".find-match");
    const location = row && this.locations.get(row);
    if (!location) return;
    this.results.querySelector(".find-match.selected")?.classList.remove("selected");
    row.classList.add("selected");
    this.openMatch(location);
  }
}
