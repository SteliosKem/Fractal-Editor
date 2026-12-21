import { invoke } from "@tauri-apps/api/core";
import { icon } from "./icons";

/** Files shown as pictures rather than text (SVG is text, with a preview). */
export const isImageFile = (path: string | null | undefined) => !!path && /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(path);

export interface ImageFile {
  mediaType: string;
  /** Base64. */
  data: string;
  size: number;
}

export const readImage = (path: string) => invoke<ImageFile>("read_image", { path });
export const dataUrl = ({ mediaType, data }: ImageFile) => `data:${mediaType};base64,${data}`;

/** "12 KB". */
export function byteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 32;
const STEP = 1.25;

/** What an image tab shows: the picture, fitted to the pane until zoomed. */
export class ImageView {
  private readonly body = document.createElement("div");
  private readonly img = document.createElement("img");
  private readonly problem = document.createElement("div");
  private readonly info = document.createElement("span");
  private readonly level = document.createElement("button");
  /** What's loaded: the path and which reading of it. */
  private key = "";
  private size = 0;
  /** null: fitted (never enlarged). */
  private zoom: number | null = null;

  constructor(private readonly el: HTMLElement) {
    el.hidden = true;
    this.body.className = "image-body";
    this.body.tabIndex = 0;
    this.body.append(this.img);
    this.problem.className = "image-problem";
    const bar = document.createElement("div");
    bar.className = "image-bar";
    const button = (title: string, content: Node | string, run: () => void) => {
      const b = document.createElement("button");
      b.title = title;
      b.append(content);
      b.addEventListener("click", run);
      return b;
    };
    this.level.title = "Actual Size (1)";
    this.level.addEventListener("click", () => this.setZoom(1));
    bar.append(
      this.info,
      button("Zoom Out (−)", icon("minus"), () => this.step(1 / STEP)),
      this.level,
      button("Zoom In (+)", icon("plus"), () => this.step(STEP)),
      button("Fit to the Pane (0)", "Fit", () => this.setZoom(null)),
    );
    bar.addEventListener("mousedown", (e) => e.preventDefault()); // the keys keep working
    el.append(this.body, this.problem, bar);

    this.img.addEventListener("load", () => this.layout());
    this.img.addEventListener("error", () => this.fail("This image can't be shown."));
    this.body.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") this.step(STEP);
      else if (e.key === "-") this.step(1 / STEP);
      else if (e.key === "0") this.setZoom(null);
      else if (e.key === "1") this.setZoom(1);
      else return;
      e.preventDefault();
    });
    // Pinch (a wheel event with Ctrl) and Ctrl/⌘-scroll.
    this.body.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        this.step(Math.exp(-e.deltaY / 300));
      },
      { passive: false },
    );
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => this.zoom === null && this.layout()).observe(this.body);
    }
  }

  /** Show the image at `path` (`revision` changes when the file does), or nothing. */
  show(path: string | null, revision = 0) {
    this.el.hidden = !path;
    const key = path ? `${revision}:${path}` : "";
    if (key === this.key) return;
    const reloaded = !!path && this.key.endsWith(`:${path}`);
    this.key = key;
    this.problem.textContent = "";
    if (!reloaded) {
      this.zoom = null;
      this.img.removeAttribute("src");
      this.info.textContent = this.level.textContent = "";
    }
    if (!path) return;
    if (!reloaded) this.body.focus();
    readImage(path).then(
      (image) => {
        if (this.key !== key) return; // another one by now
        this.size = image.size;
        this.img.src = dataUrl(image);
      },
      (err) => {
        if (this.key === key) this.fail(String(err));
      },
    );
  }

  private fail(why: string) {
    this.img.removeAttribute("src");
    this.info.textContent = this.level.textContent = "";
    this.problem.textContent = why;
  }

  private get fitted() {
    const { naturalWidth: w, naturalHeight: h } = this.img;
    if (!w || !h) return 1;
    return Math.min(1, (this.body.clientWidth - 32) / w, (this.body.clientHeight - 32) / h);
  }

  private step(factor: number) {
    this.setZoom((this.zoom ?? this.fitted) * factor);
  }

  private setZoom(zoom: number | null) {
    this.zoom = zoom === null ? null : Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM);
    this.layout();
  }

  private layout() {
    const { naturalWidth: w, naturalHeight: h } = this.img;
    if (!w || !h) return;
    const zoom = Math.max(this.zoom ?? this.fitted, 0.01);
    // Zoom around the middle of what's on show.
    const { body } = this;
    const x = (body.scrollLeft + body.clientWidth / 2) / (body.scrollWidth || 1);
    const y = (body.scrollTop + body.clientHeight / 2) / (body.scrollHeight || 1);
    this.img.style.width = `${w * zoom}px`;
    this.img.style.height = `${h * zoom}px`;
    this.img.classList.toggle("pixels", zoom >= 3);
    body.scrollLeft = x * body.scrollWidth - body.clientWidth / 2;
    body.scrollTop = y * body.scrollHeight - body.clientHeight / 2;
    this.level.textContent = `${Math.round(zoom * 100)}%`;
    this.info.textContent = `${w} × ${h} · ${byteSize(this.size)}`;
  }
}
