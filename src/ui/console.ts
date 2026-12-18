import { forEachDiagnostic } from "@codemirror/lint";
import type { Buffer } from "../editor/buffer";
import { icon } from "./icons";

export interface ConsoleIssue {
  buffer: Buffer;
  severity: "error" | "warning";
  message: string;
  line: number;
  col: number;
  from: number;
  to: number;
}

export interface ConsoleStatus {
  /** e.g. "Checked with /usr/local/bin/Fractal at 14:03:12" */
  text: string;
  /** Show the status as a problem (no compiler, check failed). */
  warning: boolean;
}

/** Errors and warnings in `buffers`, in tab order, then by position. */
export function collectIssues(buffers: Buffer[]): ConsoleIssue[] {
  const issues: ConsoleIssue[] = [];
  for (const buffer of buffers) {
    const found: ConsoleIssue[] = [];
    forEachDiagnostic(buffer.state, (d, from, to) => {
      if (d.severity !== "error" && d.severity !== "warning") return;
      const line = buffer.state.doc.lineAt(Math.min(from, buffer.state.doc.length));
      found.push({ buffer, severity: d.severity, message: d.message, line: line.number, col: from - line.from + 1, from, to });
    });
    issues.push(...found.sort((a, b) => a.from - b.from));
  }
  return issues;
}

/**
 * The dev console: every error and warning in the open files as
 * `file:line:col: error: message` lines. Click a line to go there.
 */
export class DevConsole {
  private filters = { error: true, warning: true };
  private issues: ConsoleIssue[] = [];
  private status: ConsoleStatus | null = null;
  private signature = "";
  /** Ask Claude to fix an issue (set once the agent panel exists; adds a ✦ button per row). */
  fix: ((issue: ConsoleIssue) => void) | null = null;

  constructor(
    private el: HTMLElement,
    filterButtons: Iterable<HTMLButtonElement>,
    private reveal: (issue: ConsoleIssue) => void,
  ) {
    try {
      Object.assign(this.filters, JSON.parse(localStorage.getItem("consoleFilters") ?? "{}"));
    } catch {
      // defaults
    }
    for (const button of filterButtons) {
      const severity = button.dataset.severity as "error" | "warning";
      button.classList.toggle("on", this.filters[severity]);
      button.addEventListener("click", () => {
        this.filters[severity] = !this.filters[severity];
        button.classList.toggle("on", this.filters[severity]);
        localStorage.setItem("consoleFilters", JSON.stringify(this.filters));
        this.signature = "";
        this.render();
      });
    }
    el.addEventListener("click", (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(".console-issue");
      if (!row) return;
      const issue = this.issues[Number(row.dataset.index)];
      if ((e.target as HTMLElement).closest(".issue-fix")) this.fix?.(issue);
      else this.reveal(issue);
    });
    el.addEventListener("keydown", (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(".console-issue");
      if (row && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        this.reveal(this.issues[Number(row.dataset.index)]);
      }
    });
  }

  /** How many errors and warnings there are (for the tab badge). */
  get counts() {
    let errors = 0;
    let warnings = 0;
    for (const issue of this.issues) {
      if (issue.severity === "error") errors++;
      else warnings++;
    }
    return { errors, warnings };
  }

  update(issues: ConsoleIssue[], status: ConsoleStatus | null) {
    this.issues = issues;
    this.status = status;
    this.render();
  }

  private render() {
    const signature = JSON.stringify([
      this.status,
      this.filters,
      this.issues.map((i) => [i.buffer.id, i.buffer.name, i.severity, i.message, i.line, i.col]),
    ]);
    if (signature === this.signature) return;
    this.signature = signature;

    this.el.replaceChildren();
    if (this.status) {
      const status = document.createElement("div");
      status.className = "console-status" + (this.status.warning ? " warning" : "");
      status.textContent = this.status.text;
      this.el.append(status);
    }

    const shown = this.issues
      .map((issue, index) => ({ issue, index }))
      .filter(({ issue }) => this.filters[issue.severity]);
    if (!shown.length) {
      const empty = document.createElement("div");
      empty.className = "console-empty";
      const { errors, warnings } = this.counts;
      empty.textContent = errors + warnings ? "No issues match the filters." : "No issues.";
      this.el.append(empty);
      return;
    }

    for (const { issue, index } of shown) {
      const row = document.createElement("div");
      row.className = `console-issue ${issue.severity}`;
      row.dataset.index = String(index);
      row.tabIndex = 0;
      row.title = issue.buffer.path ?? issue.buffer.name;

      const where = document.createElement("span");
      where.className = "where";
      where.textContent = `${issue.buffer.name}:${issue.line}:${issue.col}:`;
      const kind = document.createElement("span");
      kind.className = "kind";
      kind.textContent = `${issue.severity}:`;
      const message = document.createElement("span");
      message.className = "message";
      message.textContent = issue.message;
      // Real spaces between the parts, so copying a line gives "file:line:col: error: message".
      row.append(icon(issue.severity, `issue-icon ${issue.severity}`), where, " ", kind, " ", message);
      if (this.fix) {
        const fix = document.createElement("button");
        fix.className = "issue-fix";
        fix.title = "Fix with Claude";
        fix.tabIndex = -1;
        fix.append(icon("sparkle"));
        row.append(fix);
      }
      this.el.append(row);
    }
  }
}
