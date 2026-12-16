import { describe, expect, it, vi } from "vitest";
import { Transcript } from "../transcript";
import { AgentSession, type AgentBackend } from "../session";

const last = <T>(list: T[]): T => list[list.length - 1];

// Shapes as Claude Code 2.1 prints them (trimmed from a real session).
const init = { type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-5", cwd: "/p" };
const toolUse = {
  type: "assistant",
  message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "echo hi" } }] },
  parent_tool_use_id: null,
};
const toolResult = {
  type: "user",
  message: { role: "user", content: [{ tool_use_id: "t1", type: "tool_result", content: "hi", is_error: false }] },
  parent_tool_use_id: null,
};
const stream = (event: object) => ({ type: "stream_event", event, parent_tool_use_id: null });
const result = { type: "result", subtype: "success", is_error: false, duration_ms: 2650, total_cost_usd: 0.0073, num_turns: 2, result: "hi", session_id: "s-1" };

describe("Transcript", () => {
  it("builds a turn: tool call, its result, streamed text, the end", () => {
    const t = new Transcript();
    t.addUser("say hi");
    t.apply(init);
    t.apply(toolUse);
    expect(t.activity).toBe("tool");
    t.apply(toolResult);
    t.apply(stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
    t.apply(stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "h" } }));
    t.apply(stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "i" } }));
    expect(last(t.items)).toEqual({ kind: "text", text: "hi", streaming: true });
    t.apply({ type: "assistant", message: { id: "m2", content: [{ type: "text", text: "hi!" }] }, parent_tool_use_id: null });
    t.apply(result);

    expect(t.sessionId).toBe("s-1");
    expect(t.activity).toBe("idle");
    expect(t.items.map((i) => i.kind)).toEqual(["user", "tool", "text", "done"]);
    expect(t.items[1]).toMatchObject({ name: "Bash", status: "done", result: "hi" });
    expect(t.items[2]).toEqual({ kind: "text", text: "hi!", streaming: false });
    expect(t.items[3]).toMatchObject({ durationMs: 2650, turns: 2, error: undefined });
  });

  it("drops empty streamed text and ignores subagent messages", () => {
    const t = new Transcript();
    t.apply(stream({ type: "content_block_start", index: 0, content_block: { type: "text" } }));
    t.apply(toolUse);
    t.apply({ ...toolUse, parent_tool_use_id: "t9", message: { content: [{ type: "tool_use", id: "x", name: "Read", input: {} }] } });
    expect(t.items.map((i) => i.kind)).toEqual(["tool"]);
  });

  it("attaches a permission prompt to its tool and records the answer", () => {
    const t = new Transcript();
    t.apply(toolUse);
    t.apply({
      type: "control_request",
      request_id: "r1",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo hi" }, tool_use_id: "t1", permission_suggestions: [{ type: "addRules" }] },
    });
    expect(t.activity).toBe("waiting");
    expect(t.pendingApprovals()).toHaveLength(1);
    t.answered("r1", false);
    expect(t.items[0]).toMatchObject({ status: "error", approval: { state: "denied" } });
    expect(t.pendingApprovals()).toHaveLength(0);
  });

  it("reports an error result", () => {
    const t = new Transcript();
    t.apply({ type: "result", subtype: "error_max_turns", is_error: true, duration_ms: 5 });
    expect(t.items[0]).toMatchObject({ kind: "done", error: "Stopped: too many turns." });
  });

  it("joins text blocks of a tool result", () => {
    const t = new Transcript();
    t.apply(toolUse);
    t.apply({ ...toolResult, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }] } });
    expect(t.items[0]).toMatchObject({ result: "a\nb" });
  });
});

