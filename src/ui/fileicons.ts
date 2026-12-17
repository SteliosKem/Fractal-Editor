/**
 * Per-type icons for files in the navigator, tabs, Open Quickly and Find:
 * a document outline with a short coloured label (as Xcode does for c, h, m),
 * a filled badge for Fractal sources, and pictures for images and text.
 */

interface Kind {
  /** Up to 3 characters drawn inside the document. */
  label?: string;
  /** Colour of the label (or of the whole document when `filled`). */
  color: string;
  filled?: boolean;
  /** A drawing instead of a label. */
  art?: "lines" | "image" | "fractal";
}

/** Fractal sources: the logo's dark tile and ice-blue snowflake. */
const FRACTAL: Kind = { color: "#1d2229", filled: true, art: "fractal" };
const TEXT: Kind = { color: "currentColor", art: "lines" };
const IMAGE: Kind = { color: "#34a853", art: "image" };

const BY_EXTENSION: Record<string, Kind> = {
  frc: FRACTAL,
  rs: { label: "rs", color: "#d1673a" },
  ts: { label: "ts", color: "#3178c6" },
  tsx: { label: "tsx", color: "#3178c6" },
  mts: { label: "ts", color: "#3178c6" },
  js: { label: "js", color: "#d4a414" },
  mjs: { label: "js", color: "#d4a414" },
  cjs: { label: "js", color: "#d4a414" },
  jsx: { label: "jsx", color: "#d4a414" },
  json: { label: "{}", color: "#b8860b" },
  md: { label: "md", color: "#5a8dd6" },
  html: { label: "<>", color: "#e4572e" },
  htm: { label: "<>", color: "#e4572e" },
  xml: { label: "<>", color: "#e4572e" },
  svg: { label: "<>", color: "#d9822b" },
  css: { label: "#", color: "#7d5bd6" },
  c: { label: "c", color: "#3d7fd6" },
  h: { label: "h", color: "#9b59d0" },
  hpp: { label: "h", color: "#9b59d0" },
  cpp: { label: "c++", color: "#3d7fd6" },
  cc: { label: "c++", color: "#3d7fd6" },
  cxx: { label: "c++", color: "#3d7fd6" },
  m: { label: "m", color: "#3d7fd6" },
  swift: { label: "sw", color: "#f05138" },
  py: { label: "py", color: "#3572a5" },
  go: { label: "go", color: "#00a7d0" },
  java: { label: "jv", color: "#b07219" },
  asm: { label: "asm", color: "#8a6d3b" },
  s: { label: "asm", color: "#8a6d3b" },
  nasm: { label: "asm", color: "#8a6d3b" },
  sh: { label: "$", color: "#3fa34d" },
  bash: { label: "$", color: "#3fa34d" },
  zsh: { label: "$", color: "#3fa34d" },
  toml: { label: "tml", color: "#8a8a8a" },
  yaml: { label: "yml", color: "#c0392b" },
  yml: { label: "yml", color: "#c0392b" },
  lock: { label: "lck", color: "#8a8a8a" },
  txt: TEXT,
  log: TEXT,
  png: IMAGE,
  jpg: IMAGE,
  jpeg: IMAGE,
  gif: IMAGE,
  webp: IMAGE,
  ico: IMAGE,
  icns: IMAGE,
  bmp: IMAGE,
};

const BY_NAME: Record<string, Kind> = {
  "build_config.json": { label: "{}", color: "#3b8fd0" }, // the Fractal project file: logo blue
  ".gitignore": { label: "git", color: "#e4572e" },
  ".gitattributes": { label: "git", color: "#e4572e" },
  ".gitmodules": { label: "git", color: "#e4572e" },
  makefile: { label: "mk", color: "#8a6d3b" },
  "cmakelists.txt": { label: "cmk", color: "#3d7fd6" },
  license: TEXT,
  dockerfile: { label: "dk", color: "#2496ed" },
};

/** The icon kind for a file name (case-insensitive). Exported for tests. */
export function fileKind(name: string): Kind | undefined {
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) return BY_NAME[lower];
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? BY_EXTENSION[lower.slice(dot + 1)] : undefined;
}

