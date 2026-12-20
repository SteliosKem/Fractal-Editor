/** The bottom panel's tabs. */
export type PanelTab = "console" | "output" | "terminal" | "debug";

const MIN_HEIGHT = 90;
const DEFAULT_HEIGHT = 220;

/**
 * Xcode-style bottom area under the editor with Console and Terminal tabs.
 * Resizable by its top edge; open state, tab and height are remembered.
 */
export class BottomPanel {
  tab: PanelTab = (["console", "output", "terminal", "debug"] as const).find((t) => t === localStorage.getItem("panelTab")) ?? "console";
  private listeners: ((tab: PanelTab, visible: boolean) => void)[] = [];

  constructor(private el: HTMLElement) {
    for (const button of el.querySelectorAll<HTMLButtonElement>(".panel-tab")) {
      button.addEventListener("click", () => this.show(button.dataset.tab as PanelTab));
    }
    el.querySelector("#panel-close")!.addEventListener("click", () => this.hide());
    this.setHeight(Number(localStorage.getItem("panelHeight")) || DEFAULT_HEIGHT);
    this.makeResizable(el.querySelector("#panel-resizer")!);
    this.update();
    if (localStorage.getItem("panelOpen") === "true") this.show(this.tab);
  }

  get visible() {
    return !this.el.hidden;
  }

  /** Called whenever the tab or visibility changes (e.g. to fit the terminal). */
  onChange(listener: (tab: PanelTab, visible: boolean) => void) {
    this.listeners.push(listener);
  }

  show(tab: PanelTab = this.tab) {
    this.tab = tab;
    this.el.hidden = false;
    localStorage.setItem("panelTab", tab);
    localStorage.setItem("panelOpen", "true");
    this.update();
  }

  hide() {
    this.el.hidden = true;
    localStorage.setItem("panelOpen", "false");
    this.update();
  }

  /** Show `tab`, or hide the panel if that tab is already showing. */
  toggle(tab: PanelTab = this.tab) {
    if (this.visible && this.tab === tab) this.hide();
    else this.show(tab);
  }

  private update() {
    for (const el of this.el.querySelectorAll<HTMLElement>("[data-tab]")) {
      const mine = el.dataset.tab === this.tab;
      if (el.classList.contains("panel-tab")) el.classList.toggle("active", mine);
      else el.hidden = !mine;
    }
    for (const listener of this.listeners) listener(this.tab, this.visible);
  }

  private setHeight(px: number) {
    const max = Math.max(MIN_HEIGHT, window.innerHeight - 200);
    const height = Math.round(Math.min(Math.max(px, MIN_HEIGHT), max));
    this.el.style.height = `${height}px`;
    return height;
  }

  private makeResizable(handle: HTMLElement) {
    handle.addEventListener("pointerdown", (down) => {
      handle.setPointerCapture(down.pointerId);
      const start = this.el.getBoundingClientRect().height;
      document.body.classList.add("resizing-panel");
      const move = (e: PointerEvent) => {
        const height = this.setHeight(start + (down.clientY - e.clientY));
        localStorage.setItem("panelHeight", String(height));
        for (const listener of this.listeners) listener(this.tab, this.visible);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener(
        "pointerup",
        () => {
          handle.removeEventListener("pointermove", move);
          document.body.classList.remove("resizing-panel");
        },
        { once: true },
      );
    });
  }
}
