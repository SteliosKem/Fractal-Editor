import { invoke } from "@tauri-apps/api/core";
import { type CompilerInfo, missingToolsMessage } from "./build-tools";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { defaultSettings, updateSettings, type Settings } from "./settings";
import { applyAppearance } from "./theme";
import { acceleratorFor, sameShortcut } from "./keybindings";
import { formatShortcut } from "./ui/palette";

// ---------- Pane definitions ----------

type Key = keyof Settings;

type Control =
  | { kind: "segmented"; key: Key; options: [Settings[Key], string][] }
  | { kind: "checkbox"; key: Key; label: string }
  | { kind: "number"; key: Key; min: number; max: number; step: number; unit?: string }
  | { kind: "text"; key: Key; placeholder: string; suggestions?: string[]; browse?: string }
  | { kind: "preview" }
  | { kind: "compilerStatus" }
  | { kind: "agentStatus" };

interface Row {
  label: string;
  controls: Control[];
  note?: string;
  /** Shown only on Windows (e.g. the window backdrop, which is Windows 11's). */
  windowsOnly?: boolean;
}

const isWindows = navigator.userAgent.includes("Windows");

interface Pane {
  id: string;
  title: string;
  icon: string;
  rows: Row[];
  /** A pane that isn't rows of settings (Key Bindings). */
  render?: () => HTMLElement;
}

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const panes: Pane[] = [
  {
    id: "general",
    title: "General",
    icon: svg(
      '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
    ),
    rows: [
      {
        label: "Appearance:",
        controls: [
          { kind: "segmented", key: "theme", options: [["system", "System"], ["light", "Light"], ["dark", "Dark"]] },
        ],
      },
      {
        label: "Window background:",
        controls: [
          {
            kind: "segmented",
            key: "windowBackdrop",
            options: [
              ["mica", "Mica"],
              ["acrylic", "Acrylic"],
              ["none", "None"],
            ],
          },
        ],
        note: "Behind the navigator and agent panel. Mica takes its tint from your desktop wallpaper and costs next to nothing. Acrylic blurs the windows behind it, which keeps the graphics card busy (games feel it).",
        windowsOnly: true,
      },
    ],
  },
  {
    id: "text",
    title: "Text Editing",
    icon: svg('<path d="M4 6h16M4 10h10M4 14h16M4 18h8"/>'),
    rows: [
      {
        label: "Font:",
        controls: [
          {
            kind: "text",
            key: "fontFamily",
            placeholder: "System Monospaced",
            suggestions: ["SF Mono", "Menlo", "Monaco", "JetBrains Mono", "Fira Code", "Cascadia Code", "Consolas"],
          },
          { kind: "number", key: "fontSize", min: 8, max: 40, step: 1, unit: "pt" },
        ],
      },
      { label: "Line height:", controls: [{ kind: "number", key: "lineHeight", min: 1, max: 3, step: 0.05 }] },
      { label: "Preview:", controls: [{ kind: "preview" }] },
      {
        label: "Show:",
        controls: [
          { kind: "checkbox", key: "lineNumbers", label: "Line numbers" },
          { kind: "checkbox", key: "highlightActiveLine", label: "Highlight current line" },
          { kind: "checkbox", key: "codeFolding", label: "Code folding ribbon" },
          { kind: "checkbox", key: "minimap", label: "Minimap" },
          { kind: "checkbox", key: "indentGuides", label: "Indentation guides" },
          { kind: "checkbox", key: "stickyScroll", label: "Keep the enclosing function's header in view (sticky scroll)" },
          { kind: "checkbox", key: "inlayHints", label: "Inferred types and parameter names (inlay hints)" },
        ],
      },
      {
        label: "Whitespace:",
        controls: [
          {
            kind: "segmented",
            key: "showWhitespace",
            options: [
              ["none", "Hidden"],
              ["trailing", "At Line Ends"],
              ["all", "All"],
            ],
          },
        ],
      },
      {
        label: "Column ruler:",
        controls: [{ kind: "number", key: "ruler", min: 0, max: 400, step: 1, unit: "(0 = none)" }],
      },
      {
        label: "Editing:",
        controls: [
          { kind: "checkbox", key: "wordWrap", label: "Wrap lines to editor width" },
          { kind: "checkbox", key: "autoCloseBrackets", label: "Automatically close brackets and quotes" },
        ],
      },
    ],
  },
  {
    id: "indentation",
    title: "Indentation",
    icon: svg('<path d="M4 5h16M10 10h10M10 14h10M4 19h16M4 9.5l3 2.5-3 2.5"/>'),
    rows: [
      {
        label: "Prefer indent using:",
        controls: [{ kind: "segmented", key: "insertSpaces", options: [[true, "Spaces"], [false, "Tabs"]] }],
      },
      {
        label: "Tab width:",
        controls: [{ kind: "number", key: "tabSize", min: 1, max: 16, step: 1, unit: "spaces" }],
      },
    ],
  },
  {
    id: "fractal",
    title: "Fractal",
    icon: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 3v18M4 7.5l16 9M20 7.5l-16 9"/>'),
    rows: [
      {
        label: "Compiler:",
        controls: [
          {
            kind: "text",
            key: "fractalCompiler",
            placeholder: "Fractal (searched on PATH)",
            browse: "Choose the Fractal compiler (or the folder it's in)",
          },
          { kind: "compilerStatus" },
        ],
        note: "A path to the Fractal compiler, or its name. Files are checked by compiling a temporary copy, so nothing is written to your project.",
      },
      {
        label: "Check code:",
        controls: [
          {
            kind: "segmented",
            key: "fractalDiagnostics",
            options: [
              ["whileTyping", "While Typing"],
              ["onSave", "On Save"],
              ["off", "Off"],
            ],
          },
        ],
        note: "Without a compiler, only syntax errors are shown.",
      },
      {
        label: "Performance:",
        controls: [{ kind: "checkbox", key: "performanceNotes", label: "Say what costs time in loops" }],
        note: "Underlines a call, an allocation or a check that runs on every turn, and says why the compiler couldn't remove it (Fractal --performance-notes).",
      },
      {
        label: "Standard library:",
        controls: [{ kind: "checkbox", key: "fractalStdForFiles", label: "Use it for single files" }],
        note: "println, printf and the rest of std/ for a file outside a project (Fractal --std). A project decides in build_config.json (\"Std\": true).",
      },
    ],
  },
  {
    id: "agent",
    title: "Agent",
    icon: svg('<path d="M12 2.5c.5 4.3 2.7 6.5 7 7-4.3.5-6.5 2.7-7 7-.5-4.3-2.7-6.5-7-7 4.3-.5 6.5-2.7 7-7z"/><path d="M18.5 15.5c.2 1.8 1.1 2.7 2.9 2.9-1.8.2-2.7 1.1-2.9 2.9-.2-1.8-1.1-2.7-2.9-2.9 1.8-.2 2.7-1.1 2.9-2.9z"/>'),
    rows: [
      {
        label: "Claude Code:",
        controls: [
          {
            kind: "text",
            key: "claudePath",
            placeholder: "claude (found automatically)",
            browse: "Choose the Claude Code program (claude)",
          },
          { kind: "agentStatus" },
        ],
        note: "The agent panel (⌥⌘0) runs Claude Code in your project folder with your Claude login. Leave empty to use the claude on your PATH, or the copy inside the VS Code extension.",
      },
    ],
  },
  {
    id: "keys",
    title: "Key Bindings",
    icon: svg('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 9.5h1M9.5 9.5h1M13 9.5h1M16.5 9.5h1M6 13h1M17 13h1M9 15h6"/>'),
    rows: [],
    render: () => keyBindingsPane(),
  },
  {
    id: "files",
    title: "Files",
    icon: svg('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>'),
    rows: [
      {
        label: "Auto-save:",
        controls: [
          {
            kind: "segmented",
            key: "autoSave",
            options: [
              ["off", "Off"],
              ["afterDelay", "After a Delay"],
              ["onFocusChange", "When Focus Leaves"],
            ],
          },
        ],
        note: "Saves edited files by themselves: a second after you stop typing, or when you leave the editor. New files are saved once you've named them. Auto-save doesn't format or trim.",
      },
      {
        label: "Local history:",
        controls: [{ kind: "checkbox", key: "localHistory", label: "Keep earlier versions of files you save" }],
        note: "Up to 50 versions of each file for 30 days, outside your project. File › Local History… compares them and brings one back.",
      },
      {
        label: "When saving:",
        controls: [
          { kind: "checkbox", key: "formatOnSave", label: "Format the document (re-indent, tidy blank lines)" },
          { kind: "checkbox", key: "trimTrailingWhitespace", label: "Trim trailing whitespace" },
          { kind: "checkbox", key: "insertFinalNewline", label: "Ensure the file ends with a newline" },
        ],
      },
      {
        label: "Large files:",
        controls: [{ kind: "number", key: "largeFileMb", min: 0.5, max: 512, step: 0.5, unit: "MB" }],
        note: "Larger files ask before opening, then open with syntax highlighting, folding, wrapping and match highlighting turned off.",
      },
    ],
  },
];