const DOC = "M4 1.5h5l3.5 3.5v9a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z";
const FOLD = "M9 1.5V5h3.5";

function art(kind: Kind): string {
  switch (kind.art) {
    case "lines":
      return '<path d="M5.5 8h5M5.5 10h5M5.5 12h3.5" stroke="currentColor" stroke-linecap="round"/>';
    case "image":
      return (
        `<g style="fill: var(--file-icon-tint, ${kind.color})"><circle cx="6.4" cy="8" r="1"/>` +
        '<path d="M4.5 13l2.5-2.8 1.6 1.6 1.6-2 1.8 3.2z"/></g>'
      );
    case "fractal":
      // The logo's snowflake: six spokes, each with a pair of branches (symmetric by construction).
      return '<path d="M8.0 9.6L8.00 6.50M8.00 7.74l-0.88 -0.74M8.00 7.74l0.88 -0.74M8.0 9.6L10.68 8.05M9.61 8.67l0.20 -1.13M9.61 8.67l1.08 0.39M8.0 9.6L10.68 11.15M9.61 10.53l1.08 -0.39M9.61 10.53l0.20 1.13M8.0 9.6L8.00 12.70M8.00 11.46l0.88 0.74M8.00 11.46l-0.88 0.74M8.0 9.6L5.32 11.15M6.39 10.53l-0.20 1.13M6.39 10.53l-1.08 -0.39M8.0 9.6L5.32 8.05M6.39 8.67l-1.08 0.39M6.39 8.67l-0.20 -1.13" fill="none" stroke="#c3e6f9" stroke-width="0.95" stroke-linecap="round"/>';
    default: {
      const label = kind.label ?? "";
      const size = label.length >= 3 ? 4.4 : label.length === 2 ? 5.4 : 7.5;
      return (
        `<text x="8" y="12.9" text-anchor="middle" font-size="${size}" font-weight="700" ` +
        `font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif" ` +
        `letter-spacing="-0.2" style="fill: var(--file-icon-tint, ${kind.color})">${escape(label)}</text>`
      );
    }
  }
}

function escape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** SVG markup for a file of this name. */
export function fileIconSvg(name: string): string {
  const kind = fileKind(name);
  if (!kind) {
    return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linejoin="round"><path d="${DOC}"/><path d="${FOLD}"/></svg>`;
  }
  if (kind.filled) {
    return (
      `<svg viewBox="0 0 16 16" stroke-linejoin="round"><path d="${DOC}" fill="${kind.color}" stroke="#7cc4f2" stroke-opacity="0.55"/>` +
      `<path d="${FOLD}" fill="none" stroke="#7cc4f2" stroke-opacity="0.55"/>${art(kind)}</svg>`
    );
  }
  return (
    `<svg viewBox="0 0 16 16" fill="none" stroke-linejoin="round"><path d="${DOC}" stroke="currentColor"/>` +
    `<path d="${FOLD}" stroke="currentColor"/>${art(kind)}</svg>`
  );
}

const FOLDER_CLOSED =
  '<svg viewBox="0 0 16 16"><path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3.2l1.5 1.5H13a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 12z" fill="currentColor"/></svg>';
const FOLDER_OPEN =
  '<svg viewBox="0 0 16 16"><path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3.2l1.5 1.5H12a1.5 1.5 0 0 1 1.5 1.5V7H4.6a1.5 1.5 0 0 0-1.4 1l-1.7 4.6z" fill="currentColor"/>' +
  '<path d="M4.4 8h10.2a.6.6 0 0 1 .56.8l-1.5 4.2a1.5 1.5 0 0 1-1.4 1H2.4a.5.5 0 0 1-.47-.67l1.6-4.5A1.3 1.3 0 0 1 4.4 8z" fill="currentColor" opacity="0.8"/></svg>';

/** An icon element for a file or folder; folders can show as open. */
export function fileIcon(name: string, isDir = false, open = false): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = isDir ? "icon folder" : "icon file-icon";
  span.innerHTML = isDir ? (open ? FOLDER_OPEN : FOLDER_CLOSED) : fileIconSvg(name);
  span.firstElementChild?.setAttribute("width", "100%");
  span.firstElementChild?.setAttribute("height", "100%");
  return span;
}
