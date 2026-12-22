import { ensureSyntaxTree } from "@codemirror/language";
import { forEachDiagnostic, lintGutter, setDiagnosticsEffect, type Diagnostic } from "@codemirror/lint";
import { RangeSetBuilder, type EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  hoverTooltip,
  type Command,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { docComment, layoutOf, projectSymbolAt, projectSymbols, references, signature, symbolAt, type ClassLayout, type ProjectSymbol } from "./symbols";
import { librarySource } from "./std-library";
import { keywordAt, type KeywordAt } from "./keywords";
import type { CompilerDefinition } from "./compiler-symbols";
import {
  compilerDefinitionIn,
  compilerNameAt,
  compilerRun,
  describeDefinition,
  describePlace,
  type NameEntry,
} from "./compiler-symbols";
import { EditorSelection } from "@codemirror/state";

const isMac = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");
/** ⌘ on macOS, Ctrl elsewhere: the "jump" modifier. */
const jumpModifier = (e: MouseEvent | KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);

// ---------- Jump to Definition ----------

let openDefinition: (path: string, line: number, col: number) => void = () => {};

/** How to show a definition in another file (Jump to Definition across a project). */
export function setOpenDefinition(open: (path: string, line: number, col: number) => void) {
  openDefinition = open;
}

/** The compiler's entry at `pos` when it says what the name refers to. */
function compilerTarget(state: EditorState, pos: number): NameEntry | null {
  const name = compilerNameAt(state, pos);
  return name?.definition ? name : null;
}

/** What can be jumped to at `pos`: a definition in this file or another one. */
const jumpTarget = (state: EditorState, pos: number) =>
  compilerTarget(state, pos) ?? symbolAt(state, pos) ?? projectSymbolAt(state, pos);

/** Jump to what the compiler says the name refers to (this file or another). */
function jumpWithCompiler(view: EditorView, pos: number): boolean {
  const name = compilerTarget(view.state, pos);
  const definition = name?.definition;
  if (!definition) return false;
  const here = compilerDefinitionIn(view.state, definition);
  if (here) {
    view.dispatch({
      selection: { anchor: here.from, head: here.to },
      effects: EditorView.scrollIntoView(here.from, { y: "center" }),
      userEvent: "select.jump",
    });
    view.focus();
    return true;
  }
  const place = definition.place;
  if (!place?.path || place.path === compilerRun(view.state).path) return false;
  openDefinition(place.path, place.line, place.col);
  return true;
}

function jumpFrom(view: EditorView, pos: number): boolean {
  if (jumpWithCompiler(view, pos)) return true;
  const found = symbolAt(view.state, pos);
  if (!found) {
    const other = projectSymbolAt(view.state, pos);
    if (!other) return false;
    openDefinition(other.symbol.path, other.symbol.line, other.symbol.col);
    return true;
  }
  const { symbol } = found;
  view.dispatch({
    selection: { anchor: symbol.from, head: symbol.to },
    effects: EditorView.scrollIntoView(symbol.from, { y: "center" }),
    userEvent: "select.jump",
  });
  view.focus();
  return true;
}

/** Jump to the definition of the name at the cursor (⌃⌘J). */
export const jumpToDefinition: Command = (view) => jumpFrom(view, view.state.selection.main.head);

/**
 * Edit All in Scope (⌃⌘E, as in Xcode): select every reference to the
 * symbol at the cursor, so typing renames them all at once.
 */
export const editAllInScope: Command = (view) => {
  const head = view.state.selection.main.head;
  const found = symbolAt(view.state, head);
  if (!found) return false;
  const refs = references(view.state, found.symbol);
  if (!refs.length) return false;
  const main = Math.max(0, refs.findIndex((r) => head >= r.from && head <= r.to));
  view.dispatch({
    selection: EditorSelection.create(refs.map((r) => EditorSelection.range(r.from, r.to)), main),
    userEvent: "select.scope",
  });
  view.focus();
  return true;
};

/** ⌘-click jumps; holding ⌘ underlines what can be jumped to, like Xcode. */
const jumpLinks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;
    private mouse: { x: number; y: number } | null = null;
    private held = false;
    private onKey = (e: KeyboardEvent) => {
      this.held = jumpModifier(e);
      this.refresh();
    };
    private onBlur = () => {
      this.held = false;
      this.refresh();
    };

    constructor(private view: EditorView) {
      window.addEventListener("keydown", this.onKey);
      window.addEventListener("keyup", this.onKey);
      window.addEventListener("blur", this.onBlur);
    }

    update(u: ViewUpdate) {
      if (u.docChanged) this.decorations = Decoration.none;
    }

    track(e: MouseEvent) {
      this.mouse = { x: e.clientX, y: e.clientY };
      this.held = jumpModifier(e);
      this.refresh();
    }

    leave() {
      this.mouse = null;
      this.refresh();
    }

    refresh() {
      let next = Decoration.none;
      if (this.held && this.mouse) {
        const pos = this.view.posAtCoords(this.mouse);
        const found = pos === null ? null : jumpTarget(this.view.state, pos);
        if (found) next = Decoration.set(jumpLink.range(found.from, found.to));
      }
      if (next.size !== this.decorations.size || (next.size && !sameRange(next, this.decorations))) {
        this.decorations = next;
        // Can't dispatch from inside an update; this is always from an event.
        this.view.dispatch({});
      }
    }

    destroy() {
      window.removeEventListener("keydown", this.onKey);
      window.removeEventListener("keyup", this.onKey);
      window.removeEventListener("blur", this.onBlur);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      mousemove(e) {
        this.track(e);
      },
      mouseleave() {
        this.leave();
      },
      mousedown(e, view) {
        if (e.button !== 0 || !jumpModifier(e)) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        // On a symbol, jump; elsewhere ⌘-click keeps adding a cursor.
        if (pos === null || !jumpFrom(view, pos)) return false;
        e.preventDefault();
        return true;
      },
    },
  },
);

