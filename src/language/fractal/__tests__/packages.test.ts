import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { librarySource } from "../std-library";
import { packageSymbols, ProjectPackages, type Package } from "../packages";
import { describePackage } from "../../../ui/packages";

const VEC: Package = {
  name: "vec",
  git: "https://github.com/me/vec.git",
  rev: "v1",
  commit: "1a2b3c4d5e6f",
  neededBy: null,
  fetched: true,
  files: [{ path: "/p/packages/vec/src/vec.frc", text: "<define>\n/// Twice n.\nfn twice(n: i64): i64 { return n * 2; }\nclass V { public x: i32; }\n<!define>\n" }],
};

afterEach(() => invoke.mockReset());

describe("a project's packages", () => {
  it("gives their definitions, marked with the package", () => {
    const symbols = packageSymbols([VEC]);
    expect(symbols.map((s) => [s.name, s.container])).toEqual([["twice", null], ["V", null], ["x", "V"]]);
    expect(symbols[0]).toMatchObject({ package: "vec", doc: "Twice n.", line: 3 });
    expect(librarySource(symbols[0])).toBe("Package vec · vec.frc");
  });

  it("lists them again only when they changed", async () => {
    invoke.mockResolvedValue([VEC]);
    const packages = new ProjectPackages();
    await packages.load({ root: "/p", packages: null }, "");
    expect(invoke).not.toHaveBeenCalled();
    await packages.load({ root: "/p", packages: "a" }, "");
    await packages.load({ root: "/p", packages: "a" }, "");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(packages.all()).toHaveLength(3);
    await packages.load({ root: "/p", packages: "b" }, "");
    expect(invoke).toHaveBeenCalledTimes(2);
    await packages.load(null, "");
    expect(packages.all()).toEqual([]);
  });

  it("describes one in the Packages sheet", () => {
    expect(describePackage(VEC)).toBe("github.com/me/vec at v1 · 1a2b3c4d5e");
    expect(describePackage({ ...VEC, rev: null, fetched: false, neededBy: "mat" })).toBe("github.com/me/vec · not fetched · needed by mat");
  });
});