// ---------- State ----------

let settings: Settings = defaultSettings;
let settingsPath = "";
let activePane = localStorage.getItem("settingsPane") ?? panes[0].id;
const appWindow = getCurrentWindow();

const $ = (id: string) => document.getElementById(id)!;
const paneEl = $("pane");

function showError(message: string | null) {
  $("banner").hidden = !message;
  $("banner-text").textContent = message ?? "";
}

async function change(patch: Partial<Settings>) {
  try {
    settings = await updateSettings(patch);
    showError(null);
  } catch (err) {
    showError(String(err));
  }
  applyAppearance(settings);
  syncControls();
}

const openJson = () => void emitTo("main", "open-file", settingsPath);

// ---------- Rendering ----------

/** Per control: refresh its displayed value from `settings`. */
const syncers: (() => void)[] = [];

function renderPaneBar() {
  $("pane-bar").replaceChildren(
    ...panes.map((pane) => {
      const button = document.createElement("button");
      button.className = "pane-tab" + (pane.id === activePane ? " active" : "");
      button.innerHTML = pane.icon;
      button.append(pane.title);
      button.addEventListener("click", () => showPane(pane.id));
      return button;
    }),
  );
}

function showPane(id: string) {
  activePane = panes.some((p) => p.id === id) ? id : panes[0].id;
  localStorage.setItem("settingsPane", activePane);
  const pane = panes.find((p) => p.id === activePane)!;
  void appWindow.setTitle(pane.title);
  renderPaneBar();

  syncers.length = 0;
  if (pane.render) {
    paneEl.replaceChildren(pane.render());
    syncControls();
    return;
  }
  paneEl.replaceChildren(
    ...pane.rows.filter((row) => isWindows || !row.windowsOnly).map((row) => {
      const el = document.createElement("div");
      el.className = "row";
      const label = document.createElement("div");
      label.className = "label";
      label.textContent = row.label;
      const controls = document.createElement("div");
      controls.className = "controls";

      // Number inputs share a line with what precedes them (e.g. font + size).
      let line: HTMLElement | null = null;
      for (const control of row.controls) {
        const node = renderControl(control);
        if (control.kind === "number" && line) line.append(node);
        else {
          line = document.createElement("div");
          line.className = "inline";
          line.append(node);
          controls.append(line);
        }
      }
      if (row.note) {
        const note = document.createElement("div");
        note.className = "note";
        note.textContent = row.note;
        controls.append(note);
      }
      el.append(label, controls);
      return el;
    }),
  );
  syncControls();
}

