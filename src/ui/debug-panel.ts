import type { DebugSession } from "../debug/session";
import type { ValueNode } from "../debug/values";
import { icon } from "./icons";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * The Debug tab (Xcode's debug area): the controls, the call stack and the
 * selected frame's variables. Objects, arrays and pointers expand.
 */
export class DebugPanel {
  private expanded = new Set<string>();

  constructor(private session: DebugSession) {
    const controls: [string, Parameters<typeof icon>[0], () => unknown][] = [
      ["debug-continue", "debugContinue", () => (session.state === "running" ? session.pause() : session.continue())],
      ["debug-step-over", "stepOver", session.stepOver],
      ["debug-step-into", "stepInto", session.stepInto],
      ["debug-step-out", "stepOut", session.stepOut],
      ["debug-stop", "stop", () => session.terminate()],
    ];
    for (const [id, name, run] of controls) {
      const button = $(id);
      button.append(icon(name));
      button.addEventListener("click", () => void run());
    }
    this.render();
  }

  /** Redraw from the session's state. */
  render() {
    const s = this.session;
    const stopped = s.state === "stopped";
    const running = s.state === "running";
    const pause = $("debug-continue");
    pause.replaceChildren(icon(running ? "debugPause" : "debugContinue"));
    pause.title = running ? "Pause (⌃⌘Y)" : "Continue (⌃⌘Y)";
    (pause as HTMLButtonElement).disabled = !stopped && !running;
    for (const id of ["debug-step-over", "debug-step-into", "debug-step-out"]) ($(id) as HTMLButtonElement).disabled = !stopped;
    ($("debug-stop") as HTMLButtonElement).disabled = !s.active;

    const status = $("debug-status");
    status.textContent =
      s.state === "idle"
        ? "Not debugging. Product › Debug (⌥⌘R) builds the program with debug information and runs it in the debugger; click the gutter to set breakpoints."
        : s.state === "starting"
          ? "Starting the debugger…"
          : s.state === "running"
            ? "Running…"
            : s.state === "stopped"
              ? `Paused${s.reason ? ` (${s.reason})` : ""}${s.frames[s.selected] ? ` in ${s.frames[s.selected].name}` : ""}`
              : `Debugging ended${s.reason && s.reason !== "ended" ? ` (${s.reason})` : ""}.`;
    $("debug-columns").hidden = !stopped;
    if (!stopped) return;

    const stack = $("debug-stack");
    stack.replaceChildren(
      ...s.frames.map((f, i) => {
        const li = document.createElement("li");
        li.className = "debug-frame" + (i === s.selected ? " selected" : "") + (f.path ? "" : " no-source");
        const name = document.createElement("span");
        name.className = "debug-frame-name";
        name.textContent = f.name;
        const where = document.createElement("span");
        where.className = "debug-frame-where";
        where.textContent = f.path ? `${f.path.slice(f.path.lastIndexOf("/") + 1)}:${f.line}` : "";
        li.append(name, where);
        li.addEventListener("click", () => void s.selectFrame(i));
        return li;
      }),
    );

    const variables = $("debug-variables");
    variables.replaceChildren();
    if (!s.variables.length) {
      const empty = document.createElement("div");
      empty.className = "debug-empty";
      empty.textContent = s.frames[s.selected]?.path ? "No variables here yet." : "No variables (no Fractal source for this frame).";
      variables.append(empty);
    }
    for (const v of s.variables) variables.append(this.row(v, v.name, 0));
  }

  private row(node: ValueNode, key: string, depth: number): HTMLElement {
    const box = document.createElement("div");
    const row = document.createElement("div");
    row.className = "debug-var";
    row.style.paddingLeft = `${6 + depth * 14}px`;
    row.setAttribute("role", "treeitem");
    const toggle = document.createElement("span");
    toggle.className = "debug-toggle" + (node.children ? "" : " leaf");
    const name = document.createElement("span");
    name.className = "debug-var-name";
    name.textContent = node.name;
    const value = document.createElement("span");
    value.className = "debug-var-value";
    value.textContent = node.value;
    const type = document.createElement("span");
    type.className = "debug-var-type";
    type.textContent = node.type;
    row.append(toggle, name, value, type);
    box.append(row);
    if (!node.children) return box;
    const open = this.expanded.has(key);
    toggle.classList.toggle("open", open);
    row.setAttribute("aria-expanded", String(open));
    const children = document.createElement("div");
    box.append(children);
    const load = async () => {
      const list = await node.children!().catch(() => []);
      children.replaceChildren(...list.map((c) => this.row(c, `${key}/${c.name}`, depth + 1)));
    };
    if (open) void load();
    row.addEventListener("click", () => {
      if (this.expanded.has(key)) {
        this.expanded.delete(key);
        children.replaceChildren();
      } else {
        this.expanded.add(key);
        void load();
      }
      toggle.classList.toggle("open", this.expanded.has(key));
      row.setAttribute("aria-expanded", String(this.expanded.has(key)));
    });
    return box;
  }
}
