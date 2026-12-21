import { invoke } from "@tauri-apps/api/core";
import { AgentSession, tauriBackend, type AgentBackend, type PermissionMode } from "../agent/session";
import { Transcript, type Item } from "../agent/transcript";
import { renderMarkdown } from "../agent/markdown";
import { answersFor, choose, givenAnswers, questionsOf, typeOther, type Choice } from "../agent/questions";
import { icon, icons } from "./icons";
import { fileIcon } from "./fileicons";
import { isAbsolute, relativeTo } from "../paths";
import { insertMention, mentionAt } from "../agent/mentions";
import { DEFAULT_COMMANDS, commandAt, describeCommand, insertCommand, matchCommands } from "../agent/commands";
import { IMAGE_TYPES, MAX_IMAGES, dataOf, imageProblem, type Attachment } from "../agent/images";
import type { QuickOpenItem } from "./quickopen";

export interface EditorContext {
  /** Shown on the chip, e.g. "main.frc" or "main.frc:3-7". */
  label: string;
  /** Sent with the message (not shown in the transcript). */
  text: string;
}

export interface AgentPanelDeps {
  workspace(): string | null;
  /** Instructions added to Claude Code's system prompt. */
  systemPrompt(): string;
  context(): EditorContext | null;
  /** Save edited files so Claude reads what the user sees. */
  beforeSend(): Promise<void>;
  open(path: string, line?: number): void;
  openSettings(): void;
  /** The claudePath setting. */
  claudePath(): string;
  visibilityChanged(visible: boolean): void;
  /** Claude changed a file; `original` is its text before (null: it created it). */
  fileEdited?(path: string, original: string | null): void;
  /** Files to offer for an @-mention before anything is typed (recent ones). */
  fileSuggestions?(): QuickOpenItem[];
  backend?: AgentBackend;
}

type ToolItem = Extract<Item, { kind: "tool" }>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const MODE_KEY = "agentMode";
const MODEL_KEY = "agentModel";
const CONTEXT_KEY = "agentContext";
const WIDTH_KEY = "agentWidth";
const OPEN_KEY = "agentOpen";
/** Save this long after the last change (and at the end of every turn). */
const SAVE_DELAY_MS = 800;

interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
}

/**
 * The agent panel on the right: a conversation with Claude Code about the
 * open project. Messages go to an AgentSession; the transcript re-renders
 * from its items, reusing elements for items that haven't changed.
 */
export class AgentPanel {
  private session!: AgentSession;
  private readonly el = $("agent-panel");
  private readonly scroll = $("agent-scroll");
  private readonly list = $("agent-transcript");
  private readonly input = $<HTMLTextAreaElement>("agent-input");
  private readonly sendButton = $<HTMLButtonElement>("agent-send");
  private readonly status = $("agent-status");
  private readonly mode = $<HTMLSelectElement>("agent-mode");
  private readonly model = $<HTMLSelectElement>("agent-model");
  private readonly chip = $<HTMLButtonElement>("agent-context");
  private readonly title = $("agent-title");
  /** Rendered elements by item, with the signature they were built from. */
  private rendered = new WeakMap<Item, { sig: string; el: HTMLElement }>();
  /** Choices so far on Claude's open questions, by request (kept across re-renders). */
  private choices = new Map<string, Choice[]>();
  private problem: string | null = null;
  private checked = false;
  private includeContext = localStorage.getItem(CONTEXT_KEY) !== "off";
  private lastVersion = -1;
  /** Key of the saved conversation (ours, not Claude Code's session id). */
  private conversationId: string = crypto.randomUUID();
  /** The folder the conversation belongs to (set when it starts). */
  private conversationWorkspace: string | null = null;
  private saveTimer: number | undefined;
  /** Context for a message put in the input by ask() while Claude was busy. */
  private pending: { text: string; context: string } | null = null;
  private savedVersion = -1;
  private readonly historyList = $("agent-history-list");
  /** The @-mention list over the message field. */
  private readonly mentions = document.createElement("div");
  /** What the list offers: each puts itself into the message. */
  private mentionItems: ((text: string, caret: number) => { text: string; caret: number })[] = [];
  private mentionSelected = 0;
  private mentionSeq = 0;
  private rememberedCommands: string[] | null = null;
  /** Images to send with the next message. */
  private attachments: Attachment[] = [];
  private readonly attachmentsRow = document.createElement("div");
  private attachmentError: number | undefined;

  constructor(private readonly deps: AgentPanelDeps) {
    this.newSession();
    $("agent-history").innerHTML = icons.clock;
    $("agent-history").addEventListener("click", (e) => {
      e.stopPropagation();
      void this.toggleHistory();
    });
    document.addEventListener("click", (e) => {
      if (!this.historyList.hidden && !this.historyList.contains(e.target as Node)) this.historyList.hidden = true;
    });
    $("agent-new").innerHTML = icons.compose;
    $("agent-close").innerHTML = icons.close;
    $("agent-new").addEventListener("click", () => void this.newConversation());
    $("agent-close").addEventListener("click", () => this.toggle(false));

    this.mode.value = localStorage.getItem(MODE_KEY) ?? "default";
    this.model.value = localStorage.getItem(MODEL_KEY) ?? "";
    this.mode.addEventListener("change", () => {
      localStorage.setItem(MODE_KEY, this.mode.value);
      void this.session.setPermissionMode(this.mode.value as PermissionMode);
    });
    this.model.addEventListener("change", () => {
      localStorage.setItem(MODEL_KEY, this.model.value);
      void this.session.setModel(this.model.value);
      this.renderTitle();
    });

    this.chip.addEventListener("click", () => {
      this.includeContext = !this.includeContext;
      localStorage.setItem(CONTEXT_KEY, this.includeContext ? "on" : "off");
      this.updateContext();
    });

    this.input.addEventListener("input", () => {
      this.autosize();
      void this.updateMentions();
    });
    this.initMentions();
    this.initAttachments();
    this.input.addEventListener("keydown", (e) => {
      if (this.mentionKey(e)) return;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.submit();
      } else if (e.key === "Escape" && this.session.busy) {
        e.preventDefault();
        void this.session.interrupt();
      }
    });
    this.sendButton.addEventListener("click", () => {
      if (this.session.busy) void this.session.interrupt();
      else void this.submit();
    });

