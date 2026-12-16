// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fileIcon, fileIconSvg, fileKind } from "../fileicons";

describe("file icons", () => {
  it("knows Fractal sources and the project file", () => {
    expect(fileKind("main.frc")?.art).toBe("fractal");
    expect(fileKind("MAIN.FRC")?.art).toBe("fractal");
    expect(fileKind("build_config.json")?.label).toBe("{}");
  });

  it("labels common languages and falls back to a plain document", () => {
    expect(fileKind("lib.rs")?.label).toBe("rs");
    expect(fileKind("Makefile")?.label).toBe("mk");
    expect(fileKind("notes")).toBeUndefined();
    expect(fileKind(".env")).toBeUndefined(); // a dot file is not an extension
    expect(fileIconSvg("notes")).not.toContain("<text");
  });

  it("escapes label markup", () => {
    expect(fileIconSvg("index.html")).toContain("&lt;&gt;");
  });

  it("makes folder and file elements", () => {
    expect(fileIcon("src", true).className).toBe("icon folder");
    expect(fileIcon("src", true, true).innerHTML).not.toBe(fileIcon("src", true).innerHTML);
    expect(fileIcon("a.ts").className).toBe("icon file-icon");
  });
});
