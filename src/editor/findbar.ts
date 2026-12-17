import type { Extension } from "@codemirror/state";
import { EditorView, type Panel, type ViewUpdate } from "@codemirror/view";
import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  setSearchQuery,
} from "@codemirror/search";
import { icon } from "../ui/icons";

/**
 * The editor's find bar (⌘F), styled like the rest of the app: a search
 * field with a match count, previous / next, Match Case / Whole Words /
 * Regular Expression toggles, Done, and a Replace row (⌥⌘F or ▸).
 * It drives CodeMirror's own search state, so ⌘G / ⇧⌘G / Esc work as usual.
 */

const OPTIONS_KEY = "editorFindOptions";
/** Stop counting past this many matches (huge files). */
const COUNT_LIMIT = 10_000;

interface Options {
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
  replaceShown: boolean;
}

function savedOptions(): Options {
  const defaults = { caseSensitive: false, wholeWord: false, regexp: false, replaceShown: false };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") };
  } catch {
    return defaults;
  }
}

const panels = new WeakMap<EditorView, FindPanel>();

class FindPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  private readonly field: HTMLInputElement;
  private readonly replaceField: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly replaceRow: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private options = savedOptions();
  private query: SearchQuery;

  constructor(private readonly view: EditorView) {
    panels.set(view, this);
    const current = getSearchQuery(view.state);
    this.query = current;

    this.dom = el("div", "find-bar");
    this.dom.addEventListener("keydown", (e) => this.keydown(e));

    // Row 1: ▸ [🔍 field  3 of 12] ‹ › Aa ab .* Done
    const row = el("div", "fb-row");
    this.toggle = button("fb-toggle", "Show Replace (⌥⌘F)", icon("chevron"));
    this.toggle.addEventListener("click", () => this.showReplace(!this.options.replaceShown));

    const box = el("label", "fb-field");
    box.append(icon("search", "fb-search-icon"));
    this.field = input("Find", current.search);
    this.field.setAttribute("main-field", "true");
    this.field.addEventListener("input", () => this.commit());
    this.count = el("span", "fb-count");
    box.append(this.field, this.count);

    const prev = button("fb-nav fb-prev", "Previous (⇧⌘G)", icon("chevron"));
    prev.addEventListener("click", () => this.run(findPrevious));
    const next = button("fb-nav", "Next (⌘G)", icon("chevron"));
    next.addEventListener("click", () => this.run(findNext));

    const toggles = el("div", "fb-options");
    for (const [key, label, title] of [
      ["caseSensitive", "Aa", "Match Case"],
      ["wholeWord", "ab", "Whole Words"],
      ["regexp", ".*", "Regular Expression"],
    ] as const) {
      const b = button("fb-option", title, label);
      b.classList.toggle("on", this.options[key]);
      b.addEventListener("click", () => {
        this.options[key] = !this.options[key];
        b.classList.toggle("on", this.options[key]);
        this.save();
        this.commit();
        this.field.focus();
      });
      toggles.append(b);
    }

    const done = button("fb-done", "Done (Esc)", "Done");
    done.addEventListener("click", () => this.close());
    row.append(this.toggle, box, prev, next, toggles, done);

    // Row 2: [field] Replace All
    this.replaceRow = el("div", "fb-row fb-replace");
    this.replaceField = input("Replace", current.replace);
    this.replaceField.addEventListener("input", () => this.commit());
    const replaceBox = el("label", "fb-field");
    replaceBox.append(this.replaceField);
    const one = button("fb-button", "Replace the selected match and find the next (⏎)", "Replace");
    one.addEventListener("click", () => this.run(replaceNext));
    const all = button("fb-button", "Replace every match (⌘⏎)", "All");
    all.addEventListener("click", () => this.run(replaceAll));
    this.replaceRow.append(replaceBox, one, all);

    this.dom.append(row, this.replaceRow);
    this.showReplace(this.options.replaceShown, false);
    // Start from the selection when it's a short single line (like Xcode).
    const sel = view.state.selection.main;
    const selected = view.state.sliceDoc(sel.from, sel.to);
    if (selected && !selected.includes("\n") && selected.length < 200) this.field.value = selected;
    this.commit();
  }

  mount() {
    this.field.select();
  }

  destroy() {
    panels.delete(this.view);
  }

  update(update: ViewUpdate) {
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (effect.is(setSearchQuery) && !effect.value.eq(this.query)) {
          this.query = effect.value;
          this.field.value = effect.value.search;
          this.replaceField.value = effect.value.replace;
        }
      }
    }
    if (update.docChanged || update.selectionSet || update.transactions.some((t) => t.effects.length)) this.updateCount();
  }

  showReplace(shown: boolean, focus = true) {
    this.options.replaceShown = shown;
    this.save();
    this.replaceRow.hidden = !shown;
    this.toggle.classList.toggle("open", shown);
    this.toggle.title = shown ? "Hide Replace" : "Show Replace (⌥⌘F)";
    if (focus) (shown ? this.replaceField : this.field).focus();
  }

  private commit() {
    const query = new SearchQuery({
      search: this.field.value,
      caseSensitive: this.options.caseSensitive,
      wholeWord: this.options.wholeWord,
      regexp: this.options.regexp,
      literal: !this.options.regexp, // typed text, not escapes like \n
      replace: this.replaceField.value,
    });
    this.field.classList.toggle("invalid", !!query.search && !query.valid);
    if (!query.eq(this.query)) {
      this.query = query;
      this.view.dispatch({ effects: setSearchQuery.of(query) });
    }
    this.updateCount();
  }

  /** "3 of 12", "12 matches", "No results". */
  private updateCount() {
    const query = this.query;
    if (!query.search) return void (this.count.textContent = "");
    if (!query.valid) return void (this.count.textContent = "Invalid");
    const sel = this.view.state.selection.main;
    const cursor = query.getCursor(this.view.state);
    let total = 0;
    let current = 0;
    for (let r = cursor.next(); !r.done; r = cursor.next()) {
      total++;
      if (r.value.from === sel.from && r.value.to === sel.to) current = total;
      if (total >= COUNT_LIMIT) break;
    }
    const plus = total >= COUNT_LIMIT ? "+" : "";
    this.count.textContent =
      total === 0 ? "No results" : current ? `${current} of ${total}${plus}` : `${total}${plus} ${total === 1 ? "match" : "matches"}`;
    this.count.classList.toggle("none", total === 0);
  }

  private run(command: (view: EditorView) => boolean) {
    this.commit();
    command(this.view);
    this.updateCount();
  }

  private close() {
    closeSearchPanel(this.view);
    this.view.focus();
  }

  private keydown(e: KeyboardEvent) {
    const inReplace = e.target === this.replaceField;
    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
    } else if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      if (inReplace) this.run(e.metaKey || e.ctrlKey ? replaceAll : replaceNext);
      else this.run(e.shiftKey ? findPrevious : findNext);
    }
  }

  private save() {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(this.options));
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function button(className: string, title: string, content: string | Node): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.title = title;
  b.append(content);
  return b;
}

function input(placeholder: string, value: string): HTMLInputElement {
  const field = el("input", "fb-input");
  field.type = "text";
  field.placeholder = placeholder;
  field.value = value;
  field.spellcheck = false;
  field.autocomplete = "off";
  return field;
}

/** The find bar, replacing CodeMirror's default search panel. */
export function findBar(): Extension {
  return search({ top: true, createPanel: (view) => new FindPanel(view) });
}

/** Find and Replace (⌥⌘F): open the bar with the Replace row showing. */
export function openFindReplace(view: EditorView): boolean {
  openSearchPanel(view);
  panels.get(view)?.showReplace(true);
  return true;
}

