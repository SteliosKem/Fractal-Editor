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
import { docComment, references, signature, symbolAt } from "./symbols";
import { EditorSelection } from "@codemirror/state";

const isMac = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");
/** ⌘ on macOS, Ctrl elsewhere: the "jump" modifier. */
const jumpModifier = (e: MouseEvent | KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);

// ---------- Jump to Definition ----------

function jumpFrom(view: EditorView, pos: number): boolean {
  const found = symbolAt(view.state, pos);
  if (!found) return false;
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
        const found = pos === null ? null : symbolAt(this.view.state, pos);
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

const quickHelp = hoverTooltip(
  (view, pos) => {
    const found = symbolAt(view.state, pos);
    if (!found) return null;
    const { symbol } = found;
    return {
      pos: found.from,
      end: found.to,
      above: true,
      create() {
        const dom = document.createElement("div");
        dom.className = "cm-quick-help";
        const code = document.createElement("code");
        code.textContent = signature(view.state, symbol);
        dom.append(code);
        const doc = docComment(view.state, symbol);
        if (doc) {
          const text = document.createElement("div");
          text.className = "cm-quick-help-doc";
          text.textContent = doc;
          dom.append(text);
        }
        const where = document.createElement("div");
        where.className = "cm-quick-help-where";
        where.textContent = `${symbol.kind[0].toUpperCase()}${symbol.kind.slice(1)} · line ${
          view.state.doc.lineAt(symbol.from).number
        }`;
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
      const fix = found.flatMap((d) => d.actions ?? []).find((a) => a.name === "Fix with Claude");
      if (fix) {
        const button = document.createElement("button");
        button.className = "cm-issue-fix";
        button.textContent = found.length > 1 ? "Fix All with Claude" : "Fix with Claude";
        button.addEventListener("mousedown", (e) => {
          e.preventDefault();
          fix.apply(view, line.from, line.to);
        });
        const footer = document.createElement("li");
        footer.className = "cm-issue-actions";
        footer.append(button);
        list.append(footer);
      }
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
