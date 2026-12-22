import type { DebugSession } from "../debug/session";
import type { ValueNode } from "../debug/values";
import { icon } from "./icons";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * The Debug tab (Xcode's debug area): the controls, the call stack, the
 * selected frame's variables, the globals and the watch expressions.
 * Objects, arrays and pointers expand.
 */
export class DebugPanel {
  private expanded = new Set<string>();
  /** A value is being edited: redraws wait until it's done (they'd remove the field). */
  private editing = false;
  private redraw = false;

  /** `saveWatches`: the watch expressions changed (to keep them); `problem`: say why a value couldn't be set. */
  constructor(
    private session: DebugSession,
    private saveWatches: (watches: string[]) => void = () => {},
    private problem: (text: string) => void = () => {},
  ) {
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
    if (this.editing) {
      this.redraw = true;
      return;
    }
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
    if (s.globals.length) {
      const globals = s.globals;
      variables.append(
        this.row({ name: "Globals", type: "", value: `${globals.length}`, children: async () => globals }, "globals:", 0, "debug-group"),
      );
    }
    this.renderWatches(variables);
  }

  /** Add a watch expression (Debug › Add Watch…, or the field under the watches). */
  addWatch(expression: string) {
    const text = expression.trim();
    if (!text || this.session.watches.includes(text)) return;
    const watches = [...this.session.watches, text];
    this.saveWatches(watches);
    void this.session.setWatches(watches);
  }

  private renderWatches(into: HTMLElement) {
    const s = this.session;
    const header = document.createElement("div");
    header.className = "debug-section";
    header.textContent = "Watch";
    into.append(header);
    s.watchResults.forEach((w, i) => {
      const row = w.node ? this.row(w.node, `watch:${w.expression}`, 0) : this.errorRow(w.expression, w.error ?? "");
      const remove = document.createElement("button");
      remove.className = "debug-watch-remove";
      remove.textContent = "×";
      remove.title = "Remove this watch";
      remove.addEventListener("click", (e) => {
        e.stopPropagation();
        const watches = s.watches.filter((_, j) => j !== i);
        this.saveWatches(watches);
        void s.setWatches(watches);
      });
      row.querySelector(".debug-var")!.append(remove);
      into.append(row);
    });
    const input = document.createElement("input");
    input.className = "debug-watch-input";
    input.placeholder = "Add a watch: p->x, values[i], count * 2 …";
    input.spellcheck = false;
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      this.addWatch(input.value);
    });
    into.append(input);
  }

  /** Change a value in place: Enter sets it, Escape (or leaving) cancels. */
  private editValue(node: ValueNode, value: HTMLElement) {
    if (this.session.state !== "stopped") return;
    const input = document.createElement("input");
    input.className = "debug-value-input";
    input.spellcheck = false;
    // A u8 shows its character too (65 'A'): edit the number.
    input.value = node.value.replace(/ '.*'$/, "");
    input.setAttribute("aria-label", `New value of ${node.name}`);
    value.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    this.editing = true;
    const finish = (text: string | null) => {
      if (done) return;
      done = true;
      this.editing = false;
      input.replaceWith(value);
      if (this.redraw) {
        this.redraw = false;
        this.render();
      }
      if (text === null || text.trim() === input.defaultValue) return;
      void this.session.setValue(node, text).catch((e) => this.problem(e instanceof Error ? e.message : String(e)));
    };
    input.defaultValue = input.value;
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(input.value);
      else if (e.key === "Escape") finish(null);
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("blur", () => finish(null));
  }

  private errorRow(expression: string, error: string) {
    const box = document.createElement("div");
    const row = document.createElement("div");
    row.className = "debug-var";
    row.style.paddingLeft = "6px";
    const toggle = document.createElement("span");
    toggle.className = "debug-toggle leaf";
    const name = document.createElement("span");
    name.className = "debug-var-name";
    name.textContent = expression;
    const value = document.createElement("span");
    value.className = "debug-var-value debug-var-error";
    value.textContent = error;
    row.append(toggle, name, value);
    box.append(row);
    return box;
  }

  private row(node: ValueNode, key: string, depth: number, extraClass = ""): HTMLElement {
    const box = document.createElement("div");
    const row = document.createElement("div");
    row.className = "debug-var" + (extraClass ? ` ${extraClass}` : "");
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
    if (node.editable) {
      value.classList.add("editable");
      value.title = "Double-click to change";
      value.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.editValue(node, value);
      });
    }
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
