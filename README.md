# Fractal Editor

A minimal, lightweight code editor built with [Tauri v2](https://tauri.app) and
[CodeMirror 6](https://codemirror.net), to be tailored for a custom language.

## Develop

```sh
pnpm install
pnpm tauri dev      # run the app with hot reload
pnpm tauri build    # produce a release bundle
```

Requires Node 20+, pnpm, and a Rust toolchain.

## Layout

```
src/                 frontend (TypeScript, Vite)
  main.ts            app bootstrap: buffer state, commands, shortcuts
  fs.ts              typed wrappers for Rust file commands + native dialogs
  editor/setup.ts    the CodeMirror extension set
  editor/theme.ts    editor chrome theme
  language/          custom-language support goes here
src-tauri/           backend (Rust)
  src/commands/      #[tauri::command] handlers
  capabilities/      permissions granted to the webview
```

## Shortcuts

| Action  | Shortcut          |
| ------- | ----------------- |
| New     | Cmd/Ctrl+N        |
| Open    | Cmd/Ctrl+O        |
| Save    | Cmd/Ctrl+S        |
| Save As | Cmd/Ctrl+Shift+S  |
| Find    | Cmd/Ctrl+F        |

See [PLAN.md](PLAN.md) for the roadmap.
