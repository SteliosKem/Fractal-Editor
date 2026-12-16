import type { Buffer } from "../editor/buffer";
import type { TabbedEditor } from "../editor/tabbed";
import { icon } from "./icons";
import { fileIcon } from "./fileicons";
import { isReviewing } from "../editor/review";

/** Pixels the pointer must travel before a press on a tab becomes a drag. */
const DRAG_THRESHOLD = 4;

/**
 * Xcode-style tab bar. Click to show, middle-click or × to close, drag to
 * reorder. Re-renders only when something it shows actually changed.
 */
export class TabBar {
  private signature = "";

  constructor(
    private el: HTMLElement,
    private editor: TabbedEditor,
    private closeTab: (buffer: Buffer) => void,
  ) {
    el.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    el.addEventListener("auxclick", (e) => {
      const buffer = this.bufferAt(e.target);
      if (buffer && e.button === 1) this.closeTab(buffer);
    });
  }

  render() {
    const { buffers, active } = this.editor;
    const signature = buffers.map((b) => `${b.id}:${b.name}:${b.dirty}:${b === active}:${isReviewing(b.state)}`).join("|");
    if (signature === this.signature) return;
    this.signature = signature;

    this.el.hidden = buffers.length === 0;
    this.el.replaceChildren(
      ...buffers.map((buffer) => {
        const tab = document.createElement("div");
        tab.className =
          "tab" + (buffer === active ? " active" : "") + (buffer.dirty ? " dirty" : "") + (isReviewing(buffer.state) ? " review" : "");
        tab.dataset.id = buffer.id;
        tab.title = buffer.path ?? buffer.name;

        const name = document.createElement("span");
        name.className = "name";
        name.textContent = buffer.name;

        const close = document.createElement("button");
        close.className = "close";
        close.title = "Close Tab (⌘W)";
        const dot = document.createElement("span");
        dot.className = "dot";
        close.append(icon("close", "x"), dot);

        tab.append(fileIcon(buffer.name), name, close);
        return tab;
      }),
    );
    this.el.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private bufferAt(target: EventTarget | null): Buffer | undefined {
    const id = (target as HTMLElement | null)?.closest<HTMLElement>(".tab")?.dataset.id;
    return this.editor.buffers.find((b) => b.id === id);
  }

  private onPointerDown(down: PointerEvent) {
    if (down.button !== 0) return;
    const buffer = this.bufferAt(down.target);
    if (!buffer) return;
    if ((down.target as HTMLElement).closest(".close")) {
      down.preventDefault();
      return this.closeTab(buffer);
    }
    this.editor.activate(buffer);

    // Drag to reorder: capture on the bar, since tabs are re-rendered while moving.
    this.el.setPointerCapture(down.pointerId);
    let dragging = false;
    const move = (e: PointerEvent) => {
      if (!dragging && Math.abs(e.clientX - down.clientX) < DRAG_THRESHOLD) return;
      dragging = true;
      this.el.classList.add("dragging");
      const tabs = [...this.el.querySelectorAll<HTMLElement>(".tab")];
      const target = tabs.findIndex((t) => {
        const r = t.getBoundingClientRect();
        return e.clientX < r.left + r.width / 2;
      });
      const from = this.editor.buffers.indexOf(buffer);
      let to = target < 0 ? tabs.length : target;
      if (to > from) to--; // index after removing the dragged tab
      this.editor.move(buffer, to);
    };
    const end = () => {
      this.el.removeEventListener("pointermove", move);
      this.el.classList.remove("dragging");
      this.editor.view.focus();
    };
    this.el.addEventListener("pointermove", move);
    this.el.addEventListener("pointerup", end, { once: true });
    this.el.addEventListener("pointercancel", end, { once: true });
  }
}
