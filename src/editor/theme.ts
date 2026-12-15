import { EditorView } from "@codemirror/view";

/** Base editor chrome. Syntax colors live with the language (see src/language). */
export const baseTheme = EditorView.theme(
  {
    "&": {
      color: "var(--fg)",
      backgroundColor: "var(--bg)",
      fontSize: "14px",
    },
    ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.5" },
    ".cm-content": { caretColor: "var(--accent)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection":
      { backgroundColor: "var(--selection)" },
    ".cm-gutters": {
      backgroundColor: "var(--gutter)",
      color: "var(--muted)",
      border: "none",
    },
    ".cm-activeLine": { backgroundColor: "var(--line)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--line)", color: "var(--fg)" },
    ".cm-panels": { backgroundColor: "var(--gutter)", color: "var(--fg)" },
  },
  { dark: true },
);
