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

  // Completion popup (Xcode-like)
  ".cm-tooltip": {
    color: "var(--label)",
    backgroundColor: "var(--toolbar-bg)",
    border: "1px solid var(--separator)",
    borderRadius: "8px",
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.25)",
    overflow: "hidden",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--editor-font)",
    fontSize: "calc(var(--editor-font-size) - 1px)",
    maxHeight: "16em",
    padding: "4px",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
    padding: "2px 8px",
    borderRadius: "5px",
    lineHeight: "1.5",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "#fff",
  },
  ".cm-completionLabel": { fontWeight: "500" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700" },
  ".cm-completionDetail": { marginLeft: "1em", fontStyle: "normal", opacity: "0.6" },
  // Kind as a small colored letter, like Xcode's badges.
  ".cm-completionLabel::before": {
    display: "inline-block",
    width: "1.4em",
    marginRight: "0.4em",
    fontSize: "0.8em",
    fontWeight: "700",
    textAlign: "center",
    borderRadius: "3px",
  },
  ".cm-completion-kind-function .cm-completionLabel::before": { content: '"f"', color: "var(--syn-function)" },
  ".cm-completion-kind-class .cm-completionLabel::before": { content: '"C"', color: "var(--syn-type)" },
  ".cm-completion-kind-variable .cm-completionLabel::before": { content: '"v"', color: "var(--syn-decl)" },
  ".cm-completion-kind-keyword .cm-completionLabel::before": { content: '"k"', color: "var(--syn-keyword)" },
  ".cm-completion-kind-type .cm-completionLabel::before": { content: '"T"', color: "var(--syn-type)" },
  ".cm-completion-kind-constant .cm-completionLabel::before": { content: '"c"', color: "var(--syn-number)" },
  "li[aria-selected] .cm-completionLabel::before": { color: "#fff !important" },

  // Quick Help (hover)
  ".cm-tooltip-hover": { maxWidth: "520px" },
  ".cm-quick-help": { padding: "8px 10px", display: "flex", flexDirection: "column", gap: "4px" },
  ".cm-quick-help code": { fontFamily: "var(--editor-font)", fontSize: "calc(var(--editor-font-size) - 1px)", whiteSpace: "pre-wrap" },
  ".cm-quick-help-doc": { fontFamily: "var(--font-ui)", fontSize: "12px", whiteSpace: "pre-wrap" },
  ".cm-keyword-help": { maxWidth: "440px" },
  ".cm-keyword-help-word": { fontWeight: "600" },
  ".cm-quick-help .cm-keyword-help-example": { margin: "4px 0", padding: "6px 8px", borderRadius: "5px", background: "color-mix(in srgb, var(--label) 7%, transparent)" },
  ".cm-quick-help-where": { fontFamily: "var(--font-ui)", fontSize: "11px", color: "var(--label-2)" },
  ".cm-quick-help-layout": { marginTop: "6px", fontFamily: "var(--font-ui)", fontSize: "11px", color: "var(--label-2)" },
  ".cm-quick-help-layout table": { marginTop: "3px", borderCollapse: "collapse", fontFamily: "var(--font-mono, monospace)" },
  ".cm-quick-help-layout td": { padding: "0 10px 0 0", color: "var(--label)" },
  ".cm-quick-help-layout td:first-child": { color: "var(--label-2)", textAlign: "right" },

  // ⌘-hover link for Jump to Definition
  ".cm-jump-link": { textDecoration: "underline", textUnderlineOffset: "2px", cursor: "pointer", color: "var(--accent)" },

  // Issues: inline banners at the end of the line (Xcode-style)
  ".cm-issue-banner": {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    marginLeft: "2.5em",
    padding: "0 8px",
    maxWidth: "60ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    verticalAlign: "top",
    fontFamily: "var(--font-ui)",
    fontSize: "calc(var(--editor-font-size) - 1.5px)",
    borderRadius: "4px",
  },
  ".cm-issue-error": { color: "var(--editor-fg)", backgroundColor: "color-mix(in srgb, var(--syn-invalid) 22%, transparent)" },
  ".cm-issue-warning": { color: "var(--editor-fg)", backgroundColor: "color-mix(in srgb, #e0a800 24%, transparent)" },
  ".cm-issue-icon": { width: "7px", height: "7px", borderRadius: "50%", flex: "none" },
  ".cm-issue-error .cm-issue-icon": { backgroundColor: "var(--syn-invalid)" },
  ".cm-issue-warning .cm-issue-icon": { backgroundColor: "#e0a800" },
  ".cm-issue-hint": { color: "var(--label-2)", backgroundColor: "color-mix(in srgb, #2f7bf6 13%, transparent)" },
  ".cm-issue-hint .cm-issue-icon": { backgroundColor: "#2f7bf6" },
  ".cm-lint-marker": { width: "0.9em", height: "0.9em" },
  // A clear, theme-colored squiggle (the default image squiggle is very thin).
  ".cm-lintRange-error, .cm-lintRange-warning": {
    backgroundImage: "none",
    textDecorationLine: "underline",
    textDecorationStyle: "wavy",
    textDecorationThickness: "1.5px",
    textUnderlineOffset: "3px",
    textDecorationSkipInk: "none",
  },
  ".cm-lintRange-error": { textDecorationColor: "var(--syn-invalid)" },
  ".cm-lintRange-warning": { textDecorationColor: "#e0a800" },
  // A performance note: quieter than a problem.
  ".cm-lintRange-hint": {
    backgroundImage: "none",
    textDecoration: "underline dotted 1.5px #2f7bf6",
    textUnderlineOffset: "3px",
  },
  ".cm-issue-list": { margin: "0", padding: "4px 0", listStyle: "none" },
  ".cm-tooltip-lint": { padding: "4px 0" },
  ".cm-diagnostic": { fontFamily: "var(--font-ui)", fontSize: "12px", padding: "3px 10px" },
  ".cm-diagnostic-error": { borderLeft: "3px solid var(--syn-invalid)" },
  ".cm-diagnostic-warning": { borderLeft: "3px solid #e0a800" },
  ".cm-diagnostic-hint": { borderLeft: "3px solid #2f7bf6" },
  // "Fix with Claude": CodeMirror's action button in the underline tooltip,
  // and the footer of the banner tooltip.
  ".cm-diagnosticAction, .cm-issue-fix": {
    font: "500 11.5px var(--font-ui)",
    color: "var(--accent)",
    background: "transparent",
    border: "1px solid color-mix(in srgb, var(--accent) 45%, transparent)",
    borderRadius: "5px",
    padding: "1px 8px",
    marginLeft: "0",
    marginTop: "5px",
    cursor: "pointer",
  },
  ".cm-diagnosticAction:hover, .cm-issue-fix:hover": { background: "color-mix(in srgb, var(--accent) 12%, transparent)" },
  ".cm-diagnostic .cm-diagnosticAction": { display: "block" },
  ".cm-issue-actions": { padding: "0 10px 2px", display: "flex", gap: "6px", flexWrap: "wrap" },
  ".cm-issue-fix.secondary": { color: "var(--label-2)", borderColor: "var(--separator, rgba(128,128,128,0.4))" },
  ".cm-diagnostic-note": { display: "block", marginTop: "3px", color: "var(--label-2)" },
  ".cm-diagnostic-note-link": { color: "var(--accent)", cursor: "pointer", textDecoration: "underline" },
  ".cm-panel.cm-panel-lint ul": { fontFamily: "var(--font-ui)", fontSize: "12px" },
  ".cm-panel.cm-panel-lint ul [aria-selected]": { backgroundColor: "var(--fill-strong)" },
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
  // Labels (assembly, goto targets) and special variables (registers, builtins).
  { tag: [t.definition(t.labelName), t.local(t.labelName)], color: "var(--syn-decl)", fontWeight: "600" },
  { tag: t.labelName, color: "var(--syn-function)" },
  { tag: [t.special(t.variableName), t.standard(t.variableName)], color: "var(--syn-property)" },
  { tag: [t.tagName], color: "var(--syn-keyword)" },
  { tag: [t.operator, t.punctuation], color: "inherit" },
  { tag: t.inserted, color: "var(--run-green)" },
  { tag: t.deleted, color: "var(--syn-invalid)" },
  { tag: [t.meta, t.processingInstruction, t.macroName], color: "var(--syn-preproc)" },
  { tag: [t.attributeName, t.annotation], color: "var(--syn-attribute)" },
  { tag: [t.url, t.link], color: "var(--syn-url)", textDecoration: "underline" },
  { tag: t.heading, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.invalid, color: "var(--syn-invalid)" },
]);
