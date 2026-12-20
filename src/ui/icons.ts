/** Inline SVG icons (constant strings, safe for innerHTML). */
export const icons = {
  chevron:
    '<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  folder:
    '<svg viewBox="0 0 16 16"><path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3.2l1.5 1.5H13a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 12z" fill="currentColor"/></svg>',
  file:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linejoin="round"><path d="M4 1.5h5l3.5 3.5v9a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z"/><path d="M9 1.5V5h3.5"/></svg>',
  close:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>',
  search:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5l3.5 3.5"/></svg>',
  folderOutline:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3.2l1.5 1.5H13a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 12z"/></svg>',
  newFile:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"><path d="M8.5 14.5H4a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5h5l3.5 3.5v3"/><path d="M9 1.5V5h3.5M12 10.5v4M10 12.5h4"/></svg>',
  newFolder:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"><path d="M8 13.5H3A1.5 1.5 0 0 1 1.5 12V4.5A1.5 1.5 0 0 1 3 3h3.2l1.5 1.5H13a1.5 1.5 0 0 1 1.5 1.5v2"/><path d="M12 9.5v5M9.5 12h5"/></svg>',
  error:
    '<svg viewBox="0 0 16 16"><path d="M5.2 1h5.6L15 5.2v5.6L10.8 15H5.2L1 10.8V5.2z" fill="currentColor"/><path d="M5.5 5.5l5 5m0-5l-5 5" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>',
  warning:
    '<svg viewBox="0 0 16 16"><path d="M8 1.2l7.2 13.2H.8z" fill="currentColor" stroke="currentColor" stroke-linejoin="round"/><path d="M8 6v4" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="12.2" r="0.9" fill="#fff"/></svg>',
  panel:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M1.5 9.5h13"/></svg>',
  play:
    '<svg viewBox="0 0 16 16"><path d="M4.5 2.8v10.4a.6.6 0 0 0 .9.5l8.3-5.2a.6.6 0 0 0 0-1L5.4 2.3a.6.6 0 0 0-.9.5z" fill="currentColor"/></svg>',
  bug:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M5.5 5.6a2.5 2.5 0 0 1 5 0"/><rect x="4.7" y="5.8" width="6.6" height="8" rx="3.3"/><path d="M8 8v5.6M4.7 8.2 2.4 6.8M4.6 10.2H2M4.9 12.1l-2.2 1.6M11.3 8.2l2.3-1.4M11.4 10.2H14M11.1 12.1l2.2 1.6M6 3.4 4.9 2.2M10 3.4l1.1-1.2"/></svg>',
  stop:
    '<svg viewBox="0 0 16 16"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor"/></svg>',
  // Debugger controls (Xcode's debug bar).
  debugContinue:
    '<svg viewBox="0 0 16 16"><rect x="2.5" y="3" width="2" height="10" rx=".6" fill="currentColor"/><path d="M6.5 3.3v9.4a.5.5 0 0 0 .8.4l6.8-4.7a.5.5 0 0 0 0-.8L7.3 2.9a.5.5 0 0 0-.8.4z" fill="currentColor"/></svg>',
  debugPause:
    '<svg viewBox="0 0 16 16"><rect x="4" y="3" width="2.6" height="10" rx=".7" fill="currentColor"/><rect x="9.4" y="3" width="2.6" height="10" rx=".7" fill="currentColor"/></svg>',
  stepOver:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 9.5a5.5 5.5 0 0 1 10.6-2"/><path d="M13.6 4.6l-.4 3-3-.4"/><circle cx="8" cy="12.8" r="1.2" fill="currentColor" stroke="none"/></svg>',
  stepInto:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8v7.4"/><path d="M5 6.4l3 3 3-3"/><circle cx="8" cy="13" r="1.2" fill="currentColor" stroke="none"/></svg>',
  stepOut:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10.2V2.8"/><path d="M5 5.6l3-3 3 3"/><circle cx="8" cy="13" r="1.2" fill="currentColor" stroke="none"/></svg>',
  sparkle:
    '<svg viewBox="0 0 16 16"><path d="M8 1.2c.35 2.9 1.9 4.45 4.8 4.8-2.9.35-4.45 1.9-4.8 4.8-.35-2.9-1.9-4.45-4.8-4.8 2.9-.35 4.45-1.9 4.8-4.8z" fill="currentColor"/><path d="M12.6 9.8c.15 1.25.8 1.9 2.05 2.05-1.25.15-1.9.8-2.05 2.05-.15-1.25-.8-1.9-2.05-2.05 1.25-.15 1.9-.8 2.05-2.05z" fill="currentColor"/></svg>',
  compose:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M13 9v3.5a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 12.5v-8A1.5 1.5 0 0 1 3.5 3H7"/><path d="M11.8 1.9a1.3 1.3 0 0 1 1.9 1.9L8.2 9.3 5.8 10l.7-2.4z"/></svg>',
  image:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><circle cx="5.5" cy="6.5" r="1.3"/><path d="M1.8 11.8 6 8l3 2.6 2-1.6 3.4 2.8"/></svg>',
  send:
    '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7.5" fill="currentColor"/><path d="M8 11.8V4.6M4.9 7.6 8 4.5l3.1 3.1" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  stopCircle:
    '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7.5" fill="currentColor"/><rect x="5.3" y="5.3" width="5.4" height="5.4" rx="1" fill="#fff"/></svg>',
  newProject:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="1.5" width="13" height="13" rx="3"/><path d="M8 5v6M5 8h6"/></svg>',
  branch:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.1c0 2.6-2.4 3-5.6 4.4"/></svg>',
  arrowDown:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v10M4 9l4 4 4-4"/></svg>',
  arrowUp:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13.5v-10M4 7l4-4 4 4"/></svg>',
  refresh:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M11.8 1.8v2.9H8.9"/></svg>',
  plus:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>',
  minus:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9"/></svg>',
  discard:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.5h6.5a3 3 0 0 1 0 6H6.5"/><path d="M6 3.8 3.3 6.5 6 9.2"/></svg>',
  stash:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 9.5v3a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3"/><path d="M2.5 9.5h3l1 1.5h3l1-1.5h3"/><path d="M8 2.5v5M5.8 5.3 8 7.5l2.2-2.2"/></svg>',
  history:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8"/><path d="M2.3 2.6v2.6h2.6"/><path d="M8 5v3.2l2 1.3"/></svg>',
  tag:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M2 2.5v4.6l6.6 6.6a1 1 0 0 0 1.4 0l3.7-3.7a1 1 0 0 0 0-1.4L7.1 2H2.5a.5.5 0 0 0-.5.5z"/><circle cx="5" cy="5" r="1.1"/></svg>',
  merge:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M4.5 5.5c0 3 7 2.5 7 5.5"/></svg>',
  rebase:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="3.5" r="1.5"/><circle cx="11.5" cy="9" r="1.5"/><path d="M4.5 11V3M11.5 5v2.5M4.5 5.5h4.5"/></svg>',
  trash:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4 4.5l.7 8.6a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9l.7-8.6"/></svg>',
  pencil:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10.8 2.7a1.4 1.4 0 0 1 2 2L5.5 12 2.8 12.7l.7-2.7z"/></svg>',
  clock:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.3"/><path d="M8 4.6V8l2.3 1.5"/></svg>',
  check:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  sidebar:
    '<svg viewBox="0 0 20 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="1.5" width="17" height="13" rx="2.5"/><path d="M7.5 1.5v13"/></svg>',
} as const;

export function icon(name: keyof typeof icons, className = ""): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = `icon ${className}`.trim();
  span.innerHTML = icons[name];
  span.firstElementChild?.setAttribute("width", "100%");
  span.firstElementChild?.setAttribute("height", "100%");
  return span;
}
