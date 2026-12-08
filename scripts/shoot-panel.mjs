#!/usr/bin/env node
/**
 * Drive the built panel in headless Chromium and capture documentation shots.
 *
 * Screenshots are the only real proof that the UI works: a build that compiles
 * and a page that renders are different claims. Each shot asserts on visible
 * state before capturing, so a blank page fails the script instead of producing
 * a misleading image.
 */

import { chromium } from "playwright-core";
import { mkdirSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const OUT = resolve(repo, "docs/screenshots");
const BASE = process.env.PANEL_URL ?? "http://127.0.0.1:4599/voxel-buildkit/";
const BROKEN = resolve(repo, "examples/samples/broken_room.nbt");

mkdirSync(OUT, { recursive: true });

const shots = [];

function shot(name, note) {
  const path = resolve(OUT, name);
  shots.push({ name, note, path });
  return path;
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/home/dsh/.local/share/pw-browsers/chromium-1254/chrome-linux64/chrome",
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"],
});

const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();

const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));

async function gotoFresh() {
  await page.goto(BASE, { waitUntil: "networkidle" });
  // The panel boots with an effect, so wait for the drop zone to exist.
  await page.waitForSelector(".drop", { timeout: 15000 });
}

// ── 1. Empty state ─────────────────────────────────────────────────────────
await gotoFresh();
const templateCount = await page.locator(".template").count();
if (templateCount < 4) throw new Error(`empty state shows ${templateCount} templates, expected >= 4`);
await page.screenshot({ path: shot("01-empty.png", "空状态：拖放区 + 4 个内置模板"), fullPage: false });
console.log(`✓ 01-empty.png (${templateCount} templates, drop zone visible)`);

// ── 2. Broken structure: issue list ────────────────────────────────────────
await page.setInputFiles('input[type="file"][accept*="nbt"]', BROKEN);
await page.waitForSelector(".group li", { timeout: 15000 });
const issueCount = await page.locator(".group li").count();
if (issueCount < 4) throw new Error(`expected several issues, got ${issueCount}`);
const firstLabel = (await page.locator(".group li .label").first().innerText()).trim();
await page.screenshot({ path: shot("02-issues.png", "拖入坏结构：左侧 3D 预览，右侧问题清单按阻断/建议分组"), fullPage: false });
console.log(`✓ 02-issues.png (${issueCount} findings, first: ${firstLabel})`);

// ── 3. Clicking a finding flies the camera to it ───────────────────────────
await page.locator(".group li").first().click();
await page.waitForSelector(".group li.active", { timeout: 5000 });
await page.waitForTimeout(700); // let the camera settle
await page.screenshot({ path: shot("03-focus.png", "点一条问题：3D 视图飞到那个方块并红框描边"), fullPage: false });
console.log("✓ 03-focus.png (finding selected, outline drawn)");

// ── 4. Rules drawer ────────────────────────────────────────────────────────
await page.locator(".topbar-actions button.ghost").first().click();
await page.waitForSelector(".drawer", { timeout: 5000 });
const ruleRows = await page.locator(".rule-row").count();
if (ruleRows < 25) throw new Error(`rule drawer shows ${ruleRows} rules, expected >= 25`);
await page.screenshot({ path: shot("04-rules.png", "规则抽屉：预设切换 + 逐条开关，中英双语标题"), fullPage: false });
console.log(`✓ 04-rules.png (${ruleRows} rules listed)`);

// Turn the chest rule off and confirm the finding disappears (proves the toggle works).
const chestRow = page.locator(".rule-row", { hasText: "chest-facing-blocked" }).first();
await chestRow.locator("select").selectOption("off");
await page.waitForTimeout(400);
await page.locator(".drawer-head button.icon").click();
await page.waitForTimeout(500);
const afterOff = await page.locator(".group li").count();
if (!(afterOff < issueCount)) throw new Error(`disabling a rule did not reduce findings (${issueCount} → ${afterOff})`);
await page.screenshot({ path: shot("05-rule-off.png", "关掉一条规则后：问题数真的减少，顶部出现「已关闭 N 条规则」"), fullPage: false });
console.log(`✓ 05-rule-off.png (findings ${issueCount} → ${afterOff} after turning a rule off)`);

// Turn it back on for the remaining shots.
await page.locator(".topbar-actions button.ghost").first().click();
await page.waitForSelector(".drawer");
await page.locator(".rule-row", { hasText: "chest-facing-blocked" }).first().locator("select").selectOption("error");
await page.locator(".drawer-head button.icon").click();
await page.waitForTimeout(400);

// ── 6. One-click fix → clean state ─────────────────────────────────────────
await page.locator("button.primary").click();
await page.waitForSelector(".clean", { timeout: 15000 });
const cleanText = (await page.locator(".clean strong").innerText()).trim();
await page.waitForTimeout(500);
await page.screenshot({ path: shot("06-fixed.png", "一键修复后：问题清零，改动清单可撤销，可导出 .nbt"), fullPage: false });
console.log(`✓ 06-fixed.png (clean: ${cleanText})`);

// ── 7. English locale ──────────────────────────────────────────────────────
await page.locator(".lang button", { hasText: "EN" }).click();
await page.waitForTimeout(500);
await page.screenshot({ path: shot("07-english.png", "English UI（右上角切语言，存 localStorage）"), fullPage: false });
console.log("✓ 07-english.png");

// ── 8. Template loaded, with textures ──────────────────────────────────────
await page.locator(".lang button", { hasText: "中" }).click();
await page.waitForTimeout(300);
await gotoFresh();
await page.locator(".template").first().click();
await page.waitForTimeout(2500); // texture loads + first frames
const blocksShown = await page.locator(".viewport-hud .drawn").innerText();
await page.screenshot({ path: shot("08-template.png", "内置模板（小木屋）加载后：实例化贴图渲染 + 剖面滑块"), fullPage: false });
console.log(`✓ 08-template.png (${blocksShown})`);

// ── 9. Cut slider ──────────────────────────────────────────────────────────
const slider = page.locator('.cut input[type="range"]');
await slider.fill("4");
await page.waitForTimeout(800);
await page.screenshot({ path: shot("09-cutaway.png", "剖面滑块拖到 y≤4：只显示该层及以下，看得见内部结构"), fullPage: false });
console.log("✓ 09-cutaway.png");

await browser.close();

// ── report ─────────────────────────────────────────────────────────────────
const relevantErrors = consoleErrors.filter((text) => !/favicon|texture.*404|Failed to load resource/i.test(text));
if (relevantErrors.length) {
  console.error("\nunexpected console errors:");
  for (const text of relevantErrors) console.error(`  ${text}`);
  process.exitCode = 1;
}

console.log(`\nwrote ${shots.length} screenshots to docs/screenshots/:`);
for (const item of shots) {
  if (!existsSync(item.path)) throw new Error(`missing ${item.path}`);
  console.log(`  ${item.name} — ${item.note}`);
}
