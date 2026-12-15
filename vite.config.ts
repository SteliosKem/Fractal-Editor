import { defineConfig } from "vite";
import { lezer } from "@lezer/generator/rollup";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  // Compiles .grammar files (Lezer) on import.
  plugins: [lezer()],

  // Two pages: the editor window and the settings window.
  build: {
    // A desktop app loads its bundle from disk; ~500 kB of CodeMirror is fine.
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: { main: "index.html", settings: "settings.html" },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
