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
const server = await createServer({ cacheDir: "node_modules/.vite-e2e-issues", server: { port: 5199, strictPort: true }, logLevel: "error" });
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
/** E2E_ONLY=<text>: run only the checks whose name contains it (for working on one). */
async function check(name, fn) {
  if (process.env.E2E_ONLY && !name.includes(process.env.E2E_ONLY)) return;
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
  await check("the toolbar's issue count opens the Issue navigator", async () => {
    await page.click("#activity-issues");
    await page.waitForSelector("#issue-navigator:not([hidden]) .issue-row");
    const row = page.locator(".issue-row").first();
    assert.equal(await row.locator(".issue-message").textContent(), "Undefined name 'undefinedName'");
    assert.equal(await row.locator(".issue-where").textContent(), "4:12");
    assert.equal(await page.locator(".nav-badge.issues").textContent(), "1");
  });
  await check("an issue's error code shows what it means", async () => {
    const code = page.locator(".issue-row .issue-code").first();
    assert.equal(await code.textContent(), "E0010");
    await code.click();
    await page.waitForSelector("#explain:not([hidden])");
    await page.waitForFunction(() => document.getElementById("explain-title")?.textContent === "E0010: Undefined name");
    assert.match(await page.locator("#explain-body").textContent(), /isn't a variable/);
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#explain").isHidden());
  });
  await check("hovering an issue offers to explain its code", async () => {
    const texts = await hover(".cm-lintRange-error");
    assert.ok(texts.some((t) => t.includes("Fractal · E0010") || t.includes("E0010")), texts.join(" | "));
    await page.locator(".cm-tooltip .cm-diagnosticAction", { hasText: "Explain E0010" }).first().click();
    await page.waitForSelector("#explain:not([hidden])");
    await page.click("#explain-done");
    assert.ok(await page.locator("#explain").isHidden());
  });
  await check("the console lists issues as file:line:col lines", async () => {
    await page.evaluate(() => window.__test.emit("menu", "toggle-console"));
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

  // ---------- Build & Run ----------
  const outputText = () => page.locator("#output .xterm-rows").textContent();
  const status = () => page.locator("#activity-status").textContent();
  const waitForOutput = (text) =>
    page.waitForFunction((t) => document.querySelector("#output .xterm-rows")?.textContent?.includes(t), text, { timeout: 5000 });

  await check("Run saves edits, builds, then runs the program in the Output tab", async () => {
    await page.click(".cm-content");
    await page.keyboard.press("End");
    await page.keyboard.type(" ");
    await page.click("#run-button");
    await waitForOutput("Program exited with code 0");
    const text = await outputText();
    assert.match(text, /▸ Building main\.frc/);
    assert.match(text, /✓ Build Succeeded/);
    assert.match(text, /Hello from Fractal!/);
    assert.equal(await status(), "Finished · exit code 0");
    const run = await page.evaluate(() => ({ commands: window.__test.commands, saved: window.__test.saved }));
    // A single file builds with the standard library (Settings › Fractal, on by default).
    assert.deepEqual(run.commands, [["/fake/Fractal", "-f", "/p/main.frc", "-o", "/cache/builds/main", "--std"], ["/cache/builds/main/main"]]);
    assert.deepEqual(run.saved, ["/p/main.frc"]);
  });
  await shot("output");

  await check("a failed build shows the error with a link that jumps to the code", async () => {
    await page.evaluate(() => (window.__test.buildFails = true));
    await page.evaluate(() => window.__test.emit("menu", "build"));
    await waitForOutput("Build Failed");
    assert.equal(await status(), "Build Failed");
    // Click "main.frc 4:11:" in the output.
    const at = await page.evaluate(() => {
      const walker = document.createTreeWalker(document.querySelector("#output .xterm-rows"), NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const i = node.textContent.indexOf("main.frc 4:11:");
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(node, i + 2);
        range.setEnd(node, i + 3);
        const r = range.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
      return null;
    });
    assert.ok(at, "the location is in the output");
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(200);
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(200);
    assert.match(await page.locator("#status-pos").textContent(), /Line: 4\s+Col: 12/);
    await page.evaluate(() => (window.__test.buildFails = false));
  });

  await check("Stop ends a running program", async () => {
    await page.evaluate(() => (window.__test.programHangs = true));
    await page.click("#run-button");
    await waitForOutput("Hello from Fractal!");
    assert.match(await status(), /^Running /);
    assert.equal(await page.locator("#stop-button").isDisabled(), false);
    await page.click("#stop-button");
    await waitForOutput("Stopped.");
    assert.equal(await status(), "Stopped");
    assert.equal(await page.locator("#stop-button").isDisabled(), true);
    await page.evaluate(() => (window.__test.programHangs = false));
  });

  await check("the agent panel opens from the toolbar and shows the open file as context", async () => {
    await page.click("#toggle-agent");
    await page.waitForSelector("#agent-panel:not([hidden])");
    assert.match(await page.locator("#agent-context").textContent(), /main\.frc/);
    assert.match(await page.locator(".agent-empty").textContent(), /Claude Code/);
  });

  await check("a message streams a reply, asks before editing, and Allow continues", async () => {
    await page.fill("#agent-input", "Why is there an error?");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".agent-approval", { timeout: 5000 });
    const sent = await page.evaluate(() => window.__test.agentSent);
    assert.equal(sent[0].type, "user");
    assert.match(sent[0].message.content, /^Why is there an error\?\n\n<editor-context>The user has (\/p\/)?main\.frc open/);
    const starts = await page.evaluate(() => window.__test.agentStarts);
    assert.match(starts[0].appendSystemPrompt, /Fractal Editor/);
    assert.match(await page.locator(".agent-user").textContent(), /^Why is there an error\?$/);
    assert.match(await page.locator(".agent-text").first().textContent(), /never declared/);
    assert.match(await page.locator(".agent-approval .question").textContent(), /Allow Claude to edit main\.frc\?/);
    assert.equal(await page.locator(".agent-tool.waiting .diff .del").textContent(), "-     return undefinedName;");
    assert.match(await page.locator("#agent-status").textContent(), /approval/);
    await shot("agent-approval");
    await page.click(".agent-approval button.primary");
    await page.waitForSelector(".agent-done", { timeout: 5000 });
    const answer = (await page.evaluate(() => window.__test.agentSent)).find((m) => m.type === "control_response");
    assert.deepEqual(answer.response.response.behavior, "allow");
    assert.equal(answer.response.request_id, "perm-1");
    assert.equal(await page.locator(".agent-approval").count(), 0);
    assert.match(await page.locator(".agent-done").textContent(), /Done in 4s/);
    assert.equal(await page.locator(".agent-tool.done").count(), 2);
    assert.equal(await page.locator("#agent-status").isHidden(), true);
    await shot("agent-done");
  });

  await check("Claude's edit shows as an inline diff; Reject puts the old line back", async () => {
    await page.waitForSelector("#review-bar:not([hidden])", { timeout: 5000 });
    assert.match(await page.locator("#review-text").textContent(), /Claude changed this file · 1 change to review/);
    assert.match(await page.locator(".cm-deletedChunk").textContent(), /return undefinedName;/);
    assert.match(await page.locator(".cm-content").textContent(), /return x;/);
    assert.equal(await page.locator(".tab.active.review").count(), 1);
    await shot("agent-review");
    await page.dispatchEvent(".cm-review-reject", "mousedown");
    await page.waitForSelector("#review-bar[hidden]", { state: "attached", timeout: 3000 });
    const text = await page.locator(".cm-content").textContent();
    assert.match(text, /return undefinedName;/);
    assert.doesNotMatch(text, /return x;/);
    assert.equal(await page.locator(".tab.review").count(), 0);
    assert.equal(await page.locator(".tab.active.dirty").count(), 1); // the revert is an ordinary edit
  });

  await check("New Conversation clears the transcript", async () => {
    await page.click("#agent-new");
    await page.waitForSelector(".agent-empty");
    assert.equal(await page.locator(".agent-user").count(), 0);
  });

  await check("the conversation comes back after a restart", async () => {
    await page.reload();
    await page.waitForSelector("#agent-panel:not([hidden])");
    await page.waitForSelector(".agent-user", { timeout: 5000 });
    assert.match(await page.locator(".agent-user").textContent(), /^Why is there an error\?$/);
    assert.equal(await page.locator(".agent-done").count(), 1);
    assert.equal(await page.locator(".agent-tool.done").count(), 2);
  });

  await check("history switches conversations, and the next message resumes Claude Code's session", async () => {
    await page.click("#agent-new");
    await page.waitForSelector(".agent-empty");
    await page.click("#agent-history");
    await page.waitForSelector("#agent-history-list:not([hidden])");
    assert.equal(await page.locator("#agent-history-list .row").count(), 1); // the empty one isn't kept
    assert.match(await page.locator("#agent-history-list .row .title").textContent(), /Why is there an error\?/);
    await shot("agent-history");
    await page.click("#agent-history-list .row");
    await page.waitForSelector(".agent-user");
    await page.fill("#agent-input", "Undo that");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".agent-approval", { timeout: 5000 });
    const starts = await page.evaluate(() => window.__test.agentStarts);
    assert.equal(starts.at(-1).resume, "fake-session");
    await page.click(".agent-approval button:first-child"); // Deny
    await page.waitForFunction(() => document.querySelectorAll(".agent-done").length === 2, null, { timeout: 5000 });
    assert.equal(await page.locator(".agent-user").count(), 2);
  });

  await check("deleting the open conversation clears the panel", async () => {
    await page.click("#agent-history");
    await page.waitForSelector("#agent-history-list:not([hidden]) .row");
    await page.hover("#agent-history-list .row");
    await page.click("#agent-history-list .row .remove");
    await page.waitForSelector(".agent-empty");
    assert.equal(await page.locator("#agent-history-list .row").count(), 0);
  });

  await check("Claude's questions: choose, type your own, send; the answers stay", async () => {
    await page.fill("#agent-input", "Ask me how to write the sample");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".agent-question", { timeout: 5000 });
    assert.equal(await page.locator(".agent-question").count(), 2);
    assert.match(await page.locator("#agent-status").textContent(), /question/);
    const send = page.locator(".agent-questions button.primary");
    assert.equal(await send.isDisabled(), true);
    await page.click('.agent-question .option:has-text("for")');
    assert.equal(await send.isDisabled(), true); // the second has no answer yet
    await page.click('.agent-question .option:has-text("Bounds")');
    await page.fill(".agent-question >> nth=1 >> .other", "Overflow");
    await shot("agent-questions");
    assert.equal(await send.isDisabled(), false);
    await send.click();
    await page.waitForSelector(".agent-done", { timeout: 5000 });
    const answer = (await page.evaluate(() => window.__test.agentSent)).find((m) => m.type === "control_response" && m.response.request_id === "ask-1");
    assert.deepEqual(answer.response.response.updatedInput.answers, {
      "Which loop should the sample use?": "for",
      "Which checks should run?": "Bounds, Overflow",
    });
    assert.deepEqual(await page.locator(".agent-questions .answered .answer").allTextContents(), ["for", "Bounds, Overflow"]);
    await page.click("#agent-new");
  });

  await check("@ offers files; choosing one puts its path in the message", async () => {
    await page.click("#agent-input");
    await page.keyboard.type("Explain @oth");
    await page.waitForSelector("#agent-mentions:not([hidden]) .row", { timeout: 3000 });
    assert.deepEqual(await page.locator("#agent-mentions .row .name").allTextContents(), ["other.frc"]);
    await shot("agent-mentions");
    await page.keyboard.press("Enter"); // chooses, doesn't send
    assert.equal(await page.locator("#agent-mentions").isHidden(), true);
    assert.equal(await page.inputValue("#agent-input"), "Explain @other.frc ");
    await page.keyboard.type("@zzz");
    await page.waitForSelector("#agent-mentions .empty");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#agent-mentions").isHidden(), true);
    await page.fill("#agent-input", "");
  });

  await check("/ at the start offers Claude Code's commands", async () => {
    await page.click("#agent-input");
    await page.keyboard.type("/co");
    await page.waitForSelector("#agent-mentions:not([hidden]) .row");
    // Claude Code listed its commands when the fake one started (system/init).
    assert.deepEqual(await page.locator("#agent-mentions .row .name").allTextContents(), ["/compact", "/context"]);
    assert.match(await page.locator("#agent-mentions .row .dir").first().textContent(), /Summarize/);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    // The project's own commands, as Claude Code listed them (system/init) in an earlier conversation.
    await page.waitForFunction(() => document.querySelectorAll("#agent-mentions .row").length === 4);
    assert.deepEqual(await page.locator("#agent-mentions .row .name").allTextContents(), ["/compact", "/context", "/init", "/fractal-check"]);
    await shot("agent-commands");
    await page.keyboard.type("co");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Tab");
    assert.equal(await page.inputValue("#agent-input"), "/context ");
    assert.equal(await page.locator("#agent-mentions").isHidden(), true);
    await page.keyboard.type("now");
    assert.equal(await page.locator("#agent-mentions").isHidden(), true); // past the command
    await page.fill("#agent-input", "");
  });

  await check("an attached image shows over the field and goes to Claude as an image block", async () => {
    // A real PNG: the app's 32px icon.
    const png = readFileSync("src-tauri/icons/32x32.png");
    await page.setInputFiles('#agent-composer input[type="file"]', { name: "shot.png", mimeType: "image/png", buffer: png });
    await page.waitForSelector("#agent-attachments:not([hidden]) .attachment img");
    await page.setInputFiles('#agent-composer input[type="file"]', { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
    await page.waitForSelector("#agent-attachments .problem");
    assert.match(await page.locator("#agent-attachments .problem").textContent(), /notes\.txt isn't a PNG/);
    assert.equal(await page.locator("#agent-attachments .attachment").count(), 1);
    await shot("agent-attachments");
    await page.fill("#agent-input", "Ask me about this screenshot");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".agent-user .thumbs img");
    assert.equal(await page.locator("#agent-attachments").isHidden(), true);
    const sent = (await page.evaluate(() => window.__test.agentSent)).filter((m) => m.type === "user").at(-1);
    const [image, text] = sent.message.content;
    assert.deepEqual(image, { type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } });
    assert.equal(text.type, "text");
    assert.match(text.text, /^Ask me about this screenshot/);
    // End the fake turn (it asks its questions).
    await page.waitForSelector(".agent-questions button:has-text('Skip')");
    await page.click(".agent-questions button:has-text('Skip')");
    await page.waitForSelector(".agent-done", { timeout: 5000 });
    await page.click("#agent-new");
  });

  await check("Fix with Claude on an issue banner sends the issue and an excerpt", async () => {
    await page.waitForSelector(".cm-issue-banner");
    const before = (await page.evaluate(() => window.__test.agentSent)).length;
    const tips = await hover(".cm-issue-banner");
    assert.ok(tips.some((t) => t.includes("Fix with Claude")), "the banner tooltip offers Fix with Claude");
    await shot("fix-with-claude");
    await page.click(".cm-issue-fix");
    await page.waitForFunction((n) => window.__test.agentSent.length > n, before);
    const sent = (await page.evaluate(() => window.__test.agentSent)).slice(before).find((m) => m.type === "user");
    const [text, context] = sent.message.content.split("\n\n<editor-context>");
    assert.match(text, /^Fix the error on line \d+ of (\/p\/)?main\.frc: /);
    assert.ok(text.endsWith(MESSAGE), text);
    assert.match(context, /compile the file to confirm/);
    assert.match(context, /\d+ > .*undefinedName/);
    assert.match(await page.locator(".agent-user").last().textContent(), /^Fix the error on line/);
    // End the fake turn: deny its edit.
    await page.waitForSelector(".agent-approval");
    await page.click('.agent-approval button:has-text("Deny")');
    await page.waitForSelector("#agent-status", { state: "hidden", timeout: 5000 });
    await page.click("#agent-new");
  });

  await check("the editor's find bar: count, next, options, replace", async () => {
    await page.click(".cm-content");
    await page.evaluate(() => window.__test.emit("menu", "find"));
    await page.waitForSelector(".find-bar .fb-input");
    await page.fill(".find-bar .fb-input", "i32");
    await page.waitForFunction(() => /^2 matches$|of 2$/.test(document.querySelector(".fb-count").textContent));
    await page.press(".find-bar .fb-input", "Enter");
    await page.waitForFunction(() => /^\d of 2$/.test(document.querySelector(".fb-count").textContent));
    await page.click('.fb-option[title="Match Case"]');
    await page.fill(".find-bar .fb-input", "I32");
    await page.waitForFunction(() => document.querySelector(".fb-count").textContent === "No results");
    await page.click('.fb-option[title="Match Case"]');
    await page.fill(".find-bar .fb-input", "i32");
    await shot("findbar");

    await page.evaluate(() => window.__test.emit("menu", "find-replace"));
    await page.waitForSelector(".fb-replace:not([hidden])");
    await page.fill(".fb-replace .fb-input", "u64");
    await page.click('.fb-button[title^="Replace every"]');
    await page.waitForFunction(() => document.querySelector(".fb-count").textContent === "No results");
    assert.equal((await page.locator(".cm-content").textContent()).match(/u64/g).length, 2);
    await shot("findbar-replace");
    await page.click(".fb-toggle"); // hide Replace again for later runs
    await page.press(".find-bar .fb-input", "Escape");
    await page.waitForSelector(".find-bar", { state: "detached" });
    await page.keyboard.press("ControlOrMeta+z"); // put i32 back
  });

  await check("the navigator buttons sit beside the window buttons, and move left in full screen", async () => {
    const left = () =>
      page.evaluate(() => ({
        toggle: Math.round(document.querySelector("#toggle-sidebar").getBoundingClientRect().left),
        project: Math.round(document.querySelector('.nav-tab[data-pane="project"]').getBoundingClientRect().left),
        top: Math.round(document.querySelector('.nav-tab[data-pane="project"]').getBoundingClientRect().top),
        mac: document.documentElement.classList.contains("mac"),
      }));
    const windowed = await left();
    assert.ok(windowed.top < 52, "in the title row");
    assert.ok(windowed.project > windowed.toggle, "after the toggle");
    await page.evaluate(() => document.documentElement.classList.add("fullscreen"));
    await page.waitForTimeout(400); // the slide
    const full = await left();
    if (windowed.mac) assert.equal(windowed.toggle - full.toggle, 80, "the traffic lights' space is gone");
    assert.equal(full.toggle, 10);
    assert.equal(full.project - full.toggle, windowed.project - windowed.toggle, "the group moves together");
    await shot("fullscreen");
    await page.evaluate(() => document.documentElement.classList.remove("fullscreen"));
  });

  await check("Find and Replace in Workspace: preview, Replace All in open and closed files", async () => {
    await page.evaluate(() => window.__test.emit("menu", "replace-in-workspace"));
    await page.waitForSelector("#replace-row:not([hidden])");
    await page.fill("#find-input", "undefinedName");
    await page.press("#find-input", "Enter");
    await page.waitForFunction(() => document.querySelectorAll(".find-file").length === 2);
    await page.fill("#replace-input", "answer");
    assert.equal(await page.locator(".find-match ins").first().textContent(), "answer");
    assert.equal(await page.locator(".find-match mark.replacing").count(), 3);
    await shot("replace");

    await page.click("#replace-all");
    await page.waitForFunction(() => document.querySelectorAll(".find-file").length === 0, null, { timeout: 5000 });
    const dialog = (await page.evaluate(() => window.__test.dialogs)).at(-1);
    assert.match(dialog, /Replace 3 results in 2 files with “answer”\?/);
    assert.match(dialog, /1 of these file isn't open/);
    // The open file was edited in the editor (undoable, unsaved)…
    assert.match(await page.locator(".cm-content").textContent(), /return answer;/);
    assert.equal(await page.locator(".tab.active.dirty").count(), 1);
    // …the closed one was written on disk.
    assert.ok((await page.evaluate(() => window.__test.commands)).includes("replace /p/other.frc 2"));
    await page.waitForFunction(() => document.querySelector("#find-summary").textContent === "No results");
    await page.keyboard.press("ControlOrMeta+z"); // undo in the editor puts it back
  });

  await check("a launch with nothing to open shows the welcome screen; New Project creates and opens one", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eEmpty = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector("#welcome:not([hidden])", { timeout: 5000 });
      assert.match(await fresh.locator(".welcome-empty").textContent(), /No Recent Projects/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/welcome.png` });

      await fresh.click('.welcome-action[data-action="new-project"]');
      await fresh.waitForSelector("#new-project:not([hidden])");
      assert.equal(await fresh.inputValue("#np-name"), "MyProject");
      assert.match(await fresh.locator("#np-location").textContent(), /^~\/Documents$/);
      await fresh.fill("#np-name", "2bad");
      assert.equal(await fresh.locator("#np-create").isDisabled(), true);
      assert.match(await fresh.locator("#np-error").textContent(), /starting with a letter/);
      await fresh.fill("#np-name", "Hello");
      assert.match(
        await fresh.locator("#np-preview").textContent(),
        /~\/Documents\/Hello\/ with build_config\.json and src\/Hello\.frc, as a Git repository with a first commit/,
      );
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/new-project.png` });
      await fresh.keyboard.press("Enter");

      await fresh.waitForSelector("#welcome[hidden]", { state: "attached" });
      await fresh.waitForSelector(".tab.active");
      assert.match(await fresh.locator(".tab.active").textContent(), /Hello\.frc/);
      assert.equal(await fresh.locator("#project-name").textContent(), "Hello");
      const commands = await fresh.evaluate(() => window.__test.commands);
      assert.ok(commands.includes("create /Users/me/Documents/Hello +git"), "a Git repository by default");

      // Window › Welcome lists it as a recent project.
      await fresh.evaluate(() => window.__test.emit("menu", "welcome"));
      await fresh.waitForSelector("#welcome:not([hidden]) .welcome-recent");
      assert.match(await fresh.locator(".welcome-recent").textContent(), /Hello~\/Documents/);
      await fresh.keyboard.press("Escape");
      await fresh.waitForSelector("#welcome[hidden]", { state: "attached" });
    } finally {
      await fresh.close();
    }
  });

  await check("a launch with a folder but no open files also shows the welcome screen", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1000, height: 600 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eEmpty = true;
      localStorage.setItem("workspace", "/p"); // the folder from last time
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector("#welcome:not([hidden])", { timeout: 5000 });
      assert.equal(await fresh.locator("#project-name").textContent(), "p"); // the folder is open behind it
      assert.equal(await fresh.locator(".tab").count(), 0);
    } finally {
      await fresh.close();
    }
  });

  await check("Git: tree letters, branch, change bars with Revert, stage and commit", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eTree = true; // opens /p, a fake repository
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector('.tree-row[data-path="/p/main.frc"].git-modified', { timeout: 5000 });
      const letter = (path) => fresh.locator(`.tree-row[data-path="${path}"] .git-badge`).textContent();
      assert.equal(await letter("/p/main.frc"), "M");
      assert.equal(await letter("/p/README.md"), "A");
      assert.equal(await letter("/p/notes.txt"), "U");
      assert.match(await fresh.locator("#status-git").textContent(), /main ↑1/);
      assert.equal(await fresh.locator('.nav-tab[data-pane="git"] .nav-badge').textContent(), "3");

      // main.frc differs from HEAD on line 4: a "changed" bar there.
      await fresh.waitForSelector(".cm-git-modified");
      assert.equal(await fresh.locator(".cm-git-gutter .cm-git-modified").count(), 1);
      await fresh.locator(".cm-git-gutter .cm-gutterElement:has(.cm-git-modified)").dispatchEvent("mousedown");
      await fresh.waitForSelector(".cm-git-peek");
      assert.match(await fresh.locator(".cm-git-peek-old").textContent(), /return 0;/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-peek.png` });
      await fresh.locator(".cm-git-peek button", { hasText: "Revert" }).dispatchEvent("mousedown");
      await fresh.waitForSelector(".cm-git-modified", { state: "detached" });
      assert.match(await fresh.locator(".cm-content").textContent(), /return 0;/);
      await fresh.click(".cm-content");
      await fresh.keyboard.press("ControlOrMeta+z"); // the revert is undoable
      await fresh.waitForSelector(".cm-git-modified");

      // Side by side: last commit on the left, working copy on the right.
      await fresh.evaluate(() => window.__test.emit("menu", "compare"));
      await fresh.waitForSelector("#compare:not([hidden]) .cm-merge-b");
      assert.match(await fresh.locator("#compare .cm-merge-a .cm-content").textContent(), /return 0;/);
      assert.match(await fresh.locator("#compare .cm-merge-b .cm-content").textContent(), /return undefinedName;/);
      assert.equal(await fresh.locator(".compare-count").textContent(), "1 change");
      assert.match(await fresh.locator(".compare-title").textContent(), /main\.frc — Last Commit↔main\.frc — Working Copy/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-compare.png` });
      await fresh.locator(".compare-revert").first().dispatchEvent("mousedown");
      await fresh.waitForFunction(() => document.querySelector(".compare-count").textContent === "No changes");
      await fresh.click(".compare-done");
      await fresh.waitForSelector("#compare", { state: "hidden" });
      // The working copy is the open file: it changed too.
      assert.match(await fresh.locator(".cm-content").textContent(), /return 0;/);
      assert.equal(await fresh.locator(".cm-git-modified").count(), 0);

      // Source Control: groups, stage one file, commit.
      await fresh.evaluate(() => window.__test.emit("menu", "show-source-control"));
      await fresh.waitForSelector("#git-navigator:not([hidden]) .git-group");
      const groups = await fresh.locator(".git-group-head").allTextContents();
      assert.deepEqual(groups.map((g) => g.replace(/\s+/g, " ").trim()), ["Staged Changes1", "Changes2"]);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-pane.png` });
      const notes = fresh.locator(".git-file", { hasText: "notes.txt" });
      await notes.hover();
      await notes.locator('button[title="Stage"]').click();
      await fresh.waitForFunction(() => document.querySelectorAll(".git-group")[0]?.querySelectorAll(".git-file").length === 2);
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git stage /p/notes.txt"));

      await fresh.fill("#git-message", "Add notes");
      await fresh.press("#git-message", "Meta+Enter");
      await fresh.waitForSelector(".git-flash");
      assert.match(await fresh.locator(".git-flash").textContent(), /Committed def5678 Add notes/);
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git commit Add notes"));
      assert.equal(await fresh.inputValue("#git-message"), "");
      assert.equal(await fresh.locator("#git-commit").isDisabled(), true, "no message, no commit");
      assert.match(await fresh.locator("#status-git").textContent(), /main ↑2/);

      // Branches: the picker lists them, switches, and creates new ones.
      await fresh.click("#status-git");
      await fresh.waitForSelector("#branch-picker:not([hidden]) .bp-item");
      const rows = await fresh.locator(".bp-item .qo-name").allTextContents();
      assert.deepEqual(rows, ["maincurrent", "feature/login", "origin/experiment", "v0.1"]);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/branches.png` });
      await fresh.fill("#branch-input", "login");
      await fresh.press("#branch-input", "Enter"); // "login" isn't a branch: the first row creates it
      await fresh.waitForFunction(() => /login/.test(document.querySelector("#status-git").textContent));
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git create login"));

      await fresh.evaluate(() => window.__test.emit("menu", "switch-branch"));
      await fresh.waitForSelector("#branch-picker:not([hidden]) .bp-item");
      await fresh.fill("#branch-input", "feature");
      await fresh.press("#branch-input", "ArrowDown"); // past "Create branch “feature”"
      await fresh.press("#branch-input", "Enter");
      await fresh.waitForFunction(() => /feature\/login/.test(document.querySelector("#status-git").textContent));
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git switch feature/login"));
      assert.match(await fresh.locator("#git-branch").textContent(), /feature\/login/);

      // Delete a merged branch; an unmerged one needs a second yes (force).
      await fresh.click("#status-git");
      await fresh.waitForSelector("#branch-picker:not([hidden]) .bp-item");
      assert.equal(
        await fresh.locator('.bp-item:has-text("feature/login") .bp-button[title^="Delete"]').count(),
        0,
        "the current branch can't be deleted",
      );
      const login = fresh.locator(".bp-item", { has: fresh.locator('.qo-name:text-is("login")') });
      await login.hover();
      if (process.env.E2E_SHOTS) await fresh.locator("#branch-picker .qo-panel").screenshot({ path: `${process.env.E2E_SHOTS}/branch-manage.png` });
      await login.locator('.bp-button[title^="Delete"]').dispatchEvent("mousedown");
      await fresh.waitForFunction(() => window.__test.commands.includes("git branch -d login"));
      await fresh.waitForSelector("#branch-picker:not([hidden])");
      await fresh.waitForFunction(() => ![...document.querySelectorAll(".bp-item .qo-name")].some((n) => n.textContent === "login"));
      const main = fresh.locator(".bp-item", { has: fresh.locator('.qo-name:text-is("main")') });
      await main.hover();
      await main.locator('.bp-button[title^="Delete"]').dispatchEvent("mousedown");
      await fresh.waitForFunction(() => window.__test.commands.includes("git branch -D main"));
      const dialogs = await fresh.evaluate(() => window.__test.dialogs);
      assert.ok(dialogs.some((d) => /“main” has commits that aren't in any other branch/.test(d)));
      await fresh.press("#branch-input", "Escape");

      // Rename the current branch (Source Control › Rename Branch…).
      await fresh.evaluate(() => window.__test.emit("menu", "rename-branch"));
      await fresh.waitForSelector("#prompt:not([hidden])");
      assert.equal(await fresh.inputValue("#prompt-input"), "feature/login");
      await fresh.fill("#prompt-input", "feature/sign in");
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForFunction(() => /feature\/sign-in/.test(document.querySelector("#status-git").textContent));
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git branch -m feature/login feature/sign-in"));
    } finally {
      await fresh.close();
    }
  });

  await check("Git: history, a past commit side by side, file history, stash", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eTree = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector('.tree-row[data-path="/p/main.frc"].git-modified', { timeout: 5000 });
      await fresh.evaluate(() => window.__test.emit("menu", "git-history"));
      await fresh.waitForSelector("#git-history:not([hidden]) .git-commit");
      assert.equal(await fresh.locator(".git-commit").count(), 3);
      assert.deepEqual(await fresh.locator(".git-commit").first().locator(".git-ref").allTextContents(), ["main", "origin/main"]);
      assert.match(await fresh.locator(".git-commit").nth(1).textContent(), /v0\.1Add a variable/);
      await fresh.locator(".git-commit-head").first().click();
      await fresh.waitForSelector(".git-commit.open .git-commit-files .git-file");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-history.png` });
      await fresh.locator(".git-commit-files .git-file").first().click();
      await fresh.waitForSelector("#compare:not([hidden]) .cm-merge-b");
      assert.match(await fresh.locator(".compare-title").textContent(), /main\.frc — before c3c3c3c↔main\.frc — c3c3c3c/);
      assert.match(await fresh.locator("#compare .cm-merge-a .cm-content").textContent(), /return 1;/);
      assert.match(await fresh.locator("#compare .cm-merge-b .cm-content").textContent(), /return 0;/);
      await fresh.click(".compare-done");
      await fresh.waitForSelector("#compare", { state: "hidden" });

      // Tag a past commit, then check it out (not on a branch) and go back.
      await fresh.locator(".git-commit-head").nth(1).click(); // open it: its actions show
      const second = fresh.locator(".git-commit").nth(1);
      await second.locator('.git-text-button:text("Tag…")').click();
      await fresh.waitForSelector("#prompt:not([hidden])");
      await fresh.fill("#prompt-input", "v0.2");
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForFunction(() => window.__test.commands.includes("git tag v0.2 c2"));
      await fresh.waitForSelector(".git-commit:nth-child(2).open .git-commit-actions");
      await fresh.locator(".git-commit").nth(1).locator('.git-text-button:text("Check Out")').click();
      await fresh.waitForFunction(() => window.__test.commands.includes("git checkout --detach c2c2c2c"));
      await fresh.click('.git-mode[data-mode="changes"]');
      await fresh.waitForSelector("#git-detached:not([hidden])");
      assert.match(await fresh.locator("#git-detached").textContent(), /Looking at c2c2c2c — not on a branch/);
      assert.match(await fresh.locator("#status-git").textContent(), /c2c2c2c/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-detached.png` });
      await fresh.click('#git-detached button:text("Back to main")');
      await fresh.waitForSelector("#git-detached", { state: "hidden" });
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git switch main"));

      // Tags in the branch picker: push one.
      await fresh.click("#status-git");
      await fresh.waitForSelector("#branch-picker:not([hidden]) .bp-item");
      const tagRows = fresh.locator(".bp-item", { has: fresh.locator('.qo-name:text-is("v0.1")') });
      assert.match(await tagRows.textContent(), /First release · c2c2c2c/);
      await tagRows.hover();
      await tagRows.locator('.bp-button[title="Push Tag to origin"]').dispatchEvent("mousedown");
      await fresh.waitForFunction(() => window.__test.commands.includes("git push tag v0.1"));
      await fresh.press("#branch-input", "Escape");
      await fresh.click('.git-mode[data-mode="history"]');

      await fresh.evaluate(() => window.__test.emit("menu", "git-file-history"));
      await fresh.waitForSelector("#git-history-filter:not([hidden])");
      assert.match(await fresh.locator("#git-history-filter").textContent(), /History of main\.frc/);
      await fresh.waitForFunction(() => window.__test.commands.includes("git log /p/main.frc"));

      // Back to all history: revert one of this branch's commits…
      await fresh.click("#git-history-filter button");
      await fresh.waitForSelector("#git-history-filter", { state: "hidden" });
      const openCommit = async (n) => {
        const box = fresh.locator(".git-commit").nth(n);
        await box.waitFor();
        if (!/\bopen\b/.test((await box.getAttribute("class")) ?? "")) await box.locator(".git-commit-head").click();
        await box.locator(".git-commit-actions").waitFor();
        return box;
      };
      let first = await openCommit(0);
      assert.equal(await first.locator('.git-text-button:text("Cherry-Pick")').count(), 0, "your own branch: revert, not pick");
      await first.locator('.git-text-button:text("Revert")').click();
      await fresh.waitForFunction(() => window.__test.commands.includes("git revert c3"));
      await fresh.waitForSelector(".git-flash");
      assert.match(await fresh.locator(".git-flash").first().textContent(), /Reverted c3c3c3c on main\./);

      // …then show another branch's history and cherry-pick from it.
      await fresh.click('.git-mode[data-mode="history"]');
      await fresh.selectOption("#git-history-ref", "feature/login");
      await fresh.waitForFunction(() => window.__test.commands.includes("git log all @feature/login"));
      first = await openCommit(0);
      assert.equal(await first.locator('.git-text-button:text("Revert")').count(), 0);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-cherry-pick.png` });
      await first.locator('.git-text-button:text("Cherry-Pick")').click();
      await fresh.waitForFunction(() => window.__test.commands.includes("git cherry-pick c3"));
      await fresh.waitForFunction(() => /Cherry-picked c3c3c3c onto main\./.test(document.querySelector(".git-flash")?.textContent ?? ""));

      // Stash: from the Changes group, with a message; then pop it.
      await fresh.click('.git-mode[data-mode="changes"]');
      await fresh.locator(".git-group-head", { hasText: "Changes" }).last().hover();
      await fresh.click('.git-group-head button[title="Stash Changes…"]');
      await fresh.waitForSelector("#prompt:not([hidden])");
      assert.equal(await fresh.locator("#prompt-check").isChecked(), true, "new files are included by default");
      await fresh.fill("#prompt-input", "wip");
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForSelector("#git-stashes .git-stash");
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git stash push wip +untracked"));
      assert.equal(await fresh.locator("#git-stashes .git-stash .name").textContent(), "wip");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-stash.png` });
      await fresh.locator("#git-stashes .git-stash").hover();
      await fresh.click('#git-stashes .git-text-button:text("Pop")');
      await fresh.waitForSelector("#git-stashes .git-stash", { state: "detached" });
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git stash pop 0"));
    } finally {
      await fresh.close();
    }
  });

  await check("Git: a merge conflict resolved in the editor; blame", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eTree = true;
      window.__e2eConflict = true; // main.frc has conflict markers; a merge is in progress
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector(".cm-conflict-bar", { timeout: 5000 });
      assert.match(await fresh.locator(".cm-conflict-bar").textContent(), /Merge conflictAccept CurrentAccept IncomingAccept BothCompare/);
      assert.equal(await fresh.locator(".cm-conflict-ours").count(), 1);
      assert.equal(await fresh.locator(".cm-conflict-theirs").count(), 1);

      await fresh.evaluate(() => window.__test.emit("menu", "show-source-control"));
      await fresh.waitForSelector("#git-operation:not([hidden])");
      assert.match(await fresh.locator("#git-operation").textContent(), /Merging “feature” into main1 file has conflicts/);
      assert.equal(await fresh.locator('#git-operation button:text("Continue")').isDisabled(), true);
      assert.equal(await fresh.locator(".git-conflicts .git-file .name").textContent(), "main.frc");
      assert.equal(await fresh.inputValue("#git-message"), "Merge branch 'feature'");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-conflict.png` });

      await fresh.locator(".cm-conflict-button.theirs").dispatchEvent("mousedown");
      await fresh.waitForSelector(".cm-conflict-bar", { state: "detached" });
      const text = await fresh.locator(".cm-content").textContent();
      assert.match(text, /return 1;/);
      assert.doesNotMatch(text, /<<<<<<<|return 0;/);

      await fresh.locator(".git-conflicts .git-file").hover();
      await fresh.click('.git-conflicts button[title="Mark Resolved (stage)"]');
      await fresh.waitForFunction(() => !document.querySelector(".git-conflicts"));
      const commands = await fresh.evaluate(() => window.__test.commands);
      assert.ok(commands.includes("git stage /p/main.frc"));
      assert.ok((await fresh.evaluate(() => window.__test.saved)).includes("/p/main.frc"), "saved before staging");
      await fresh.waitForFunction(() => !document.querySelector('#git-operation button.primary')?.disabled);
      await fresh.click('#git-operation button:text("Continue")');
      await fresh.waitForSelector("#git-operation", { state: "hidden" });
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git merge --continue"));

      // Blame: authors beside the lines; off again.
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-blame"));
      await fresh.waitForSelector(".cm-blame-gutter .cm-blame-author");
      assert.deepEqual(await fresh.locator(".cm-blame-author").allTextContents(), ["Ann", "Bob"]);
      assert.match(await fresh.locator(".cm-blame-line.first").first().getAttribute("title"), /First\nAnn/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/git-blame.png` });
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-blame"));
      await fresh.waitForSelector(".cm-blame-gutter", { state: "detached" });

      // Start a merge: the picker asks which branch (not the current one).
      await fresh.evaluate(() => window.__test.emit("menu", "git-merge"));
      await fresh.waitForSelector("#branch-picker:not([hidden]) .bp-item");
      assert.equal(await fresh.getAttribute("#branch-input", "placeholder"), "Merge which branch into main?");
      const names = await fresh.locator(".bp-item .qo-name").allTextContents();
      assert.ok(!names.some((n) => n.startsWith("main")), "the current branch isn't offered");
      await fresh.fill("#branch-input", "feature/login");
      await fresh.press("#branch-input", "Enter");
      await fresh.waitForSelector(".git-flash");
      assert.match(await fresh.locator(".git-flash").textContent(), /Fast-forwarded main to feature\/login\./);
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git merge feature/login"));

      // A rebase that stops on conflicts: the banner and conflicts take over.
      await fresh.evaluate(() => window.__test.emit("menu", "git-rebase"));
      await fresh.waitForSelector("#branch-picker:not([hidden]) .bp-item");
      assert.equal(await fresh.getAttribute("#branch-input", "placeholder"), "Rebase main onto which branch?");
      await fresh.fill("#branch-input", "experiment");
      await fresh.press("#branch-input", "Enter");
      await fresh.waitForSelector("#git-operation:not([hidden])");
      assert.match(await fresh.locator("#git-operation").textContent(), /Rebasing main onto abc1234/);
      assert.match(await fresh.locator(".git-flash").textContent(), /The rebase stopped on conflicts/);
      assert.equal(await fresh.locator(".git-conflicts .git-file").count(), 1);
      assert.ok((await fresh.evaluate(() => window.__test.commands)).includes("git rebase origin/experiment"));
    } finally {
      await fresh.close();
    }
  });

  await check("assembly and other languages are highlighted", async () => {
    const asm = readFileSync("src/language/__tests__/fixtures/hello.asm", "utf8");
    const rust = 'fn main() {\n    // say hi\n    let name = "Fractal";\n    println!("Hello, {name}!");\n}\n';
    const fresh = await browser.newPage({ viewport: { width: 1000, height: 560 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript((files) => {
      window.__e2eFiles = files;
    }, { "/p/main.rs": rust, "/p/build/intermediate/Hello.asm": asm });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector(".tab.active");
      // The last opened (Hello.asm) is active: NASM is built in.
      await fresh.waitForFunction(() => document.querySelectorAll(".cm-line span").length > 20);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/asm.png` });
      const colors = await fresh.evaluate(() => {
        const color = (text) => {
          const span = [...document.querySelectorAll(".cm-line span")].find((s) => s.textContent === text);
          return span ? getComputedStyle(span).color : null;
        };
        return { mov: color("mov"), rbp: color("rbp"), section: color("section"), str: color('"Hello, Fractal!"') };
      });
      assert.ok(colors.mov && colors.rbp && colors.section && colors.str, JSON.stringify(colors));
      assert.equal(new Set(Object.values(colors)).size, 4, "instruction, register, directive and string differ");
      // Rust arrives lazily.
      await fresh.click(".tab >> text=main.rs");
      await fresh.waitForFunction(() =>
        [...document.querySelectorAll(".cm-line span")].some((s) => s.textContent === "fn"),
      );
      // Line numbers line up with the text after the language arrives.
      await fresh.waitForTimeout(300);
      const tops = await fresh.evaluate(() => {
        const top = (el) => Math.round(el.getBoundingClientRect().top);
        const lines = [...document.querySelectorAll(".cm-content .cm-line")].slice(0, 5).map(top);
        const numbers = [...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement")]
          .filter((el) => /^\d+$/.test(el.textContent) && getComputedStyle(el).visibility !== "hidden")
          .slice(0, 5)
          .map(top);
        return { lines, numbers };
      });
      assert.deepEqual(tops.numbers, tops.lines);
      const comment = await fresh.evaluate(() => {
        const span = [...document.querySelectorAll(".cm-line span")].find((s) => s.textContent === "// say hi");
        return span && getComputedStyle(span).color;
      });
      assert.ok(comment, "the comment is highlighted");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/rust.png` });
    } finally {
      await fresh.close();
    }
  });

  await check("Fractal navigation: symbols in Open Quickly, references, edit in scope, rename, document items", async () => {
    const SRC = [
      "<define>",
      "fn add(a: i32, b: i32): i32 {",
      "    return a + b;",
      "}",
      "class Point {",
      "    public x: i32;",
      "    public length(): i32 {",
      "        return x;",
      "    }",
      "}",
      "fn main(): i32 {",
      "    let total = add(1, 2);",
      "    return add(total, 3);",
      "}",
      "<!define>",
      "",
    ].join("\n");
    const UTIL = "<define>\nfn helper(): i32 {\n    return 0;\n}\n<!define>\n";
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript((files) => {
      window.__e2eFiles = files;
    }, { "/p/util.frc": UTIL, "/p/main.frc": SRC });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector(".tab.active");
      const content = () => fresh.locator(".cm-content").textContent();

      // Open Quickly finds symbols in any .frc file.
      await fresh.evaluate(() => window.__test.emit("menu", "open-quickly"));
      assert.equal(await fresh.locator("#quick-open .qo-icon svg").count(), 1, "Open Quickly has its search icon");
      await fresh.fill("#quick-open-input", "help");
      await fresh.waitForSelector(".qo-symbol");
      assert.match(await fresh.locator(".qo-symbol").first().textContent(), /ƒhelperutil\.frc:2/);
      await fresh.fill("#quick-open-input", "add");
      await fresh.waitForFunction(() => /^ƒadd/.test(document.querySelector(".qo-item")?.textContent ?? ""));
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/symbols-quick-open.png` });
      await fresh.press("#quick-open-input", "Enter");
      await fresh.waitForFunction(() => /main\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      // The jump bar shows the function the cursor is in.
      await fresh.waitForSelector("#jumpbar .crumb.symbol");
      assert.equal(await fresh.locator("#jumpbar .crumb.symbol").textContent(), "ƒadd");

      // Find References: the definition and both calls.
      await fresh.evaluate(() => window.__test.emit("menu", "find-references"));
      await fresh.waitForSelector("#find-navigator:not([hidden]) .find-match");
      assert.equal(await fresh.locator("#find-summary").textContent(), "3 references to add");
      assert.equal(await fresh.locator(".find-match").count(), 3);

      // Edit All in Scope: every occurrence selected; typing renames them all.
      await fresh.click(".cm-content");
      await fresh.evaluate(() => window.__test.emit("menu", "open-quickly"));
      await fresh.fill("#quick-open-input", "add");
      await fresh.waitForFunction(() => /^ƒadd/.test(document.querySelector(".qo-item")?.textContent ?? ""));
      await fresh.press("#quick-open-input", "Enter");
      await fresh.waitForTimeout(150);
      await fresh.evaluate(() => window.__test.emit("menu", "edit-all-in-scope"));
      await fresh.keyboard.type("sum");
      let text = await content();
      assert.equal((text.match(/\bsum\(/g) ?? []).length, 3, text);
      assert.doesNotMatch(text, /\badd\(/);

      // Rename Symbol: a clash is refused; a free name renames all three.
      await fresh.evaluate(() => window.__test.emit("menu", "rename-symbol"));
      await fresh.waitForSelector("#prompt:not([hidden])");
      assert.equal(await fresh.inputValue("#prompt-input"), "sum");
      await fresh.fill("#prompt-input", "main");
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForFunction(() => window.__test.dialogs.some((d) => /“main” is already used here/.test(d)));
      assert.equal(((await content()).match(/\bsum\(/g) ?? []).length, 3, "nothing changed");
      await fresh.evaluate(() => window.__test.emit("menu", "rename-symbol"));
      await fresh.waitForSelector("#prompt:not([hidden])");
      await fresh.fill("#prompt-input", "plus");
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForFunction(() => (document.querySelector(".cm-content").textContent.match(/\bplus\(/g) ?? []).length === 3);

      // Document Items: filter, jump; the jump bar follows (class › method).
      await fresh.evaluate(() => window.__test.emit("menu", "document-items"));
      await fresh.waitForSelector("#doc-items:not([hidden]) .doc-item");
      assert.deepEqual(await fresh.locator(".doc-item-name").allTextContents(), ["plus", "Point", "x", "length", "main"]);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/document-items.png` });
      await fresh.keyboard.type("len");
      await fresh.keyboard.press("Enter");
      await fresh.waitForSelector("#doc-items", { state: "hidden" });
      await fresh.waitForFunction(() => document.querySelectorAll("#jumpbar .crumb.symbol").length === 2);
      assert.deepEqual(await fresh.locator("#jumpbar .crumb.symbol").allTextContents(), ["CPoint", "Mlength"]);
    } finally {
      await fresh.close();
    }
  });

  await check("editor extras: minimap, guides, sticky scroll, split editor, format document", async () => {
    const body = Array.from({ length: 80 }, (_, i) => `    let v${i} = ${i};`).join("\n");
    const SRC = `<define>\nfn big(): i32 {\n${body}\n    return 0;\n}\nfn tidy(): i32 {\nlet x = 1;   \n\n\n      return x;\n}\n<!define>\n`;
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript((files) => {
      window.__e2eFiles = files;
    }, { "/p/main.frc": SRC });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector("#editor .cm-line");
      assert.equal(await fresh.locator("#editor .cm-minimap-gutter").count(), 1, "minimap");
      assert.ok((await fresh.locator("#editor .cm-indent-markers").count()) > 0, "indent guides");

      // Sticky scroll: scrolled into big(), its header stays at the top.
      await fresh.evaluate(() => (document.querySelector("#editor .cm-scroller").scrollTop = 600));
      await fresh.waitForSelector("#editor .cm-sticky:not([hidden]) .cm-sticky-line");
      const sticky = await fresh.locator("#editor .cm-sticky-line").allTextContents();
      assert.ok(sticky.some((t) => /fn big\(\): i32 \{/.test(t)), JSON.stringify(sticky));
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/sticky-minimap.png` });
      await fresh.locator("#editor .cm-sticky-line", { hasText: "fn big" }).dispatchEvent("mousedown");
      // Scrolled to the header: it's in the text again, not pinned (the outer <define> may be).
      await fresh.waitForFunction(() =>
        ![...document.querySelectorAll("#editor .cm-sticky:not([hidden]) .cm-sticky-line")].some((l) => l.textContent.includes("fn big")),
      );

      // Split editor: the same file on the right; edits go both ways.
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-split"));
      await fresh.waitForSelector("#split-pane:not([hidden]) .cm-content");
      assert.equal(await fresh.locator("#split-file option:checked").textContent(), "main.frc");
      await fresh.locator("#split-body .cm-content").click();
      await fresh.keyboard.press("Meta+ArrowUp");
      await fresh.keyboard.type("// from split\n");
      await fresh.waitForFunction(() => document.querySelector("#editor .cm-content").textContent.includes("// from split"));
      assert.equal(await fresh.locator(".tab.active.dirty").count(), 1, "the tab shows the edit");
      await fresh.locator("#editor .cm-content").click();
      await fresh.keyboard.press("Meta+ArrowUp");
      await fresh.keyboard.type("// from main\n");
      await fresh.waitForFunction(() => document.querySelector("#split-body .cm-content").textContent.includes("// from main"));
      // Menu commands act on the pane typed in last: toggle comment in the split.
      await fresh.locator("#split-body .cm-content").click();
      await fresh.keyboard.press("Meta+ArrowUp");
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-comment"));
      await fresh.waitForFunction(() => !document.querySelector("#editor .cm-line").textContent.startsWith("//"));
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/split.png` });
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-split"));
      await fresh.waitForSelector("#split-pane", { state: "hidden" });

      // Format Document re-indents tidy() and tidies blank lines and trailing spaces.
      await fresh.locator("#editor .cm-content").click();
      await fresh.evaluate(() => window.__test.emit("menu", "format-document"));
      await fresh.keyboard.press("Meta+ArrowDown"); // the end of the file is off screen (lines render as they scroll in)
      await fresh.waitForFunction(() => document.querySelector("#editor .cm-content").textContent.includes("fn tidy(): i32 {    let x = 1;    return x;"));
    } finally {
      await fresh.close();
    }
  });

  await check("the navigator shows each file's errors and warnings, and folder totals", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eTree = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      const badge = (path) => fresh.locator(`.tree-row[data-path="${path}"] .issue-badge`);
      // main.frc is open: its live check has an error.
      await fresh.waitForSelector('.tree-row[data-path="/p/main.frc"] .issue-badge.errors', { timeout: 8000 });
      assert.equal(await badge("/p/main.frc").textContent(), "1");
      assert.equal(await fresh.locator('.tree-row[data-path="/p/main.frc"].has-errors').count(), 1);
      // math.frc isn't open: checked in the background — a warning only.
      await fresh.waitForSelector('.tree-row[data-path="/p/math.frc"] .issue-badge.warnings');
      assert.equal(await badge("/p/math.frc").textContent(), "1");
      assert.match(await badge("/p/math.frc").getAttribute("title"), /^1 warning$/);
      // src/util.frc (inside a closed folder): the folder shows the total.
      await fresh.waitForSelector('.tree-row[data-path="/p/src"] .issue-badge.errors');
      assert.match(await badge("/p/src").getAttribute("title"), /1 error in this folder/);
      assert.match(await badge("/p").getAttribute("title"), /2 errors, 1 warning in this folder/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/issue-badges.png` });

      // The Issue navigator lists them all, closed files included; the toolbar counts the project.
      await fresh.waitForFunction(() => document.querySelector("#activity-issues")?.textContent.replace(/\s+/g, "") === "21");
      await fresh.evaluate(() => window.__test.emit("menu", "show-issue-navigator"));
      await fresh.waitForSelector("#issue-navigator:not([hidden]) .issue-file");
      assert.deepEqual(await fresh.locator(".issue-file .find-file-header .name").allTextContents(), ["main.frc", "math.frc", "util.frc"]);
      assert.equal(await fresh.locator("#issue-summary").textContent(), "2 errors, 1 warning");
      await fresh.click('.issue-filter[data-kind="error"]'); // warnings only
      assert.deepEqual(await fresh.locator(".issue-row .issue-message").allTextContents(), ["Unused value"]);
      await fresh.click('.issue-filter[data-kind="error"]');
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/issue-navigator.png` });
      // Clicking a problem in a closed file opens it there.
      await fresh.locator(".issue-file", { hasText: "util.frc" }).locator(".issue-row").click();
      await fresh.waitForFunction(() => /util\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      await fresh.waitForFunction(() => /Line: 4/.test(document.querySelector("#status-pos")?.textContent ?? ""));
      await fresh.click(".tab >> text=main.frc");

      // Fix with Claude on a problem in a file that isn't open: the message names it.
      const mathRow = fresh.locator(".issue-file", { hasText: "math.frc" }).locator(".issue-row");
      await mathRow.hover();
      await mathRow.locator(".issue-fix").click();
      await fresh.waitForSelector("#agent-panel:not([hidden])");
      await fresh.waitForFunction(() => window.__test.agentSent.some((m) => m.type === "user"));
      const asked = (await fresh.evaluate(() => window.__test.agentSent)).find((m) => m.type === "user").message.content;
      assert.match(asked, /^Fix the warning on line \d+ of math\.frc: Unused value\n\n<editor-context>/);
      assert.ok(!asked.includes("```"), "no excerpt for a closed file");

      // Fix main.frc's error in the editor: its badge goes, totals follow.
      await fresh.locator(".cm-content").click();
      await fresh.keyboard.press("ControlOrMeta+a");
      await fresh.keyboard.type("<define>\nfn main(): i32 {\n    return 0;\n}\n<!define>\n");
      await fresh.waitForSelector('.tree-row[data-path="/p/main.frc"] .issue-badge', { state: "detached", timeout: 8000 });
      await fresh.waitForFunction(() => /1 error, 1 warning in this folder/.test(document.querySelector('.tree-row[data-path="/p"] .issue-badge')?.title ?? ""));
    } finally {
      await fresh.close();
    }
  });

  await check("a Fractal project: files checked together, main file, definitions across files", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eProject = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      // The main file is marked; square.frc (closed) gets its error from the project check.
      await fresh.waitForSelector('.tree-row[data-path="/q/src"]');
      if (!(await fresh.locator('.tree-row[data-path="/q/src/app.frc"]').count())) await fresh.click('.tree-row[data-path="/q/src"]');
      await fresh.waitForSelector('.tree-row[data-path="/q/src/app.frc"] .main-badge');
      assert.equal(await fresh.locator(".main-badge").count(), 1);
      await fresh.waitForSelector('.tree-row[data-path="/q/src/square.frc"] .issue-badge.errors', { timeout: 8000 });
      const hooks = () => fresh.evaluate(() => ({ file: window.__test.fileChecks, project: window.__test.projectChecks }));
      const { file, project } = await hooks();
      assert.equal(file, 0, "no single-file checks in a project");
      assert.ok(project.some((paths) => paths.includes("/q/src/app.frc")), "the open file's text is sent");

      /** Hover the first occurrence of `word` in the editor; the tooltip texts. */
      const hoverWord = async (word) => {
        await fresh.mouse.move(5, 5);
        await fresh.waitForTimeout(400);
        const box = await fresh.evaluate((w) => {
          const walker = document.createTreeWalker(document.querySelector("#editor .cm-content"), NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const i = n.textContent.indexOf(w);
            if (i < 0) continue;
            const range = document.createRange();
            range.setStart(n, i);
            range.setEnd(n, i + 1);
            const r = range.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          }
          return null;
        }, word);
        assert.ok(box, `${word} is in the editor`);
        await fresh.mouse.move(box.x - 1, box.y);
        await fresh.mouse.move(box.x, box.y);
        await fresh.waitForTimeout(1000);
        return (await fresh.locator(".cm-quick-help").allTextContents()).join(" ");
      };
      // Quick Help for a file function and a class defined in square.frc (with its layout).
      const square = await hoverWord("square");
      assert.match(square, /square\(x: i32\): i32/);
      assert.match(square, /square\.frc, line 1/);
      const vec = await hoverWord("Vec");
      assert.match(vec, /16 bytes, aligned to 8/);
      assert.match(vec, /\+0\s*x/);
      assert.match(vec, /\+8\s*y/);
      // A keyword explains itself, with an example.
      const ret = await hoverWord("return");
      assert.match(ret, /Ends the function and gives its value back/);
      assert.match(ret, /fn largest/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/keyword-help.png` });
      // ⌘-click on square opens square.frc.
      await fresh.mouse.move(5, 5);
      const at = await fresh.evaluate(() => {
        const walker = document.createTreeWalker(document.querySelector("#editor .cm-content"), NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.indexOf("square");
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i + 1);
          range.setEnd(n, i + 2);
          const r = range.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
        return null;
      });
      await fresh.keyboard.down("Meta");
      await fresh.mouse.click(at.x, at.y);
      await fresh.keyboard.up("Meta");
      await fresh.waitForFunction(() => /square\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/project.png` });

      // With the compiler's symbols: Quick Help shows its types; rename reaches every file.
      await fresh.mouse.move(5, 5); // the hover popup can cover the tabs
      await fresh.click(".tab >> text=app.frc");
      await fresh.waitForFunction(() => /app\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      const v = await hoverWord("v");
      assert.match(v, /let v: Vec/);
      assert.match(v, /Local · line 1/);
      assert.match(v, /The vector we square\./, "the compiler's /// doc");
      // Call Hierarchy on `square(…)`: app.frc's code calls it; clicking the caller shows the call.
      const squareAt = await fresh.evaluate(() => {
        const line = document.querySelectorAll("#editor .cm-content .cm-line")[1];
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.indexOf("square");
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i + 2);
          range.setEnd(n, i + 3);
          const r = range.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
        return null;
      });
      await fresh.mouse.click(squareAt.x, squareAt.y);
      await fresh.evaluate(() => window.__test.emit("menu", "call-hierarchy"));
      await fresh.waitForSelector("#find-navigator:not([hidden]) .call-row");
      assert.equal(await fresh.textContent("#find-summary"), "1 caller of square.frc");
      assert.equal(await fresh.textContent(".call-row .call-name"), "app.frc (top level)");
      assert.equal(await fresh.textContent(".call-row .call-detail"), "app.frc:2");
      await fresh.click("#editor .cm-line >> nth=0");
      await fresh.click(".call-row");
      await fresh.waitForFunction(() => /square\(v\.x\)/.test(document.querySelector("#editor .cm-activeLine")?.textContent ?? ""));
      await fresh.click(".call-direction-button[data-direction=outgoing]");
      assert.equal(await fresh.textContent("#find-summary"), "0 functions called by square.frc");
      await fresh.waitForSelector(".call-empty");

      // Refactor: Add Type Annotation on `v` writes the compiler's type; undo takes it back.
      const editorText = () =>
        fresh.evaluate(() =>
          [...document.querySelectorAll("#editor .cm-content .cm-line")]
            .map((l) => {
              const copy = l.cloneNode(true);
              copy.querySelectorAll(".cm-inlay-hint").forEach((h) => h.remove());
              return copy.textContent;
            })
            .join("\n"),
        );
      const vAt = await fresh.evaluate(() => {
        const line = document.querySelector("#editor .cm-content .cm-line");
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.search(/\bv\b/);
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
        return null;
      });
      await fresh.mouse.click(vAt.x, vAt.y);
      await fresh.evaluate(() => window.__test.emit("menu", "add-type-annotation"));
      await fresh.waitForFunction(() => /let v: Vec = Vec/.test(document.querySelector("#editor .cm-line")?.textContent ?? ""));
      await fresh.keyboard.press("ControlOrMeta+z");
      assert.equal(await editorText(), "let v = Vec { x: 3 };\nreturn square(v.x);\n");
      // Where nothing applies, it says why.
      await fresh.evaluate(() => window.__test.emit("menu", "extract-variable"));
      await fresh.waitForFunction(() => window.__test.dialogs.some((d) => /Select the expression/.test(d)));
      // The cursor on the x of `v.x` (line 2).
      const xAt = await fresh.evaluate(() => {
        const line = document.querySelectorAll("#editor .cm-content .cm-line")[1];
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.indexOf("x");
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
        return null;
      });
      await fresh.mouse.click(xAt.x, xAt.y);
      // Edit All in Scope on x: this file's uses are selected, square.frc's follow the typing.
      await fresh.evaluate(() => window.__test.emit("menu", "edit-all-in-scope"));
      await fresh.waitForFunction(() => document.querySelectorAll("#editor .cm-linked-name").length === 2);
      await fresh.keyboard.type("width");
      const docText = () =>
        // The text, without inlay hints (after the rename, `square(x: v.width)` shows square's parameter).
        fresh.evaluate(() =>
          [...document.querySelectorAll("#editor .cm-content .cm-line")]
            .map((l) => {
              const copy = l.cloneNode(true);
              copy.querySelectorAll(".cm-inlay-hint").forEach((h) => h.remove());
              return copy.textContent;
            })
            .join("\n"),
        );
      assert.equal(await docText(), "let v = Vec { width: 3 };\nreturn square(v.width);\n");
      // The first Escape closes the completion list that typing opened; the next ends linked editing.
      for (let i = 0; i < 3 && (await fresh.locator("#editor .cm-linked-name").count()); i++) {
        await fresh.keyboard.press("Escape");
        await fresh.waitForTimeout(200);
      }
      assert.equal(await fresh.locator("#editor .cm-linked-name").count(), 0, "Escape ends linked editing");
      await fresh.mouse.move(5, 5); // away, so no Quick Help covers the tabs
      await fresh.waitForSelector(".cm-tooltip-hover", { state: "detached" });
      await fresh.click(".tab >> text=square.frc");
      await fresh.waitForFunction(() => /square\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      const squareText = await docText();
      assert.match(squareText, /public width: i32 = 0;/);
      assert.match(squareText, /^expects\(x: i32\)/, "the parameter x is a different x");
      assert.equal(await fresh.locator("#editor .cm-linked-name").count(), 0, "ended in every file");

      // Rename the class from its definition: app.frc (not active) changes too.
      const vecAt = await fresh.evaluate(() => {
        const line = document.querySelectorAll("#editor .cm-content .cm-line")[3];
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.indexOf("Vec");
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
        return null;
      });
      await fresh.mouse.click(vecAt.x, vecAt.y);
      await fresh.evaluate(() => window.__test.emit("menu", "rename-symbol"));
      await fresh.waitForSelector("#prompt:not([hidden])");
      assert.equal(await fresh.inputValue("#prompt-input"), "Vec");
      await fresh.fill("#prompt-input", "Point");
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForFunction(() => document.querySelector("#editor .cm-content").textContent.includes("class Point"));
      await fresh.click(".tab >> text=app.frc");
      await fresh.waitForFunction(() => /app\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      assert.equal(await docText(), "let v = Point { width: 3 };\nreturn square(v.width);\n");

      // Renaming square() — square.frc's code — renames the file and its calls.
      await fresh.waitForFunction(() => window.__test.projectChecks.length > 0);
      await fresh.waitForTimeout(800); // the check after the edits
      const callAt = await fresh.evaluate(() => {
        const line = document.querySelectorAll("#editor .cm-content .cm-line")[1];
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.indexOf("square");
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
        return null;
      });
      await fresh.mouse.click(callAt.x, callAt.y);
      await fresh.evaluate(() => window.__test.emit("menu", "rename-symbol"));
      await fresh.waitForSelector("#prompt:not([hidden])");
      assert.equal(await fresh.locator("#prompt-title").textContent(), "Rename “square” and square.frc");
      await fresh.fill("#prompt-input", "squared");
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForFunction(() => window.__test.renamed.length === 1);
      assert.deepEqual(await fresh.evaluate(() => window.__test.renamed), [["/q/src/square.frc", "/q/src/squared.frc"]]);
      await fresh.waitForFunction(() => document.querySelector("#editor .cm-content").textContent.includes("squared("));
      assert.equal(await docText(), "let v = Point { width: 3 };\nreturn squared(v.width);\n");
      assert.ok(await fresh.locator(".tab", { hasText: "squared.frc" }).count(), "the open tab follows the file");
      assert.match(await fresh.locator(".tab", { hasText: "squared.frc" }).textContent(), /squared\.frc/);
    } finally {
      await fresh.close();
    }
  });

  await check("debugger: breakpoints in the gutter, paused at a line with variables, step, continue", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector("#editor .cm-breakpoint-gutter");
      // Click the breakpoint gutter on line 4 (`return …`, after `let x`) and line 1 (unverified: no code there).
      const gutterRow = (n) => fresh.locator("#editor .cm-breakpoint-gutter .cm-gutterElement").nth(n);
      await gutterRow(4).click(); // the first element is the spacer
      await gutterRow(1).click();
      assert.equal(await fresh.locator("#editor .cm-breakpoint").count(), 2);
      await fresh.evaluate(() => window.__test.emit("menu", "debug"));
      await fresh.waitForFunction(() => /Paused \(breakpoint\) in main/.test(document.querySelector("#debug-status")?.textContent ?? ""), null, { timeout: 8000 });
      const sent = await fresh.evaluate(() => window.__test.debugRequests.map(([c, a]) => (c === "setBreakpoints" ? `${c} ${a.breakpoints.map((b) => b.line).join(",")}` : c)));
      assert.deepEqual(sent.slice(0, 3), ["launch", "setBreakpoints 1,4", "configurationDone"]);
      const launch = await fresh.evaluate(() => window.__test.debugRequests[0][1]);
      assert.equal(launch.program, "/cache/builds/main/main");
      assert.ok((await fresh.evaluate(() => window.__test.commands.map((c) => c.join(" ")))).some((c) => c.includes(" -g")), "a -g build");
      // Line 1's breakpoint couldn't be placed.
      assert.equal(await fresh.locator("#editor .cm-breakpoint.unverified").count(), 1);
      // The execution point, the stack, the variables.
      await fresh.waitForSelector("#editor .cm-execution-line");
      assert.match(await fresh.locator("#editor .cm-execution-line").textContent(), /return undefinedName;/);
      assert.deepEqual(await fresh.locator(".debug-frame .debug-frame-name").allTextContents(), ["main", "start"]);
      await fresh.waitForSelector(".debug-var");
      assert.deepEqual(await fresh.locator(".debug-var").allTextContents(), ["x5i32"]);
      // Double-click a value to change it: the program's memory is written and read again.
      await fresh.locator(".debug-var-value.editable", { hasText: "5" }).first().dblclick();
      // Enter, as the field's keydown sees it (the field goes away on Enter).
      const enterValue = () => fresh.evaluate(() => void document.querySelector(".debug-value-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      await fresh.fill(".debug-value-input", "9");
      await enterValue();
      await fresh.waitForFunction(() => document.querySelector(".debug-var")?.textContent === "x9i32");
      const written = (await fresh.evaluate(() => window.__test.debugRequests)).filter(([c]) => c === "writeMemory");
      assert.deepEqual(written.map(([, a]) => [a.memoryReference, atob(a.data).charCodeAt(0)]), [["0x6ffc", 9]]);
      // Something that isn't an i32: says why, and nothing is written.
      await fresh.locator(".debug-var-value.editable", { hasText: "9" }).first().dblclick();
      await fresh.fill(".debug-value-input", "x");
      await enterValue();
      await fresh.waitForFunction(() => window.__test.dialogs.some((d) => /isn't a whole number/.test(d)));
      assert.equal((await fresh.evaluate(() => window.__test.debugRequests)).filter(([c]) => c === "writeMemory").length, 1);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/debugger.png` });
      // Step over: the next line.
      await fresh.evaluate(() => window.__test.emit("menu", "debug-step-over"));
      await fresh.waitForFunction(() => /Paused \(step\)/.test(document.querySelector("#debug-status")?.textContent ?? ""));
      await fresh.waitForFunction(() => /^\s*}\s*$/.test(document.querySelector("#editor .cm-execution-line")?.textContent ?? ""));
      // Continue: the program prints and ends; the execution point goes away.
      await fresh.evaluate(() => window.__test.emit("menu", "debug-continue"));
      await fresh.waitForFunction(() => /Debugging ended/.test(document.querySelector("#debug-status")?.textContent ?? ""));
      assert.equal(await fresh.locator("#editor .cm-execution-line").count(), 0);
      // Breakpoints stay (and are remembered).
      assert.equal(await fresh.locator("#editor .cm-breakpoint").count(), 2);
      assert.match(await fresh.evaluate(() => localStorage.getItem("breakpoints")), /main\.frc.*"line":1\}.*"line":4\}/);
    } finally {
      await fresh.close();
    }
  });

  await check("Windows: the page's title bar, menu bar, shortcuts, window buttons and context menu", async () => {
    const fresh = await browser.newPage({
      viewport: { width: 1200, height: 700 },
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eProject = true; // a folder is open: the navigator has rows
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector("#titlebar:not([hidden]) .menubar-item");
      assert.deepEqual(await fresh.locator(".menubar-item").allTextContents(), ["File", "Edit", "View"]);
      assert.equal(await fresh.evaluate(() => document.documentElement.classList.contains("windows")), true);

      // A menu opens on click; moving to another menu of the bar switches to it.
      await fresh.click(".menubar-item >> text=Edit");
      await fresh.waitForSelector(".menu-dropdown");
      const rows = await fresh.locator(".menu-dropdown .menu-row").allTextContents();
      assert.deepEqual(rows, ["UndoCtrl+Z", "CopyCtrl+C", "Find in Workspace…Ctrl+Shift+F"]);
      await fresh.hover(".menubar-item >> text=View");
      await fresh.waitForFunction(() => /Show Console/.test(document.querySelector(".menu-dropdown")?.textContent ?? ""));
      assert.equal(await fresh.locator(".menu-row.disabled", { hasText: "Zoom In" }).count(), 1);
      if (process.env.E2E_SHOTS) {
        await fresh.waitForTimeout(300); // the menu's fade-in
        await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/windows-menu.png` });
      }
      // Choosing an item runs its command and closes the menu.
      await fresh.click(".menu-row >> text=Show Console");
      await fresh.waitForSelector("#bottom-panel:not([hidden])");
      assert.equal(await fresh.locator(".menu-dropdown").count(), 0);

      // A submenu opens on hover.
      await fresh.click(".menubar-item >> text=File");
      await fresh.hover(".menu-row >> text=Open Recent");
      await fresh.waitForFunction(() => document.querySelectorAll(".menu-dropdown").length === 2);
      assert.match(await fresh.locator(".menu-dropdown").nth(1).textContent(), /Clear Menu/);
      await fresh.keyboard.press("Escape"); // the submenu
      await fresh.keyboard.press("Escape"); // the menu
      await fresh.waitForFunction(() => !document.querySelector(".menu-dropdown"));

      // Keyboard: Alt+E opens Edit; the menu's shortcuts work without a native menu.
      await fresh.keyboard.press("Alt+KeyE");
      await fresh.waitForFunction(() => /Undo/.test(document.querySelector(".menu-dropdown")?.textContent ?? ""));
      assert.equal(await fresh.locator(".menu-row.active").textContent(), "UndoCtrl+Z");
      await fresh.keyboard.press("ArrowRight"); // the next menu of the bar
      await fresh.waitForFunction(() => /Show Console/.test(document.querySelector(".menu-dropdown")?.textContent ?? ""));
      await fresh.keyboard.press("Escape");
      await fresh.keyboard.press("Control+Shift+KeyF");
      await fresh.waitForSelector("#find-navigator:not([hidden])");

      // Window buttons.
      await fresh.click("#win-minimize");
      await fresh.click("#win-maximize");
      await fresh.click("#win-close");
      await fresh.waitForFunction(() => window.__test.windowCalls.length === 3);
      assert.deepEqual(await fresh.evaluate(() => window.__test.windowCalls), ["minimize", "toggle_maximize", "close"]);

      // The navigator's right-click menu is drawn the same way.
      await fresh.click('.nav-tab[data-pane="project"]');
      await fresh.waitForSelector('.tree-row[data-path="/q/src"]');
      await fresh.locator('.tree-row[data-path="/q/src"]').click({ button: "right" });
      await fresh.waitForSelector(".menu-dropdown.context");
      if (process.env.E2E_SHOTS) {
        await fresh.waitForTimeout(300);
        await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/windows-context.png` });
      }
      const context = await fresh.locator(".menu-dropdown.context .menu-row").allTextContents();
      assert.ok(context.includes("New File…") && context.includes("Show in File Manager"), context.join(" | "));
      await fresh.keyboard.press("Escape");
      await fresh.waitForFunction(() => !document.querySelector(".menu-dropdown"));
    } finally {
      await fresh.close();
    }
  });

  await check("the standard library: completion with its types, and adding it to a project", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eProject = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForFunction(() => /app\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      const lastLine = fresh.locator("#editor .cm-content .cm-line").last();
      await lastLine.click();
      await fresh.keyboard.press("End");

      // A List<i64>'s members, from the library, with T filled in.
      await fresh.keyboard.type("let l: List<i64>;\nl.");
      await fresh.waitForSelector(".cm-tooltip-autocomplete li", { timeout: 5000 });
      const members = await fresh.locator(".cm-tooltip-autocomplete li").allTextContents();
      assert.ok(members.some((m) => /push.*public push\(value: i64\)/.test(m)), members.join(" | "));
      assert.ok(!members.some((m) => /count/.test(m)), "private fields aren't offered");
      await fresh.keyboard.press("Escape");

      // A library function where the project isn't built with the library: marked, and the check offers to add it.
      await fresh.keyboard.type("size();\nprintl");
      await fresh.waitForSelector(".cm-tooltip-autocomplete li", { timeout: 5000 });
      const println = await fresh.locator(".cm-tooltip-autocomplete li", { hasText: "println" }).first().textContent();
      assert.match(println, /fn println\(text: str\) · standard library/);
      await fresh.keyboard.press("Escape");
      await fresh.keyboard.type('n("hi");');
      await fresh.waitForSelector("#notice-bar:not([hidden])", { timeout: 8000 });
      assert.match(await fresh.locator("#notice-text").textContent(), /‘println’ is in the standard library, which app isn't built with\./);
      assert.equal(await fresh.locator("#notice-primary").textContent(), "Add to Project");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/std-offer.png` });

      // Adding it: build_config.json says so, the bar goes, and println is no longer an error.
      await fresh.click("#notice-primary");
      await fresh.waitForFunction(() => window.__test.stdSet.length === 1);
      assert.deepEqual(await fresh.evaluate(() => window.__test.stdSet), [true]);
      await fresh.waitForSelector("#notice-bar[hidden]", { state: "attached" });
      await fresh.waitForFunction(() => !/Undefined name 'println'/.test(document.querySelector("#editor")?.textContent ?? ""), null, { timeout: 8000 });
      // Now an ordinary completion: no note, and choosing it asks nothing.
      await fresh.keyboard.type("\nprintl");
      await fresh.waitForSelector(".cm-tooltip-autocomplete li", { timeout: 5000 });
      assert.doesNotMatch(await fresh.locator(".cm-tooltip-autocomplete li", { hasText: "println" }).first().textContent(), /standard library/);
    } finally {
      await fresh.close();
    }
  });

  await check("Build Settings and Clean Build Folder in a project", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1300, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eProject = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForFunction(() => /app\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      await fresh.evaluate(() => window.__test.emit("menu", "build-settings"));
      await fresh.waitForSelector("#build-settings:not([hidden])");
      assert.equal(await fresh.locator("#bs-title").textContent(), "Build Settings — app");
      assert.equal(await fresh.locator("#bs-arch").inputValue(), "x86_64-intel-win");
      assert.equal(await fresh.locator("#bs-build").textContent(), "/q/build/intermediate");
      // The other architecture: a note says the program won't run here (unless the page says it's that computer).
      await fresh.selectOption("#bs-arch", "x86_64-intel-mac");
      const windowsHost = await fresh.evaluate(() => navigator.userAgent.includes("Windows"));
      assert.equal(/won't run on this computer/.test(await fresh.locator("#bs-note").textContent()), windowsHost);
      await fresh.selectOption("#bs-arch", "x86_64-intel-win");
      assert.equal(/won't run on this computer/.test(await fresh.locator("#bs-note").textContent()), !windowsHost);
      await fresh.selectOption("#bs-arch", "x86_64-intel-mac");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/build-settings.png` });
      await fresh.click("#bs-ok");
      await fresh.waitForFunction(() => window.__test.configured.length === 1);
      assert.deepEqual(await fresh.evaluate(() => window.__test.configured), [{ architecture: "x86_64-intel-mac", std: null }]);
      assert.ok(await fresh.locator("#build-settings").isHidden());
      // Esc cancels without saving.
      await fresh.evaluate(() => window.__test.emit("menu", "build-settings"));
      await fresh.waitForSelector("#build-settings:not([hidden])");
      assert.equal(await fresh.locator("#bs-arch").inputValue(), "x86_64-intel-mac");
      await fresh.keyboard.press("Escape");
      assert.ok(await fresh.locator("#build-settings").isHidden());
      assert.equal((await fresh.evaluate(() => window.__test.configured)).length, 1);

      await fresh.evaluate(() => window.__test.emit("menu", "clean-build"));
      await fresh.waitForFunction(() => window.__test.cleans.length === 1);
      assert.deepEqual(await fresh.evaluate(() => window.__test.cleans), [{ root: "/q", file: null }]);
    } finally {
      await fresh.close();
    }
  });

  await check("Packages: add one with the package it needs, complete its names, a failed add, remove", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1300, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eProject = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForFunction(() => /app\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      await fresh.evaluate(() => window.__test.emit("menu", "packages"));
      await fresh.waitForSelector("#packages:not([hidden]) .pk-empty");
      assert.equal(await fresh.textContent("#pk-title"), "Packages — app");
      // One that can't be cloned: the reason, and the URL stays to correct.
      await fresh.fill("#pk-url", "https://example.com/nope.git");
      await fresh.press("#pk-url", "Enter");
      await fresh.waitForSelector("#pk-status.failed");
      assert.match(await fresh.textContent("#pk-status"), /repository not found/);
      assert.equal(await fresh.inputValue("#pk-url"), "https://example.com/nope.git");
      await fresh.fill("#pk-url", "https://github.com/me/vec.git");
      await fresh.fill("#pk-rev", "v1");
      await fresh.click("#pk-add");
      await fresh.waitForFunction(() => document.querySelectorAll(".pk-row").length === 2);
      assert.deepEqual(await fresh.locator(".pk-text small").allTextContents(), ["github.com/me/vec at v1 · 1a2b3c4d5e", "example.com/base · 9988776655 · needed by vec"]);
      assert.equal(await fresh.locator(".pk-row button").count(), 1, "base goes with vec, not on its own");
      assert.match(await fresh.textContent("#pk-status"), /Added vec/);
      assert.equal(await fresh.inputValue("#pk-url"), "");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/packages.png` });
      await fresh.keyboard.press("Escape");
      assert.ok(await fresh.locator("#packages").isHidden());
      // Its definitions complete before any code uses them.
      await fresh.click("#editor .cm-line >> nth=1");
      await fresh.keyboard.press("End");
      await fresh.keyboard.type("\nvec_tw");
      await fresh.waitForFunction(() => [...document.querySelectorAll(".cm-tooltip-autocomplete li")].some((l) => l.textContent.includes("vec_twice")));
      await fresh.waitForFunction(() => /Twice n\.\s*Package vec · vec\.frc/.test(document.querySelector(".cm-completionInfo")?.textContent ?? ""));
      await fresh.keyboard.press("Escape");
      await fresh.evaluate(() => window.__test.emit("menu", "packages"));
      await fresh.click(".pk-row button");
      await fresh.waitForSelector("#packages .pk-empty");
      await fresh.click("#pk-done");
      assert.deepEqual(await fresh.evaluate(() => window.__test.packageChanges), [
        ["add", "https://example.com/nope.git", null],
        ["add", "https://github.com/me/vec.git", "v1"],
        ["remove", "vec", null],
      ]);
    } finally {
      await fresh.close();
    }
  });

  await check("Compiler Explorer in a project: the whole project compiled, this file's lines", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1300, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eProject = true;
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForFunction(() => /app\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-explorer"));
      await fresh.waitForSelector("#explorer-pane:not([hidden])");
      // square.frc (not open) has an error: the Explorer names it.
      await fresh.waitForFunction(() => /Error in another file/.test(document.querySelector("#explorer-status")?.textContent ?? ""));
      assert.match(await fresh.locator("#explorer-note").textContent(), /square\.frc:10: Undefined name 'undefinedName'/);
      const sent = await fresh.evaluate(() => window.__test.explores.length);
      assert.ok(sent > 0);

      // Fix it in square.frc (opened, unsaved): the project compiles.
      await fresh.waitForSelector('.tree-row[data-path="/q/src"]');
      if (!(await fresh.locator('.tree-row[data-path="/q/src/square.frc"]').count())) await fresh.click('.tree-row[data-path="/q/src"]');
      await fresh.click('.tree-row[data-path="/q/src/square.frc"]');
      await fresh.waitForFunction(() => /square\.frc/.test(document.querySelector(".tab.active")?.textContent ?? ""));
      const tenth = fresh.locator("#editor .cm-content .cm-line").nth(9);
      await tenth.click();
      await fresh.keyboard.press("End");
      await fresh.keyboard.down("Shift");
      await fresh.keyboard.press("Home");
      await fresh.keyboard.up("Shift");
      await fresh.keyboard.type("return x * x;");
      await fresh.click(".tab >> text=app.frc");
      await fresh.waitForFunction(() => /_square:/.test(document.querySelector("#explorer-body .cm-content")?.textContent ?? ""), null, { timeout: 8000 });
      assert.equal(await fresh.locator("#explorer-status").textContent(), "");

      // The cursor on app.frc's line 2: only app.frc's line 2 is highlighted, not square.frc's.
      await fresh.locator("#editor .cm-content .cm-line").nth(1).click();
      await fresh.waitForFunction(() => document.querySelector("#explorer-body .cm-explorer-current"));
      const current = await fresh.locator("#explorer-body .cm-explorer-current").allTextContents();
      assert.ok(current.some((t) => t.includes("line 2 app.frc")), `highlighted: ${current.join(" | ")}`);
      assert.ok(!current.some((t) => t.includes("square.frc")), "square.frc's line 2 isn't highlighted");
      // Clicking an instruction of line 1 puts the cursor there.
      await fresh.locator("#explorer-body .cm-line", { hasText: "nop ; let v = Vec" }).click();
      await fresh.waitForFunction(() => /Line: 1/.test(document.querySelector("#status-pos")?.textContent ?? ""));
      // In square.frc it follows square.frc's markers instead.
      await fresh.click(".tab >> text=square.frc");
      await fresh.locator("#editor .cm-content .cm-line").nth(9).click();
      await fresh.waitForFunction(() =>
        [...document.querySelectorAll("#explorer-body .cm-explorer-current")].some((el) => el.textContent.includes("line 10 square.frc")),
      );
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/explorer-project.png` });
    } finally {
      await fresh.close();
    }
  });

  await check("Compiler Explorer: assembly and IR of the open file, following the cursor", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1300, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      await fresh.waitForSelector(".cm-content");
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-explorer"));
      await fresh.waitForSelector("#explorer-pane:not([hidden])");
      // The file has an error and never compiled: say why, nothing to show.
      await fresh.waitForFunction(() => /Line 4: Undefined name/.test(document.querySelector("#explorer-note")?.textContent ?? ""));
      assert.equal(await fresh.locator("#explorer-status").textContent(), "1 error");
      assert.equal(await fresh.locator("#explorer-body").isHidden(), true);

      // A program that compiles: its assembly, function by function.
      await fresh.locator(".cm-content").first().click();
      await fresh.keyboard.press("ControlOrMeta+a");
      await fresh.keyboard.type("<define>\nfn add(a: i32): i32 {\n    return a;\n}\nfn main(): i32 {\n    return add(1);\n}\n<!define>\n");
      await fresh.waitForFunction(() => /_main:/.test(document.querySelector("#explorer-body")?.textContent ?? ""));
      assert.equal(await fresh.locator("#explorer-note").isHidden(), true);
      assert.equal(await fresh.locator("#explorer-status").textContent(), "");
      const marked = (cls) => fresh.locator(`#explorer-body .${cls}`).allTextContents();
      const waitMarked = (cls, re) =>
        fresh.waitForFunction(
          ([c, source]) => new RegExp(source).test([...document.querySelectorAll(`#explorer-body .${c}`)].map((e) => e.textContent).join("\n")),
          [cls, re.source],
        );
      // The cursor on main's `return add(1);` (line 6): that line's
      // instructions strongly, the rest of main lightly.
      await fresh.locator("#editor .cm-line", { hasText: "return add(1);" }).click();
      await waitMarked("cm-explorer-current", /; line 6[\s\S]*return add\(1\)/);
      await waitMarked("cm-explorer-function", /_main:/);
      assert.ok(!(await marked("cm-explorer-current")).some((t) => t.includes("line 3")));
      assert.ok(!(await marked("cm-explorer-function")).some((t) => t.includes("_add")));
      // Into add's `return a;` (line 3).
      await fresh.locator("#editor .cm-line", { hasText: "return a;" }).click();
      await waitMarked("cm-explorer-current", /; line 3/);
      await waitMarked("cm-explorer-function", /_add:/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/explorer-asm.png` });

      // Clicking an instruction goes to its source line; a label (no line), to the definition.
      await fresh.locator("#explorer-body .cm-line", { hasText: "nop ; return add(1);" }).click();
      await fresh.waitForFunction(() => /Line: 6/.test(document.querySelector("#status-pos")?.textContent ?? ""));
      await fresh.locator("#explorer-body .cm-line", { hasText: "_main:" }).click();
      await fresh.waitForFunction(() => /Line: 5/.test(document.querySelector("#status-pos")?.textContent ?? ""));

      // IR, with each function's registers.
      await fresh.click('#explorer-views button[data-view="ir"]');
      await fresh.waitForFunction(() => /fn add\(\):/.test(document.querySelector("#explorer-body")?.textContent ?? ""));
      assert.match(await fresh.locator("#explorer-body").textContent(), /; registers: t0=rbx/);
      await fresh.click('#explorer-views button[data-view="asm"]');

      // Register allocation off: compiled again with --no-regalloc.
      await fresh.click("#explorer-regalloc");
      await fresh.waitForFunction(() => /; spill/.test(document.querySelector("#explorer-body")?.textContent ?? ""));
      assert.deepEqual((await fresh.evaluate(() => window.__test.explores)).at(-1), { optimize: true, regalloc: false, boundsChecks: true, contracts: true });

      // An error: the last version that compiled stays, dimmed, with the reason.
      await fresh.locator("#editor .cm-line", { hasText: "return a;" }).click();
      await fresh.keyboard.press("End");
      await fresh.keyboard.type(" undefinedName;");
      await fresh.waitForFunction(() => /showing the last version that compiled/.test(document.querySelector("#explorer-note")?.textContent ?? ""));
      assert.equal(await fresh.locator("#explorer-pane.stale").count(), 1);
      assert.match(await fresh.locator("#explorer-body").textContent(), /_main:/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/explorer-stale.png` });

      // ⌥⌘E again closes it; the split editor replaces it.
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-explorer"));
      await fresh.waitForSelector("#explorer-pane", { state: "hidden" });
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-explorer"));
      await fresh.waitForSelector("#explorer-pane:not([hidden])");
      await fresh.evaluate(() => window.__test.emit("menu", "toggle-split"));
      await fresh.waitForSelector("#split-pane:not([hidden])");
      assert.equal(await fresh.locator("#explorer-pane").isHidden(), true);
    } finally {
      await fresh.close();
    }
  });

  await check("examples in the gutter, a file's expects, and performance notes", async () => {
    const fresh = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    fresh.on("pageerror", (e) => pageErrors.push(e.message));
    await fresh.addInitScript(() => {
      window.__e2eReport = {
        success: true,
        tests: [{ name: "adds", file: "/p/hello.frc", status: "passed", milliseconds: 2 }],
        examples: [
          { text: "sq(3) == 9", file: "/p/hello.frc", status: "passed" },
          { text: "sq(2) == 5", file: "/p/hello.frc", status: "failed", got: "4", expected: "5" },
        ],
      };
      window.__e2eFiles = {
        "/p/hello.frc":
          'expects(name: str, times: i32 = 1);\n<define>\nfn sq(x: i32): i32 { return x * x; }\nexample sq(3) == 9;\nexample sq(2) == 5;\ntest "adds" { }\n<!define>\nfor i in 0..times => {\n    let p = malloc(8);\n    println($"{i}: hi {name}");\n}\n',
      };
    });
    try {
      await fresh.goto("http://localhost:5199/e2e/app.html");
      const markers = fresh.locator("#editor .cm-test-marker");
      await fresh.waitForFunction(() => document.querySelectorAll("#editor .cm-test-marker").length === 3);
      assert.equal(await markers.first().getAttribute("title"), "Check example sq(3) == 9");

      // Every test and example: the failed one says what it gave.
      await fresh.evaluate(() => window.__test.emit("menu", "test"));
      await fresh.waitForSelector("#editor .cm-test-marker.failed");
      assert.equal(await fresh.locator("#editor .cm-test-marker.passed").count(), 2);
      assert.match(await markers.nth(1).getAttribute("title"), /Got 4, expected 5/);
      assert.match(await fresh.locator("#activity-status").textContent(), /1 Example Failed/);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/examples.png` });
      // A click: only that one.
      await markers.nth(1).click();
      await fresh.waitForFunction(() => window.__test.commands.at(-1).includes("--exact"));
      assert.deepEqual((await fresh.evaluate(() => window.__test.commands)).at(-1).slice(-3), ["--filter", "sq(2) == 5", "--exact"]);

      // Run asks for what the file expects.
      await fresh.evaluate(() => window.__test.emit("menu", "run"));
      await fresh.waitForSelector("#prompt:not([hidden])");
      assert.equal(await fresh.locator("#prompt-title").textContent(), "Run hello.frc with (name: str, times: i32 = 1)");
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/run-expects.png` });
      await fresh.fill("#prompt-input", '"Ada L" --times 3');
      await fresh.press("#prompt-input", "Enter");
      await fresh.waitForFunction(() => window.__test.commands.at(-1)[1] === "run");
      assert.deepEqual((await fresh.evaluate(() => window.__test.commands)).at(-1), ["/fake/Fractal", "run", "--std", "/p/hello.frc", "Ada L", "--times", "3"]);

      // Performance notes: off until asked for, and not counted as problems.
      assert.equal(await fresh.locator(".cm-issue-hint").count(), 0);
      await fresh.evaluate(() => window.__test.emit("menu", "performance-notes"));
      await fresh.waitForSelector(".cm-issue-hint");
      assert.match(await fresh.locator(".cm-issue-hint").textContent(), /allocates memory/);
      assert.equal(await fresh.locator("#activity-issues").isHidden(), true);
      if (process.env.E2E_SHOTS) await fresh.screenshot({ path: `${process.env.E2E_SHOTS}/new-features.png` });
      await fresh.evaluate(() => window.__test.emit("menu", "performance-notes"));
      await fresh.waitForFunction(() => !document.querySelector(".cm-issue-hint"));
    } finally {
      await fresh.close();
    }
  });

  await check("the command palette finds a command by name and runs it", async () => {
    await page.evaluate(() => window.__test.emit("menu", "command-palette"));
    await page.waitForSelector("#command-palette:not([hidden]) .cp-item");
    await page.fill("#command-input", "toggle nav");
    const first = page.locator(".cp-item").first();
    assert.equal(await first.locator(".cp-title").textContent(), "Toggle Navigator");
    assert.equal(await first.locator(".cp-path").textContent(), "View");
    assert.equal(await first.locator(".cp-keys").textContent(), process.platform === "darwin" ? "⌘0" : "Ctrl+0"); // the platform's way
    await shot("palette");
    const hidden = () => page.evaluate(() => document.getElementById("app").classList.contains("sidebar-hidden"));
    const before = await hidden();
    await page.press("#command-input", "Enter");
    await page.waitForSelector("#command-palette", { state: "hidden" });
    assert.equal(await hidden(), !before, "it ran");
    // Next time, the command just used comes first.
    await page.evaluate(() => window.__test.emit("menu", "command-palette"));
    await page.waitForSelector("#command-palette:not([hidden]) .cp-item");
    assert.equal(await page.locator(".cp-item .cp-title").first().textContent(), "Toggle Navigator");
    await page.press("#command-input", "Enter"); // and back
    await page.waitForSelector("#command-palette", { state: "hidden" });
    assert.equal(await hidden(), before);
  });

  await check("no page errors", () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
