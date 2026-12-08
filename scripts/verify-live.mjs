import { chromium } from "playwright-core";
const browser = await chromium.launch({
  executablePath: "/home/dsh/.local/share/pw-browsers/chromium-1254/chrome-linux64/chrome",
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

for (const [label, url] of [
  ["Pages", "https://xm1221.github.io/voxel-buildkit/"],
  ["tailnet", "https://xm1221-4c8g.tail29e57f.ts.net:8448/"],
]) {
  await page.goto(url, { waitUntil: "networkidle", ignoreHTTPSErrors: true });
  await page.waitForSelector(".template", { timeout: 20000 });
  const templates = await page.locator(".template").count();
  // No missing-texture notice on the live builds.
  const notice = await page.locator(".notice").count();
  // Load a template and confirm real textured rendering happens.
  await page.locator(".template").first().click();
  await page.waitForTimeout(2500);
  const blocks = await page.locator(".viewport-hud .drawn").innerText();
  const title = await page.title();
  console.log(`${label.padEnd(8)} templates=${templates} notice=${notice} blocks=${blocks} title="${title.slice(0,40)}"`);
}
console.log("errors:", errors.length ? errors.slice(0,3) : "none");
await browser.close();
