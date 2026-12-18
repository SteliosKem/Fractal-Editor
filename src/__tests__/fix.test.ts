import { describe, expect, it } from "vitest";
import { fixPrompt } from "../agent/fix";

const SOURCE = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");

describe("fixPrompt", () => {
  it("names the issue, the line and the file", () => {
    const { text } = fixPrompt({ file: "src/main.frc", line: 4, issues: [{ severity: "error", message: "Undefined name 'x'" }] });
    expect(text).toBe("Fix the error on line 4 of src/main.frc: Undefined name 'x'");
  });

  it("lists several issues on one line", () => {
    const { text } = fixPrompt({
      file: "a.frc",
      line: 2,
      issues: [
        { severity: "error", message: "A" },
        { severity: "warning", message: "B" },
      ],
    });
    expect(text).toBe("Fix these issues on line 2 of a.frc:\n- error: A\n- warning: B");
  });

  it("sends an excerpt around the line, with the line marked", () => {
    const { context } = fixPrompt({ file: "a.frc", line: 10, issues: [{ severity: "error", message: "A" }], text: SOURCE });
    expect(context).toContain("a.frc, lines 4-16 (> marks line 10)");
    expect(context).toContain(" 4   line 4\n");
    expect(context).toContain("10 > line 10\n");
    expect(context).toContain("16   line 16\n```");
    expect(context).not.toContain("line 17");
    expect(context.startsWith("<editor-context>")).toBe(true);
    expect(context.endsWith("</editor-context>")).toBe(true);
  });

  it("clips the excerpt at the start and end of the file", () => {
    expect(fixPrompt({ file: "a.frc", line: 1, issues: [{ severity: "error", message: "A" }], text: SOURCE }).context).toContain("lines 1-7");
    expect(fixPrompt({ file: "a.frc", line: 20, issues: [{ severity: "error", message: "A" }], text: SOURCE }).context).toContain("lines 14-20");
  });

  it("works without the file's text", () => {
    const { context } = fixPrompt({ file: "a.frc", line: 3, issues: [{ severity: "warning", message: "A" }] });
    expect(context).not.toContain("```");
  });
});
