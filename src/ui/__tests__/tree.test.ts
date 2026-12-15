// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry } from "../../fs";

/** A fake file system: folder path → entries. */
let fsTree: Record<string, DirEntry[]>;
const dir = (path: string, ignored = false): DirEntry => ({ name: path.split("/").pop()!, path, is_dir: true, ignored });
const fileEntry = (path: string): DirEntry => ({ name: path.split("/").pop()!, path, is_dir: false, ignored: false });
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
// jsdom has no layout or pointer capture; drags locate rows via elementFromPoint.
Element.prototype.setPointerCapture = () => {};
let pointAt: Element | null = null;
document.elementFromPoint = () => pointAt;
if (!("escape" in CSS)) Object.assign(CSS, { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });
const { FileTree } = await import("../tree");

let el: HTMLElement;
let openFile: ReturnType<typeof vi.fn<(path: string) => void>>;
let create: ReturnType<typeof vi.fn<(kind: string, dir: string, name: string) => Promise<string>>>;
let reportError: ReturnType<typeof vi.fn<(message: string) => void>>;
let rename: ReturnType<typeof vi.fn<(path: string, name: string) => Promise<string>>>;
let remove: ReturnType<typeof vi.fn<(entry: DirEntry) => Promise<boolean>>>;
let move: ReturnType<typeof vi.fn<(path: string, dir: string) => Promise<string>>>;
const callbacks = () => ({
  openFile,
  openFolder: vi.fn(),
  create,
  rename,
  move,
  remove,
  contextMenu: vi.fn(),
  error: reportError,
});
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
  reportError = vi.fn<(message: string) => void>();
  // A fake create: adds the entry to the fake file system.
  create = vi.fn(async (kind: string, dir: string, name: string) => {
    const path = `${dir}/${name}`;
    fsTree[dir] = [...fsTree[dir], kind === "folder" ? { ...fileEntry(path), is_dir: true } : fileEntry(path)];
    if (kind === "folder") fsTree[path] = [];
    return path;
  });
  // Fake rename / delete on the fake file system.
  rename = vi.fn(async (path: string, name: string) => {
    const dir = path.slice(0, path.lastIndexOf("/"));
    const to = `${dir}/${name}`;
    fsTree[dir] = fsTree[dir].map((e) => (e.path === path ? { ...e, name, path: to } : e));
    for (const key of Object.keys(fsTree)) {
      if (key === path || key.startsWith(path + "/")) {
        fsTree[to + key.slice(path.length)] = fsTree[key].map((e) => ({ ...e, path: to + e.path.slice(path.length) }));
        delete fsTree[key];
      }
    }
    return to;
  });
  move = vi.fn(async (path: string, dir: string) => {
    const from = path.slice(0, path.lastIndexOf("/"));
    const entry = fsTree[from].find((e) => e.path === path)!;
    const to = `${dir}/${entry.name}`;
    fsTree[from] = fsTree[from].filter((e) => e.path !== path);
    fsTree[dir] = [...fsTree[dir], { ...entry, path: to }];
    return to;
  });
  remove = vi.fn(async (entry: DirEntry) => {
    const dir = entry.path.slice(0, entry.path.lastIndexOf("/"));
    fsTree[dir] = fsTree[dir].filter((e) => e.path !== entry.path);
    return true;
  });
  tree = new FileTree(el, callbacks());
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
    const again = new FileTree(otherEl, callbacks());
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

  describe("new file / folder", () => {
    const input = () => el.querySelector<HTMLInputElement>(".tree-input")!;
    const type = (text: string) => {
      input().value = text;
      input().dispatchEvent(new Event("input"));
    };
    const press = async (key: string) => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    };
    const error = () => el.querySelector<HTMLElement>(".tree-error");

    it("creates a file in the selected folder and opens it", async () => {
      tree.setActive("/p/src");
      await tree.startCreate("file");
      expect(rows()).toContain("/p/src/main.ts"); // the folder was expanded
      expect(document.activeElement).toBe(input());
      type("new.ts");
      await press("Enter");
      expect(create).toHaveBeenCalledWith("file", "/p/src", "new.ts");
      expect(openFile).toHaveBeenCalledWith("/p/src/new.ts");
      expect(selected()).toBe("/p/src/new.ts");
      expect(el.querySelector(".tree-input")).toBeNull();
    });

    it("uses the selected file's folder, or the root", async () => {
      tree.setActive("/p/README.md");
      await tree.startCreate("folder");
      type("docs");
      await press("Enter");
      expect(create).toHaveBeenCalledWith("folder", "/p", "docs");
      expect(openFile).not.toHaveBeenCalled();
    });

    it("flags existing names and slashes while typing, without creating", async () => {
      await tree.startCreate("file");
      type("README.md");
      expect(error()?.hidden).toBe(false);
      expect(error()?.textContent).toContain("already exists");
      await press("Enter");
      expect(create).not.toHaveBeenCalled();
      type("a/b");
      expect(error()?.textContent).toContain("slashes");
      type("ok.md");
      expect(error()?.hidden).toBe(true);
    });

    it("shows errors from the file system inline and keeps the field", async () => {
      create.mockRejectedValueOnce("Permission denied");
      await tree.startCreate("file");
      type("x.txt");
      await press("Enter");
      expect(error()?.textContent).toBe("Permission denied");
      expect(input()).toBeTruthy();
    });

    it("Escape cancels and arrow keys in the field don't move the tree selection", async () => {
      tree.setActive("/p/README.md");
      await tree.startCreate("file");
      await press("ArrowUp");
      expect(selected()).toBe("/p/README.md");
      await press("Escape");
      expect(el.querySelector(".tree-input")).toBeNull();
      expect(create).not.toHaveBeenCalled();
    });

    it("keeps the field focused when the tree re-renders", async () => {
      await tree.startCreate("file");
      type("partial");
      await tree.refresh("all");
      expect(document.activeElement).toBe(input());
      expect(input().value).toBe("partial");
    });
  });

  describe("rename and delete", () => {
    const input = () => el.querySelector<HTMLInputElement>(".tree-input")!;
    const press = async (target: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
      await new Promise((r) => setTimeout(r, 0));
    };

    it("F2 renames in place, selecting the name without its extension", async () => {
      tree.setActive("/p/README.md");
      await press(el, "F2");
      expect(input().value).toBe("README.md");
      expect([input().selectionStart, input().selectionEnd]).toEqual([0, 6]);
      input().value = "NOTES.md";
      await press(input(), "Enter");
      expect(rename).toHaveBeenCalledWith("/p/README.md", "NOTES.md");
      expect(rows()).toContain("/p/NOTES.md");
      expect(selected()).toBe("/p/NOTES.md");
    });

    it("renaming a folder keeps it (and its children) expanded", async () => {
      tree.setActive("/p/src");
      await key("ArrowRight");
      tree.startRename("/p/src");
      input().value = "lib";
      await press(input(), "Enter");
      expect(rows()).toContain("/p/lib/main.ts");
      expect(JSON.parse(localStorage.getItem("expanded:/p")!)).toEqual(["/p/lib"]);
    });

    it("an unchanged name or Escape does nothing", async () => {
      tree.startRename("/p/README.md");
      await press(input(), "Enter");
      tree.startRename("/p/README.md");
      input().value = "other.md";
      await press(input(), "Escape");
      expect(rename).not.toHaveBeenCalled();
      expect(rows()).toContain("/p/README.md");
    });

    it("won't rename onto a sibling", async () => {
      fsTree["/p"].push(file("/p/OTHER.md"));
      await tree.refresh(["/p"]);
      tree.startRename("/p/README.md");
      input().value = "OTHER.md";
      input().dispatchEvent(new Event("input"));
      await press(input(), "Enter");
      expect(rename).not.toHaveBeenCalled();
      expect(el.querySelector(".tree-error")?.textContent).toContain("already exists");
    });

    it("the workspace root can't be renamed or deleted", async () => {
      tree.startRename("/p");
      expect(el.querySelector(".tree-input")).toBeNull();
      await tree.deletePath("/p");
      expect(remove).not.toHaveBeenCalled();
    });

    it("⌘⌫ deletes the selection and selects its neighbour", async () => {
      tree.setActive("/p/target");
      await press(el, "Backspace", { metaKey: true });
      expect(remove).toHaveBeenCalledWith(expect.objectContaining({ path: "/p/target" }));
      expect(rows()).not.toContain("/p/target");
      expect(selected()).toBe("/p/README.md");
    });

    it("plain Backspace doesn't delete; a cancelled delete keeps the row", async () => {
      tree.setActive("/p/README.md");
      await press(el, "Backspace");
      expect(remove).not.toHaveBeenCalled();
      remove.mockResolvedValueOnce(false);
      await press(el, "Delete");
      expect(rows()).toContain("/p/README.md");
    });
  });

  describe("drag and drop", () => {
    const rowEl = (path: string) => el.querySelector<HTMLElement>(`.tree-row[data-path="${path}"]`)!;
    const pointer = (type: string, x: number, y: number, target: Element = el) =>
      target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }), { pointerId: 1 }));
    const settle = () => new Promise((r) => setTimeout(r, 0));

    /** Press on `from`, move over `over` (a row path, or null for empty space), release. */
    async function dragTo(from: string, over: string | null, distance = 30) {
      pointer("pointerdown", 0, 0, rowEl(from));
      pointAt = over ? rowEl(over) : null;
      pointer("pointermove", 0, distance);
      pointer("pointerup", 0, distance);
      await settle();
      await settle();
    }

    beforeEach(async () => {
      tree.setActive("/p/src");
      await key("ArrowRight"); // expand src
    });

    it("moves a file onto a folder", async () => {
      await dragTo("/p/README.md", "/p/src");
      expect(move).toHaveBeenCalledWith("/p/README.md", "/p/src");
      expect(rows()).toContain("/p/src/README.md");
      expect(selected()).toBe("/p/src/README.md");
    });

    it("dropping on a file moves into that file's folder", async () => {
      await dragTo("/p/README.md", "/p/src/main.ts");
      expect(move).toHaveBeenCalledWith("/p/README.md", "/p/src");
    });

    it("dropping on empty space moves to the root", async () => {
      await dragTo("/p/src/util.ts", null);
      expect(move).toHaveBeenCalledWith("/p/src/util.ts", "/p");
    });

    it("refuses a folder into itself or a file into its own folder", async () => {
      await dragTo("/p/src", "/p/src/main.ts");
      await dragTo("/p/src/main.ts", "/p/src");
      expect(move).not.toHaveBeenCalled();
    });

    it("a short press is a click, not a drag; the click after a drag is swallowed", async () => {
      await dragTo("/p/README.md", "/p/src", 2);
      expect(move).not.toHaveBeenCalled();
      expect(document.querySelector(".drag-ghost")).toBeNull();

      // As in a browser: the click arrives right after pointerup, in the same task.
      pointer("pointerdown", 0, 0, rowEl("/p/src/main.ts"));
      pointAt = null;
      pointer("pointermove", 0, 30);
      pointer("pointerup", 0, 30);
      rowEl("/p/src/main.ts").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await settle();
      expect(move).toHaveBeenCalledWith("/p/src/main.ts", "/p");
      expect(openFile).not.toHaveBeenCalled();

      // …and later clicks work normally again.
      await settle();
      rowEl("/p/README.md").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(openFile).toHaveBeenCalledWith("/p/README.md");
    });

    it("Escape cancels a drag", async () => {
      pointer("pointerdown", 0, 0, rowEl("/p/README.md"));
      pointAt = rowEl("/p/src");
      pointer("pointermove", 0, 30);
      expect(document.querySelector(".drag-ghost")).not.toBeNull();
      expect(rowEl("/p/src").classList.contains("drop-target")).toBe(true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      expect(document.querySelector(".drag-ghost")).toBeNull();
      pointer("pointerup", 0, 30);
      expect(move).not.toHaveBeenCalled();
    });

    it("reports a failed move", async () => {
      move.mockRejectedValueOnce("“README.md” already exists in /p/src.");
      await dragTo("/p/README.md", "/p/src");
      expect(reportError).toHaveBeenCalledWith("“README.md” already exists in /p/src.");
      expect(rows()).toContain("/p/README.md");
    });
  });
});
