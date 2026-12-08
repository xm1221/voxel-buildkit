#!/usr/bin/env node
/**
 * Capture the geometry and interaction screenshots for the docs.
 *
 * Every shot here is evidence of a specific claim in docs/geometry.md: that
 * stairs have steps, that a crafting table has a top, that a furnace mouth faces
 * the right way, and that the interaction affordances exist.
 */

import { chromium } from "playwright-core";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.PANEL_URL ?? "http://127.0.0.1:4599/";
const OUT = resolve(repo, "docs/screenshots");
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/home/dsh/.local/share/pw-browsers/chromium-1254/chrome-linux64/chrome",
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});

const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, deviceScaleFactor: 2 });
await page.goto(BASE, { waitUntil: "networkidle" });

// Dismiss the first-run overlay so it does not cover every later shot.
if (await page.locator(".tour button").count()) await page.locator(".tour button").click();

await page.setInputFiles('input[type="file"][accept*="nbt"]', resolve(repo, "examples/samples/showcase.nbt"));
await page.waitForFunction(() => /[1-9]\d*\s*tris/.test(document.querySelector(".viewport-perf")?.textContent ?? ""), { timeout: 30000 });
await page.waitForTimeout(2500);

const canvas = await page.locator("canvas.viewport").boundingBox();

await page.screenshot({ path: resolve(OUT, "15-showcase-iso.png") });

// Close-up of the UV witnesses, in isometric, so all six faces are visible at once.
await page.mouse.move(canvas.x + canvas.width * 0.5, canvas.y + canvas.height * 0.52);
for (let i = 0; i < 8; i++) {
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(70);
}
await page.waitForTimeout(1200);
await page.screenshot({ path: resolve(OUT, "16-uv-witnesses.png") });

// Top view: proves the grass top is green and the crafting table top is a surface.
await page.locator('button[data-view="top"]').click();
await page.waitForTimeout(1200);
await page.screenshot({ path: resolve(OUT, "17-top.png") });

// Front view: proves the furnace mouth and the door panel face the camera.
await page.locator('button[data-view="front"]').click();
await page.waitForTimeout(1200);
await page.screenshot({ path: resolve(OUT, "18-front.png") });

// CLI-style stats overlay is already in every shot; record the numbers once.
const perf = await page.locator(".viewport-perf").innerText();
process.stdout.write(`showcase perf: ${perf}\n`);

await browser.close();
process.stdout.write(`wrote docs/screenshots/{15..18}\n`);
