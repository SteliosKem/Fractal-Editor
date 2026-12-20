import { describe, expect, it } from "vitest";
import { commandAt, insertCommand, matchCommands } from "../commands";
import { Transcript } from "../transcript";

describe("slash commands", () => {
  it("finds a command being typed at the start of the message", () => {
    expect(commandAt("/comp", 5)).toEqual({ query: "comp" });
    expect(commandAt("/", 1)).toEqual({ query: "" });
    expect(commandAt("/compact now", 12)).toBeNull();
    expect(commandAt("see /compact", 12)).toBeNull();
  });

  it("matches names and namespaced parts first, then anywhere; hides internal ones", () => {
    const commands = ["compact", "context", "init", "anthropic-skills:pdf", "__remote-workflow", "workflow-launch-exec", "security-review"];
    expect(matchCommands(commands, "co")).toEqual(["compact", "context"]);
    expect(matchCommands(commands, "pdf")).toEqual(["anthropic-skills:pdf"]);
    expect(matchCommands(commands, "review")).toEqual(["security-review"]);
    expect(matchCommands(commands, "work")).toEqual(["workflow-launch-exec"]);
    expect(matchCommands(commands, "")).toHaveLength(6);
  });

  it("replaces what was typed with the command", () => {
    expect(insertCommand("/comp", 5, "compact")).toEqual({ text: "/compact ", caret: 9 });
    expect(insertCommand("/cofoo keep this", 3, "context")).toEqual({ text: "/context keep this", caret: 9 });
  });

  it("takes the commands Claude Code lists when it starts", () => {
    const t = new Transcript();
    t.apply({ type: "system", subtype: "init", session_id: "s", slash_commands: ["magic", "compact"] });
    expect(t.slashCommands).toEqual(["magic", "compact"]);
  });
});