const jumpLink = Decoration.mark({ class: "cm-jump-link" });

function sameRange(a: DecorationSet, b: DecorationSet) {
  const ia = a.iter();
  const ib = b.iter();
  return ia.from === ib.from && ia.to === ib.to;
}

// ---------- Hover (Quick Help) ----------

const capitalized = (s: string) => s[0].toUpperCase() + s.slice(1);
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A class's memory layout: size, alignment and each field's offset. */
function layoutTable(layout: ClassLayout): HTMLElement {
  const box = document.createElement("div");
  box.className = "cm-quick-help-layout";
  const head = document.createElement("div");
  head.textContent = `${layout.size} bytes, aligned to ${layout.alignment}`;
  box.append(head);
  if (layout.fields.length) {
    const table = document.createElement("table");
    for (const f of layout.fields) {
      const row = table.insertRow();
      row.insertCell().textContent = `+${f.offset}`;
      row.insertCell().textContent = f.name === "$vtable" ? "vtable" : f.name; // hidden: its virtual methods
      row.insertCell().textContent = `${f.type} (${f.size})`;
    }
    box.append(table);
  }
  return box;
}

/** The other file's (or the library's) symbol for a compiler definition, for its doc comment. */
function projectSymbolFor(d: CompilerDefinition): ProjectSymbol | undefined {
  const container = d.container?.replace(/<.*$/, "") ?? null; // `List<i64>.push` is List's push
  const name = d.name.replace(/<.*$/, "");
  return projectSymbols().find(
    (s) => s.name === name && s.container === container && (!d.place?.path || s.path === d.place.path),
  );
}

/** Quick Help from the compiler: the definition, its place, a class's layout, or just the name's type. */
function compilerHelp(view: EditorView, name: NameEntry) {
  const d = name.definition;
  const dom = document.createElement("div");
  dom.className = "cm-quick-help";
  const code = document.createElement("code");
  code.textContent = d ? describeDefinition(d) : `${view.state.sliceDoc(name.from, name.to)}: ${name.type}`;
  dom.append(code);
  if (d) {
    // Documentation: the compiler's (`///`), else the comment above it in the source.
    const local = symbolAt(view.state, name.from);
    const other = local ? undefined : projectSymbolFor(d);
    const doc = d.doc ?? (local && local.symbol.name === d.name ? docComment(view.state, local.symbol) : (other?.doc ?? ""));
    if (doc) {
      const text = document.createElement("div");
      text.className = "cm-quick-help-doc";
      text.textContent = doc;
      dom.append(text);
    }
    if (d.layout) dom.append(layoutTable(d.layout));
    if (name.type && !name.own && name.type !== d.type && d.kind !== "class") {
      const type = document.createElement("div");
      type.className = "cm-quick-help-where";
      type.textContent = `Here: ${name.type}`;
      dom.append(type);
    }
    const where = document.createElement("div");
    where.className = "cm-quick-help-where";
    where.textContent = other && (other.library || other.package) ? librarySource(other) : describePlace(d, compilerRun(view.state).path);
    dom.append(where);
  }
  return dom;
}

