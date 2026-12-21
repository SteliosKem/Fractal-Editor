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

  it("tells emphasis from names with underscores", () => {
    const md = renderMarkdown("a snake_case_name, _this_ and ~~that~~, some_name **b** x_");
    expect(Array.from(md.querySelectorAll("em, s, strong")).map((e) => e.outerHTML)).toEqual(["<em>this</em>", "<s>that</s>", "<strong>b</strong>"]);
    expect(md.textContent).toBe("a snake_case_name, this and that, some_name b x_");
  });

  it("renders a document: headings as they are, soft line breaks, no comments", () => {
    const md = renderMarkdown("# One #\n<!-- hidden\n# no -->\nfirst\nsame  \nnext `<!-- kept -->`\n\n```\n<!-- code -->\n```", { document: true });
    expect(md.querySelector("h1")?.textContent).toBe("One");
    expect(md.querySelector("p")?.innerHTML).toBe("first same<br>next <code>&lt;!-- kept --&gt;</code>");
    expect(md.querySelector("pre")?.textContent).toBe("<!-- code -->");
  });

  it("hands images over, alone and inside links", () => {
    const openLink = vi.fn();
    const image = (src: string, alt: string) => Object.assign(document.createElement("img"), { alt: `${alt}|${src}` });
    const md = renderMarkdown('![Logo](img/a.png "Our logo") [![CI](b.svg)](https://ci) [x](y "t") <https://z.org>', { document: true, openLink, image });
    expect(Array.from(md.querySelectorAll("img")).map((i) => i.alt)).toEqual(["Logo|img/a.png", "CI|b.svg"]);
    for (const a of Array.from(md.querySelectorAll("a"))) a.click();
    expect(openLink.mock.calls.map(([h]) => h)).toEqual(["https://ci", "y", "https://z.org"]);
  });
});
