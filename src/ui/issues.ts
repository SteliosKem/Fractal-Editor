import { relativeTo } from "../paths";
import type { ProjectIssue } from "../project-issues";
import { fileIcon } from "./fileicons";
import { icon } from "./icons";

const $ = (id: string) => document.getElementById(id)!;

export interface IssueNavigatorDeps {
  /** Files with problems (sorted) and their problems (in line order). */
  issues(): { path: string; issues: ProjectIssue[] }[];
  root(): string | null;
  /** Why there may be nothing to show (no folder, checking off…), or null. */
  note(): string | null;
  open(path: string, line: number, col: number): void;
  /** Show what an error code means (absent: codes aren't links). */
  explain?(code: string): void;
  /** Ask Claude to fix the issues on this line (absent: no button). */
  fix?(path: string, line: number): void;
}

/**
 * The Issue navigator (⌘5, as in Xcode): every error and warning in the
 * project, grouped by file. Errors / Warnings filter; click to go there.
 */
export class IssueNavigator {
  private readonly list = $("issue-list");
  private readonly summary = $("issue-summary");
  private show = { error: true, warning: true };
  private collapsed = new Set<string>();
  private signature = "";

  constructor(private readonly deps: IssueNavigatorDeps) {
    for (const button of document.querySelectorAll<HTMLButtonElement>(".issue-filter")) {
      button.addEventListener("click", () => {
        const kind = button.dataset.kind as "error" | "warning";
        this.show[kind] = !this.show[kind];
        button.classList.toggle("on", this.show[kind]);
        this.render(true);
      });
    }
  }

  focus() {
    this.list.focus();
  }

  render(force = false) {
    const files = this.deps.issues();
    const root = this.deps.root();
    const signature = JSON.stringify([files, this.show, [...this.collapsed]]);
    if (!force && signature === this.signature) return;
    this.signature = signature;

    const total = { error: 0, warning: 0 };
    for (const f of files) for (const i of f.issues) total[i.severity]++;
    this.summary.textContent =
      total.error + total.warning === 0
        ? ""
        : [total.error && `${total.error} ${total.error === 1 ? "error" : "errors"}`, total.warning && `${total.warning} ${total.warning === 1 ? "warning" : "warnings"}`]
            .filter(Boolean)
            .join(", ");

    this.list.replaceChildren();
    const shown = files
      .map((f) => ({ ...f, issues: f.issues.filter((i) => this.show[i.severity]) }))
      .filter((f) => f.issues.length);
    if (!shown.length) {
      const empty = document.createElement("div");
      empty.className = "issue-empty";
      empty.textContent = this.deps.note() ?? (files.length ? "Nothing matches the filters." : "No issues");
      this.list.append(empty);
      return;
    }
    for (const file of shown) {
      const rel = relativeTo(file.path, root) ?? file.path;
      const slash = rel.lastIndexOf("/");
      const group = document.createElement("div");
      group.className = "issue-file" + (this.collapsed.has(file.path) ? " collapsed" : "");
      const head = document.createElement("div");
      head.className = "find-file-header";
      const chevron = icon("chevron");
      chevron.className = "chevron" + (this.collapsed.has(file.path) ? "" : " open");
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = rel.slice(slash + 1);
      const dir = document.createElement("span");
      dir.className = "dir";
      dir.textContent = slash > 0 ? rel.slice(0, slash) : "";
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = String(file.issues.length);
      head.append(chevron, fileIcon(name.textContent ?? ""), name, dir, count);
      head.addEventListener("click", () => {
        if (this.collapsed.has(file.path)) this.collapsed.delete(file.path);
        else this.collapsed.add(file.path);
        this.render(true);
      });
      group.append(head);
      if (!this.collapsed.has(file.path)) {
        for (const issue of file.issues) {
          const row = document.createElement("div");
          row.className = `issue-row ${issue.severity}`;
          row.title = `${rel}:${issue.line}:${issue.col + 1}: ${issue.severity}${issue.code ? ` [${issue.code}]` : ""}: ${issue.message}`;
          const message = document.createElement("span");
          message.className = "issue-message";
          message.textContent = issue.message;
          const where = document.createElement("span");
          where.className = "issue-where";
          where.textContent = `${issue.line}:${issue.col + 1}`;
          row.append(icon(issue.severity, `issue-icon ${issue.severity}`), message);
          if (issue.code) {
            const code = document.createElement("span");
            code.className = "issue-code";
            code.textContent = issue.code;
            const explain = this.deps.explain;
            if (explain) {
              code.title = `What ${issue.code} means`;
              code.addEventListener("click", (e) => {
                e.stopPropagation();
                explain(issue.code!);
              });
            }
            row.append(code);
          }
          row.append(where);
          if (this.deps.fix) {
            const fix = document.createElement("button");
            fix.className = "issue-fix";
            fix.title = "Fix with Claude";
            fix.append(icon("sparkle"));
            fix.addEventListener("click", (e) => {
              e.stopPropagation();
              this.deps.fix!(file.path, issue.line);
            });
            row.append(fix);
          }
          row.addEventListener("click", () => {
            this.list.querySelector(".issue-row.selected")?.classList.remove("selected");
            row.classList.add("selected");
            this.deps.open(file.path, issue.line, issue.col);
          });
          group.append(row);
        }
      }
      this.list.append(group);
    }
  }
}
