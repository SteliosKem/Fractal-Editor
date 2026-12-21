// End-to-end: Find in Workspace's keyboard and filters, auto-save, local
// history, image tabs and the preview, in WebKit with the mock backend
// (e2e/mock-backend.ts). Run: pnpm e2e
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { webkit } from "playwright";

const html = readFileSync("index.html", "utf8").replace(
  '<script type="module" src="/src/main.ts"></script>',
  '<script type="module" src="/e2e/mock-backend.ts"></script>\n    <script type="module" src="/src/main.ts"></script>',
);
assert.ok(html.includes("mock-backend"), "index.html loads /src/main.ts as expected");
writeFileSync("e2e/files-app.html", html);
const server = await createServer({ cacheDir: "node_modules/.vite-e2e-files", server: { port: 5197, strictPort: true }, logLevel: "error" });
await server.listen();
const browser = await webkit.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
const shot = (name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });

let failed = false;
async function check(name, fn) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    failed = true;
    console.log(`✗ ${name}\n  ${err.message}`);
  }
}
const emit = (event, payload) => page.evaluate(([e, p]) => window.__test.emit(e, p), [event, payload]);
const menu = (id) => emit("menu", id);
const text = () => page.locator("#editor > .cm-editor .cm-content").innerText();

const FILES = {
  "/p/main.frc": "let undefinedName = 1;\nreturn undefinedName;\n",
  "/p/docs/README.md": [
    "# Guide",
    "Some **bold** text",
    "on two lines, by [the code](../main.frc) and [the web](https://example.com/a).",
    "",
    "![Logo](logo.png) ![Gone](gone.png) ![Remote](https://example.com/x.png)",
    "",
    "- [x] done",
    "",
    "[Jump](#last-part)",
    ...Array.from({ length: 60 }, (_, i) => `\nParagraph ${i}`),
    "",
    "## Last part",
  ].join("\n"),
};

