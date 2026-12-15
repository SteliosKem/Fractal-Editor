import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The native menu (Rust) and the frontend's handlers must agree on ids:
// a menu item without a handler does nothing, and a handler without a menu
// item has no shortcut. (Earlier, edits to one side were silently lost.)
const root = resolve(__dirname, "../..");
const menuRs = readFileSync(resolve(root, "src-tauri/src/menu.rs"), "utf8");
const mainTs = readFileSync(resolve(root, "src/main.ts"), "utf8");

/** Custom item ids in the Rust menu. */
function menuIds(): Set<string> {
  const ids = new Set<string>();
  for (const m of menuRs.matchAll(/item\(\s*app,\s*"([^"]+)"/g)) ids.add(m[1]);
  for (const m of menuRs.matchAll(/with_id\(\s*"([^"]+)"/g)) ids.add(m[1]);
  return ids;
}

/** Keys of `menuActions` in main.ts. */
function handledIds(): Set<string> {
  const start = mainTs.indexOf("const menuActions");
  const body = mainTs.slice(start, mainTs.indexOf("\n};", start));
  return new Set([...body.matchAll(/^\s+"?([a-z][a-z-]*)"?:/gm)].map((m) => m[1]));
}

describe("native menu", () => {
  it("every menu item has a handler", () => {
    const handled = handledIds();
    const missing = [...menuIds()].filter((id) => !handled.has(id));
    expect(missing).toEqual([]);
  });

  it("every handler has a menu item", () => {
    const ids = menuIds();
    expect([...handledIds()].filter((id) => !ids.has(id))).toEqual([]);
  });

  it("finds a sensible number of items (the parsing works)", () => {
    expect(menuIds().size).toBeGreaterThan(30);
    expect(handledIds().size).toBeGreaterThan(30);
  });
});
