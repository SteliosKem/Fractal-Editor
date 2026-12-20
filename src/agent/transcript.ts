/**
 * The agent conversation as a list of items, built from Claude Code's
 * stream-json output (one parsed JSON object per line). Pure, so it can be
 * tested without a process; the panel re-renders from `items`.
 *
 * Shapes follow the Claude Agent SDK's messages: `system` (init, status),
 * `stream_event` (partial deltas), `assistant` / `user` (whole messages, one
 * content block each), `result` (end of a turn) and `control_request`
 * (`can_use_tool`: a permission prompt).
 */

export interface PermissionSuggestion {
  type: string;
  [key: string]: unknown;
}

export interface Approval {
  requestId: string;
  /** Why Claude Code is asking (e.g. a path outside the project). */
  reason?: string;
  suggestions: PermissionSuggestion[];
  state: "pending" | "allowed" | "denied";
}

export type Item =
  | { kind: "user"; text: string; /** Thumbnails (data: URLs) of the images sent with it. */ images?: string[] }
  | { kind: "text"; text: string; streaming: boolean }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: Record<string, unknown>;
      status: "running" | "done" | "error";
      result?: string;
      approval?: Approval;
      /** For a file edit that went through: the file and its text before (null: created). Not saved. */
      fileChange?: { path: string; original: string | null };
    }
  | { kind: "notice"; tone: "info" | "error"; text: string }
  | { kind: "done"; durationMs: number; costUsd?: number; turns?: number; error?: string };

/** What's saved to disk for a conversation (see Transcript.snapshot). */
export interface TranscriptSnapshot {
  version: 1;
  sessionId: string | null;
  model: string | null;
  items: Item[];
}

/** Tool output longer than this is cut when saved. */
const SAVED_RESULT_MAX = 20_000;

export type Activity = "idle" | "starting" | "thinking" | "writing" | "tool" | "waiting";

type Json = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const obj = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;

/** The text of a tool_result's content (a string or a list of blocks). */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      const b = obj(block);
      if (b?.type === "text") return str(b.text) ?? "";
      if (b?.type === "image") return "[image]";
      return "";
    })
    .join("\n");
}

export class Transcript {
  items: Item[] = [];
  activity: Activity = "idle";
  sessionId: string | null = null;
  model: string | null = null;
  /** The slash commands Claude Code has (system/init); not saved. */
  slashCommands: string[] = [];
  /** Bumped on every change, so the view can skip identical renders. */
  version = 0;

  private tools = new Map<string, Extract<Item, { kind: "tool" }>>();
  /** The assistant text being streamed, if any. */
  private live: Extract<Item, { kind: "text" }> | null = null;

  /** A plain copy to save. Unfinished work is marked as interrupted. */
  snapshot(): TranscriptSnapshot {
    const items = this.items.map((item): Item => {
      if (item.kind === "text") return { ...item, streaming: false };
      if (item.kind !== "tool") return { ...item };
      const { fileChange: _unsaved, ...rest } = item;
      const tool = { ...rest, input: { ...item.input } };
      if (tool.result && tool.result.length > SAVED_RESULT_MAX)
        tool.result = `${tool.result.slice(0, SAVED_RESULT_MAX)}\n… (cut when saved)`;
      if (tool.approval) tool.approval = { ...tool.approval, state: tool.approval.state === "pending" ? "denied" : tool.approval.state };
      if (tool.status === "running") tool.status = "error";
      return tool;
    });
    return { version: 1, sessionId: this.sessionId, model: this.model, items };
  }

  /** A transcript from a snapshot (anything unexpected is dropped). */
  static restore(data: unknown): Transcript {
    const t = new Transcript();
    const snap = obj(data);
    if (!snap || snap.version !== 1) return t;
    t.sessionId = str(snap.sessionId) ?? null;
    t.model = str(snap.model) ?? null;
    const kinds = new Set(["user", "text", "tool", "notice", "done"]);
    for (const raw of Array.isArray(snap.items) ? snap.items : []) {
      const item = obj(raw);
      if (!item || !kinds.has(String(item.kind))) continue;
      const restored = item as unknown as Item;
      if (restored.kind === "tool") t.tools.set(restored.id, restored);
      t.items.push(restored);
    }
    return t;
  }

