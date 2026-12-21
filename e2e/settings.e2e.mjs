// End-to-end: the settings window's Key Bindings pane in WebKit, with a
// mock backend (e2e/settings-mock.ts). Run: pnpm e2e
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { webkit } from "playwright";

const html = readFileSync("settings.html", "utf8").replace(
  '<script type="module" src="/src/settings-window.ts"></script>',
  '<script type="module" src="/e2e/settings-mock.ts"></script>\n    <script type="module" src="/src/settings-window.ts"></script>',
);
assert.ok(html.includes("settings-mock"), "settings.html loads /src/settings-window.ts as expected");
writeFileSync("e2e/settings-app.html", html);
const server = await createServer({ cacheDir: "node_modules/.vite-e2e-settings", server: { port: 5198, strictPort: true }, logLevel: "error" });
await server.listen();
const browser = await webkit.launch();
const page = await browser.newPage({ viewport: { width: 720, height: 560 } });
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

const row = (title) => page.locator(".keys-row", { hasText: title });
const patches = () => page.evaluate(() => window.__test.patches);

try {
  await page.goto("http://localhost:5198/e2e/settings-app.html");
  await page.click('.pane-tab:has-text("Key Bindings")');
  await page.waitForSelector(".keys-row");

  await check("Key Bindings lists the menu's commands with their shortcuts", async () => {
    assert.equal(await page.locator(".keys-row").count(), 3);
    assert.equal(await row("Pull").locator(".keys-shortcut").textContent(), "—");
    assert.match(await row("Show Console").locator(".keys-shortcut").textContent(), /Y$/);
  });

  await check("recording a shortcut saves it, and a clash is marked", async () => {
    await row("Pull").locator(".keys-shortcut").click();
    assert.equal(await row("Pull").locator(".keys-shortcut").textContent(), "Press keys…");
    await page.keyboard.press("Shift"); // modifiers alone aren't a shortcut
    await page.keyboard.press("ControlOrMeta+Shift+KeyY");
    await page.waitForFunction(() => window.__test.patches.length === 1);
    assert.deepEqual((await patches())[0], { keyBindings: { "git-pull": "CmdOrCtrl+Shift+Y" } });
    await page.waitForSelector(".keys-row:has-text('Pull') .keys-shortcut.clash");
    assert.equal(await row("Show Console").locator(".keys-shortcut.clash").count(), 1);
    assert.equal(await row("Pull").locator(".keys-reset").isVisible(), true);
    await shot("settings-keys");
  });

  await check("Backspace removes a shortcut; Reset brings back the command's own", async () => {
    await row("Find in Workspace").locator(".keys-shortcut").click();
    await page.keyboard.press("Backspace");
    await page.waitForFunction(() => window.__test.patches.length === 2);
    assert.deepEqual((await patches())[1].keyBindings, { "git-pull": "CmdOrCtrl+Shift+Y", "find-in-workspace": "" });
    assert.equal(await row("Find in Workspace").locator(".keys-shortcut").textContent(), "—");
    await row("Pull").locator(".keys-reset").click();
    await page.waitForFunction(() => window.__test.patches.length === 3);
    assert.deepEqual((await patches())[2].keyBindings, { "find-in-workspace": "" });
    assert.equal(await row("Show Console").locator(".keys-shortcut.clash").count(), 0);
  });

  await check("Esc while recording keeps the shortcut and the window open", async () => {
    await row("Show Console").locator(".keys-shortcut").click();
    await page.keyboard.press("Escape");
    assert.match(await row("Show Console").locator(".keys-shortcut").textContent(), /Y$/);
    assert.equal((await patches()).length, 3);
  });

  await check("the filter finds commands by name", async () => {
    await page.fill(".keys-top input", "pull");
    assert.equal(await page.locator(".keys-row").count(), 1);
    await page.fill(".keys-top input", "");
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
