import { Compartment, RangeSet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, GutterMarker, gutter } from "@codemirror/view";
import type { Buffer } from "./buffer";

/**
 * Blame (Xcode's Authors): a column beside the line numbers saying who last
 * changed each group of lines and when, fading with age. Hover for the
 * commit message; click to see that commit's change.
 */

export interface BlameLine {
  hash: string;
  author: string;
  date: number;
  summary: string;
}

export const blameCompartment = new Compartment();
const setLines = StateEffect.define<BlameLine[]>();

const UNCOMMITTED = /^0+$/;

/** Where each group of lines from the same commit starts (1-based), for the labels. */
export function blameGroups(lines: BlameLine[]): { line: number; info: BlameLine; length: number }[] {
  const groups: { line: number; info: BlameLine; length: number }[] = [];
  lines.forEach((info, i) => {
    const last = groups[groups.length - 1];
    if (last && last.info.hash === info.hash && last.line + last.length === i + 1) last.length++;
    else groups.push({ line: i + 1, info, length: 1 });
  });
  return groups;
}

function shortAge(seconds: number, now = Date.now() / 1000): string {
  const d = Math.max(0, now - seconds);
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))}m`;
  if (d < 86400) return `${Math.round(d / 3600)}h`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)}d`;
  if (d < 86400 * 365) return `${Math.round(d / (86400 * 30))}mo`;
  return `${Math.round(d / (86400 * 365))}y`;
}

class BlameMarker extends GutterMarker {
  constructor(
    readonly info: BlameLine,
    readonly first: boolean,
    readonly age: number,
  ) {
    super();
  }
  eq(o: BlameMarker) {
    return o.info.hash === this.info.hash && o.first === this.first && o.age === this.age;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-blame-line" + (this.first ? " first" : "");
    el.style.setProperty("--blame-age", String(this.age));
    const uncommitted = UNCOMMITTED.test(this.info.hash);
    if (this.first) {
      const author = document.createElement("span");
      author.className = "cm-blame-author";
      author.textContent = uncommitted ? "Not committed yet" : this.info.author;
      const when = document.createElement("span");
      when.className = "cm-blame-when";
      when.textContent = uncommitted ? "" : shortAge(this.info.date);
      el.append(author, when);
    }
    el.title = uncommitted
      ? "Not committed yet"
      : `${this.info.summary}\n${this.info.author}, ${new Date(this.info.date * 1000).toLocaleString()}\n${this.info.hash.slice(0, 10)} — click to see this change`;
    return el;
  }
}

const blameField = StateField.define<BlameLine[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLines)) return e.value;
    return value;
  },
});

const blameGutter = gutter({
  class: "cm-blame-gutter",
  markers(view) {
    const lines = view.state.field(blameField);
    const doc = view.state.doc;
    if (!lines.length) return RangeSet.empty;
    const committed = lines.filter((l) => !UNCOMMITTED.test(l.hash)).map((l) => l.date);
    const oldest = Math.min(...committed, Date.now() / 1000);
    const newest = Math.max(...committed, oldest + 1);
    const markers = [];
    for (const group of blameGroups(lines)) {
      // 1 = newest change, 0 = oldest (the colour bar fades with age).
      const age = UNCOMMITTED.test(group.info.hash) ? 1 : (group.info.date - oldest) / (newest - oldest);
      for (let k = 0; k < group.length; k++) {
        const n = group.line + k;
        if (n > doc.lines) break;
        markers.push(new BlameMarker(group.info, k === 0, Math.round(age * 100) / 100).range(doc.line(n).from));
      }
    }
    return RangeSet.of(markers);
  },
  domEventHandlers: {
    mousedown(view, line) {
      const n = view.state.doc.lineAt(line.from).number;
      const info = view.state.field(blameField)[n - 1];
      if (!info || UNCOMMITTED.test(info.hash)) return false;
      window.dispatchEvent(new CustomEvent("blame-open", { detail: info }));
      return true;
    },
  },
});

function blameExtension(lines: BlameLine[]): Extension {
  return [blameField.init(() => lines), blameGutter, EditorView.theme({})];
}

/** Show blame for `buffer` (lines in order), or hide it (null). */
export function setBlame(buffer: Buffer, lines: BlameLine[] | null) {
  const showing = buffer.state.field(blameField, false) !== undefined;
  if (!lines) {
    if (showing) buffer.dispatch({ effects: blameCompartment.reconfigure([]) });
  } else if (showing) {
    buffer.dispatch({ effects: setLines.of(lines) });
  } else {
    buffer.dispatch({ effects: blameCompartment.reconfigure(blameExtension(lines)) });
  }
}

export function isBlameShown(buffer: Buffer): boolean {
  return buffer.state.field(blameField, false) !== undefined;
}
