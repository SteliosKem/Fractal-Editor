import { foldable, syntaxTree } from "@codemirror/language";
import { type Extension } from "@codemirror/state";
import {
  EditorView,
  ViewPlugin,
  highlightTrailingWhitespace,
  highlightWhitespace,
  type ViewUpdate,
} from "@codemirror/view";
import { highlightTree } from "@lezer/highlight";
import { showMinimap } from "@replit/codemirror-minimap";
import { indentationMarkers } from "@replit/codemirror-indentation-markers";
import { xcodeHighlight } from "./theme";
import type { Settings } from "../settings";
import { inlayHintsEnabled } from "../language/fractal/inlay";

/**
 * Editor furniture driven by settings: minimap, indent guides, visible
 * whitespace, a column ruler and sticky scroll. None of it is used for
 * large files (see configExtensions).
 */
export function extrasFor(settings: Settings): Extension[] {
  const ext: Extension[] = [];
  if (settings.minimap) {
    ext.push(
      showMinimap.compute([], () => ({
        create: () => {
          const dom = document.createElement("div");
          dom.className = "minimap-host";
          return { dom };
        },
        displayText: "characters", // tiny glyphs, like Xcode's minimap
        showOverlay: "always",
      })),
    );
  }
  if (settings.indentGuides) {
    ext.push(
      indentationMarkers({
        highlightActiveBlock: true,
        hideFirstIndent: false,
        markerType: "fullScope",
        thickness: 1,
        colors: { light: "#e3e3e8", dark: "#36363b", activeLight: "#b9bcc6", activeDark: "#5e6068" },
      }),
    );
  }
  if (settings.showWhitespace === "all") ext.push(highlightWhitespace());
  if (settings.showWhitespace !== "none") ext.push(highlightTrailingWhitespace());
  if (settings.ruler > 0) ext.push(ruler(settings.ruler));
  if (settings.stickyScroll) ext.push(stickyScroll);
  ext.push(inlayHintsEnabled.of(settings.inlayHints));
  return ext;
}

// ---------- Ruler ----------

/** A vertical line at `column` characters. */
function ruler(column: number): Extension {
  return ViewPlugin.fromClass(
    class {
      dom: HTMLElement;
      constructor(readonly view: EditorView) {
        this.dom = document.createElement("div");
        this.dom.className = "cm-ruler";
        this.dom.title = `Column ${column}`;
        view.dom.append(this.dom);
        this.place = this.place.bind(this);
        view.scrollDOM.addEventListener("scroll", this.place);
        this.measure();
      }
      update(u: ViewUpdate) {
        if (u.geometryChanged || u.viewportChanged) this.measure();
      }
      measure() {
        this.view.requestMeasure({ read: () => null, write: () => this.place() });
      }
      place() {
        const content = this.view.contentDOM;
        const style = getComputedStyle(content);
        const left =
          content.getBoundingClientRect().left -
          this.view.dom.getBoundingClientRect().left +
          parseFloat(style.paddingLeft || "0") +
          column * this.view.defaultCharacterWidth;
        this.dom.style.left = `${Math.round(left)}px`;
        this.dom.style.top = `${this.view.scrollDOM.offsetTop}px`;
      }
      destroy() {
        this.view.scrollDOM.removeEventListener("scroll", this.place);
        this.dom.remove();
      }
    },
  );
}

// ---------- Sticky scroll ----------

/** Lines above `lineNumber` whose foldable block still covers it (outermost first). */
export function enclosingHeaders(state: EditorView["state"], lineNumber: number, maxHeaders = 3): number[] {
  const found: number[] = [];
  let covered = state.doc.line(lineNumber).from;
  const limit = Math.max(1, lineNumber - 400);
  for (let n = lineNumber - 1; n >= limit && found.length < maxHeaders; n--) {
    const line = state.doc.line(n);
    if (!line.text.trim()) continue;
    const range = foldable(state, line.from, line.to);
    if (range && range.to >= covered) {
      found.push(n);
      covered = line.from;
    }
  }
  return found.reverse();
}

const stickyScroll = ViewPlugin.fromClass(
  class {
    dom: HTMLElement;
    private shown = "";
    private frame = 0;
    constructor(readonly view: EditorView) {
      this.dom = document.createElement("div");
      this.dom.className = "cm-sticky";
      this.dom.hidden = true;
      view.dom.append(this.dom);
      this.schedule = this.schedule.bind(this);
      view.scrollDOM.addEventListener("scroll", this.schedule, { passive: true });
      this.schedule();
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.geometryChanged) this.schedule();
    }
    schedule() {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.render());
    }
    render() {
      const view = this.view;
      if (view.scrollDOM.scrollTop < 4) return this.hide();
      const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
      const headers = enclosingHeaders(view.state, view.state.doc.lineAt(top.from).number);
      const key = headers.join(",") + "|" + view.state.doc.length;
      if (key === this.shown) return;
      this.shown = key;
      if (!headers.length) return this.hide();
      const content = view.contentDOM.getBoundingClientRect().left - view.dom.getBoundingClientRect().left;
      this.dom.replaceChildren(
        ...headers.map((n) => {
          const line = view.state.doc.line(n);
          const row = document.createElement("div");
          row.className = "cm-sticky-line";
          row.style.paddingLeft = `${content + parseFloat(getComputedStyle(view.contentDOM).paddingLeft || "0")}px`;
          const number = document.createElement("span");
          number.className = "cm-sticky-number";
          number.textContent = String(n);
          number.style.width = `${Math.max(0, content - 8)}px`;
          row.append(number, ...highlighted(view, line.from, line.to));
          row.title = `Line ${n} — click to go there`;
          row.addEventListener("mousedown", (e) => {
            e.preventDefault();
            view.dispatch({ selection: { anchor: line.from + (line.text.length - line.text.trimStart().length) }, scrollIntoView: true });
            view.focus();
          });
          return row;
        }),
      );
      this.dom.style.top = `${view.scrollDOM.offsetTop}px`;
      this.dom.hidden = false;
    }
    hide() {
      this.shown = "";
      this.dom.hidden = true;
    }
    destroy() {
      cancelAnimationFrame(this.frame);
      this.view.scrollDOM.removeEventListener("scroll", this.schedule);
      this.dom.remove();
    }
  },
);

/** A line as spans with the editor's syntax colours. */
function highlighted(view: EditorView, from: number, to: number): Node[] {
  const text = view.state.sliceDoc(from, to);
  const out: Node[] = [];
  let at = from;
  const push = (end: number, cls: string) => {
    if (end <= at) return;
    const span = document.createElement("span");
    if (cls) span.className = cls;
    span.textContent = view.state.sliceDoc(at, end);
    out.push(span);
    at = end;
  };
  highlightTree(
    syntaxTree(view.state),
    xcodeHighlight,
    (start, end, cls) => {
      push(start, "");
      push(end, cls);
    },
    from,
    to,
  );
  push(to, "");
  return out.length ? out : [document.createTextNode(text)];
}
