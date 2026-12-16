import { Channel, invoke } from "@tauri-apps/api/core";
import { Transcript, type PermissionSuggestion } from "./transcript";

export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto";

export interface StartOptions {
  model: string;
  permissionMode: PermissionMode;
  appendSystemPrompt: string;
}

/** Sends lines to the running process (separate so tests can fake it). */
export interface AgentBackend {
  start(cwd: string | null, options: Record<string, unknown>, onLine: (line: string) => void): Promise<number>;
  send(id: number, line: string): Promise<void>;
  stop(id: number): Promise<void>;
}

export const tauriBackend: AgentBackend = {
  async start(cwd, options, onLine) {
    const channel = new Channel<string>();
    channel.onmessage = onLine;
    return invoke<number>("agent_start", { cwd, options, onLine: channel });
  },
  send: (id, line) => invoke("agent_send", { id, line }),
  stop: (id) => invoke("agent_stop", { id }),
};

/**
 * One conversation with Claude Code. The process starts with the first
 * message and stays up between turns; if it exits, the next message starts
 * it again with `--resume` so the conversation continues.
 */
export class AgentSession {
  readonly transcript = new Transcript();
  private id: number | null = null;
  private starting: Promise<number> | null = null;
  private requestCounter = 0;
  /** Set by stop(): the exit that follows is expected. */
  private stopping = false;

  constructor(
    private readonly backend: AgentBackend,
    private readonly options: () => StartOptions & { cwd: string | null },
    private readonly changed: () => void,
  ) {}

  get running() {
    return this.id !== null;
  }

  get busy() {
    return this.transcript.activity !== "idle";
  }

  /** Send a user message; `extra` is context the model sees but the transcript doesn't show. */
  async send(text: string, extra = "") {
    this.transcript.addUser(text);
    this.changed();
    try {
      const id = await this.ensureStarted();
      await this.write(id, {
        type: "user",
        message: { role: "user", content: extra ? `${text}\n\n${extra}` : text },
        parent_tool_use_id: null,
        session_id: this.transcript.sessionId ?? "",
      });
    } catch (err) {
      this.transcript.interrupted(String(err));
      this.changed();
    }
  }

  /** Answer a permission prompt. `always` also applies Claude Code's suggested rules. */
  async answer(requestId: string, allow: boolean, always = false) {
    const tool = this.transcript.pendingApprovals().find((t) => t.approval!.requestId === requestId);
    if (!tool || this.id === null) return;
    const suggestions: PermissionSuggestion[] = tool.approval!.suggestions;
    const response = allow
      ? { behavior: "allow", updatedInput: tool.input, ...(always && suggestions.length ? { updatedPermissions: suggestions } : {}), toolUseID: tool.id }
      : { behavior: "deny", message: "The user denied this action.", toolUseID: tool.id };
    this.transcript.answered(requestId, allow);
    this.changed();
    await this.write(this.id, { type: "control_response", response: { subtype: "success", request_id: requestId, response } });
  }

  /** Stop the current turn (the conversation stays). */
  async interrupt() {
    if (this.id === null) return;
    for (const tool of this.transcript.pendingApprovals()) await this.answer(tool.approval!.requestId, false);
    await this.control({ subtype: "interrupt" });
  }

  /** Change the permission mode of a running session (else it applies at the next start). */
  async setPermissionMode(mode: PermissionMode) {
    if (this.id !== null) await this.control({ subtype: "set_permission_mode", mode });
  }

  async setModel(model: string) {
    if (this.id !== null) await this.control({ subtype: "set_model", model: model || "default" });
  }

  /** End the process; the transcript stays (a new message resumes it). */
  async stop() {
    if (this.id === null) return;
    this.stopping = true;
    await this.backend.stop(this.id).catch(() => {});
  }

  private async control(request: Record<string, unknown>) {
    if (this.id === null) return;
    await this.write(this.id, { type: "control_request", request_id: `fe-${++this.requestCounter}`, request });
  }

  private async write(id: number, message: unknown) {
    await this.backend.send(id, JSON.stringify(message));
  }

  private ensureStarted(): Promise<number> {
    if (this.id !== null) return Promise.resolve(this.id);
    if (this.starting) return this.starting;
    const { cwd, model, permissionMode, appendSystemPrompt } = this.options();
    this.starting = this.backend
      .start(
        cwd,
        {
          model: model || null,
          permissionMode,
          resume: this.transcript.sessionId,
          appendSystemPrompt,
        },
        (line) => this.onLine(line),
      )
      .then((id) => {
        this.id = id;
        return id;
      })
      .finally(() => {
        this.starting = null;
      });
    return this.starting;
  }

  private onLine(line: string) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line);
    } catch {
      return; // not a protocol line
    }
    if (message.type === "_exit") return this.exited(message);
    if (message.type === "control_request") {
      const request = (message.request ?? {}) as Record<string, unknown>;
      // Only permission prompts are ours to answer; refuse the rest so nothing hangs.
      if (request.subtype !== "can_use_tool" && this.id !== null) {
        void this.write(this.id, {
          type: "control_response",
          response: { subtype: "error", request_id: message.request_id, error: "Not supported by Fractal Editor." },
        });
        return;
      }
    }
    this.transcript.apply(message);
    this.changed();
  }

  private exited(message: Record<string, unknown>) {
    this.id = null;
    const expected = this.stopping;
    this.stopping = false;
    if (this.transcript.activity !== "idle" || !expected) {
      const stderr = typeof message.stderr === "string" ? message.stderr.trim() : "";
      const code = message.code;
      const why = expected
        ? undefined
        : stderr
          ? `Claude Code stopped: ${lastLines(stderr)}`
          : code === 0 || code === null
            ? undefined
            : `Claude Code stopped (exit code ${code}).`;
      if (this.transcript.activity !== "idle" || why) this.transcript.interrupted(why);
    }
    this.changed();
  }
}

function lastLines(text: string, count = 6): string {
  return text.split("\n").slice(-count).join("\n");
}
