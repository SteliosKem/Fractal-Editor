import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Settings } from "./settings";

const darkQuery = matchMedia("(prefers-color-scheme: dark)");
let current: Settings["theme"] | null = null;

function applyThemeAttribute() {
  const dark = current === "dark" || (current === "system" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
darkQuery.addEventListener("change", applyThemeAttribute);

/**
 * Apply the theme and editor font settings to this window: the CSS palette
 * (`data-theme`), the native window appearance (which drives vibrancy and
 * dialogs) and the editor font variables.
 */
export function applyAppearance(settings: Settings) {
  if (settings.theme !== current) {
    current = settings.theme;
    void getCurrentWindow().setTheme(settings.theme === "system" ? null : settings.theme);
  }
  applyThemeAttribute();

  const root = document.documentElement.style;
  root.setProperty(
    "--editor-font",
    settings.fontFamily ? `${settings.fontFamily}, var(--font-mono)` : "var(--font-mono)",
  );
  root.setProperty("--editor-font-size", `${settings.fontSize}px`);
  root.setProperty("--editor-line-height", String(settings.lineHeight));
}
