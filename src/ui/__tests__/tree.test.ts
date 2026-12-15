// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry } from "../../fs";

/** A fake file system: folder path → entries. */
let fsTree: Record<string, DirEntry[]>;
const dir = (path: string, ignored = false): DirEntry => ({ name: path.split("/").pop()!, path, is_dir: true, ignored });
const file = (path: string, ignored = false): DirEntry => ({ name: path.split("/").pop()!, path, is_dir: false, ignored });

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { path: string }) => {
    if (cmd !== "list_dir") return undefined;
    const entries = fsTree[args.path];
    if (!entries) throw new Error(`no such folder ${args.path}`);
    return entries;
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

Element.prototype.scrollIntoView = () => {};
const { FileTree } = await import("../tree");

let el: HTMLElement;
let openFile: ReturnType<typeof vi.fn<(path: string) => void>>;
let tree: InstanceType<typeof FileTree>;

const rows = () => [...el.querySelectorAll<HTMLElement>(".tree-row")].map((r) => r.dataset.path);
const selected = () => el.querySelector<HTMLElement>(".tree-row.selected")?.dataset.path;
const key = async (k: string) => {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  await new Promise((r) => setTimeout(r, 0)); // let async expand/collapse settle
};

beforeEach(async () => {
  localStorage.clear();
  fsTree = {
    "/p": [dir("/p/src"), dir("/p/target", true), file("/p/README.md")],
    "/p/src": [file("/p/src/main.ts"), file("/p/src/util.ts")],
    "/p/target": [file("/p/target/out.bin")],
  };
  document.body.innerHTML = "<nav id=nav tabindex=0></nav>";
  el = document.getElementById("nav")!;
  openFile = vi.fn<(path: string) => void>();
  tree = new FileTree(el, { openFile, openFolder: vi.fn() });
  await tree.setRoot("/p");
});

describe("FileTree", () => {
  it("lists the root expanded, folders first", () => {
    expect(rows()).toEqual(["/p", "/p/src", "/p/target", "/p/README.md"]);
  });

  it("dims ignored entries and everything inside them", async () => {
    await key("ArrowDown"); // select /p
    tree.setActive("/p/target");
    await key("ArrowRight"); // expand target
    const ignored = [...el.querySelectorAll<HTMLElement>(".tree-row.ignored")].map((r) => r.dataset.path);
    expect(ignored).toEqual(["/p/target", "/p/target/out.bin"]);
  });

  it("navigates with the keyboard and opens files with Enter", async () => {
    await key("ArrowDown"); // /p
    await key("ArrowDown"); // /p/src
    expect(selected()).toBe("/p/src");
    await key("ArrowRight"); // expand
    expect(rows()).toContain("/p/src/main.ts");
    await key("ArrowRight"); // first child
    expect(selected()).toBe("/p/src/main.ts");
    await key("Enter");
    expect(openFile).toHaveBeenCalledWith("/p/src/main.ts");
    await key("ArrowLeft"); // to parent
    expect(selected()).toBe("/p/src");
    await key("ArrowLeft"); // collapse
    expect(rows()).not.toContain("/p/src/main.ts");
  });

  it("remembers expanded folders per workspace", async () => {
    tree.setActive("/p/src");
    await key("ArrowRight");
    const otherEl = document.createElement("nav");
    const again = new FileTree(otherEl, { openFile, openFolder: vi.fn() });
    await again.setRoot("/p");
    const shown = [...otherEl.querySelectorAll<HTMLElement>(".tree-row")].map((r) => r.dataset.path);
    expect(shown).toContain("/p/src/main.ts");
  });

  it("refreshes changed folders and drops deleted ones", async () => {
    tree.setActive("/p/src");
    await key("ArrowRight");
    fsTree["/p/src"] = [file("/p/src/main.ts"), file("/p/src/new.ts")];
    await tree.refresh(["/p/src"]);
    expect(rows()).toContain("/p/src/new.ts");

    delete fsTree["/p/src"];
    fsTree["/p"] = [file("/p/README.md")];
    await tree.refresh("all");
    expect(rows()).toEqual(["/p", "/p/README.md"]);
  });

  it("follows the active tab", () => {
    tree.setActive("/p/README.md");
    expect(selected()).toBe("/p/README.md");
  });
});
