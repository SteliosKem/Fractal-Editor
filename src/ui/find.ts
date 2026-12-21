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

type Rows = readonly HTMLElement[];

/** Where a clicked result should take the editor. */
export interface MatchLocation {
  path: string;
  line: number;
  col: number;
  colEnd: number;
}

/** Files (and, optionally, just some of their lines) to replace in. */
export interface ReplaceTarget {
  path: string;
  /** 1-based lines; the whole file when absent. */
  lines?: number[];
}

export interface ReplaceRequest {
  targets: ReplaceTarget[];
  options: SearchOptions & { query: string };
  replacement: string;
  /** For the confirmation: how many results this covers. */
  results: number;
  scope: "all" | "file" | "line";
}

const OPTIONS_KEY = "findOptions";
const REPLACE_KEY = "findReplaceShown";
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/**
 * Find in Workspace (Xcode's Find navigator). Searching runs in Rust and
 * streams results back; starting a new search cancels the previous one.
 */
export class FindNavigator {
  private input: HTMLInputElement;
  private summary: HTMLElement;
  private results: HTMLElement;
  private filters: HTMLElement;
  private include: HTMLInputElement;
  private exclude: HTMLInputElement;
  private filterToggle: HTMLButtonElement;
  /** The row the keyboard is on (a file's header or a match). */
  private selected: HTMLElement | null = null;
  private searchId = 0;
  private options: SearchOptions = { case_sensitive: false, whole_word: false, regex: false };
  private locations = new WeakMap<HTMLElement, MatchLocation>();
  private replaceInput: HTMLInputElement;
  private replaceRow: HTMLElement;
  private replaceAllButton: HTMLButtonElement;
  private replaceShown = localStorage.getItem(REPLACE_KEY) === "true";
  /** Results of the current search, and what it searched for. */
  private files: FileMatches[] = [];
  private searched: (SearchOptions & { query: string }) | null = null;

