/**
 * Slash commands in the agent's message field: `/compact`, the project's
 * own (.claude/commands), skills. Claude Code runs them when a message
 * starts with one (headless too) and lists them when it starts (system/init).
 */

/** What a few built-in commands do (Claude Code lists names only). */
const DESCRIPTIONS: Record<string, string> = {
  compact: "Summarize the conversation so far, to free up context",
  context: "Show what's taking up the context window",
  init: "Write a CLAUDE.md that describes this project",
  usage: "Show plan usage",
  review: "Review a pull request",
  "security-review": "Review the changes on this branch for security problems",
  "code-review": "Review the changes for bugs",
  simplify: "Review the changes for simpler, cleaner code",
};

/** Commands to offer before Claude Code has said which it has. */
export const DEFAULT_COMMANDS = ["compact", "context", "init"];

export const describeCommand = (name: string) => DESCRIPTIONS[name] ?? "";

/** The command being typed: the message starts with `/` and the caret is still in its first word. */
export function commandAt(text: string, caret: number): { query: string } | null {
  const m = /^\/([^\s]*)$/.exec(text.slice(0, caret));
  return m ? { query: m[1] } : null;
}

/** Commands matching `query`: names starting with it (or a part after `:`), then names containing it. */
export function matchCommands(commands: string[], query: string, limit = 50): string[] {
  const q = query.toLowerCase();
  const visible = commands.filter((c) => !c.startsWith("_"));
  const starts = visible.filter((c) => c.toLowerCase().split(":").some((part) => part.startsWith(q)));
  const contains = visible.filter((c) => !starts.includes(c) && c.toLowerCase().includes(q));
  return [...starts, ...contains].slice(0, limit);
}

/** Replace the command being typed (and the rest of its word) with `/name `. */
export function insertCommand(text: string, caret: number, name: string): { text: string; caret: number } {
  const after = text.slice(caret).replace(/^[^\s]*/, "").replace(/^ /, "");
  const command = `/${name} `;
  return { text: command + after, caret: command.length };
}
