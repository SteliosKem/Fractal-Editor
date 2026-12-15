/** `path` is `base` itself or something inside it (either separator). */
export const isWithin = (path: string, base: string) =>
  path === base || path.startsWith(base + "/") || path.startsWith(base + "\\");
