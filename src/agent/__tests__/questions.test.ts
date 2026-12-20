import { describe, expect, it, vi } from "vitest";
import { answersFor, choose, givenAnswers, questionsOf, typeOther, type Choice } from "../questions";
import { AgentSession, type AgentBackend } from "../session";

// As Claude Code sends AskUserQuestion's input.
const input = {
  questions: [
    {
      question: "Which loop should the sample use?",
      header: "Loop",
      multiSelect: false,
      options: [
        { label: "while", description: "A condition checked each time" },
        { label: "for", description: "A counter" },
      ],
    },
    {
      question: "Which checks should run?",
      header: "Checks",
      multiSelect: true,
      options: [
        { label: "Types", description: "" },
        { label: "Bounds", description: "" },
        { label: "Overflow", description: "" },
      ],
    },
  ],
};
const empty = (): Choice => ({ chosen: [], other: "" });

describe("Claude's questions", () => {
  it("reads the questions, leaving out malformed ones", () => {
    const questions = questionsOf({ questions: [...input.questions, { header: "no question" }, null] });
    expect(questions.map((q) => [q.header, q.multiSelect, q.options.length])).toEqual([
      ["Loop", false, 2],
      ["Checks", true, 3],
    ]);
    expect(questionsOf({})).toEqual([]);
  });

  it("needs every question answered; several choices join in the options' order", () => {
    const [loop, checks] = questionsOf(input);
    let a = empty();
    let b = empty();
    expect(answersFor([loop, checks], [a, b])).toBeNull();
    a = choose(loop, a, "for");
    a = choose(loop, a, "while"); // one choice: replaces
    b = choose(checks, b, "Overflow");
    b = choose(checks, b, "Types");
    b = choose(checks, b, "Bounds");
    b = choose(checks, b, "Bounds"); // toggled off
    expect(answersFor([loop, checks], [a, b])).toEqual({
      "Which loop should the sample use?": "while",
      "Which checks should run?": "Types, Overflow",
    });
  });

  it("takes an answer of the user's own", () => {
    const [loop, checks] = questionsOf(input);
    let a = choose(loop, empty(), "for");
    a = typeOther(loop, a, "loop with a label");
    expect(a.chosen).toEqual([]); // one choice: the typed answer replaces the option
    let b = choose(checks, empty(), "Types");
    b = typeOther(checks, b, "Nulls");
    expect(answersFor([loop, checks], [a, b])).toEqual({
      "Which loop should the sample use?": "loop with a label",
      "Which checks should run?": "Types, Nulls",
    });
    expect(answersFor([loop], [typeOther(loop, empty(), "   ")])).toBeNull();
  });

  it("sends the answers as the tool's input, and keeps them in the transcript", async () => {
    let onLine: (line: string) => void = () => {};
    const sent: Record<string, any>[] = [];
    const backend: AgentBackend = {
      start: vi.fn(async (_cwd, _options, cb) => {
        onLine = cb;
        return 1;
      }),
      send: vi.fn(async (_id, line) => void sent.push(JSON.parse(line))),
      stop: vi.fn(async () => {}),
    };
    const session = new AgentSession(backend, () => ({ cwd: "/p", model: "", permissionMode: "default", appendSystemPrompt: "" }), () => {});
    await session.send("make a sample");
    onLine(JSON.stringify({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input, tool_use_id: "t9" } }));
    expect(session.transcript.activity).toBe("waiting");
    const answers = { "Which loop should the sample use?": "for", "Which checks should run?": "Types" };
    await session.answerQuestions("q1", answers);
    expect(sent[sent.length - 1]).toEqual({
      type: "control_response",
      response: { subtype: "success", request_id: "q1", response: { behavior: "allow", updatedInput: { ...input, answers }, toolUseID: "t9" } },
    });
    const tool = session.transcript.items.find((i) => i.kind === "tool")!;
    expect(tool.kind === "tool" && givenAnswers(tool.input)).toEqual(answers);
    expect(session.transcript.pendingApprovals()).toHaveLength(0);
  });
});