try {
  await page.addInitScript((files) => {
    window.__e2eFiles = files;
  }, FILES);
  await page.goto("http://localhost:5197/e2e/files-app.html");
  await page.waitForSelector(".tab.active");
  await emit("open-file", "/p/main.frc");
  await page.waitForSelector('.tab.active:has-text("main.frc")');

  await check("Find in Workspace: filters are sent; arrow keys and Enter open a result", async () => {
    await menu("find-in-workspace");
    await page.click("#find-filter-toggle");
    await page.fill("#find-include", "*.frc");
    await page.fill("#find-exclude", "Tests/");
    await page.fill("#find-input", "undefinedName");
    await page.press("#find-input", "Enter");
    await page.waitForSelector(".find-match");
    assert.deepEqual(await page.evaluate(() => window.__test.searches.at(-1)), {
      query: "undefinedName", case_sensitive: false, whole_word: false, regex: false, include: "*.frc", exclude: "Tests/",
    });
    await page.press("#find-input", "ArrowDown");
    await page.keyboard.press("ArrowDown");
    await shot("find-filters");
    assert.equal(await page.locator(".find-match.selected").getAttribute("title"), "Line 2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => /Line: 2/.test(document.querySelector("#status-pos").textContent));
    assert.equal(await page.evaluate(() => !!document.activeElement.closest("#editor")), true);
  });

  await check("auto-save writes the file once typing stops", async () => {
    await page.evaluate(() => window.__test.settings({ autoSave: "afterDelay" }));
    const before = await page.evaluate(() => window.__test.saved.length);
    await page.keyboard.press("End");
    await page.keyboard.type(" // more");
    assert.equal(await page.locator(".tab.active.dirty").count(), 1);
    await page.waitForSelector(".tab.active:not(.dirty)", { timeout: 4000 });
    assert.deepEqual(await page.evaluate((n) => window.__test.saved.slice(n), before), ["/p/main.frc"]);
    assert.equal(await page.locator("#activity-status").textContent(), "Auto-Saved");
    await page.evaluate(() => window.__test.settings({ autoSave: "off" }));
  });

  await check("local history compares versions and restores one", async () => {
    await menu("local-history");
    await page.waitForSelector("#compare:not([hidden]) .compare-version");
    assert.equal(await page.locator(".compare-version option").count(), 3);
    // The newest is what's in the editor already, so it starts at the one before.
    assert.equal(await page.locator(".compare-version").inputValue(), "2");
    assert.match(await page.locator(".compare-side").first().textContent(), /main\.frc — .*auto-saved/);
    await shot("local-history");
    await page.selectOption(".compare-version", "1");
    await page.waitForFunction(() => document.querySelector("#compare .cm-merge-a .cm-content")?.textContent.includes("the first version"));
    await page.click(".compare-restore");
    await page.waitForSelector("#compare", { state: "hidden" });
    assert.match(await text(), /the first version/);
    assert.equal(await page.locator(".tab.active.dirty").count(), 1, "it's an unsaved edit");
    assert.equal(await page.locator(".compare-restore").count(), 0);
    await menu("undo");
    assert.match(await text(), /undefinedName/);
  });

  await check("an image opens in a viewer that zooms, and is never saved", async () => {
    await emit("open-file", "/p/docs/logo.png");
    await page.waitForSelector("#image-view:not([hidden]) img[src]");
    await page.waitForFunction(() => /32 × 32/.test(document.querySelector(".image-bar").textContent));
    const width = () => page.locator(".image-body img").evaluate((i) => i.getBoundingClientRect().width);
    assert.equal(await width(), 32);
    await page.click('.image-bar button[title^="Zoom In"]');
    assert.equal(await width(), 40);
    assert.equal(await page.evaluate(() => !!document.activeElement.closest("#image-view")), true);
    await page.click(".image-body");
    await page.keyboard.press("0");
    assert.equal(await width(), 32);
    await shot("image");
    assert.equal(await page.locator("#status-encoding").isVisible(), false);
    const saved = await page.evaluate(() => window.__test.saved.length);
    await menu("save");
    await page.keyboard.type("typing");
    assert.equal(await page.evaluate(() => window.__test.saved.length), saved);
    assert.equal(await page.locator(".tab.active.dirty").count(), 0);
    await menu("close-tab");
    await page.waitForSelector("#image-view", { state: "hidden" });
  });

  await check("the preview shows Markdown and follows typing, links and images", async () => {
    await emit("open-file", "/p/docs/README.md");
    await page.waitForSelector('.tab.active:has-text("README.md")');
    await menu("toggle-preview");
    const body = page.locator("#preview-body");
    await page.waitForSelector("#preview-pane:not([hidden]) h1");
    assert.equal(await body.locator("h1").textContent(), "Guide");
    assert.equal(await body.locator("p").first().locator("br").count(), 0, "a line break in a paragraph is a space");
    await page.waitForSelector('#preview-body img[alt="Logo"][src^="data:image/png"]');
    await page.waitForSelector(".md-missing-image");
    assert.equal(await body.locator(".md-web-image").textContent(), "Remote");
    await shot("preview");

    await body.getByText("Jump").click();
    assert.ok(await body.evaluate((b) => b.scrollTop > 100), "an anchor scrolls to its heading");
    await body.getByText("the web").click();
    await page.waitForFunction(() => window.__test.commands.at(-1) === "open https://example.com/a");

    await page.click("#editor > .cm-editor .cm-line");
    await page.keyboard.press("End");
    await page.keyboard.type(" for all");
    await page.waitForFunction(() => document.querySelector("#preview-body h1").textContent === "Guide for all");
    await menu("undo");

    await body.evaluate((b) => (b.scrollTop = 0));
    await body.getByText("the code").click();
    await page.waitForSelector('.tab.active:has-text("main.frc")');
    assert.match(await body.locator("h1").textContent(), /^Guide/, "it stays on the document");
    await menu("toggle-split"); // the panes take turns
    await page.waitForSelector("#preview-pane", { state: "hidden" });
    await menu("toggle-split");
  });

  await check("no page errors", () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
