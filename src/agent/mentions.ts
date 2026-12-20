/**
 * @-mentions in the agent's message field: `@src/main.frc` names a file,
 * and Claude Code reads it into the message itself (headless mode too).
 */

/** The `@…` being typed just before the caret: where it starts and what follows the @. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  // After a space or at the start (not an e-mail address); a quoted path may hold spaces.
  const m = /(?:^|\s)@(?:"([^"]*)|([^\s"]*))$/.exec(before);
  if (!m) return null;
  const query = m[1] ?? m[2] ?? "";
  return { start: before.length - query.length - (m[1] !== undefined ? 2 : 1), query };
}

/** How a workspace-relative path is written in a message: `/` separators, quoted if it has spaces. */
export function mentionText(relative: string): string {
  const path = relative.replace(/\\/g, "/");
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/** Replace the `@…` being typed with the file's mention and a space. */
export function insertMention(text: string, caret: number, relative: string): { text: string; caret: number } {
  const at = mentionAt(text, caret);
  if (!at) return { text, caret };
  const mention = mentionText(relative) + " ";
  const after = text.slice(caret).replace(/^[^\s]*/, "").replace(/^ /, "");
  return { text: text.slice(0, at.start) + mention + after, caret: at.start + mention.length };
}
