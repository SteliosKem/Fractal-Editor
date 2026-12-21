import type { Buffer } from "../editor/buffer";
import { renderMarkdown } from "../agent/markdown";
import { resolvePath } from "../paths";
import { dataUrl, isImageFile, readImage } from "./image-view";
import { icons } from "./icons";

const DELAY_MS = 150;
/** "https:", "mailto:"… (two letters at least: "C:" is a drive). */
const SCHEME = /^[a-z][a-z\d+.-]+:/i;

export const isMarkdown = (path: string | null | undefined) => !!path && /\.(md|markdown|mdown)$/i.test(path);
/** Files the preview pane can show. */
export const isPreviewable = (path: string | null | undefined) => isMarkdown(path) || (!!path && /\.svg$/i.test(path));

/** A heading's anchor, as GitHub makes them: "What's new?" → "whats-new". */
export const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

export interface PreviewDeps {
  active(): Buffer | null;
  isOpen(buffer: Buffer): boolean;
  openFile(path: string): void;
  openUrl(url: string): void;
  visibilityChanged(open: boolean): void;
}

/**
 * View › Preview: the Markdown (or SVG) file being edited, as it will look,
 * beside the editor. It follows the text and the active file, and stays on
 * the last one while another kind of file is active.
 */
export class PreviewPane {
  private readonly pane = document.getElementById("preview-pane")!;
  private readonly body = document.getElementById("preview-body")!;
  private readonly title = document.getElementById("preview-title")!;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private buffer: Buffer | null = null;
  private shown: { buffer: Buffer | null; doc: unknown; path: string | null } | null = null;
  /** Pictures by path, so typing doesn't read them again. */
  private images = new Map<string, Promise<string>>();

  constructor(private readonly deps: PreviewDeps) {
    const close = document.getElementById("preview-close")!;
    close.innerHTML = icons.close;
    close.addEventListener("click", () => this.toggle(false));
  }

  get isOpen() {
    return !this.pane.hidden;
  }

  toggle(open = !this.isOpen) {
    if (open === this.isOpen) return;
    this.pane.hidden = !open;
    this.deps.visibilityChanged(open);
    if (open) return this.sync();
    clearTimeout(this.timer);
    this.shown = this.buffer = null;
    this.images.clear();
    this.body.replaceChildren();
  }

  /** The editor changed: follow the active file and its text. */
  sync() {
    if (!this.isOpen) return;
    const active = this.deps.active();
    if (active && isPreviewable(active.path)) this.buffer = active;
    else if (this.buffer && (!this.deps.isOpen(this.buffer) || !isPreviewable(this.buffer.path))) this.buffer = null;
    const { shown, buffer } = this;
    const sameFile = !!shown && shown.buffer === buffer && shown.path === (buffer?.path ?? null);
    if (sameFile && shown.doc === buffer?.state.doc) return;
    clearTimeout(this.timer);
    if (sameFile) this.timer = setTimeout(() => this.render(), DELAY_MS);
    else this.render();
  }

  /** Follow the editor: `ratio` is how far down it's scrolled (0–1). */
  scrollTo(buffer: Buffer | null, ratio: number) {
    if (!this.isOpen || buffer !== this.buffer) return;
    this.body.scrollTop = ratio * (this.body.scrollHeight - this.body.clientHeight);
  }

  private render() {
    const { buffer } = this;
    const sameFile = this.shown?.buffer === buffer;
    this.shown = { buffer, doc: buffer?.state.doc, path: buffer?.path ?? null };
    this.title.textContent = buffer ? `Preview — ${buffer.name}` : "Preview";
    if (!buffer) {
      const note = document.createElement("div");
      note.className = "preview-note";
      note.textContent = "Open a Markdown or SVG file to preview it.";
      this.body.replaceChildren(note);
      return;
    }
    const scroll = sameFile ? this.body.scrollTop : 0;
    const text = buffer.state.doc.toString();
    this.body.replaceChildren(isMarkdown(buffer.path) ? this.markdown(text, buffer.path!) : this.svg(text));
    this.body.scrollTop = scroll;
  }

  private svg(text: string): HTMLElement {
    const box = document.createElement("div");
    box.className = "preview-svg";
    const img = document.createElement("img"); // as an image, its scripts don't run
    img.addEventListener("error", () => {
      box.textContent = "This SVG has an error.";
      box.classList.add("preview-note");
    });
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
    box.append(img);
    return box;
  }

  private markdown(text: string, path: string): HTMLElement {
    const el = renderMarkdown(text, {
      document: true,
      openLink: (href) => this.follow(href, path),
      image: (src, alt) => this.image(src, alt, path),
    });
    el.classList.add("md-document");
    const used = new Map<string, number>();
    for (const h of el.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
      const id = slug(h.textContent ?? "");
      const n = used.get(id) ?? 0;
      used.set(id, n + 1);
      h.dataset.anchor = n ? `${id}-${n}` : id;
    }
    return el;
  }

  private follow(href: string, from: string) {
    if (/^(https?|mailto):/i.test(href)) return this.deps.openUrl(href);
    if (SCHEME.test(href)) return; // nothing else is opened from a document
    const [file, anchor] = href.split("#");
    if (file) return this.deps.openFile(resolvePath(from, decode(file.split("?")[0])));
    const target = decode(anchor ?? "").toLowerCase();
    const headings = [...this.body.querySelectorAll<HTMLElement>("[data-anchor]")];
    headings.find((h) => h.dataset.anchor === target)?.scrollIntoView();
  }

  /** Pictures beside the file are shown; ones on the web are links (nothing is fetched by itself). */
  private image(src: string, alt: string, from: string): HTMLElement {
    const label = alt || src;
    const embedded = /^data:image\//i.test(src);
    if (SCHEME.test(src) && !embedded) {
      const link = document.createElement("a");
      link.href = "#";
      link.title = src;
      link.className = "md-web-image";
      link.textContent = label;
      link.addEventListener("click", (e) => {
        e.preventDefault();
        this.follow(src, from);
      });
      return link;
    }
    const img = document.createElement("img");
    img.alt = label;
    img.title = alt;
    if (embedded) {
      img.src = src;
      return img;
    }
    const path = resolvePath(from, decode(src.split(/[?#]/)[0]));
    if (!isImageFile(path) && !/\.svg$/i.test(path)) return missing(label);
    let url = this.images.get(path);
    if (!url) this.images.set(path, (url = readImage(path).then(dataUrl)));
    url.then(
      (u) => (img.src = u),
      () => {
        this.images.delete(path); // it may be there next time
        img.replaceWith(missing(label));
      },
    );
    return img;
  }
}

function missing(label: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "md-missing-image";
  el.textContent = label;
  el.title = "This image wasn't found.";
  return el;
}

function decode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a stray %
  }
}