/** Quick Help for a keyword: what it does, how it works and an example. */
function keywordHelp(view: EditorView, { from, word, help }: KeywordAt) {
  const dom = document.createElement("div");
  dom.className = "cm-quick-help cm-keyword-help";
  const add = (tag: string, className: string, text: string) => {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    dom.append(el);
  };
  add("code", "cm-keyword-help-word", word);
  add("div", "cm-quick-help-doc", help.what);
  add("div", "cm-quick-help-doc", help.how);
  if (help.example) add("code", "cm-keyword-help-example", help.example);
  // `this` has a type too.
  const type = word === "this" ? compilerNameAt(view.state, from)?.type : undefined;
  if (type) add("div", "cm-quick-help-where", `Here: ${type}`);
  add("div", "cm-quick-help-where", help.title);
  return dom;
}

const quickHelp = hoverTooltip(
  (view, pos, side) => {
    const keyword = keywordAt(view.state, pos, side);
    if (keyword) {
      return { pos: keyword.from, end: keyword.to, above: true, create: () => ({ dom: keywordHelp(view, keyword) }) };
    }
    const name = compilerNameAt(view.state, pos);
    if (name && (name.definition || name.type)) {
      return { pos: name.from, end: name.to, above: true, create: () => ({ dom: compilerHelp(view, name) }) };
    }
    const found = symbolAt(view.state, pos);
    const other = found ? null : projectSymbolAt(view.state, pos);
    if (!found && !other) return null;
    return {
      pos: (found ?? other)!.from,
      end: (found ?? other)!.to,
      above: true,
      create() {
        const dom = document.createElement("div");
        dom.className = "cm-quick-help";
        const code = document.createElement("code");
        code.textContent = found ? signature(view.state, found.symbol) : other!.symbol.detail;
        dom.append(code);
        const doc = found ? docComment(view.state, found.symbol) : (other!.symbol.doc ?? "");
        if (doc) {
          const text = document.createElement("div");
          text.className = "cm-quick-help-doc";
          text.textContent = doc;
          dom.append(text);
        }
        const kind = found ? found.symbol.kind : other!.symbol.kind;
        const name = found ? found.symbol.name : other!.symbol.name;
        if (kind === "class") {
          const layout = layoutOf(view.state, name);
          if (layout) dom.append(layoutTable(layout));
        }
        const where = document.createElement("div");
        where.className = "cm-quick-help-where";
        where.textContent = found
          ? `${capitalized(kind)} · line ${view.state.doc.lineAt(found.symbol.from).number}`
          : other!.symbol.library || other!.symbol.package
            ? librarySource(other!.symbol)
            : `${capitalized(kind)} · ${baseName(other!.symbol.path)}, line ${other!.symbol.line}`;
        dom.append(where);
        return { dom };
      },
    };
  },
  { hoverTime: 450 },
);

// ---------- Inline issues (Xcode-style banners) ----------

class IssueBanner extends WidgetType {
  constructor(
    readonly severity: string,
    readonly message: string,
    readonly more: number,
  ) {
    super();
  }

  eq(other: IssueBanner) {
    return other.severity === this.severity && other.message === this.message && other.more === this.more;
  }

  toDOM() {
    const el = document.createElement("span");
    el.className = `cm-issue-banner cm-issue-${this.severity}`;
    const icon = document.createElement("span");
    icon.className = "cm-issue-icon";
    el.append(icon, this.message + (this.more ? `  (+${this.more})` : ""));
    return el;
  }

  ignoreEvent() {
    return false;
  }
}

const SEVERITY_RANK: Record<string, number> = { error: 3, warning: 2, info: 1, hint: 0 };

