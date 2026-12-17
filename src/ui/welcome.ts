import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { icons } from "./icons";
import { fileIcon } from "./fileicons";
import { recentFolders, removeRecentFolder } from "../session";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The app mark: a Sierpinski triangle on an orange tile. */
const LOGO =
  '<svg viewBox="0 0 64 64"><defs><linearGradient id="wl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff9a5a"/><stop offset="1" stop-color="#e8592b"/></linearGradient></defs>' +
  '<rect x="2" y="2" width="60" height="60" rx="14" fill="url(#wl)"/>' +
  '<g fill="#fff"><path d="M32 13l5 8.7H27z"/><path d="M27 21.7l5 8.7H22z"/><path d="M37 21.7l5 8.7H32z"/>' +
  '<path d="M22 30.4l5 8.7H17z"/><path d="M42 30.4l5 8.7H37z"/><path d="M17 39.1l5 8.7H12z"/><path d="M47 39.1l5 8.7H42z"/>' +
  '<path d="M27 39.1l5 8.7H22z"/><path d="M37 39.1l5 8.7H32z"/></g></svg>';

export interface WelcomeActions {
  newProject(): void;
  openFolder(): void;
  openFile(): void;
  /** Open a recent project; reject if it's gone. */
  openRecent(path: string): Promise<void>;
}

const AT_LAUNCH_KEY = "welcomeAtLaunch";

/** The welcome screen (Window › Welcome, and at launch when nothing is open). */
export class WelcomeScreen {
  private readonly el = $("welcome");

  constructor(private readonly actions: WelcomeActions) {
    this.el.querySelector(".welcome-logo")!.innerHTML = LOGO;
    $("welcome-close").innerHTML = icons.close;
    for (const span of this.el.querySelectorAll<HTMLElement>(".wa-icon")) {
      span.innerHTML = icons[span.dataset.icon as keyof typeof icons];
    }
    $("welcome-close").addEventListener("click", () => this.hide());
    this.el.addEventListener("mousedown", (e) => {
      if (e.target === this.el) this.hide(); // click outside the card
    });
    for (const button of this.el.querySelectorAll<HTMLButtonElement>(".welcome-action")) {
      button.addEventListener("click", () => {
        const action = button.dataset.action;
        if (action === "new-project") return this.actions.newProject(); // the sheet opens on top
        this.hide();
        if (action === "open-folder") this.actions.openFolder();
        else if (action === "open") this.actions.openFile();
      });
    }
    const atLaunch = $<HTMLInputElement>("welcome-at-launch");
    atLaunch.checked = WelcomeScreen.showAtLaunch;
    atLaunch.addEventListener("change", () => localStorage.setItem(AT_LAUNCH_KEY, String(atLaunch.checked)));
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.visible && $("new-project").hidden) {
        e.preventDefault();
        this.hide();
      }
    });
    void getVersion()
      .then((v) => {
        if (v) $("welcome-version").textContent = `Version ${v}`;
      })
      .catch(() => {});
  }

  static get showAtLaunch(): boolean {
    return localStorage.getItem(AT_LAUNCH_KEY) !== "false";
  }

  get visible() {
    return !this.el.hidden;
  }

  show() {
    this.renderRecents();
    this.el.hidden = false;
    this.el.querySelector<HTMLButtonElement>(".welcome-action")?.focus();
  }

  hide() {
    this.el.hidden = true;
  }

  private renderRecents() {
    const list = $("welcome-recents-list");
    const folders = recentFolders();
    list.replaceChildren();
    if (!folders.length) {
      const empty = document.createElement("div");
      empty.className = "welcome-empty";
      empty.textContent = "No Recent Projects";
      list.append(empty);
      return;
    }
    for (const path of folders) {
      const row = document.createElement("button");
      row.className = "welcome-recent";
      row.title = path;
      const name = document.createElement("b");
      name.textContent = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
      const where = document.createElement("small");
      where.textContent = tildify(path.slice(0, path.length - (name.textContent?.length ?? 0) - 1));
      const text = document.createElement("span");
      text.className = "wr-text";
      text.append(name, where);
      row.append(fileIcon(name.textContent ?? "", true), text);
      row.addEventListener("click", async () => {
        try {
          await this.actions.openRecent(path);
          this.hide();
        } catch {
          removeRecentFolder(path);
          row.classList.add("missing");
          where.textContent = "Not found — removed from this list";
          setTimeout(() => this.renderRecents(), 1500);
        }
      });
      list.append(row);
    }
  }
}

function tildify(path: string): string {
  const home = /^(\/Users\/[^/]+|\/home\/[^/]+)/.exec(path)?.[1];
  return home ? `~${path.slice(home.length)}` : path;
}

export interface NewProjectActions {
  pickFolder(): Promise<string | null>;
  /** Make the project and open it. */
  created(project: { folder: string; mainFile: string }): Promise<void>;
}

const LOCATION_KEY = "newProjectLocation";
const NAME_RULE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/** The New Project sheet: a name and a location. */
export class NewProjectSheet {
  private readonly el = $("new-project");
  private readonly name = $<HTMLInputElement>("np-name");
  private readonly error = $("np-error");
  private location = "";

  constructor(private readonly actions: NewProjectActions) {
    this.name.addEventListener("input", () => this.update());
    $("np-cancel").addEventListener("click", () => this.hide());
    $("np-choose").addEventListener("click", async () => {
      const folder = await this.actions.pickFolder();
      if (folder) {
        this.location = folder;
        localStorage.setItem(LOCATION_KEY, folder);
        this.update();
      }
      this.name.focus();
    });
    this.el.querySelector("form")!.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.create();
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.hide();
      }
    });
  }

  async show() {
    this.location =
      localStorage.getItem(LOCATION_KEY) ?? (await invoke<string | null>("default_project_location").catch(() => null)) ?? "";
    this.name.value = this.location
      ? await invoke<string>("suggest_project_name", { parent: this.location }).catch(() => "MyProject")
      : "MyProject";
    this.error.hidden = true;
    this.el.hidden = false;
    this.update();
    this.name.focus();
    this.name.select();
  }

  hide() {
    this.el.hidden = true;
  }

  private update() {
    const name = this.name.value.trim();
    $("np-location").textContent = this.location ? tildify(this.location) : "Choose a folder…";
    $("np-location").title = this.location;
    const valid = NAME_RULE.test(name);
    $("np-preview").textContent =
      valid && this.location
        ? `Creates ${tildify(this.location)}/${name}/ with build_config.json and src/${name}.frc`
        : "";
    this.error.hidden = valid || !name;
    this.error.textContent = valid || !name ? "" : "Use letters, digits, - and _, starting with a letter.";
    $<HTMLButtonElement>("np-create").disabled = !valid || !this.location;
  }

  private async create() {
    const name = this.name.value.trim();
    if (!NAME_RULE.test(name) || !this.location) return;
    try {
      const project = await invoke<{ folder: string; mainFile: string }>("create_project", {
        parent: this.location,
        name,
      });
      this.hide();
      await this.actions.created(project);
    } catch (err) {
      this.error.textContent = String(err);
      this.error.hidden = false;
      this.name.focus();
    }
  }
}
