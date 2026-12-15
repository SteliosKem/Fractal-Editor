import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

/** Editor chrome, Xcode-style. Colors come from CSS variables (light/dark aware). */
export const baseTheme = EditorView.theme({
  "&": {
    color: "var(--editor-fg)",
    backgroundColor: "var(--editor-bg)",
    fontSize: "var(--editor-font-size)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--editor-font)", lineHeight: "var(--editor-line-height)" },
  ".cm-content": { caretColor: "var(--cursor)", padding: "6px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--cursor)", borderLeftWidth: "1.5px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection":
    { backgroundColor: "var(--selection)" },
  ".cm-gutters": {
    backgroundColor: "var(--editor-bg)",
    color: "var(--gutter-fg)",
    border: "none",
    paddingLeft: "8px",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 4px", minWidth: "32px" },
  ".cm-activeLine": { backgroundColor: "var(--current-line)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--editor-fg)" },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
    backgroundColor: "var(--fill-strong)",
    outline: "1px solid var(--label-3)",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--fill-strong)" },
  ".cm-searchMatch": { backgroundColor: "rgba(255, 214, 10, 0.35)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgba(255, 214, 10, 0.7)" },
  ".cm-panels": {
    backgroundColor: "var(--toolbar-bg)",
    color: "var(--label)",
    fontFamily: "var(--font-ui)",
  },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--separator)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--separator)" },
});

/**
 * Xcode "Default" syntax colors, mapped onto Lezer highlight tags. Any
 * language that emits standard tags (including the custom one) gets this.
 */
export const xcodeHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.modifier, t.bool, t.null, t.self],
    color: "var(--syn-keyword)", fontWeight: "600" },
  { tag: [t.string, t.special(t.string), t.character, t.regexp], color: "var(--syn-string)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syn-comment)" },
  { tag: [t.number, t.integer, t.float, t.atom], color: "var(--syn-number)" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: "var(--syn-type)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--syn-function)" },
  { tag: [t.definition(t.variableName), t.definition(t.function(t.variableName)), t.definition(t.typeName)],
    color: "var(--syn-decl)" },
  { tag: t.propertyName, color: "var(--syn-property)" },
  { tag: [t.meta, t.processingInstruction, t.macroName], color: "var(--syn-preproc)" },
  { tag: [t.attributeName, t.annotation], color: "var(--syn-attribute)" },
  { tag: [t.url, t.link], color: "var(--syn-url)", textDecoration: "underline" },
  { tag: t.heading, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.invalid, color: "var(--syn-invalid)" },
]);
