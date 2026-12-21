import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { resolvePath } from "../../paths";
import { byteSize, isImageFile } from "../image-view";
import { isPreviewable, slug } from "../preview";

describe("preview", () => {
  it("resolves paths as written in a file, on either system", () => {
    expect(resolvePath("/w/docs/a.md", "img/b.png")).toBe("/w/docs/img/b.png");
    expect(resolvePath("/w/docs/a.md", "../src/./c.frc")).toBe("/w/src/c.frc");
    expect(resolvePath("C:\\w\\docs\\a.md", "../img/b.png")).toBe("C:\\w\\img\\b.png");
    expect(resolvePath("C:\\w\\a.md", "../../../b.png")).toBe("C:\\b.png");
    expect(resolvePath("/w/a.md", "/abs/b.png")).toBe("/abs/b.png");
  });
  it("makes heading anchors", () => {
    expect(slug("What's new in 1.0?")).toBe("whats-new-in-10");
    expect(slug("Build & Run")).toBe("build--run");
  });
  it("knows what it can show", () => {
    expect([isImageFile("a.PNG"), isImageFile("a.svg"), isPreviewable("a.svg"), isPreviewable("README.md"), isPreviewable("a.frc")]).toEqual([true, false, true, true, false]);
    expect([byteSize(12), byteSize(2048), byteSize(3 * 1024 * 1024)]).toEqual(["12 bytes", "2 KB", "3.0 MB"]);
  });
});
