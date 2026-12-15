import type { Extension } from "@codemirror/state";

/**
 * Language support hook. Right now: none (plain text).
 *
 * Later this is where the custom language plugs in:
 *   - a Lezer grammar (`@lezer/generator`) -> LRLanguage + highlight tags
 *   - a HighlightStyle mapping tags to colors
 *   - autocompletion, folding, indentation rules
 *   - diagnostics from a Rust-side parser/LSP via Tauri commands
 */
export function languageFor(_path: string | null): Extension {
  return [];
}