function syncControls() {
  syncers.forEach((sync) => sync());
}

function renderControl(control: Control): Node {
  switch (control.kind) {
    case "segmented": {
      const group = document.createElement("div");
      group.className = "segmented";
      const buttons = control.options.map(([value, text]) => {
        const button = document.createElement("button");
        button.textContent = text;
        button.addEventListener("click", () => void change({ [control.key]: value }));
        return { button, value };
      });
      group.append(...buttons.map((b) => b.button));
      syncers.push(() => buttons.forEach(({ button, value }) => button.classList.toggle("on", settings[control.key] === value)));
      return group;
    }
    case "checkbox": {
      const label = document.createElement("label");
      label.className = "check";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.addEventListener("change", () => void change({ [control.key]: input.checked }));
      label.append(input, control.label);
      syncers.push(() => (input.checked = Boolean(settings[control.key])));
      return label;
    }
    case "number": {
      const wrap = document.createElement("span");
      wrap.className = "inline";
      const input = document.createElement("input");
      input.type = "number";
      Object.assign(input, { min: control.min, max: control.max, step: control.step });
      input.addEventListener("change", () => {
        const value = input.valueAsNumber;
        if (Number.isFinite(value)) void change({ [control.key]: value });
        else syncControls(); // empty or invalid: show the current value again
      });
      wrap.append(input);
      if (control.unit) {
        const unit = document.createElement("span");
        unit.className = "unit";
        unit.textContent = control.unit;
        wrap.append(unit);
      }
      syncers.push(() => {
        if (document.activeElement !== input) input.value = String(settings[control.key]);
      });
      return wrap;
    }
    case "text": {
      const input = document.createElement("input");
      input.type = "text";
      input.placeholder = control.placeholder;
      input.spellcheck = false;
      if (control.suggestions) {
        const list = document.createElement("datalist");
        list.id = `${control.key}-suggestions`;
        list.append(...control.suggestions.map((s) => Object.assign(document.createElement("option"), { value: s })));
        document.body.append(list);
        input.setAttribute("list", list.id);
      }
      input.addEventListener("change", () => void change({ [control.key]: input.value.trim() }));
      syncers.push(() => {
        if (document.activeElement !== input) input.value = String(settings[control.key]);
      });
      if (!control.browse) return input;

      // A file picker next to the field, for paths (e.g. the compiler).
      const wrap = document.createElement("span");
      wrap.className = "inline";
      const choose = document.createElement("button");
      choose.className = "plain";
      choose.textContent = "Choose…";
      choose.addEventListener("click", async () => {
        const picked = await open({ title: control.browse, multiple: false, directory: false });
        if (typeof picked === "string") void change({ [control.key]: picked });
      });
      wrap.append(input, choose);
      return wrap;
    }
    case "compilerStatus": {
      const status = document.createElement("div");
      status.className = "note";
      let asked = "";
      syncers.push(() => {
        const setting = String(settings.fractalCompiler);
        if (setting === asked) return;
        asked = setting;
        status.textContent = "Looking…";
        void invoke<CompilerInfo>("find_fractal_compiler", { setting }).then(({ path, problem, missing }) => {
          if (asked !== setting) return;
          const found = path ? `Using ${path}` : (problem ?? "Not found.");
          status.textContent = missing.length ? `${found} ${missingToolsMessage(missing)}` : found;
          status.classList.toggle("warning", !path || missing.length > 0);
        });
      });
      return status;
    }
    case "agentStatus": {
      const status = document.createElement("div");
      status.className = "note";
      let asked: string | null = null;
      syncers.push(() => {
        const setting = String(settings.claudePath);
        if (setting === asked) return;
        asked = setting;
        status.textContent = "Looking…";
        void invoke<{ path: string | null; problem: string | null }>("agent_find", { setting }).then(
          ({ path, problem }) => {
            if (asked !== setting) return;
            status.textContent = path ? `Using ${path}` : (problem ?? "Not found.");
            status.classList.toggle("warning", !path);
          },
        );
      });
      return status;
    }
    case "preview": {
      const pre = document.createElement("pre");
      pre.className = "preview";
      pre.innerHTML =
        '<span class="c">// The quick brown fox</span>\n<span class="k">let</span> answer = <span class="n">42</span>;\n<span class="k">print</span>(<span class="s">"0O 1lI {}[]"</span>);';
      return pre;
    }
  }
}

