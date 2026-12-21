/**
 * A small Markdown renderer for agent replies: paragraphs, headings, lists,
 * quotes, fenced code, tables and inline code / bold / italic / links. It
 * builds DOM nodes with textContent only, so nothing in a reply is ever
 * parsed as HTML.
 */

export interface MarkdownOptions {
  /** A link was clicked (local paths open in the editor). */
  openLink?: (href: string) => void;
  /** An image, `![alt](src)`; without this it shows as a link. */
  image?: (src: string, alt: string) => HTMLElement;
  /**
   * A file rather than a chat reply: `#` is an h1, a single line break is a
   * space (two spaces or a backslash before it break the line), and HTML
   * comments are left out.
   */
  document?: boolean;
}

export function renderMarkdown(text: string, options: MarkdownOptions = {}): HTMLElement {
  const root = document.createElement("div");
  root.className = "md";
  const source = text.replace(/\r\n?/g, "\n");
  const lines = (options.document ? withoutComments(source) : source).split("\n");
  let i = 0;

  const paragraph: string[] = [];
  const flush = () => {
    if (!paragraph.length) return;
    const p = document.createElement("p");
    inline(p, paragraph.join("\n"), options);
    root.append(p);
    paragraph.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      flush();
      const close = fence[1];
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(close)) body.push(lines[i++]);
      i++; // closing fence (or end of a reply still streaming)
      root.append(codeBlock(body.join("\n"), fence[2]));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const h = document.createElement(`h${Math.min(heading[1].length + (options.document ? 0 : 2), 6)}`);
      inline(h, heading[2].replace(/\s+#+\s*$/, ""), options);
      root.append(h);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      root.append(document.createElement("hr"));
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      const q = renderMarkdown(quote.join("\n"), options);
      const el = document.createElement("blockquote");
      el.append(...Array.from(q.childNodes));
      root.append(el);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      i = list(root, lines, i, options);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flush();
      i = table(root, lines, i, options);
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    paragraph.push(line);
    i++;
  }
  flush();
  return root;
}

/** Without `<!-- … -->`, except inside code. */
function withoutComments(text: string): string {
  const pattern = /(^[ \t]*(```+|~~~+)[\s\S]*?^[ \t]*\2[ \t]*$|`[^`\n]+`)|<!--[\s\S]*?-->/gm;
  return text.replace(pattern, (_, code?: string) => code ?? "");
}

function codeBlock(code: string, language: string): HTMLElement {
  const pre = document.createElement("pre");
  const el = document.createElement("code");
  if (language) el.dataset.language = language;
  el.textContent = code;
  pre.append(el);
  return pre;
}

function list(root: HTMLElement, lines: string[], start: number, options: MarkdownOptions): number {
  const ordered = /^\s*\d+[.)]/.test(lines[start]);
  const el = document.createElement(ordered ? "ol" : "ul");
  const indent = lines[start].search(/\S/);
  let i = start;
  let item: HTMLLIElement | null = null;
  let text: string[] = [];
  const end = () => {
    if (item) inline(item, text.join("\n"), options, true);
    text = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    const marker = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (marker && marker[1].length <= indent) {
      end();
      item = document.createElement("li");
      const task = /^\[( |x|X)\]\s+(.*)$/.exec(marker[3]);
      if (task) {
        item.classList.add("task", task[1] === " " ? "open" : "checked");
        text.push(task[2]);
      } else text.push(marker[3]);
      el.append(item);
      i++;
    } else if (item && line.trim() && (line.search(/\S/) > indent || !/^\s*([-*+]|\d+[.)])\s/.test(line))) {
      // A nested list or a continuation line.
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        end();
        const nested = document.createElement("div");
        i = list(nested, lines, i, options);
        item.append(...Array.from(nested.childNodes));
      } else {
        text.push(line.trim());
        i++;
      }
    } else break;
  }
  end();
  root.append(el);
  return i;
}

