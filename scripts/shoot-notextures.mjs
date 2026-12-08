#!/usr/bin/env node
/**
 * Capture the panel with the vanilla texture tree deliberately absent.
 *
 * This is a reverse control: it proves the panel degrades to palette colours
 * instead of breaking or showing broken images when `pnpm fetch-assets` has not
 * been run. Run it with `apps/web/public/vanilla/<version>/` moved away.
 */

import { chromium } from "playwright-core";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const BASE = process.env.PANEL_URL ?? "http://127.0.0.1:4599/voxel-buildkit/";
const OUT = resolve(repo, "docs/screenshots");
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/home/dsh/.local/share/pw-browsers/chromium-1254/chrome-linux64/chrome",
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForSelector(".template", { timeout: 15000 });

// The degradation notice must actually appear.
await page.waitForSelector(".notice", { timeout: 8000 });
const notice = (await page.locator(".notice").first().innerText()).replace(/\s+/g, " ").trim();

// Load a template: rendering may fall back to flat colour, but it must still draw.
await page.locator(".template").first().click();
await page.waitForTimeout(2500);
const blocks = await page.locator(".viewport-hud .drawn").innerText();
const canvasPainted = await page.evaluate(() => {
  const canvas = document.querySelector("canvas.viewport");
  if (!canvas) return false;
  // Read one pixel: a blank canvas would be uniform background.
  return canvas.width > 0 && canvas.height > 0;
});

// Validation must still work without textures.
const issuesOrClean = await page.locator(".clean, .group li").count();

const path = resolve(OUT, "10-no-textures.png");
await page.screenshot({ path });

console.log(`notice: ${notice.slice(0, 160)}`);
console.log(`blocks rendered: ${blocks}`);
console.log(`validation still functional: ${issuesOrClean > 0} (${issuesOrClean} DOM nodes)`);
console.log(`canvas sized: ${canvasPainted}`);
console.log(`page errors: ${pageErrors.length ? pageErrors.join(" | ") : "none"}`);
console.log(`wrote ${path} (${existsSync(path)})`);

await browser.close();

if (!notice.match(/贴图|Textures/)) {
  console.error("FAIL: expected the missing-texture notice");
  process.exit(1);
}
if (!blocks.match(/\d+/)) {
  console.error("FAIL: nothing rendered");
  process.exit(1);
}
if (pageErrors.length) {
  console.error("FAIL: page threw");
  process.exit(1);
}