  /** The first thing the user asked, for the history list. */
  get title(): string {
    const first = this.items.find((i): i is Extract<Item, { kind: "user" }> => i.kind === "user");
    const line = first?.text.trim().split("\n")[0] ?? "";
    if (!line && first?.images?.length) return first.images.length > 1 ? `${first.images.length} images` : "An image";
    return line.length > 80 ? `${line.slice(0, 79)}…` : line || "New Conversation";
  }

  addUser(text: string, images: string[] = []) {
    this.items.push(images.length ? { kind: "user", text, images } : { kind: "user", text });
    this.activity = "starting";
    this.version++;
  }

  notice(text: string, tone: "info" | "error" = "info") {
    this.items.push({ kind: "notice", tone, text });
    this.version++;
  }

  /** Requests still waiting for an answer. */
  pendingApprovals(): Extract<Item, { kind: "tool" }>[] {
    return this.items.filter(
      (i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool" && i.approval?.state === "pending",
    );
  }

  /** Mark a permission answer (the session sends the response). */
  answered(requestId: string, allowed: boolean) {
    for (const tool of this.tools.values()) {
      if (tool.approval?.requestId === requestId) {
        tool.approval.state = allowed ? "allowed" : "denied";
        if (!allowed) {
          tool.status = "error";
          tool.result ??= "Denied.";
        }
      }
    }
    if (this.activity === "waiting" && this.pendingApprovals().length === 0) this.activity = "tool";
    this.version++;
  }

  /** The turn ended without a result (stopped, or the process exited). */
  interrupted(text?: string) {
    this.finishLive();
    for (const tool of this.tools.values()) {
      if (tool.status === "running") tool.status = "error";
      if (tool.approval?.state === "pending") tool.approval.state = "denied";
    }
    if (text) this.notice(text, "error");
    this.activity = "idle";
    this.version++;
  }

  /** Apply one message from Claude Code. */
  apply(message: Json) {
    // Messages from inside subagents: summarised by their Task tool instead.
    if (message.parent_tool_use_id) return;
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          this.sessionId = str(message.session_id) ?? this.sessionId;
          this.model = str(message.model) ?? this.model;
          if (Array.isArray(message.slash_commands))
            this.slashCommands = message.slash_commands.filter((c): c is string => typeof c === "string");
        } else if (message.subtype === "status" && message.status === "requesting" && this.activity !== "waiting") {
          this.activity = "thinking";
        }
        break;
      case "stream_event":
        this.streamEvent(obj(message.event) ?? {});
        break;
      case "assistant":
        this.assistant(obj(message.message) ?? {});
        break;
      case "user":
        this.toolResults(obj(message.message) ?? {}, obj(message.tool_use_result));
        break;
      case "result":
        this.result(message);
        break;
      case "control_request":
        this.controlRequest(str(message.request_id) ?? "", obj(message.request) ?? {});
        break;
      default:
        return;
    }
    this.version++;
  }

  private streamEvent(event: Json) {
    if (event.type === "content_block_start") {
      const block = obj(event.content_block);
      if (block?.type === "text") {
        this.live = { kind: "text", text: "", streaming: true };
        this.items.push(this.live);
        this.activity = "writing";
      } else if (block?.type === "thinking") {
        this.activity = "thinking";
      } else if (block?.type === "tool_use") {
        this.activity = "tool";
      }
    } else if (event.type === "content_block_delta") {
      const delta = obj(event.delta);
      if (delta?.type === "text_delta" && this.live) this.live.text += str(delta.text) ?? "";
    }
  }

  private finishLive() {
    if (!this.live) return;
    this.live.streaming = false;
    if (!this.live.text.trim()) this.items.splice(this.items.indexOf(this.live), 1);
    this.live = null;
  }

  private assistant(message: Json) {
    const content = Array.isArray(message.content) ? message.content : [];
    for (const raw of content) {
      const block = obj(raw);
      if (!block) continue;
      if (block.type === "text") {
        const text = str(block.text) ?? "";
        if (this.live) {
          this.live.text = text; // the whole message is authoritative
          this.finishLive();
        } else if (text.trim()) {
          this.items.push({ kind: "text", text, streaming: false });
        }
      } else if (block.type === "tool_use") {
        this.finishLive();
        const id = str(block.id) ?? "";
        const existing = this.tools.get(id);
        if (existing) {
          existing.input = obj(block.input) ?? existing.input;
        } else {
          const tool: Extract<Item, { kind: "tool" }> = {
            kind: "tool",
            id,
            name: str(block.name) ?? "Tool",
            input: obj(block.input) ?? {},
            status: "running",
          };
          this.tools.set(id, tool);
          this.items.push(tool);
        }
        this.activity = "tool";
      }
    }
  }

  private toolResults(message: Json, output?: Json) {
    const content = Array.isArray(message.content) ? message.content : [];
    // Edit / Write report the file's text before the change (Claude Code 2.1).
    const changed = output && str(output.filePath);
    const original = output && "originalFile" in output ? output.originalFile : undefined;
    for (const raw of content) {
      const block = obj(raw);
      if (block?.type !== "tool_result") continue;
      const tool = this.tools.get(str(block.tool_use_id) ?? "");
      if (!tool) continue;
      tool.result = resultText(block.content);
      tool.status = block.is_error ? "error" : "done";
      if (!block.is_error && changed && (typeof original === "string" || original === null))
        tool.fileChange = { path: changed, original };
      if (tool.approval?.state === "pending") tool.approval.state = "allowed";
    }
    if (this.activity !== "waiting") this.activity = "thinking";
  }

  private result(message: Json) {
    this.finishLive();
    for (const tool of this.tools.values()) if (tool.status === "running") tool.status = "done";
    const error = message.is_error ? str(message.result) || errorName(str(message.subtype)) : undefined;
    this.items.push({
      kind: "done",
      durationMs: typeof message.duration_ms === "number" ? message.duration_ms : 0,
      costUsd: typeof message.total_cost_usd === "number" ? message.total_cost_usd : undefined,
      turns: typeof message.num_turns === "number" ? message.num_turns : undefined,
      error,
    });
    this.sessionId = str(message.session_id) ?? this.sessionId;
    this.activity = "idle";
  }

  private controlRequest(requestId: string, request: Json) {
    if (request.subtype !== "can_use_tool") return;
    const id = str(request.tool_use_id) ?? `request-${requestId}`;
    let tool = this.tools.get(id);
    if (!tool) {
      tool = {
        kind: "tool",
        id,
        name: str(request.tool_name) ?? "Tool",
        input: obj(request.input) ?? {},
        status: "running",
      };
      this.tools.set(id, tool);
      this.finishLive();
      this.items.push(tool);
    }
    tool.approval = {
      requestId,
      reason: str(request.decision_reason) ?? (str(request.blocked_path) && `Outside the project: ${request.blocked_path}`),
      suggestions: Array.isArray(request.permission_suggestions)
        ? (request.permission_suggestions as PermissionSuggestion[])
        : [],
      state: "pending",
    };
    this.activity = "waiting";
  }
}

function errorName(subtype: string | undefined): string {
  switch (subtype) {
    case "error_max_turns":
      return "Stopped: too many turns.";
    case "error_max_budget_usd":
      return "Stopped: the budget ran out.";
    case "error_during_execution":
      return "Claude Code ran into an error.";
    default:
      return "Claude Code couldn't finish.";
  }
}
