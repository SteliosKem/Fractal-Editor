// End-to-end: the real frontend in WebKit (the engine of the macOS app),
// with a mock backend (e2e/mock-backend.ts) that opens a Fractal file whose
// check reports an error and fakes a shell. Covers issue hovers, the
// console and the terminal. Run: pnpm e2e
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { webkit } from "playwright";

const MESSAGE = "Undefined name 'undefinedName'";

// The app's real page, with the mock backend loaded first (regenerated each run).
const html = readFileSync("index.html", "utf8").replace(
  '<script type="module" src="/src/main.ts"></script>',
  '<script type="module" src="/e2e/mock-backend.ts"></script>\n    <script type="module" src="/src/main.ts"></script>',
);
assert.ok(html.includes("mock-backend"), "index.html loads /src/main.ts as expected");
writeFileSync("e2e/app.html", html);
const server = await createServer({ server: { port: 5199, strictPort: true }, logLevel: "error" });
await server.listen();
const browser = await webkit.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

/** Move the mouse to the middle of `selector`, wait for hover, return tooltip texts. */
async function hover(selector) {
  await page.mouse.move(5, 5); // away first, so any open tooltip closes
  await page.waitForTimeout(400);
  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box, `${selector} is on screen`);
  await page.mouse.move(box.x + box.width / 2 - 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(1000);
  return page.locator(".cm-tooltip").evaluateAll((els) => els.map((el) => el.textContent ?? ""));
}

/** With E2E_SHOTS=<folder>, save screenshots for a visual check. */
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

try {
  await page.goto("http://localhost:5199/e2e/app.html");
  await page.waitForSelector(".cm-lintRange-error", { timeout: 10000 });

  await check("the error is underlined and has a banner and a toolbar count", async () => {
    assert.equal(await page.locator(".cm-lintRange-error").first().textContent(), "undefinedName");
    assert.equal(await page.locator(".cm-issue-banner").first().textContent(), MESSAGE);
    assert.equal((await page.locator("#activity-issues").textContent()).trim(), "1");
  });
  await check("hovering the underlined code shows the message", async () => {
    assert.ok((await hover(".cm-lintRange-error")).some((t) => t.includes(MESSAGE)));
  });
  await check("hovering the banner shows the message", async () => {
    assert.ok((await hover(".cm-issue-banner")).some((t) => t.includes(MESSAGE)));
  });
  await check("hovering the gutter marker shows the message", async () => {
    assert.ok((await hover(".cm-lint-marker")).some((t) => t.includes(MESSAGE)));
  });
  // ---------- Console ----------
  const issueLine = "main.frc:4:12: error: Undefined name 'undefinedName'";
  await check("the toolbar's issue count opens the console with file:line:col lines", async () => {
    await page.click("#activity-issues");
    await page.waitForSelector("#bottom-panel:not([hidden])");
    assert.equal((await page.locator("#console .console-issue").first().textContent()).replace(/\s+/g, " ").trim(), issueLine);
    assert.equal(await page.locator("#console-badge").textContent(), "1");
    assert.match(await page.locator("#console .console-status").textContent(), /Checked with \/fake\/Fractal/);
  });
  await check("clicking a console line selects the problem in the editor", async () => {
    await page.click("#console .console-issue");
    await page.waitForTimeout(100);
    assert.match(await page.locator("#status-pos").textContent(), /Line: 4\s+Col: 25/); // cursor at the end of the selection
    const selected = await page.evaluate(() => getSelection()?.toString() || document.querySelector(".cm-selectionBackground") !== null);
    assert.ok(selected);
  });
  await shot("console");
  await check("the Errors filter hides errors", async () => {
    await page.click('.panel-filter[data-severity="error"]');
    assert.equal(await page.locator("#console .console-issue").count(), 0);
    assert.match(await page.locator("#console .console-empty").textContent(), /No issues match/);
    await page.click('.panel-filter[data-severity="error"]');
    assert.equal(await page.locator("#console .console-issue").count(), 1);
  });

  // ---------- Terminal ----------
  const terminalText = () => page.locator("#terminal .xterm-rows").textContent();
  await check("the terminal starts a shell when shown", async () => {
    await page.click('.panel-tab[data-tab="terminal"]');
    await page.waitForSelector("#terminal .xterm-rows");
    await page.waitForFunction(() => document.querySelector("#terminal .xterm-rows")?.textContent?.includes("fake-shell$"));
  });
  await check("typing goes to the shell and its output shows", async () => {
    await page.click("#terminal .xterm");
    await page.keyboard.type("echo hi");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("#terminal .xterm-rows")?.textContent?.includes("ran: echo hi"));
    const writes = await page.evaluate(() => window.__test.terminalWrites.join(""));
    assert.equal(writes, "echo hi\r");
    assert.match(await terminalText(), /ran: echo hi/);
  });
  await shot("terminal");
  await check("editor commands from the menu don't act on the editor while in the terminal", async () => {
    const before = await page.locator(".cm-content").textContent();
    await page.evaluate(() => window.__test.emit("menu", "toggle-comment"));
    await page.waitForTimeout(100);
    assert.equal(await page.locator(".cm-content").textContent(), before);
  });
  await check("the Console tab comes back", async () => {
    await page.click('.panel-tab[data-tab="console"]');
    assert.ok(await page.locator("#console").isVisible());
    assert.ok(!(await page.locator("#terminal").isVisible()));
  });

  await check("no page errors", () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
