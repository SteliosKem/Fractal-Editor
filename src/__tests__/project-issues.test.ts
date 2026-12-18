import { describe, expect, it } from "vitest";
import { countSeverities, folderTotals } from "../project-issues";

describe("project issues", () => {
  it("counts errors and warnings", () => {
    expect(countSeverities(["error", "warning", "error", "info"])).toEqual({ errors: 2, warnings: 1 });
  });

  it("adds files' counts to every folder above them, up to the root", () => {
    const files = new Map([
      ["/p/src/a.frc", { errors: 2, warnings: 0 }],
      ["/p/src/deep/b.frc", { errors: 1, warnings: 3 }],
      ["/p/c.frc", { errors: 0, warnings: 1 }],
      ["/p/clean.frc", { errors: 0, warnings: 0 }],
    ]);
    const folders = folderTotals(files, "/p");
    expect(folders.get("/p/src/deep")).toEqual({ errors: 1, warnings: 3 });
    expect(folders.get("/p/src")).toEqual({ errors: 3, warnings: 3 });
    expect(folders.get("/p")).toEqual({ errors: 3, warnings: 4 });
    expect(folders.has("/")).toBe(false);
  });
});
