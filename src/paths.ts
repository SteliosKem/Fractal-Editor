/** `path` is `base` itself or something inside it (either separator). */
export const isWithin = (path: string, base: string) =>
  path === base || path.startsWith(base + "/") || path.startsWith(base + "\\");

/** `path` relative to `base` when it's inside it (its separators kept), else null. */
export const relativeTo = (path: string, base: string | null | undefined) =>
  base && path !== base && isWithin(path, base) ? path.slice(base.length + 1) : null;