function issueBanners(state: EditorState): DecorationSet {
  // The most severe issue per line, plus how many others there are.
  const perLine = new Map<number, { d: Diagnostic; count: number }>();
  forEachDiagnostic(state, (d, from) => {
    const line = state.doc.lineAt(Math.min(from, state.doc.length)).number;
    const current = perLine.get(line);
    if (!current) perLine.set(line, { d, count: 1 });
    else {
      current.count++;
      if (SEVERITY_RANK[d.severity] > SEVERITY_RANK[current.d.severity]) current.d = d;
    }
  });
  const builder = new RangeSetBuilder<Decoration>();
  for (const line of [...perLine.keys()].sort((a, b) => a - b)) {
    const { d, count } = perLine.get(line)!;
    const end = state.doc.line(line).to;
    builder.add(end, end, Decoration.widget({ widget: new IssueBanner(d.severity, d.message, count - 1), side: 1 }));
  }
  return builder.finish();
}

/**
 * Hovering an issue banner (or the space right of the line's text) lists
 * every issue on that line in full — the underline alone is a small target,
 * and long messages are cut off in the banner.
 */
const bannerTooltip = hoverTooltip((view, pos, side) => {
  const line = view.state.doc.lineAt(pos);
  if (pos !== line.to || side < 0) return null;
  const found: Diagnostic[] = [];
  forEachDiagnostic(view.state, (d, from) => {
    if (from >= line.from && from <= line.to) found.push(d);
  });
  if (!found.length) return null;
  found.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  return {
    pos: line.to,
    above: true,
    create() {
      const list = document.createElement("ul");
      list.className = "cm-tooltip-lint cm-issue-list";
      for (const d of found) {
        const item = document.createElement("li");
        item.className = `cm-diagnostic cm-diagnostic-${d.severity}`;
        const text = document.createElement("span");
        text.className = "cm-diagnosticText";
        if (d.renderMessage) text.append(d.renderMessage(view));
        else text.textContent = d.message;
        item.append(text);
        if (d.source) {
          const source = document.createElement("div");
          source.className = "cm-diagnosticSource";
          source.textContent = d.source;
          item.append(source);
        }
        list.append(item);
      }
      const actions = found.flatMap((d) => d.actions ?? []);
      const fix = actions.find((a) => a.name === "Fix with Claude");
      // The compiler's own fixes (e.g. Add Missing Arms) come first; what an error code means, last.
      const isExplain = (a: { name: string }) => a.name.startsWith("Explain ");
      const own = actions.filter((a) => a.name !== "Fix with Claude" && !isExplain(a));
      const explain = [...new Map(actions.filter(isExplain).map((a) => [a.name, a])).values()];
      const footer = document.createElement("li");
      footer.className = "cm-issue-actions";
      const button = (label: string, apply: () => void, primary = false) => {
        const b = document.createElement("button");
        b.className = primary ? "cm-issue-fix" : "cm-issue-fix secondary";
        b.textContent = label;
        b.addEventListener("mousedown", (e) => {
          e.preventDefault();
          apply();
        });
        footer.append(b);
      };
      for (const a of own) button(a.name, () => a.apply(view, line.from, line.to), true);
      if (fix) button(found.length > 1 ? "Fix All with Claude" : "Fix with Claude", () => fix.apply(view, line.from, line.to), !own.length);
      for (const a of explain) button(a.name, () => a.apply(view, line.from, line.to));
      if (footer.childElementCount) list.append(footer);
      return { dom: list };
    },
  };
});

const inlineIssues = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = issueBanners(view.state);
    }
    update(u: ViewUpdate) {
      const changed = u.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect)));
      if (changed || u.docChanged) this.decorations = issueBanners(u.state);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// ---------- Syntax errors (when the compiler isn't available) ----------

/** Diagnostics for the parse errors in the syntax tree. */
export function syntaxDiagnostics(state: EditorState): Diagnostic[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 1000);
  if (!tree) return [];
  const out: Diagnostic[] = [];
  tree.iterate({
    enter: (node) => {
      if (!node.type.isError) return;
      let { from, to } = node;
      // Zero-width errors (something missing): mark the next character, or the previous at the end.
      if (from === to) {
        if (to < state.doc.length) to++;
        else if (from > 0) from--;
      }
      const last = out[out.length - 1];
      if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
      else out.push({ from, to, severity: "error", message: "Syntax error", source: "Fractal (syntax)" });
    },
  });
  return out;
}

/** Everything above, for .frc buffers. */
export function fractalIntelligence(): Extension {
  return [lintGutter(), inlineIssues, bannerTooltip, quickHelp, jumpLinks];
}