    this.initResizer();
    this.render();
  }

  /** Reopen if it was open last time (call once settings are loaded). */
  restoreVisibility() {
    if (localStorage.getItem(OPEN_KEY) === "1") this.toggle(true);
  }

  get visible() {
    return !this.el.hidden;
  }

  toggle(show = !this.visible) {
    this.el.hidden = !show;
    localStorage.setItem(OPEN_KEY, show ? "1" : "0");
    this.deps.visibilityChanged(show);
    if (show) {
      void this.check();
      this.updateContext();
      this.input.focus();
    }
  }

  /** Focus the message field, opening the panel if needed. */
  focus() {
    if (!this.visible) this.toggle(true);
    else this.input.focus();
  }

  /** Re-read the chip (the active file or selection changed). */
  updateContext() {
    const context = this.visible ? this.deps.context() : null;
    this.chip.hidden = !context;
    if (!context) return;
    this.chip.replaceChildren(fileIcon(context.label.replace(/:.*$/, "")), context.label);
    this.chip.classList.toggle("off", !this.includeContext);
    this.chip.title = this.includeContext
      ? "Claude sees this file and selection — click to leave it out"
      : "Not sent — click to include the open file and selection";
  }

  /** Stop Claude Code and save (app quit). */
  async shutdown() {
    await this.leave();
  }

  /**
   * The folder changed (also at startup): put the old folder's conversation
   * away and bring back the newest one for `workspace`.
   */
  async workspaceChanged() {
    await this.leave();
    this.historyList.hidden = true;
    this.conversationId = crypto.randomUUID();
    this.newSession();
    await this.restoreLatest();
    this.render();
  }

  private newSession(transcript?: Transcript) {
    this.session = new AgentSession(
      this.deps.backend ?? tauriBackend,
      () => ({
        cwd: this.conversationWorkspace,
        model: this.model.value,
        permissionMode: this.mode.value as PermissionMode,
        appendSystemPrompt: this.deps.systemPrompt(),
      }),
      () => this.changed(),
      transcript,
    );
    this.rendered = new WeakMap();
    this.lastVersion = -1;
    this.savedVersion = this.session.transcript.version;
    this.conversationWorkspace = this.deps.workspace();
  }

  private changed() {
    this.render();
    this.scheduleSave();
    this.reportEdits();
  }

  /** Tools whose file edit was already handed to the editor. */
  private reportedEdits = new WeakSet<object>();

  private reportEdits() {
    for (const item of this.session.transcript.items) {
      if (item.kind !== "tool" || !item.fileChange || this.reportedEdits.has(item)) continue;
      this.reportedEdits.add(item);
      this.deps.fileEdited?.(item.fileChange.path, item.fileChange.original);
    }
  }

  private async newConversation() {
    await this.leave();
    this.conversationId = crypto.randomUUID();
    this.newSession();
    this.render();
    this.input.focus();
  }

  /** Stop the current conversation's process and save it. */
  private async leave() {
    await this.session.stop();
    await this.save();
  }

  // ---------- Saving and history ----------

  private scheduleSave() {
    window.clearTimeout(this.saveTimer);
    const t = this.session.transcript;
    // The end of a turn is saved at once; streaming is saved after a pause.
    this.saveTimer = window.setTimeout(() => void this.save(), t.activity === "idle" ? 0 : SAVE_DELAY_MS);
  }

  /** Write the conversation to disk if it changed (empty ones aren't kept). */
  async save() {
    window.clearTimeout(this.saveTimer);
    const t = this.session.transcript;
    if (!t.items.length || t.version === this.savedVersion) return;
    this.savedVersion = t.version;
    await invoke("conversation_save", {
      id: this.conversationId,
      workspace: this.conversationWorkspace,
      title: t.title,
      data: JSON.stringify(t.snapshot()),
    }).catch((e) => console.warn("Couldn't save the conversation:", e));
  }

  /** Show a saved conversation (Claude Code resumes it with the next message). */
  private async openConversation(id: string) {
    const data = await invoke<string | null>("conversation_load", { id }).catch(() => null);
    if (data === null) return;
    await this.leave();
    this.conversationId = id;
    this.newSession(Transcript.restore(JSON.parse(data)));
    this.render();
    this.scroll.scrollTop = this.scroll.scrollHeight;
  }

  private async listConversations(): Promise<ConversationSummary[]> {
    return invoke<ConversationSummary[]>("conversations_list", { workspace: this.deps.workspace() }).catch(() => []);
  }

  private async toggleHistory() {
    if (!this.historyList.hidden) {
      this.historyList.hidden = true;
      return;
    }
    await this.save();
    const list = await this.listConversations();
    this.historyList.replaceChildren();
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No saved conversations for this folder.";
      this.historyList.append(empty);
    }
    for (const c of list) {
      const row = document.createElement("div");
      row.className = "row" + (c.id === this.conversationId ? " current" : "");
      row.dataset.id = c.id;
      const title = document.createElement("span");
      title.className = "title";
      title.textContent = c.title;
      const when = document.createElement("span");
      when.className = "when";
      when.textContent = ago(c.updatedAt);
      when.title = new Date(c.updatedAt).toLocaleString();
      const remove = document.createElement("button");
      remove.className = "remove";
      remove.title = "Delete Conversation";
      remove.innerHTML = icons.close;
      remove.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.deleteConversation(c.id, row);
      });
      row.append(title, when, remove);
      row.addEventListener("click", () => {
        this.historyList.hidden = true;
        if (c.id !== this.conversationId) void this.openConversation(c.id);
      });
      this.historyList.append(row);
    }
    this.historyList.hidden = false;
  }

  private async deleteConversation(id: string, row: HTMLElement) {
    await invoke("conversation_delete", { id }).catch(() => {});
    row.remove();
    if (id === this.conversationId) {
      await this.session.stop();
      this.conversationId = crypto.randomUUID();
      this.newSession();
      this.render();
    }
    if (!this.historyList.querySelector(".row")) this.historyList.hidden = true;
  }

  /** Show the most recent conversation for the current folder, if any. */
  private async restoreLatest() {
    const [latest] = await this.listConversations();
    if (latest) await this.openConversation(latest.id);
  }

  private async check() {
    if (this.checked) return;
    this.checked = true;
    const info = await invoke<{ path: string | null; problem: string | null }>("agent_find", {
      setting: this.deps.claudePath(),
    }).catch((e) => ({ path: null, problem: String(e) }));
    this.problem = info.problem;
    this.render();
  }

  /** The claude path setting changed: look again. */
  recheck() {
    this.checked = false;
    if (this.visible) void this.check();
  }

  /**
   * Send `text` with `context` (e.g. "Fix with Claude"), opening the panel.
   * While Claude is busy, the message waits in the input for the user to send.
   */
  async ask(text: string, context: string) {
    this.toggle(true);
    if (this.session.busy) {
      this.pending = { text, context };
      this.input.value = text;
      this.autosize();
      this.input.focus();
      return;
    }
    await this.send(text, context);
  }

  private async submit() {
    const text = this.input.value.trim();
    if ((!text && !this.attachments.length) || this.session.busy) return;
    const pending = this.pending?.text === text ? this.pending.context : null;
    const context = pending ?? (this.includeContext ? this.deps.context()?.text ?? "" : "");
    if (await this.send(text, context, this.attachments)) {
      this.pending = null;
      this.input.value = "";
      this.attachments = [];
      this.renderAttachments();
      this.autosize();
    }
  }

  /** Whether it was sent (not when Claude Code can't be started). */
  private async send(text: string, context: string, images: Attachment[] = []): Promise<boolean> {
    if (this.problem) {
      this.checked = false;
      await this.check();
      if (this.problem) return false;
    }
    await this.deps.beforeSend().catch(() => {});
    await this.session.send(text, context, images);
    return true;
  }

  // ---------- Images ----------

  /** The attach button, pasting images, and the row of thumbnails over the field. */
  private initAttachments() {
    this.attachmentsRow.id = "agent-attachments";
    this.attachmentsRow.hidden = true;
    this.input.before(this.attachmentsRow);
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = IMAGE_TYPES.join(",");
    picker.multiple = true;
    picker.hidden = true;
    picker.addEventListener("change", () => {
      void this.attachFiles([...(picker.files ?? [])]);
      picker.value = "";
    });
    const button = document.createElement("button");
    button.id = "agent-attach";
    button.className = "tool-button";
    button.title = "Attach Images (or paste them, or drop them here)";
    button.innerHTML = icons.image;
    button.addEventListener("click", () => picker.click());
    this.chip.after(button, picker);
    this.input.addEventListener("paste", (e) => {
      const files = [...(e.clipboardData?.items ?? [])]
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => !!file);
      if (!files.length) return;
      e.preventDefault();
      void this.attachFiles(files);
    });
  }

  /** Whether the point (in the page) is over the panel, for files dragged from outside. */
  contains(x: number, y: number): boolean {
    if (!this.visible) return false;
    const r = this.el.getBoundingClientRect();
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  }

  /** Show that files can be dropped on the message field. */
  setDropTarget(on: boolean) {
    $("agent-card").classList.toggle("drop-target", on);
  }

  /** Images dropped on the panel (paths from the OS): attach them. */
  async attachPaths(paths: string[]) {
    for (const path of paths) {
      const image = await invoke<{ mediaType: string; data: string }>("agent_read_image", { path }).catch((err) => {
        this.attachmentProblem(String(err));
        return null;
      });
      if (image) await this.attach(image.mediaType, image.data, path.split(/[\\/]/).pop() ?? "");
    }
    this.input.focus();
  }

  private async attachFiles(files: File[]) {
    for (const file of files) {
      const problem = imageProblem(file.name, file.type, file.size);
      if (problem) {
        this.attachmentProblem(problem);
        continue;
      }
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      }).catch(() => null);
      if (url) await this.attach(file.type, dataOf(url), file.name || "Pasted image");
    }
    this.input.focus();
  }

  private async attach(mediaType: string, data: string, name: string) {
    if (this.attachments.length >= MAX_IMAGES) return this.attachmentProblem(`At most ${MAX_IMAGES} images go with a message.`);
    const thumb = await thumbnail(`data:${mediaType};base64,${data}`).catch(() => null);
    if (!thumb) return this.attachmentProblem(`${name || "The image"} couldn't be read as an image.`);
    this.attachments.push({ mediaType, data, thumb, name });
    this.renderAttachments();
  }

  private renderAttachments() {
    this.attachmentsRow.replaceChildren(
      ...this.attachments.map((image, i) => {
        const item = document.createElement("div");
        item.className = "attachment";
        item.title = image.name;
        const img = document.createElement("img");
        img.src = image.thumb;
        img.alt = image.name;
        const remove = document.createElement("button");
        remove.className = "remove";
        remove.title = "Remove";
        remove.innerHTML = icons.close;
        remove.addEventListener("click", () => {
          this.attachments.splice(i, 1);
          this.renderAttachments();
          this.input.focus();
        });
        item.append(img, remove);
        return item;
      }),
    );
    this.attachmentsRow.hidden = !this.attachments.length;
  }

  /** Say briefly, over the field, why an image wasn't attached. */
  private attachmentProblem(message: string) {
    window.clearTimeout(this.attachmentError);
    this.attachmentsRow.querySelector(".problem")?.remove();
    const problem = document.createElement("div");
    problem.className = "problem";
    problem.textContent = message;
    this.attachmentsRow.append(problem);
    this.attachmentsRow.hidden = false;
    this.attachmentError = window.setTimeout(() => {
      problem.remove();
      this.attachmentsRow.hidden = !this.attachments.length;
    }, 5000);
  }

  /** The list of files for an @-mention, above the message field. */
  private initMentions() {
    this.mentions.id = "agent-mentions";
    this.mentions.setAttribute("role", "listbox");
    this.mentions.hidden = true;
    $("agent-composer").append(this.mentions);
    // Keep the focus in the field when a file is clicked.
    this.mentions.addEventListener("mousedown", (e) => e.preventDefault());
    this.mentions.addEventListener("click", (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
      if (row) this.chooseMention(Number(row.dataset.index));
    });
    this.input.addEventListener("blur", () => this.hideMentions());
    this.input.addEventListener("click", () => void this.updateMentions());
    this.input.addEventListener("keyup", (e) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) void this.updateMentions();
    });
  }

  /**
   * Show what fits what's being typed: files for an @-mention, commands
   * for a `/` at the start (or hide the list).
   */
  private async updateMentions() {
    const caret = this.input.selectionStart;
    const value = this.input.value;
    const collapsed = caret === this.input.selectionEnd;
    const command = collapsed ? commandAt(value, caret) : null;
    const at = collapsed && !command ? mentionAt(value, caret) : null;
    const seq = ++this.mentionSeq;
    if (command) {
      const names = matchCommands(this.slashCommands(), command.query);
      this.showSuggestions(
        names.map((name) => ({
          name: `/${name}`,
          detail: describeCommand(name),
          insert: (text: string, at: number) => insertCommand(text, at, name),
        })),
        "No matching commands",
      );
      return;
    }
    if (!at) return this.hideMentions();
    const items = at.query
      ? await invoke<QuickOpenItem[]>("quick_open", { query: at.query, limit: 8 }).catch(() => [])
      : (this.deps.fileSuggestions?.() ?? []).filter((item) => !item.symbol).slice(0, 8);
    if (seq !== this.mentionSeq) return; // typed on meanwhile
    this.showSuggestions(
      items.map((item) => {
        const parts = item.relative.split(/[\\/]/);
        const name = parts.pop() ?? item.relative;
        return {
          name,
          detail: parts.join("/"),
          icon: fileIcon(name),
          title: item.path,
          insert: (text: string, at: number) => insertMention(text, at, item.relative),
        };
      }),
      at.query ? "No matching files" : "Type to find a file",
    );
  }

  private commandsKey = () => `fractal.agent.commands:${this.deps.workspace() ?? ""}`;

  /** The commands to offer: those Claude Code listed for this folder last (remembered), or a few built-in ones. */
  private slashCommands(): string[] {
    const listed = this.session.transcript.slashCommands;
    if (listed.length) return listed;
    try {
      const saved = JSON.parse(localStorage.getItem(this.commandsKey()) ?? "null");
      if (Array.isArray(saved) && saved.length) return saved;
    } catch {
      // not saved yet
    }
    return DEFAULT_COMMANDS;
  }

  private showSuggestions(
    items: { name: string; detail: string; icon?: HTMLElement; title?: string; insert: (text: string, caret: number) => { text: string; caret: number } }[],
    empty: string,
  ) {
    this.mentionItems = items.map((item) => item.insert);
    this.mentionSelected = 0;
    if (!items.length) {
      this.mentions.replaceChildren(Object.assign(document.createElement("div"), { className: "empty", textContent: empty }));
      this.mentions.hidden = false;
      return;
    }
    this.mentions.replaceChildren(
      ...items.map((item, i) => {
        const row = document.createElement("div");
        row.className = "row";
        row.dataset.index = String(i);
        row.setAttribute("role", "option");
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = item.name;
        const detail = document.createElement("span");
        detail.className = "dir";
        detail.textContent = item.detail;
        if (item.icon) row.append(item.icon);
        row.append(name, detail);
        if (item.title) row.title = item.title;
        return row;
      }),
    );
    this.mentions.hidden = false;
    this.showMentionSelection();
  }

  private showMentionSelection() {
    this.mentions.querySelectorAll<HTMLElement>(".row").forEach((row, i) => {
      const on = i === this.mentionSelected;
      row.classList.toggle("selected", on);
      row.setAttribute("aria-selected", String(on));
      if (on) row.scrollIntoView({ block: "nearest" });
    });
  }

  /** Arrows, Enter / Tab and Esc while the list is open; true if handled. */
  private mentionKey(e: KeyboardEvent): boolean {
    if (this.mentions.hidden || e.isComposing) return false;
    const count = this.mentionItems.length;
    if (e.key === "Escape") this.hideMentions();
    else if (!count) return false;
    else if (e.key === "ArrowDown") this.mentionSelected = (this.mentionSelected + 1) % count;
    else if (e.key === "ArrowUp") this.mentionSelected = (this.mentionSelected + count - 1) % count;
    else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") this.chooseMention(this.mentionSelected);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    if (!this.mentions.hidden) this.showMentionSelection();
    return true;
  }

  private chooseMention(index: number) {
    const insert = this.mentionItems[index];
    if (!insert) return;
    const { text, caret } = insert(this.input.value, this.input.selectionStart);
    this.input.value = text;
    this.input.setSelectionRange(caret, caret);
    this.hideMentions();
    this.autosize();
    this.input.focus();
  }

  private hideMentions() {
    this.mentionSeq++;
    this.mentions.hidden = true;
    this.mentionItems = [];
  }

  private autosize() {
    this.input.style.height = "auto";
    this.input.style.height = `${Math.min(this.input.scrollHeight, 180)}px`;
  }

  private renderTitle() {
    const model = this.session.transcript.model;
    const chosen = this.model.selectedOptions[0]?.textContent ?? "";
    const label = this.model.value ? chosen : model ? prettyModel(model) : "";
    this.title.replaceChildren(icon("sparkle"), "Claude");
    if (label) {
      const span = document.createElement("span");
      span.className = "model";
      span.textContent = label;
      this.title.append(span);
    }
  }

  // ---------- Rendering ----------

  private render() {
    const t = this.session.transcript;
    // Remember the commands Claude Code listed, for the next conversation here.
    if (t.slashCommands.length && t.slashCommands !== this.rememberedCommands) {
      this.rememberedCommands = t.slashCommands;
      localStorage.setItem(this.commandsKey(), JSON.stringify(t.slashCommands));
    }
    const busy = this.session.busy;
    this.sendButton.innerHTML = busy ? icons.stopCircle : icons.send;
    this.sendButton.classList.toggle("stop", busy);
    this.sendButton.title = busy ? "Stop (Esc)" : "Send (⏎)";
    this.renderTitle();

    const activity = t.activity;
    this.status.hidden = activity === "idle";
    this.status.classList.toggle("waiting", activity === "waiting");
    this.status.textContent =
      activity === "starting"
        ? "Starting Claude Code…"
        : activity === "waiting"
          ? t.pendingApprovals().every((tool) => tool.name === "AskUserQuestion")
            ? "Claude has a question"
            : "Waiting for your approval"
          : activity === "writing"
            ? "Writing…"
            : activity === "tool"
              ? "Working…"
              : "Thinking…";

    if (t.version === this.lastVersion && this.list.childElementCount) return;
    this.lastVersion = t.version;

    const nearBottom = this.scroll.scrollHeight - this.scroll.scrollTop - this.scroll.clientHeight < 60;
    if (!t.items.length) {
      this.list.replaceChildren(this.emptyState());
      return;
    }
    const children = t.items.map((item) => {
      const sig = signature(item);
      const cached = this.rendered.get(item);
      if (cached && cached.sig === sig) return cached.el;
      const el = this.renderItem(item, cached?.el);
      this.rendered.set(item, { sig, el });
      return el;
    });
    // Replace only what changed (keeps <details> open state and selections).
    children.forEach((el, i) => {
      if (this.list.children[i] !== el) this.list.insertBefore(el, this.list.children[i] ?? null);
    });
    while (this.list.children.length > children.length) this.list.lastElementChild!.remove();
    if (nearBottom || t.activity === "waiting") this.scroll.scrollTop = this.scroll.scrollHeight;
  }

  private emptyState(): HTMLElement {
    const box = document.createElement("div");
    box.className = "agent-empty";
    box.append(icon("sparkle"));
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = "Claude Code";
    box.append(title);
    if (this.problem) {
      const problem = document.createElement("div");
      problem.className = "problem";
      problem.append(renderMarkdown(this.problem));
      const settings = document.createElement("button");
      settings.textContent = "Open Settings…";
      settings.addEventListener("click", () => this.deps.openSettings());
      box.append(problem, settings);
    } else {
      const hint = document.createElement("div");
      hint.textContent = this.deps.workspace()
        ? "Ask Claude to explain, write or fix code in this project. It can read and edit files and run commands — you approve each change."
        : "Open a folder to let Claude work on a project. It can read and edit files and run commands — you approve each change.";
      box.append(hint);
    }
    return box;
  }

  private renderItem(item: Item, previous?: HTMLElement): HTMLElement {
    switch (item.kind) {
      case "user": {
        const el = document.createElement("div");
        el.className = "agent-user";
        el.textContent = item.text;
        if (item.images?.length) {
          const thumbs = document.createElement("div");
          thumbs.className = "thumbs" + (item.text ? "" : " alone");
          for (const src of item.images) {
            const img = document.createElement("img");
            img.src = src;
            img.alt = "Image";
            thumbs.append(img);
          }
          el.prepend(thumbs);
        }
        return el;
      }
      case "text": {
        const el = document.createElement("div");
        el.className = "agent-text" + (item.streaming ? " streaming" : "");
        el.append(renderMarkdown(item.text, { openLink: (href) => this.openLink(href) }));
        return el;
      }
      case "notice": {
        const el = document.createElement("div");
        el.className = `agent-notice ${item.tone}`;
        el.textContent = item.text;
        return el;
      }
      case "done": {
        const el = document.createElement("div");
        el.className = "agent-done" + (item.error ? " error" : "");
        el.textContent = item.error ?? `Done in ${duration(item.durationMs)}`;
        if (item.costUsd !== undefined) el.title = `${item.turns ?? "?"} turns · API cost $${item.costUsd.toFixed(4)}`;
        return el;
      }
      case "tool":
        return this.renderTool(item, previous);
    }
  }

  private renderTool(tool: ToolItem, previous?: HTMLElement): HTMLElement {
    const el = document.createElement("details");
    const waiting = tool.approval?.state === "pending";
    el.className = `agent-tool ${tool.status}` + (waiting ? " waiting" : "");
    // Keep a row the user opened open; open rows that need an answer.
    el.open =
      waiting || (previous instanceof HTMLDetailsElement && previous.open) || tool.name === "ExitPlanMode" || tool.name === "AskUserQuestion";

    const summary = document.createElement("summary");
    const status = document.createElement("span");
    status.className = "status";
    if (tool.status === "done") status.append(icon("check"));
    if (tool.status === "error") status.append(icon("close"));
    const { verb, what, mono, path } = describe(tool, this.deps.workspace());
    const verbEl = document.createElement("span");
    verbEl.className = "verb";
    verbEl.textContent = verb;
    const whatEl = document.createElement("span");
    whatEl.className = "what" + (mono ? " mono" : "");
    if (path) {
      const a = document.createElement("a");
      a.href = "#";
      a.textContent = what;
      a.title = path;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.deps.open(path);
      });
      whatEl.append(a);
    } else {
      whatEl.textContent = what;
      whatEl.title = what;
    }
    const chevron = icon("chevron", "chevron-mark");
    chevron.style.width = chevron.style.height = "10px";
    summary.append(status, verbEl, whatEl, chevron);
    el.append(summary);

    if (tool.name === "AskUserQuestion") {
      el.append(this.questions(tool, waiting));
      return el;
    }
    if (tool.name === "TodoWrite") el.append(todos(tool.input));
    el.append(this.toolBody(tool));
    if (waiting) el.append(this.approval(tool));
    return el;
  }

  /**
   * Claude's questions: while waiting, each with its options (one, or any
   * number for multiple choice) and a field for an answer of one's own;
   * afterwards, the answers given.
   */
  private questions(tool: ToolItem, waiting: boolean): HTMLElement {
    const questions = questionsOf(tool.input);
    const box = document.createElement("div");
    box.className = "agent-questions";
    if (!waiting) {
      const answers = givenAnswers(tool.input);
      for (const q of questions) {
        const row = document.createElement("div");
        row.className = "answered";
        const question = document.createElement("div");
        question.className = "question";
        question.textContent = q.question;
        const answer = document.createElement("div");
        answer.className = "answer";
        answer.textContent = answers[q.question] ?? (tool.approval?.state === "denied" ? "Not answered" : "…");
        row.append(question, answer);
        box.append(row);
      }
      return box;
    }
    const requestId = tool.approval!.requestId;
    const choices = this.choices.get(requestId) ?? questions.map(() => ({ chosen: [], other: "" }));
    this.choices.set(requestId, choices);
    const send = document.createElement("button");
    const refresh = () => {
      send.disabled = answersFor(questions, choices) === null;
    };
    questions.forEach((q, i) => {
      const card = document.createElement("div");
      card.className = "agent-question";
      if (q.header) {
        const header = document.createElement("span");
        header.className = "header";
        header.textContent = q.header;
        card.append(header);
      }
      const text = document.createElement("div");
      text.className = "question";
      text.textContent = q.question;
      card.append(text);
      if (q.multiSelect) {
        const hint = document.createElement("div");
        hint.className = "hint";
        hint.textContent = "Choose any number.";
        card.append(hint);
      }
      const list = document.createElement("div");
      list.className = "options";
      list.setAttribute("role", q.multiSelect ? "group" : "radiogroup");
      const buttons: HTMLButtonElement[] = [];
      const other = document.createElement("input");
      const show = () => {
        buttons.forEach((b, n) => {
          const on = choices[i].chosen.includes(q.options[n].label);
          b.classList.toggle("chosen", on);
          b.setAttribute("aria-checked", String(on));
        });
        other.value = choices[i].other;
        refresh();
      };
      for (const option of q.options) {
        const b = document.createElement("button");
        b.className = "option" + (q.multiSelect ? " multi" : "");
        b.setAttribute("role", q.multiSelect ? "checkbox" : "radio");
        const label = document.createElement("span");
        label.className = "label";
        label.textContent = option.label;
        b.append(label);
        if (option.description) {
          const description = document.createElement("span");
          description.className = "description";
          description.textContent = option.description;
          b.append(description);
        }
        b.addEventListener("click", (e) => {
          e.preventDefault();
          choices[i] = choose(q, choices[i], option.label);
          show();
        });
        buttons.push(b);
        list.append(b);
      }
      other.type = "text";
      other.className = "other";
      other.placeholder = "Other…";
      other.setAttribute("aria-label", `Your own answer to: ${q.question}`);
      other.addEventListener("input", () => {
        choices[i] = typeOther(q, choices[i], other.value);
        const caret = other.selectionStart;
        show();
        other.setSelectionRange(caret, caret);
      });
      other.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !send.disabled) {
          e.preventDefault();
          send.click();
        }
      });
      list.append(other);
      card.append(list);
      box.append(card);
      show();
    });
    const buttons = document.createElement("div");
    buttons.className = "buttons";
    const skip = document.createElement("button");
    skip.textContent = "Skip";
    skip.title = "Don't answer; Claude carries on without";
    skip.addEventListener("click", (e) => {
      e.preventDefault();
      this.choices.delete(requestId);
      void this.session.answer(requestId, false);
    });
    send.textContent = questions.length > 1 ? "Send Answers" : "Send Answer";
    send.className = "primary";
    send.addEventListener("click", (e) => {
      e.preventDefault();
      const answers = answersFor(questions, choices);
      if (!answers) return;
      this.choices.delete(requestId);
      void this.session.answerQuestions(requestId, answers);
    });
    buttons.append(skip, send);
    box.append(buttons);
    refresh();
    return box;
  }

  private toolBody(tool: ToolItem): HTMLElement {
    const body = document.createElement("div");
    body.className = "body";
    const input = tool.input;
    const block = (text: string, className = "block") => {
      const pre = document.createElement("pre");
      pre.className = className;
      pre.textContent = clip(text);
      return pre;
    };
    const label = (text: string) => {
      const span = document.createElement("div");
      span.className = "label";
      span.textContent = text;
      return span;
    };
    switch (tool.name) {
      case "Bash":
        body.append(block(`$ ${String(input.command ?? "")}`));
        if (input.description) body.prepend(label(String(input.description)));
        break;
      case "Edit":
        body.append(diff(String(input.old_string ?? ""), String(input.new_string ?? "")));
        break;
      case "MultiEdit":
        for (const edit of (input.edits as { old_string?: string; new_string?: string }[]) ?? [])
          body.append(diff(String(edit.old_string ?? ""), String(edit.new_string ?? "")));
        break;
      case "Write":
        body.append(block(String(input.content ?? "")));
        break;
      case "ExitPlanMode": {
        const plan = renderMarkdown(String(input.plan ?? ""), { openLink: (h) => this.openLink(h) });
        plan.classList.add("agent-text");
        body.append(plan);
        break;
      }
      case "TodoWrite":
        break;
      default:
        if (Object.keys(input).length) body.append(block(JSON.stringify(input, null, 2)));
    }
    const showResult = tool.result && !["Edit", "MultiEdit", "Write", "TodoWrite", "ExitPlanMode"].includes(tool.name);
    if (showResult || (tool.status === "error" && tool.result)) {
      body.append(label(tool.status === "error" ? "Error" : "Output"), block(tool.result!));
    }
    return body;
  }

  private approval(tool: ToolItem): HTMLElement {
    const approval = tool.approval!;
    const box = document.createElement("div");
    box.className = "agent-approval";
    const question = document.createElement("div");
    question.className = "question";
    const plan = tool.name === "ExitPlanMode";
    question.textContent = plan ? "Start working on this plan?" : `Allow Claude to ${askVerb(tool)}?`;
    box.append(question);
    if (approval.reason) {
      const reason = document.createElement("div");
      reason.className = "reason";
      reason.textContent = approval.reason;
      box.append(reason);
    }
    const buttons = document.createElement("div");
    buttons.className = "buttons";
    const button = (text: string, onClick: () => void, primary = false) => {
      const b = document.createElement("button");
      b.textContent = text;
      if (primary) b.className = "primary";
      b.addEventListener("click", (e) => {
        e.preventDefault();
        onClick();
      });
      buttons.append(b);
      return b;
    };
    button(plan ? "Keep Planning" : "Deny", () => void this.session.answer(approval.requestId, false));
    if (approval.suggestions.length && !plan)
      button("Always Allow", () => void this.session.answer(approval.requestId, true, true)).title =
        "Allow this and similar actions for the rest of the conversation";
    button(plan ? "Approve" : "Allow", () => void this.session.answer(approval.requestId, true), true);
    box.append(buttons);
    return box;
  }

  private openLink(href: string) {
    const match = /^(?:file:\/\/)?([^#?]+?)(?::(\d+))?(?:#L(\d+))?$/.exec(href);
    if (!match || /^[a-z]+:\/\//i.test(href.replace(/^file:\/\//, ""))) return;
    const workspace = this.deps.workspace();
    const path = isAbsolute(match[1]) || !workspace ? match[1] : `${workspace}/${match[1]}`;
    const line = Number(match[2] ?? match[3]) || undefined;
    this.deps.open(path, line);
  }

  private initResizer() {
    const resizer = $("agent-resizer");
    const setWidth = (w: number) => {
      const width = Math.round(Math.min(Math.max(w, 280), Math.max(320, window.innerWidth * 0.6)));
      document.getElementById("app")!.style.setProperty("--agent-width", `${width}px`);
      return width;
    };
    setWidth(Number(localStorage.getItem(WIDTH_KEY)) || 380);
    resizer.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      resizer.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => localStorage.setItem(WIDTH_KEY, String(setWidth(window.innerWidth - ev.clientX)));
      const up = () => {
        resizer.removeEventListener("pointermove", move);
        resizer.removeEventListener("pointerup", up);
      };
      resizer.addEventListener("pointermove", move);
      resizer.addEventListener("pointerup", up);
    });
  }
}

