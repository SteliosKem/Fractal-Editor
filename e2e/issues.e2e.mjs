// End-to-end: the real frontend in WebKit (the engine of the macOS app),
// with a mock backend (e2e/mock-backend.ts) that opens a Fractal file whose
// check reports an error. Asserts the error's message shows when hovering
// each place an issue appears. Run: pnpm e2e
import assert from "node:assert/strict";
import { createServer } from "vite";
import { webkit } from "playwright";

const MESSAGE = "Undefined name 'undefinedName'";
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
  await check("no page errors", () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
