#!/usr/bin/env node
/**
 * Measure what the panel actually costs to draw a given structure.
 *
 * Outputs blocks / draw calls / triangles / fps, so a performance claim in the docs
 * can be reproduced by anyone instead of trusted. The number that matters is not the
 * absolute FPS — that depends entirely on the GPU — it is the triangle and draw-call
 * count, which is what the renderer controls.
 *
 * Usage:
 *   node scripts/bench.mjs <file.nbt>
 *   node scripts/bench.mjs <file.nbt> --pixel-ratio 2
 *   node scripts/bench.mjs <file.nbt> --json
 *   node scripts/bench.mjs --fixture <name>        # pick from .cache/fixtures/26.3
 *
 * Requires the preview server (node scripts/serve-dist.mjs 4599 apps/web/dist) unless
 * PANEL_URL is set.
 */

import { chromium } from "playwright-core";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readdirSync, statSync } from "node:fs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.PANEL_URL ?? "http://127.0.0.1:4599/";
const CHROME =
  process.env.CHROME_PATH ?? "/home/dsh/.local/share/pw-browsers/chromium-1254/chrome-linux64/chrome";
const FIXTURES = resolve(repo, ".cache/fixtures/26.3");

// ── args ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};

if (flag("--help") || args.length === 0) {
  process.stdout.write(
    "usage: node scripts/bench.mjs <file.nbt> [--pixel-ratio N] [--json] [--settle MS]\n" +
      "       node scripts/bench.mjs --fixture <path-under-.cache/fixtures/26.3>\n",
  );
  process.exit(args.length === 0 ? 2 : 0);
}

const pixelRatio = Number(value("--pixel-ratio", "1"));
const settleMs = Number(value("--settle", "6000"));
const asJson = flag("--json");

function resolveFixture(relative) {
  const full = join(FIXTURES, relative);
  if (existsSync(full)) return full;
  // Allow a bare name, and suggest what is there if it does not match.
  const matches = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith(".nbt") && path.includes(relative)) matches.push(path);
    }
  };
  if (existsSync(FIXTURES)) walk(FIXTURES);
  if (matches.length === 1) return matches[0];
  throw new Error(
    matches.length
      ? `fixture "${relative}" is ambiguous: ${matches.slice(0, 5).map((m) => m.replace(FIXTURES, "")).join(", ")}`
      : `no fixture matching "${relative}" under ${FIXTURES} — run: pnpm fetch-fixtures`,
  );
}

const fixtureArg = value("--fixture", null);
// The first positional argument that is not the value of a flag.
const positional = args.find((arg, index) => {
  if (arg.startsWith("--")) return false;
  return !["--pixel-ratio", "--settle", "--fixture"].includes(args[index - 1] ?? "");
});
const file = fixtureArg ? resolveFixture(fixtureArg) : resolve(positional ?? "");
if (!existsSync(file)) {
  process.stderr.write(`bench: no such file: ${file}\n`);
  process.exit(1);
}

// ── measure ─────────────────────────────────────────────────────────────────

const browser = await chromium.launch({
  executablePath: CHROME,
  args: [
    "--no-sandbox",
    "--use-gl=swiftshader",
    "--enable-unsafe-swiftshader",
    // Remove the frame-rate cap so the measurement is the renderer's cost, not the
    // compositor's vsync schedule.
    "--disable-frame-rate-limit",
    "--disable-gpu-vsync",
  ],
});

const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: pixelRatio,
});
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

// `--aa on|off|auto` pins the policy through the URL, so the two modes can be
// compared on identical geometry without touching the UI.
const aaMode = value("--aa", null);
const url = aaMode ? `${BASE}${BASE.includes("?") ? "&" : "?"}aa=${aaMode}` : BASE;
await page.goto(url, { waitUntil: "networkidle" });
if (await page.locator(".tour button").count()) await page.locator(".tour button").click();