// ---------- Helpers ----------

/** A small copy of an image (a data: URL) for the composer and the transcript. */
async function thumbnail(url: string, size = 160): Promise<string> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const scale = Math.min(1, size / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Everything that affects how an item looks (re-render when it changes). */
function signature(item: Item): string {
  switch (item.kind) {
    case "text":
      return `${item.streaming}:${item.text.length}`;
    case "tool":
      return `${item.status}:${item.approval?.state ?? ""}:${item.result?.length ?? -1}:${JSON.stringify(item.input).length}`;
    default:
      return "static";
  }
}

function relative(path: string, workspace: string | null): string {
  return relativeTo(path, workspace) ?? path;
}

/** One-line summary of a tool call: a verb and what it acts on. */
export function describe(
  tool: { name: string; input: Record<string, unknown> },
  workspace: string | null,
): { verb: string; what: string; mono?: boolean; path?: string } {
  const input = tool.input;
  const file = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : null;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  switch (tool.name) {
    case "Read":
      return { verb: "Read", what: file ? relative(file, workspace) : "", path: file ?? undefined };
    case "Edit":
    case "MultiEdit":
      return { verb: "Edit", what: file ? relative(file, workspace) : "", path: file ?? undefined };
    case "Write":
      return { verb: "Write", what: file ? relative(file, workspace) : "", path: file ?? undefined };
    case "NotebookEdit":
      return { verb: "Edit", what: file ? relative(file, workspace) : "", path: file ?? undefined };
    case "Bash":
      return { verb: "Run", what: s(input.command).split("\n")[0], mono: true };
    case "Grep":
      return { verb: "Search", what: `“${s(input.pattern)}”${input.path ? ` in ${relative(s(input.path), workspace)}` : ""}` };
    case "Glob":
      return { verb: "Find files", what: s(input.pattern), mono: true };
    case "WebFetch":
      return { verb: "Fetch", what: s(input.url) };
    case "WebSearch":
      return { verb: "Search the web", what: s(input.query) };
    case "TodoWrite":
      return { verb: "Update tasks", what: "" };
    case "Task":
    case "Agent":
      return { verb: "Agent", what: s(input.description) };
    case "ExitPlanMode":
      return { verb: "Plan", what: "" };
    case "AskUserQuestion": {
      const questions = Array.isArray(input.questions) ? (input.questions as { question?: unknown }[]) : [];
      const first = s(questions[0]?.question);
      return { verb: "Question", what: questions.length > 1 ? `${first} (+${questions.length - 1} more)` : first };
    }
    default:
      return { verb: tool.name.replace(/^mcp__([^_]+)__/, "$1: "), what: "" };
  }
}

function askVerb(tool: ToolItem): string {
  const { verb, what } = describe(tool, null);
  const name = what.split("/").pop() ?? what;
  switch (tool.name) {
    case "Bash":
      return "run this command";
    case "Edit":
    case "MultiEdit":
      return `edit ${name}`;
    case "Write":
      return `write ${name}`;
    case "WebFetch":
      return `fetch ${what}`;
    default:
      return `use ${verb}${what ? ` (${what})` : ""}`;
  }
}

function todos(input: Record<string, unknown>): HTMLElement {
  const ul = document.createElement("ul");
  ul.className = "agent-todos";
  for (const todo of (input.todos as { content?: string; status?: string }[]) ?? []) {
    const li = document.createElement("li");
    li.className = todo.status ?? "pending";
    li.textContent = todo.content ?? "";
    ul.append(li);
  }
  return ul;
}

/** Old → new as lines: shared lines at the ends as context, the rest removed / added. */
export function diff(before: string, after: string): HTMLElement {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const pre = document.createElement("pre");
  pre.className = "block diff";
  const line = (text: string, className: string, mark: string) => {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = `${mark} ${text}`;
    pre.append(span);
  };
  a.slice(Math.max(0, start - 2), start).forEach((l) => line(l, "ctx", " "));
  a.slice(start, endA).forEach((l) => line(l, "del", "-"));
  b.slice(start, endB).forEach((l) => line(l, "add", "+"));
  a.slice(endA, endA + 2).forEach((l) => line(l, "ctx", " "));
  return pre;
}

function clip(text: string, max = 6000): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}

function duration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** "claude-opus-5-5" → "Opus 5.5". */
export function prettyModel(id: string): string {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(id);
  if (!m) return id;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] && m[3].length <= 2 ? `.${m[3]}` : ""}`;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", or the date. */
export function ago(time: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
