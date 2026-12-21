/** `path` is `base` itself or something inside it (either separator). */
export const isWithin = (path: string, base: string) =>
  path === base || path.startsWith(base + "/") || path.startsWith(base + "\\");

/** `path` relative to `base` when it's inside it (its separators kept), else null. */
export const relativeTo = (path: string, base: string | null | undefined) =>
  base && path !== base && isWithin(path, base) ? path.slice(base.length + 1) : null;

export const isAbsolute = (path: string) => /^([\\/]|[a-z]:[\\/])/i.test(path);

/** `relative` (as written in `file`, with either separator) as an absolute path. */
export function resolvePath(file: string, relative: string): string {
  if (isAbsolute(relative)) return relative;
  const parts = file.split(/[\\/]/).slice(0, -1);
  for (const part of relative.split(/[\\/]/)) {
    if (part === "..") {
      if (parts.length > 1) parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join(file.includes("\\") ? "\\" : "/");
}
