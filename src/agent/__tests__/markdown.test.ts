// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../markdown";

describe("renderMarkdown", () => {
  it("renders blocks", () => {
    const md = renderMarkdown("# Title\n\nSome **bold** and `code`.\n\n- one\n- two\n\n```frc\nfn main(): i32 {}\n```\n\n> quoted");
    expect(md.querySelector("h3")?.textContent).toBe("Title");
    expect(md.querySelector("p strong")?.textContent).toBe("bold");
    expect(md.querySelector("p code")?.textContent).toBe("code");
    expect(Array.from(md.querySelectorAll("ul li")).map((li) => li.textContent)).toEqual(["one", "two"]);
    expect(md.querySelector("pre code")?.textContent).toBe("fn main(): i32 {}");
    expect((md.querySelector("pre code") as HTMLElement).dataset.language).toBe("frc");
    expect(md.querySelector("blockquote p")?.textContent).toBe("quoted");
  });

  it("never interprets HTML", () => {
    const md = renderMarkdown('<img src=x onerror="alert(1)"> and <b>hi</b>');
    expect(md.querySelector("img, b")).toBeNull();
    expect(md.textContent).toContain("<img");
  });

  it("keeps an unclosed fence (a reply still streaming) as code", () => {
    const md = renderMarkdown("Here:\n```\nlet x");
    expect(md.querySelector("pre")?.textContent).toBe("let x");
  });

  it("renders tables, task lists and nested lists", () => {
    const md = renderMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n  - inner");
    expect(Array.from(md.querySelectorAll("td")).map((c) => c.textContent)).toEqual(["1", "2"]);
    expect(md.querySelectorAll("li.task.checked")).toHaveLength(1);
    expect(md.querySelector("li ul li")?.textContent).toBe("inner");
  });

  it("hands link clicks to openLink", () => {
    const openLink = vi.fn();
    const md = renderMarkdown("See [main.frc](src/main.frc).", { openLink });
    (md.querySelector("a") as HTMLAnchorElement).click();
    expect(openLink).toHaveBeenCalledWith("src/main.frc");
  });
});
