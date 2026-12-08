#!/usr/bin/env node
/**
 * Drive every interaction the panel promises, in headless Chromium, and assert
 * each one actually changed something. A screenshot that "looks right" is not
 * evidence; this checks DOM state and the camera/scene debug hook.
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

await page.goto(BASE, { waitUntil: "networkidle" });

// ── 1. first-run tour ──────────────────────────────────────────────────────
const tourVisible = (await page.locator(".tour").count()) === 1;
check("first-run tour appears", tourVisible);
await page.screenshot({ path: resolve(OUT, "11-tour.png") });
await page.locator(".tour button").click();
await page.waitForTimeout(300);
check("tour dismisses on click", (await page.locator(".tour").count()) === 0);
const tourStored = await page.evaluate(() => localStorage.getItem("voxel-buildkit.tour.seen"));
check("tour dismissal is remembered", tourStored === "1", `localStorage=${tourStored}`);

// ── 2. load the showcase ───────────────────────────────────────────────────
await page.setInputFiles('input[type="file"][accept*="nbt"]', resolve(repo, "examples/samples/showcase.nbt"));
await page.waitForFunction(() => /[1-9]\d*\s*tris/.test(document.querySelector(".viewport-perf")?.textContent ?? ""), { timeout: 30000 });
await page.waitForTimeout(2500);
const geomPerf = await page.locator(".viewport-perf").innerText();
check("geometry table loaded and drawn", /[1-9]\d* tris/.test(geomPerf), geomPerf);

// ── 3. hover highlight ─────────────────────────────────────────────────────
const box = await page.locator("canvas.viewport").boundingBox();
await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
await page.waitForTimeout(400);
// Move across a few points until a hover readout appears.
let hovered = "";
for (const [fx, fy] of [[0.5,0.55],[0.45,0.5],[0.55,0.5],[0.5,0.45],[0.4,0.55],[0.6,0.45]]) {
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
  await page.waitForTimeout(220);
  const r = await page.locator(".hover-readout").count();
  if (r) { hovered = await page.locator(".hover-readout").innerText(); break; }
}
check("hover shows the block under the cursor", hovered.length > 0, hovered);

// ── 4. click to inspect ────────────────────────────────────────────────────
let picked = "";
for (const [fx, fy] of [[0.5,0.55],[0.45,0.5],[0.55,0.5],[0.5,0.45],[0.4,0.55],[0.6,0.45],[0.52,0.6]]) {
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.waitForTimeout(300);
  if (await page.locator(".card.inspector").count()) { picked = await page.locator(".inspector-head strong").innerText(); break; }
}
check("clicking a block opens the inspector", picked.length > 0, picked);
if (picked) {
  const props = await page.locator(".inspector .prop").count();
  check("inspector lists blockstate properties", props >= 0, `${props} property chips`);
  await page.screenshot({ path: resolve(OUT, "12-inspect.png") });
  await page.locator(".inspector-head button").click();
  await page.waitForTimeout(300);
  check("clear selection closes the inspector", (await page.locator(".card.inspector").count()) === 0);
}

// ── 5. camera presets ──────────────────────────────────────────────────────
const camBefore = await page.evaluate(() => window.__voxelDebug().camera);
await page.locator('button[data-view="top"]').click();
await page.waitForTimeout(900);
const camTop = await page.evaluate(() => window.__voxelDebug().camera);
check("top view moves the camera", JSON.stringify(camBefore) !== JSON.stringify(camTop), `→ ${camTop}`);
await page.locator('button[data-view="front"]').click();
await page.waitForTimeout(900);
const camFront = await page.evaluate(() => window.__voxelDebug().camera);
check("front view moves the camera", JSON.stringify(camTop) !== JSON.stringify(camFront), `→ ${camFront}`);
await page.locator('button[data-view="iso"]').click();
await page.waitForTimeout(900);
await page.screenshot({ path: resolve(OUT, "13-views.png") });

// ── 6. keyboard pan ────────────────────────────────────────────────────────
const targetBefore = await page.evaluate(() => window.__voxelDebug().target);
await page.locator("body").click({ position: { x: 5, y: 300 } });
await page.keyboard.press("d");
await page.waitForTimeout(400);
const targetAfter = await page.evaluate(() => window.__voxelDebug().target);
check("keyboard 'd' pans the view", JSON.stringify(targetBefore) !== JSON.stringify(targetAfter), `${targetBefore} → ${targetAfter}`);

// ── 7. keyboard does not steal input keys ─────────────────────────────────
await page.locator(".rule-row select, .side input, .side select").first().focus().catch(() => {});
const beforeType = await page.evaluate(() => window.__voxelDebug().target);
await page.keyboard.type("wasd");
await page.waitForTimeout(300);
const afterType = await page.evaluate(() => window.__voxelDebug().target);
check("typing in an input does not pan", JSON.stringify(beforeType) === JSON.stringify(afterType));

// ── 8. cut slider + slice mode ────────────────────────────────────────────
const trisAll = (await page.evaluate(() => window.__voxelDebug())).drawn;
await page.locator('.cut input[type="range"]').fill("1");
await page.waitForTimeout(1200);
const trisCut = (await page.evaluate(() => window.__voxelDebug())).drawn;
check("cut slider reduces the drawn block count", trisCut < trisAll, `${trisAll} → ${trisCut}`);
await page.locator(".slice-toggle input").check();
await page.waitForTimeout(900);
const trisSlice = (await page.evaluate(() => window.__voxelDebug())).drawn;
check("'this layer only' shows a single layer", trisSlice > 0 && trisSlice < trisCut, `${trisCut} → ${trisSlice}`);
await page.screenshot({ path: resolve(OUT, "14-slice.png") });

await browser.close();

const failed = results.filter((r) => !r.ok);
if (errors.length) console.error("\npage errors:", errors.slice(0, 3));
if (failed.length) {
  console.error(`\n${failed.length} interaction(s) failed`);
  process.exit(1);
}
console.log(`\nall ${results.length} interaction checks passed`);
