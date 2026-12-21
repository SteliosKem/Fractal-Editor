// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined);
const handlers = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: (e: { payload: unknown }) => void) => (handlers.set(name, fn), () => {}),
}));
const { FindNavigator } = await import("../find");

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const press = (el: HTMLElement, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const selected = () => $("#find-results .selected")?.textContent;
const opened = vi.fn();

const match = (line: number, preview: string) => ({ line, col: 0, col_end: 3, preview, ranges: [[0, 3]] });
async function search() {
  $<HTMLInputElement>("#find-input").value = "let";
  press($("#find-input"), "Enter");
  const calls = invoke.mock.calls.filter(([c]) => c === "search_workspace");
  const { id, options } = calls[calls.length - 1][1] as { id: number; options: Record<string, unknown> };
  handlers.get("search-results")!({
    payload: {
      id,
      files: [
        { path: "/w/a.frc", relative: "a.frc", matches: [match(1, "let a"), match(2, "let b")] },
        { path: "/w/src/c.frc", relative: "src/c.frc", matches: [match(7, "let c")] },
      ],
    },
  });
  handlers.get("search-done")!({ payload: { id, files: 2, matches: 3, truncated: false, cancelled: false } });
  return options;
}

beforeEach(() => {
  invoke.mockClear();
  opened.mockClear();
  localStorage.clear();
  const html = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
  document.body.replaceChildren(document.importNode(html.querySelector<HTMLElement>("#find-navigator")!, true));
  $("#find-navigator").hidden = false;
  new FindNavigator($("#find-navigator"), opened, async () => true);
});

describe("Find in Workspace", () => {
  it("moves through the results with the arrow keys and opens with Enter", async () => {
    await search();
    const results = $("#find-results");
    press($("#find-input"), "ArrowDown");
    expect(document.activeElement).toBe(results);
    expect(selected()).toBe("let a");
    press(results, "ArrowDown");
    expect(selected()).toBe("let b");
    press(results, "ArrowDown"); // the next file's header
    press(results, "ArrowDown");
    expect(selected()).toBe("let c");
    press(results, "ArrowDown"); // stays at the end
    press(results, "Enter");
    expect(opened).toHaveBeenCalledWith({ path: "/w/src/c.frc", line: 7, col: 0, colEnd: 3 });
  });

  it("closes and opens a file with left and right, and goes back up to the field", async () => {
    await search();
    const results = $("#find-results");
    press($("#find-input"), "ArrowDown");
    press(results, "ArrowLeft"); // to the header
    press(results, "ArrowLeft"); // closes it
    expect($(".find-file").classList.contains("collapsed")).toBe(true);
    press(results, "ArrowDown"); // past its hidden matches
    expect(selected()).toContain("c.frc");
    press(results, "ArrowUp");
    press(results, "ArrowRight");
    expect($(".find-file").classList.contains("collapsed")).toBe(false);
    press(results, "ArrowUp");
    expect(document.activeElement).toBe($("#find-input"));
  });

  it("sends the file filters and shows that they're on", async () => {
    expect($("#find-filters").hidden).toBe(true);
    $("#find-filter-toggle").click();
    expect($("#find-filters").hidden).toBe(false);
    const include = $<HTMLInputElement>("#find-include");
    include.value = "*.frc";
    include.dispatchEvent(new Event("input"));
    expect($("#find-filter-toggle").classList.contains("on")).toBe(true);
    expect(await search()).toMatchObject({ query: "let", include: "*.frc", exclude: "" });
  });
});