describe("AgentSession", () => {
  function fake() {
    let onLine: (line: string) => void = () => {};
    const sent: Record<string, any>[] = [];
    const backend: AgentBackend = {
      start: vi.fn(async (_cwd, _options, cb) => {
        onLine = cb;
        return 7;
      }),
      send: vi.fn(async (_id, line) => {
        sent.push(JSON.parse(line));
      }),
      stop: vi.fn(async () => onLine(JSON.stringify({ type: "_exit", code: null, stderr: "" }))),
    };
    const session = new AgentSession(
      backend,
      () => ({ cwd: "/p", model: "", permissionMode: "default", appendSystemPrompt: "Fractal" }),
      () => {},
    );
    return { session, backend, sent, emit: (m: object) => onLine(JSON.stringify(m)) };
  }

  it("starts on the first message, sends it with context, resumes after an exit", async () => {
    const { session, backend, sent, emit } = fake();
    await session.send("hello", "<context>");
    expect(backend.start).toHaveBeenCalledWith("/p", expect.objectContaining({ model: null, resume: null, appendSystemPrompt: "Fractal" }), expect.any(Function));
    expect(sent[0]).toMatchObject({ type: "user", message: { role: "user", content: "hello\n\n<context>" } });

    emit(init);
    emit(result);
    emit({ type: "_exit", code: 0, stderr: "" });
    expect(session.running).toBe(false);

    await session.send("again");
    expect(backend.start).toHaveBeenLastCalledWith("/p", expect.objectContaining({ resume: "s-1" }), expect.any(Function));
  });

  it("answers permission prompts and refuses other control requests", async () => {
    const { session, sent, emit } = fake();
    await session.send("go");
    emit(toolUse);
    emit({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo hi" }, tool_use_id: "t1", permission_suggestions: [{ type: "addRules" }] } });
    await session.answer("r1", true, true);
    expect(last(sent)).toEqual({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "r1",
        response: { behavior: "allow", updatedInput: { command: "echo hi" }, updatedPermissions: [{ type: "addRules" }], toolUseID: "t1" },
      },
    });

    emit({ type: "control_request", request_id: "r2", request: { subtype: "elicitation" } });
    expect(last(sent)).toMatchObject({ type: "control_response", response: { subtype: "error", request_id: "r2" } });
  });

  it("interrupts: denies what's pending, then asks Claude Code to stop", async () => {
    const { session, sent, emit } = fake();
    await session.send("go");
    emit(toolUse);
    emit({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: {}, tool_use_id: "t1" } });
    await session.interrupt();
    expect(sent[sent.length - 2]).toMatchObject({ response: { request_id: "r1", response: { behavior: "deny" } } });
    expect(last(sent)).toMatchObject({ type: "control_request", request: { subtype: "interrupt" } });
  });

  it("explains an unexpected exit", async () => {
    const { session, emit } = fake();
    await session.send("go");
    emit({ type: "_exit", code: 1, stderr: "Invalid API key · Please run /login" });
    expect(last(session.transcript.items)).toMatchObject({ kind: "notice", tone: "error", text: expect.stringContaining("/login") });
    expect(session.busy).toBe(false);
  });
});

describe("saving conversations", () => {
  it("round-trips through a snapshot, marking unfinished work as interrupted", () => {
    const t = new Transcript();
    t.addUser("Fix the error\nplease");
    t.apply(init);
    t.apply(toolUse);
    t.apply({
      type: "control_request",
      request_id: "r1",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo hi" }, tool_use_id: "t1" },
    });
    t.apply(stream({ type: "content_block_start", index: 0, content_block: { type: "text" } }));
    t.apply(stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } }));

    const restored = Transcript.restore(JSON.parse(JSON.stringify(t.snapshot())));
    expect(restored.sessionId).toBe("s-1");
    expect(restored.model).toBe("claude-opus-5-5");
    expect(restored.title).toBe("Fix the error");
    expect(restored.activity).toBe("idle");
    expect(restored.items[1]).toMatchObject({ kind: "tool", status: "error", approval: { state: "denied" } });
    expect(restored.items[2]).toEqual({ kind: "text", text: "partial", streaming: false });
    expect(restored.pendingApprovals()).toHaveLength(0);

    // The restored tool is still matched by id when results arrive later.
    restored.apply(toolResult);
    expect(restored.items[1]).toMatchObject({ status: "done", result: "hi" });
  });

  it("cuts very long tool output and ignores unknown data", () => {
    const t = new Transcript();
    t.apply(toolUse);
    t.apply({ ...toolResult, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(30_000) }] } });
    const saved = t.snapshot();
    expect((saved.items[0] as { result: string }).result.length).toBeLessThan(21_000);
    expect(Transcript.restore({ version: 2, items: [] }).items).toEqual([]);
    expect(Transcript.restore({ version: 1, items: [{ kind: "evil" }, null, { kind: "user", text: "ok" }] }).items).toEqual([
      { kind: "user", text: "ok" },
    ]);
    expect(new Transcript().title).toBe("New Conversation");
  });
});

describe("resuming", () => {
  it("starts over (keeping the transcript) when Claude Code no longer has the conversation", async () => {
    let onLine: (line: string) => void = () => {};
    const sent: Record<string, any>[] = [];
    const starts: Record<string, unknown>[] = [];
    const backend: AgentBackend = {
      start: async (_cwd, options, cb) => {
        starts.push(options);
        onLine = cb;
        return starts.length;
      },
      send: async (_id, line) => {
        sent.push(JSON.parse(line));
      },
      stop: async () => {},
    };
    const restored = Transcript.restore({ version: 1, sessionId: "gone", model: null, items: [{ kind: "user", text: "earlier" }] });
    const session = new AgentSession(backend, () => ({ cwd: "/p", model: "", permissionMode: "default", appendSystemPrompt: "" }), () => {}, restored);

    await session.send("next question");
    expect(starts[0]).toMatchObject({ resume: "gone" });
    onLine(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: gone"] }));
    onLine(JSON.stringify({ type: "_exit", code: 1, stderr: "No conversation found with session ID: gone" }));
    await new Promise((r) => setTimeout(r, 0));

    expect(starts[1]).toMatchObject({ resume: null });
    expect(sent.filter((m) => m.type === "user").map((m) => m.message.content)).toEqual(["next question", "next question"]);
    const kinds = session.transcript.items.map((i) => i.kind);
    expect(kinds).toEqual(["user", "user", "notice"]);
    expect(session.transcript.items.some((i) => i.kind === "done")).toBe(false);
  });
});