const loadStart = Date.now();
await page.setInputFiles('input[type="file"][accept*="nbt"]', file);
// Wait until the renderer reports a non-zero triangle count: that is the first frame
// with geometry on screen, which is the honest definition of "loaded".
await page.waitForFunction(
  () => {
    const el = document.querySelector(".viewport-perf");
    return el && /[1-9]\d*\s*tris/.test(el.textContent ?? "");
  },
  { timeout: 120000 },
);
const loadMs = Date.now() - loadStart;

// Optional diagnostics. Wireframe keeps the geometry and the draw calls identical
// but rasterises thin lines instead of filled quads, so the difference isolates
// fill cost from vertex cost. Turning the grid off isolates scene cost from the
// React chrome around it.
if (flag("--wireframe")) {
  await page.locator(".viewport-tools button", { hasText: "Wireframe" }).click();
  await page.waitForTimeout(800);
}

// Let textures arrive and the camera settle before sampling FPS.
await page.waitForTimeout(settleMs);

const sample = await page.evaluate(async () => {
  const debug = window.__voxelDebug();
  const gl = document.querySelector("canvas.viewport")?.getContext("webgl2");
  const dbgInfo = gl?.getExtension("WEBGL_debug_renderer_info");

  // Measure over a fixed window with requestAnimationFrame, so the number is
  // frames actually presented rather than a rolling counter the UI happens to show.
  const frames = await new Promise((resolve) => {
    let count = 0;
    const start = performance.now();
    const tick = () => {
      count++;
      if (performance.now() - start < 3000) requestAnimationFrame(tick);
      else resolve({ count, elapsed: performance.now() - start });
    };
    requestAnimationFrame(tick);
  });

  return {
    drawn: debug.drawn,
    meshes: debug.meshes.length,
    antialias: debug.antialias,
    aaDecided: debug.aaDecided,
    measuredFrameMs: debug.measuredFrameMs,
    // Frame time in ms is the honest number; an integer FPS hides the difference
    // between 2.1 and 2.9, which is exactly the range a software rasteriser sits in.
    frameMs: Math.round((frames.elapsed / frames.count) * 100) / 100,
    fps: Math.round((frames.count * 1000) / frames.elapsed),
    glRenderer: dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) : "unknown",
    drawingBuffer: (() => {
      const c = document.querySelector("canvas.viewport");
      return c ? [c.width, c.height] : null;
    })(),
  };
});

const perfText = await page.locator(".viewport-perf").innerText();
const tris = Number((perfText.match(/([\d,]+)\s*tris/) ?? [])[1]?.replace(/,/g, "") ?? 0);
const drawCalls = Number((perfText.match(/(\d+)\s*draw calls?/) ?? [])[1] ?? 0);

const result = {
  file: file.replace(repo + "/", ""),
  blocks: sample.drawn,
  drawCalls,
  triangles: tris,
  fps: sample.fps,
  frameMs: sample.frameMs,
  pixelRatio,
  devicePixelRatio: pixelRatio,
  loadMs,
  glRenderer: sample.glRenderer,
  antialias: sample.antialias,
  aaDecided: sample.aaDecided,
  measuredFrameMs: sample.measuredFrameMs,
  drawingBuffer: sample.drawingBuffer,
  pageErrors,
};

await browser.close();

if (asJson) {
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} else {
  process.stdout.write(
    [
      `file        ${result.file}`,
      `blocks      ${result.blocks}`,
      `draw calls  ${result.drawCalls}`,
      `triangles   ${result.triangles.toLocaleString()}`,
      `fps         ${result.fps}  (${result.frameMs} ms/frame)`,
      `pixel ratio ${result.pixelRatio}`,
      `antialias   ${result.antialias}${result.aaDecided ? ` (auto-measured ${result.measuredFrameMs} ms)` : ""}`,
      `load        ${result.loadMs} ms`,
      `buffer      ${result.drawingBuffer?.join("x") ?? "?"} px`,
      `renderer    ${result.glRenderer}`,
    ].join("\n") + "\n",
  );
  if (pageErrors.length) process.stdout.write(`page errors: ${pageErrors.slice(0, 3).join(" | ")}\n`);
}
