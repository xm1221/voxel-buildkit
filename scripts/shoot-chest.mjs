#!/usr/bin/env node
/**
 * Acceptance screenshot for `chest-facing-blocked`.
 *
 * The frame has to make the rule self-evident without a caption: one chest with its
 * latch driven into a stone block, and one control chest beside it whose latch is
 * visible. Both face north, so the only difference is whether the cell in front is
 * air; if the renderer drew plain boxes, there would be no visible difference at all
 * and this screenshot would be worthless.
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

const page = await browser.newPage({ viewport: { width: 1400, height: 880 }, deviceScaleFactor: 2 });
await page.goto(BASE, { waitUntil: "networkidle" });
if (await page.locator(".tour button").count()) await page.locator(".tour button").click();

await page.setInputFiles('input[type="file"][accept*="nbt"]', resolve(repo, "examples/samples/chests.nbt"));
await page.waitForTimeout(3200);

// Clicking the finding does two things at once: it highlights the offending chest
// and it fills the inspector, so the screenshot shows the blockstate and the code.
await page.locator(".group li").first().click();
await page.waitForTimeout(1000);

// Low, close view from the north so both latches and the offending stone block are
// in frame. The camera is placed directly rather than dragged, so this is repeatable.
await page.evaluate(() => window.__voxelSetCamera({ position: [6.8, 3.1, -1.0], target: [4.4, 1.2, 3.2] }));
await page.waitForTimeout(1200);

await page.screenshot({ path: resolve(OUT, "19-chest-latch.png") });
await page.screenshot({ path: "/tmp/chest-accept-final.png" });
process.stdout.write(`perf: ${await page.locator(".viewport-perf").innerText()}\n`);
await browser.close();