// ---------- Key Bindings ----------

interface MenuCommand {
  id: string;
  title: string;
  path: string[];
  shortcut: string | null;
  defaultShortcut: string | null;
}

// As formatShortcut decides it, so what's recorded and what's shown agree.
const isMac = /Mac/.test(navigator.platform);
/** The command whose shortcut is being recorded. */
let recording: string | null = null;

/** Every menu command with its shortcut: click one to record a new one. */
function keyBindingsPane(): HTMLElement {
  const root = document.createElement("div");
  root.className = "keys";
  const top = document.createElement("div");
  top.className = "keys-top";
  const search = document.createElement("input");
  search.type = "text";
  search.placeholder = "Filter commands or shortcuts";
  search.spellcheck = false;
  const note = document.createElement("div");
  note.className = "note";
  note.textContent = "Click a shortcut, then press the new keys. Backspace removes it, Esc keeps it.";
  top.append(search, note);
  const table = document.createElement("div");
  table.className = "keys-table";
  table.setAttribute("role", "table");
  root.append(top, table);

  let commands: MenuCommand[] = [];
  /** The shortcut a command has with the user's bindings. */
  const current = (c: MenuCommand) => {
    const bound = settings.keyBindings?.[c.id];
    return bound === undefined ? (c.defaultShortcut ?? "") : bound;
  };
  const render = () => {
    const query = search.value.trim().toLowerCase();
    const rows = commands.filter((c) => {
      if (!query) return true;
      const shortcut = current(c);
      return `${c.path.join(" ")} ${c.title}`.toLowerCase().includes(query) || (!!shortcut && formatShortcut(shortcut).toLowerCase().includes(query));
    });
    table.replaceChildren(
      ...rows.map((c) => {
        const row = document.createElement("div");
        row.className = "keys-row";
        row.setAttribute("role", "row");
        const name = document.createElement("div");
        name.className = "keys-name";
        const where = document.createElement("span");
        where.className = "keys-path";
        where.textContent = c.path.length ? `${c.path.join(" › ")} › ` : "";
        name.append(where, c.title);
        const shortcut = current(c);
        const clash = shortcut ? commands.find((o) => o.id !== c.id && sameShortcut(current(o), shortcut, isMac)) : undefined;
        const button = document.createElement("button");
        button.className = "keys-shortcut" + (recording === c.id ? " recording" : "") + (clash ? " clash" : "");
        button.textContent = recording === c.id ? "Press keys…" : shortcut ? formatShortcut(shortcut) : "—";
        if (clash) button.title = `Also the shortcut of ${clash.title}`;
        button.addEventListener("click", () => {
          recording = recording === c.id ? null : c.id;
          render();
          table.querySelector<HTMLElement>(".keys-shortcut.recording")?.focus();
        });
        button.addEventListener("blur", () => {
          if (recording === c.id) {
            recording = null;
            render();
          }
        });
        button.addEventListener("keydown", (e) => {
          if (recording !== c.id) return;
          e.preventDefault();
          e.stopPropagation(); // Esc / ⌘W mustn't close the window
          const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
          if (e.key === "Escape" && plain) {
            recording = null;
            return render();
          }
          if ((e.key === "Backspace" || e.key === "Delete") && plain) return void bind(c, "");
          const accelerator = acceleratorFor(e, isMac);
          if (accelerator) void bind(c, accelerator);
        });
        const reset = document.createElement("button");
        reset.className = "plain keys-reset";
        reset.textContent = "Reset";
        reset.title = c.defaultShortcut ? `Back to ${formatShortcut(c.defaultShortcut)}` : "Back to none";
        reset.hidden = settings.keyBindings?.[c.id] === undefined;
        reset.addEventListener("click", () => void bind(c, null));
        row.append(name, button, reset);
        return row;
      }),
    );
    if (!rows.length) table.append(Object.assign(document.createElement("div"), { className: "note", textContent: "No commands match." }));
  };
  /** Give `c` a shortcut ("" for none), or back to its own (null). */
  const bind = async (c: MenuCommand, accelerator: string | null) => {
    recording = null;
    const next = { ...(settings.keyBindings ?? {}) };
    if (accelerator === null || accelerator === (c.defaultShortcut ?? "")) delete next[c.id];
    else next[c.id] = accelerator;
    await change({ keyBindings: next });
  };
  search.addEventListener("input", render);
  syncers.push(render);
  void invoke<MenuCommand[]>("menu_commands").then((list) => {
    commands = list;
    render();
  });
  return root;
}

// ---------- Startup ----------

interface SettingsInfo {
  settings: Settings;
  path: string;
  error: string | null;
}

async function start() {
  if (navigator.userAgent.includes("Mac")) document.documentElement.classList.add("mac");
  const info = await invoke<SettingsInfo>("get_settings");
  settings = info.settings;
  settingsPath = info.path;
  $("footer-path").textContent = settingsPath;
  showError(info.error);
  applyAppearance(settings);
  showPane(activePane);

  // Edited elsewhere (settings.json, View menu): reflect it here.
  void listen<Settings>("settings-changed", (e) => {
    settings = e.payload;
    showError(null);
    applyAppearance(settings);
    syncControls();
  });
  void listen<string>("settings-error", (e) => showError(e.payload));

  $("open-json").addEventListener("click", openJson);
  $("banner-open").addEventListener("click", openJson);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "w")) void appWindow.close();
  });
}

void start();
