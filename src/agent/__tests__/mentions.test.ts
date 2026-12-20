import { describe, expect, it } from "vitest";
import { insertMention, mentionAt, mentionText } from "../mentions";

describe("@-mentions", () => {
  it("finds the mention being typed", () => {
    expect(mentionAt("look at @src/ma", 15)).toEqual({ start: 8, query: "src/ma" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt('see @"My Pro', 12)).toEqual({ start: 4, query: "My Pro" });
    expect(mentionAt("mail me@example.com", 19)).toBeNull();
    expect(mentionAt("@src/main.frc and more", 22)).toBeNull();
  });

  it("writes paths with / and quotes the ones with spaces", () => {
    expect(mentionText("src\\main.frc")).toBe("@src/main.frc");
    expect(mentionText("My Project/a.frc")).toBe('@"My Project/a.frc"');
  });

  it("replaces what was typed, including the rest of the word after the caret", () => {
    expect(insertMention("fix @ma please", 7, "src/main.frc")).toEqual({ text: "fix @src/main.frc please", caret: 18 });
    expect(insertMention("fix @mafoo", 7, "src/main.frc")).toEqual({ text: "fix @src/main.frc ", caret: 18 });
    expect(insertMention('@"My', 4, "My Project/a.frc")).toEqual({ text: '@"My Project/a.frc" ', caret: 20 });
  });
});
