import { describe, expect, it } from "vitest";
import { formatShortcut, fuzzyScore, rankCommands, type MenuCommand } from "../palette";

const cmd = (id: string, title: string, path: string[], shortcut: string | null = null): MenuCommand => ({
  id,
  title,
  path,
  shortcut,
  enabled: true,
});
const commands = [
  cmd("find-in-workspace", "Find in Workspace", ["Edit"], "CmdOrCtrl+Shift+F"),
  cmd("git-pull", "Pull", ["Source Control"]),
  cmd("git-push", "Push", ["Source Control"]),
  cmd("toggle-sidebar", "Toggle Navigator", ["View"], "CmdOrCtrl+0"),
  cmd("compare", "Compare with Last Commit", ["Source Control"], "Alt+Shift+CmdOrCtrl+Enter"),
];

describe("command palette", () => {
  it("formats shortcuts the macOS way and the Windows / Linux way", () => {
    expect(formatShortcut("CmdOrCtrl+Shift+F", true)).toBe("⇧⌘F");
    expect(formatShortcut("Alt+Shift+CmdOrCtrl+Enter", true)).toBe("⌥⇧⌘↩");
    expect(formatShortcut("Ctrl+Shift+CmdOrCtrl+A", true)).toBe("⌃⇧⌘A");
    expect(formatShortcut("Ctrl+`", true)).toBe("⌃`");
    expect(formatShortcut("CmdOrCtrl+Shift+F", false)).toBe("Ctrl+Shift+F");
    expect(formatShortcut("Alt+CmdOrCtrl+Left", false)).toBe("Ctrl+Alt+Left");
  });

  it("matches in order, preferring word starts", () => {
    expect(fuzzyScore("fiw", "Find in Workspace")?.positions).toEqual([0, 5, 8]);
    expect(fuzzyScore("xyz", "Find in Workspace")).toBeNull();
    expect(fuzzyScore("fw", "Find in Workspace")!.score).toBeGreaterThan(fuzzyScore("fw", "Overflow")?.score ?? -1);
  });

  it("ranks titles first, then menu paths; empty query puts recent first", () => {
    expect(rankCommands(commands, "pu").map((r) => r.command.id).slice(0, 2)).toEqual(["git-pull", "git-push"]);
    // "source pull" only matches through the menu path.
    expect(rankCommands(commands, "source pull")[0].command.id).toBe("git-pull");
    expect(rankCommands(commands, "", ["compare", "git-push"]).map((r) => r.command.id).slice(0, 2)).toEqual([
      "compare",
      "git-push",
    ]);
  });
});
