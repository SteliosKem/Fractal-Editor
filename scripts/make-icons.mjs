#!/usr/bin/env node
// Build every app icon file from the two logo SVGs (scripts/make-logo.py):
// the full logo for 64 px and up, the bold glyph below that, where the
// Koch outline's teeth would blur. Renders with Playwright's WebKit.
//
//   python3 scripts/make-logo.py && node scripts/make-icons.mjs
//
// Writes src-tauri/icons/*: the PNGs Tauri bundles, icon.icns (macOS, via
// iconutil) and icon.ico (Windows).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webkit } from "playwright";

const ICONS = new URL("../src-tauri/icons/", import.meta.url).pathname;
const svgs = {
  full: readFileSync(join(ICONS, "app-icon.svg"), "utf8"),
  small: readFileSync(join(ICONS, "app-icon-small.svg"), "utf8"),
};
/** Below this size the bold glyph is used. */
const SMALL_MAX = 48;

const browser = await webkit.launch();
const page = await browser.newPage();
const cache = new Map();
/** The icon as a PNG at `size` px. */
async function render(size) {
  if (cache.has(size)) return cache.get(size);
  const svg = (size <= SMALL_MAX ? svgs.small : svgs.full).replace(
    'width="1024" height="1024"',
    `width="${size}" height="${size}"`,
  );
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  const png = await page.locator("svg").screenshot({ omitBackground: true });
  cache.set(size, png);
  return png;
}

// PNGs referenced by tauri.conf.json and the Windows Store tiles.
const pngs = {
  "32x32.png": 32,
  "64x64.png": 64,
  "128x128.png": 128,
  "128x128@2x.png": 256,
  "icon.png": 512,
  "app-icon.png": 1024,
  "StoreLogo.png": 50,
  ...Object.fromEntries([30, 44, 71, 89, 107, 142, 150, 284, 310].map((n) => [`Square${n}x${n}Logo.png`, n])),
};
for (const [name, size] of Object.entries(pngs)) writeFileSync(join(ICONS, name), await render(size));

// macOS: an .iconset folder → iconutil → icon.icns.
const work = mkdtempSync(join(tmpdir(), "fe-icons-"));
const iconset = join(work, "icon.iconset");
mkdirSync(iconset);
for (const base of [16, 32, 128, 256, 512]) {
  writeFileSync(join(iconset, `icon_${base}x${base}.png`), await render(base));
  writeFileSync(join(iconset, `icon_${base}x${base}@2x.png`), await render(base * 2));
}
try {
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(ICONS, "icon.icns")]);
} catch (err) {
  console.warn("iconutil failed (macOS only); icon.icns not updated:", err.message);
}

// Windows: an .ico holding PNG images (supported since Windows Vista).
const icoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = [];
for (const size of icoSizes) images.push(await render(size)); // one page: render in turn
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(images.length, 4);
const entries = [];
let offset = 6 + 16 * images.length;
images.forEach((png, i) => {
  const size = icoSizes[i];
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 = 256)
  entry.writeUInt8(size >= 256 ? 0 : size, 1); // height
  entry.writeUInt8(0, 2); // palette
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // colour planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += png.length;
  entries.push(entry);
});
writeFileSync(join(ICONS, "icon.ico"), Buffer.concat([header, ...entries, ...images]));

rmSync(work, { recursive: true, force: true });
await browser.close();
console.log(`icons written to ${ICONS}`);
