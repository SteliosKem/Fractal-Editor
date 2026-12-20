import { EditorState, Prec, countColumn, type Extension } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  foldService,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { baseTheme, xcodeHighlight } from "./theme";
import { findBar } from "./findbar";
import { conflictHelpers } from "./conflicts";
import { extrasFor } from "./extras";
import { icons } from "../ui/icons";
import type { Settings } from "../settings";
import { userSnippets } from "./user-snippets";

/** Always on, independent of settings and file size. */
export function baseExtensions(): Extension[] {
  return [
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    rectangularSelection(),
    crosshairCursor(),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap, indentWithTab]),
    findBar(),
    conflictHelpers(),
    // Completion sources come from the language (e.g. Fractal keywords, snippets, names),
    // plus the user's own snippets in every file.
    autocompletion({ icons: false }),
    userSnippets,
    baseTheme,
    syntaxHighlighting(xcodeHighlight),
  ];
}

/**
 * Extensions driven by settings.json. `large` files skip the ones that cost
 * time proportional to the document (wrapping, matching, folding).
 */
export function configExtensions(settings: Settings, large: boolean): Extension[] {
  const ext: Extension[] = [
    EditorState.tabSize.of(settings.tabSize),
    indentUnit.of(settings.insertSpaces ? " ".repeat(settings.tabSize) : "\t"),
  ];
  if (settings.lineNumbers) ext.push(lineNumbers(), highlightActiveLineGutter());
  if (settings.highlightActiveLine) ext.push(highlightActiveLine());
  if (settings.autoCloseBrackets) ext.push(closeBrackets(), Prec.high(keymap.of(closeBracketsKeymap)));
  if (large) return ext;

  ext.push(bracketMatching(), highlightSelectionMatches());
  if (settings.wordWrap) ext.push(EditorView.lineWrapping);
  ext.push(extrasFor(settings));
  if (settings.codeFolding) {
    ext.push(
      indentFolding,
      codeFolding({ placeholderText: "…" }),
      foldGutter({ markerDOM: foldMarker }),
    );
  }
  return ext;
}

function foldMarker(open: boolean): HTMLElement {
  const el = document.createElement("span");
  el.className = `fold-marker ${open ? "open" : "closed"}`;
  el.innerHTML = icons.chevron;
  el.title = open ? "Fold" : "Unfold";
  return el;
}

/** Lines scanned at most when looking for the end of an indented block. */
const MAX_FOLD_SCAN = 20_000;

/**
 * Fold by indentation: a line folds everything below it that's indented
 * deeper (blank lines don't end a block). Only used while the language
 * gives no syntax tree; a grammar's own fold info takes over once it exists.
 */
const indentFolding = foldService.of((state, lineStart) => {
  if (syntaxTree(state).length > 0) return null;
  const line = state.doc.lineAt(lineStart);
  if (!line.text.trim()) return null;
  const indentOf = (text: string) => countColumn(/^\s*/.exec(text)![0], state.tabSize);
  const indent = indentOf(line.text);

  let last = line.number;
  const stop = Math.min(state.doc.lines, line.number + MAX_FOLD_SCAN);
  for (let n = line.number + 1; n <= stop; n++) {
    const next = state.doc.line(n);
    if (!next.text.trim()) continue;
    if (indentOf(next.text) <= indent) break;
    last = n;
  }
  return last > line.number ? { from: line.to, to: state.doc.line(last).to } : null;
});