function table(root: HTMLElement, lines: string[], start: number, options: MarkdownOptions): number {
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim());
  const el = document.createElement("table");
  const head = el.createTHead().insertRow();
  for (const c of cells(lines[start])) inline(head.appendChild(document.createElement("th")), c, options);
  const body = el.createTBody();
  let i = start + 2;
  while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
    const row = body.insertRow();
    for (const c of cells(lines[i])) inline(row.insertCell(), c, options);
    i++;
  }
  const wrap = document.createElement("div");
  wrap.className = "md-table";
  wrap.append(el);
  root.append(wrap);
  return i;
}

// 2 code, 3–4 bold, 5 emphasis, 6–8 [link] (its text may hold an image) or
// ![image], 9 ~~struck~~, 10 _emphasis_, 11 <address>.
const INLINE = new RegExp(
  [
    "(`+)([\\s\\S]*?[^`])\\1(?!`)",
    "\\*\\*([\\s\\S]+?)\\*\\*",
    "__([\\s\\S]+?)__",
    "\\*([^*\\s][^*]*?)\\*",
    "(!?)\\[((?:!\\[[^\\]]*\\]\\([^)]*\\)|[^\\]])*)\\]\\(<?([^)\\s>]+)>?(?:\\s+(?:\"[^\"]*\"|'[^']*'))?\\)",
    "~~([^~]+)~~",
    "_([^_\\s](?:[^_]*[^_\\s])?)_(?!\\w)",
    "<(https?://[^>\\s]+)>",
  ].join("|"),
  "g",
);

/** Inline spans into `el`; `breaks` keeps single newlines (list items). */
function inline(el: HTMLElement, text: string, options: MarkdownOptions, breaks = true) {
  let last = 0;
  const plain = (s: string) => {
    if (!s) return;
    const parts = s.split("\n");
    const hardBreak = / {2,}$|\\$/;
    parts.forEach((part, n) => {
      const broken = !options.document || (n > 0 && hardBreak.test(parts[n - 1]));
      if (n > 0) el.append(breaks && broken ? document.createElement("br") : " ");
      const text = options.document && n < parts.length - 1 ? part.replace(hardBreak, "") : part;
      if (text) el.append(text);
    });
  };
  const link = (href: string) => {
    const a = document.createElement("a");
    a.title = href;
    a.href = "#";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      options.openLink?.(href);
    });
    el.append(a);
    return a;
  };
  const pattern = new RegExp(INLINE);
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    // Not emphasis: an underscore inside a name (snake_case_name).
    if (m[10] && m.index > 0 && /\w/.test(text[m.index - 1])) {
      pattern.lastIndex = m.index + 1;
      continue;
    }
    plain(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) {
      const code = document.createElement("code");
      code.textContent = m[2].replace(/^ (.*) $/, "$1");
      el.append(code);
    } else if (m[3] ?? m[4]) {
      const b = document.createElement("strong");
      inline(b, m[3] ?? m[4], options, breaks);
      el.append(b);
    } else if (m[5]) {
      const em = document.createElement("em");
      inline(em, m[5], options, breaks);
      el.append(em);
    } else if (m[8]) {
      const badge = /^!\[([^\]]*)\]\(([^)\s]+)/.exec(m[7]);
      if (m[6] && options.image) el.append(options.image(m[8], m[7]));
      else if (badge) {
        // An image that's a link: the picture, or its name when it can't be shown.
        const picture = options.image?.(badge[2], badge[1]);
        if (picture instanceof HTMLImageElement) link(m[8]).append(picture);
        else link(m[8]).textContent = badge[1] || m[8];
      } else link(m[8]).textContent = m[7] || m[8];
    } else if (m[9]) {
      const s = document.createElement("s");
      inline(s, m[9], options, breaks);
      el.append(s);
    } else if (m[10]) {
      const em = document.createElement("em");
      inline(em, m[10], options, breaks);
      el.append(em);
    } else if (m[11]) {
      link(m[11]).textContent = m[11];
    }
  }
  plain(text.slice(last));
}