  constructor(
    el: HTMLElement,
    private openMatch: (location: MatchLocation) => void,
    /** Do a replacement (the app confirms, edits open files, writes the rest). */
    private replace: (request: ReplaceRequest) => Promise<boolean>,
    /** Text of open files with unsaved edits, searched instead of the disk. */
    private unsaved: () => Record<string, string> = () => ({}),
  ) {
    this.input = el.querySelector("#find-input")!;
    this.replaceInput = el.querySelector("#replace-input")!;
    this.replaceRow = el.querySelector("#replace-row")!;
    this.replaceAllButton = el.querySelector("#replace-all")!;
    const toggle = el.querySelector<HTMLButtonElement>("#replace-toggle")!;
    toggle.append(icon("chevron"));
    toggle.addEventListener("click", () => this.setReplaceShown(!this.replaceShown));
    this.replaceInput.addEventListener("input", () => this.rerender());
    this.replaceInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void this.replaceAll();
      if (e.key === "Escape") this.replaceInput.blur();
      if (e.key === "ArrowDown") this.focusResults(e);
    });
    this.replaceAllButton.addEventListener("click", () => void this.replaceAll());
    this.summary = el.querySelector("#find-summary")!;
    this.results = el.querySelector("#find-results")!;
    this.filters = el.querySelector("#find-filters")!;
    this.include = el.querySelector("#find-include")!;
    this.exclude = el.querySelector("#find-exclude")!;
    this.filterToggle = el.querySelector("#find-filter-toggle")!;
    this.filterToggle.addEventListener("click", () => {
      this.filters.hidden = !this.filters.hidden;
      this.filterToggle.setAttribute("aria-expanded", String(!this.filters.hidden));
      if (!this.filters.hidden) this.include.focus();
    });
    for (const field of [this.include, this.exclude]) {
      // Lit while a filter is in effect, so a hidden one isn't a surprise.
      field.addEventListener("input", () => this.filterToggle.classList.toggle("on", this.filtered));
    }

    try {
      Object.assign(this.options, JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}"));
    } catch {
      // keep defaults
    }
    for (const button of el.querySelectorAll<HTMLButtonElement>(".find-toggle[data-option]")) {
      const option = button.dataset.option as keyof SearchOptions;
      button.classList.toggle("on", this.options[option]);
      button.addEventListener("click", () => {
        this.options[option] = !this.options[option];
        button.classList.toggle("on", this.options[option]);
        localStorage.setItem(OPTIONS_KEY, JSON.stringify(this.options));
        if (this.input.value) void this.search();
      });
    }

    for (const field of [this.input, this.include, this.exclude]) {
      field.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        if (e.key === "Enter") void this.search();
        if (e.key === "Escape") field.blur();
        if (e.key === "ArrowDown") this.focusResults(e);
      });
    }
    this.results.addEventListener("click", (e) => this.onClick(e));
    this.results.addEventListener("keydown", (e) => this.onKey(e));
    this.setReplaceShown(this.replaceShown, false);

    void listen<{ id: number; files: FileMatches[] }>("search-results", (e) => {
      if (e.payload.id === this.searchId) e.payload.files.forEach((f) => this.appendFile(f));
    });
    void listen<SearchDone>("search-done", (e) => {
      if (e.payload.id === this.searchId) this.finish(e.payload);
    });
  }

  /**
   * Show results computed elsewhere (e.g. Find References) in the same
   * list: `lines` are [path, relative, 1-based line, line text, [from, to] columns].
   */
  showResults(summary: string, groups: { path: string; relative: string; lines: { line: number; text: string; ranges: [number, number][] }[] }[]) {
    this.clear();
    for (const g of groups) {
      const matches = g.lines.map(({ line, text, ranges }) => {
        const indent = text.length - text.trimStart().length;
        return {
          line,
          col: ranges[0][0],
          col_end: ranges[0][1],
          preview: text.trimStart(),
          ranges: ranges.map(([a, b]) => [a - indent, b - indent] as [number, number]),
        };
      });
      this.appendFile({ path: g.path, relative: g.relative, matches });
    }
    this.summary.textContent = summary;
  }

  /** Show something other than matches in the results (the call hierarchy). */
  showView(summary: string, view: HTMLElement) {
    this.clear();
    this.results.append(view);
    this.summary.textContent = summary;
  }

  /** The line above the results. */
  setSummary(text: string) {
    this.summary.textContent = text;
  }

  /** Show or hide the Replace field. */
  setReplaceShown(shown: boolean, focus = true) {
    this.replaceShown = shown;
    localStorage.setItem(REPLACE_KEY, String(shown));
    this.replaceRow.hidden = !shown;
    const toggle = this.replaceRow.parentElement!.querySelector<HTMLElement>("#replace-toggle")!;
    toggle.classList.toggle("open", shown);
    toggle.title = shown ? "Hide Replace" : "Show Replace (⇧⌥⌘F)";
    this.rerender();
    if (shown && focus) this.replaceInput.focus();
  }

  /** Find and Replace in Workspace: show both fields. */
  focusReplace(prefill?: string) {
    this.setReplaceShown(true, false);
    this.focus(prefill);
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
    this.selected = null;
    this.summary.textContent = "";
    this.files = [];
    this.searched = null;
    this.replaceAllButton.disabled = true;
  }

  /** Whether only some files are searched. */
  private get filtered() {
    return !!(this.include.value.trim() || this.exclude.value.trim());
  }

  async search() {
    const query = this.input.value;
    this.clear();
    if (!query) return;
    const id = this.searchId;
    this.searched = { query, ...this.options };
    this.summary.textContent = "Searching…";
    try {
      await invoke("search_workspace", { id, options: { query, ...this.options, include: this.include.value, exclude: this.exclude.value }, unsaved: this.unsaved() });
    } catch (err) {
      if (id === this.searchId) this.summary.textContent = String(err);
    }
  }

  private finish({ files, matches, truncated, cancelled }: SearchDone) {
    if (cancelled) return;
    this.replaceAllButton.disabled = matches === 0;
    this.summary.textContent =
      matches === 0
        ? this.filtered
          ? "No results in these files"
          : "No results"
        : `${plural(matches, "result")} in ${plural(files, "file")}` + (truncated ? " (showing the first)" : "");
  }

  /** Redraw results (the replacement or Replace visibility changed). */
  private rerender() {
    const open = new Set(
      [...this.results.querySelectorAll<HTMLElement>(".find-file.collapsed")].map((g) => g.dataset.path),
    );
    const at = this.selected ? this.rows().indexOf(this.selected) : -1;
    this.results.replaceChildren();
    this.selected = null;
    for (const file of this.files) this.renderFile(file, open.has(file.path));
    if (at >= 0) this.select(this.rows()[at] ?? null);
  }

  private appendFile(file: FileMatches) {
    this.files.push(file);
    this.renderFile(file, false);
  }

  /** A button that replaces part of the results. */
  private replaceButton(title: string, request: () => ReplaceRequest | null) {
    const button = document.createElement("button");
    button.className = "find-replace-one";
    button.textContent = "Replace";
    button.title = title;
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      const r = request();
      if (r) void this.run(r);
    });
    return button;
  }

  private request(targets: ReplaceTarget[], results: number, scope: ReplaceRequest["scope"]): ReplaceRequest | null {
    if (!this.searched) return null;
    return { targets, options: this.searched, replacement: this.replaceInput.value, results, scope };
  }

  private async replaceAll() {
    if (!this.files.length) return;
    const results = this.files.reduce((n, f) => n + f.matches.reduce((m, x) => m + x.ranges.length, 0), 0);
    const r = this.request(
      this.files.map((f) => ({ path: f.path, lines: f.matches.map((m) => m.line) })),
      results,
      "all",
    );
    if (r) await this.run(r);
  }

  private async run(request: ReplaceRequest) {
    if (await this.replace(request)) await this.search(); // show what's left
  }

  private renderFile(file: FileMatches, collapsed: boolean) {
    const group = document.createElement("div");
    group.className = "find-file" + (collapsed ? " collapsed" : "");
    group.dataset.path = file.path;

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
    if (collapsed) chevron.classList.remove("open");
    const preview = this.replaceShown ? this.replaceInput.value : null;
    // Show the new text in place of a literal match (regex replacements depend on groups).
    const showNew = preview !== null && !this.searched?.regex;
    if (this.replaceShown) {
      const results = file.matches.reduce((n, m) => n + m.ranges.length, 0);
      header.append(
        this.replaceButton(`Replace ${results === 1 ? "the result" : `all ${results} results`} in this file`, () =>
          this.request([{ path: file.path, lines: file.matches.map((m) => m.line) }], results, "file"),
        ),
      );
    }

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
        if (preview !== null) mark.className = "replacing";
        row.append(mark);
        if (showNew && preview) {
          const ins = document.createElement("ins");
          ins.textContent = preview;
          row.append(ins);
        }
        at = end;
      }
      row.append(match.preview.slice(at));
      if (this.replaceShown) {
        row.append(
          this.replaceButton("Replace in this line", () =>
            this.request([{ path: file.path, lines: [match.line] }], match.ranges.length, "line"),
          ),
        );
      }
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
      this.select(header);
      this.setCollapsed(header, !header.parentElement!.classList.contains("collapsed"));
      return;
    }
    const row = target.closest<HTMLElement>(".find-match");
    if (row) this.openRow(row);
  }

  private openRow(row: HTMLElement) {
    const location = this.locations.get(row);
    if (!location) return;
    this.select(row);
    this.openMatch(location);
  }

  private setCollapsed(header: HTMLElement, collapsed: boolean) {
    header.parentElement!.classList.toggle("collapsed", collapsed);
    header.querySelector(".chevron")!.classList.toggle("open", !collapsed);
  }

  // ---------- Keyboard ----------

  /** Rows on show, top to bottom: file headers and the matches of open ones. */
  private rows(): Rows {
    return [...this.results.querySelectorAll<HTMLElement>(".find-file-header, .find-file:not(.collapsed) .find-match")];
  }

  private select(row: HTMLElement | null) {
    this.selected?.classList.remove("selected");
    this.selected = row;
    row?.classList.add("selected");
    row?.scrollIntoView?.({ block: "nearest" });
  }

  /** ↓ from a field: into the results, at the first match. */
  private focusResults(e: KeyboardEvent) {
    const rows = this.rows();
    if (!rows.length) return;
    e.preventDefault();
    this.results.focus();
    if (!this.selected) this.select(rows.find((r) => r.classList.contains("find-match")) ?? rows[0]);
  }

  /**
   * ↑ ↓ move (↑ from the top goes back to the field), ← → close and open a
   * file's matches, ⏎ opens the match in the editor, Esc returns to the field.
   */
  private onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("button")) return;
    const rows = this.rows();
    const at = this.selected ? rows.indexOf(this.selected) : -1;
    const row = at >= 0 ? rows[at] : null;
    const isHeader = row?.classList.contains("find-file-header") ?? false;
    const go = (n: number) => this.select(rows[Math.min(Math.max(n, 0), rows.length - 1)] ?? null);
    switch (e.key) {
      case "ArrowDown":
        go(at + 1);
        break;
      case "ArrowUp":
        if (at <= 0) this.input.focus();
        else go(at - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rows.length - 1);
        break;
      case "ArrowLeft":
        if (row && isHeader) this.setCollapsed(row, true);
        else if (row) this.select(row.closest(".find-file")!.querySelector<HTMLElement>(".find-file-header"));
        break;
      case "ArrowRight":
        if (!row || !isHeader) break;
        if (row.parentElement!.classList.contains("collapsed")) this.setCollapsed(row, false);
        else go(at + 1);
        break;
      case "Enter":
        if (row && isHeader) this.setCollapsed(row, !row.parentElement!.classList.contains("collapsed"));
        else if (row) this.openRow(row);
        break;
      case "Escape":
        this.focus();
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
