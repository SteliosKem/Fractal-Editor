import { describe, expect, it } from "vitest";
import { branchNameFrom, branchRows, type Branches } from "../branches";

const b = (name: string) => ({ name, upstream: null, ahead: 0, behind: 0, gone: false, date: 0, subject: "" });
const branches: Branches = {
  current: "main",
  local: [b("main"), b("feature/login")],
  remote: [b("origin/main"), b("origin/feature/login"), b("origin/experiment")],
};
const names = (rows: ReturnType<typeof branchRows>) =>
  rows.map((r) => (r.kind === "create" ? `+${r.name}` : `${r.kind}:${r.branch.name}`));

describe("branch picker rows", () => {
  it("lists local branches, then remote ones without a local branch", () => {
    expect(names(branchRows(branches, ""))).toEqual(["local:main", "local:feature/login", "remote:origin/experiment"]);
  });

  it("filters, and offers to create a name that doesn't exist", () => {
    expect(names(branchRows(branches, "log"))).toEqual(["+log", "local:feature/login"]);
    expect(names(branchRows(branches, "main"))).toEqual(["local:main"]); // exists: no create row
    expect(names(branchRows(branches, "origin/experiment"))).toEqual(["remote:origin/experiment"]);
  });

  it("turns spaces into dashes", () => {
    expect(branchNameFrom("  fix the bug ")).toBe("fix-the-bug");
    expect(names(branchRows(branches, "fix the bug"))).toEqual(["+fix-the-bug"]);
  });
});
