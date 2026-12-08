#!/usr/bin/env node
/**
 * Control experiment for `bench.mjs`.
 *
 * Draws N triangles with the smallest possible WebGL program — no scene graph, no
 * per-face materials, no textures, one draw call — and reports the frame time.
 *
 * This exists to answer a question the panel benchmark cannot answer on its own:
 * when a structure costs 300 ms/frame, is that our renderer (instancing, material
 * groups, per-face UV) or is it simply what this GPU does with that many triangles?
 * If the bare control is also slow, the renderer is not the problem.
 *
 * Usage:
 *   node scripts/bench-raw.mjs --triangles 127166
 *   node scripts/bench-raw.mjs --triangles 127166 --json
 */

import { chromium } from "playwright-core";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHROME =
  process.env.CHROME_PATH ?? "/home/dsh/.local/share/pw-browsers/chromium-1254/chrome-linux64/chrome";

const args = process.argv.slice(2);
const value = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};

const triangleCount = Number(value("--triangles", "127166"));
// How much of the viewport one triangle covers. The panel draws blocks that fill the
// screen with heavy overdraw; a grid of pixel-sized triangles measures vertex cost
// only and would flatter the control. `--coverage` scales triangle size so the
// control can be matched to the real scene instead of assumed equivalent.
const coverage = Number(value("--coverage", "1"));
const antialias = args.includes("--antialias");
const pixelRatio = Number(value("--pixel-ratio", "1"));
const asJson = args.includes("--json");

/**
 * The control page.
 *
 * Deliberately primitive: one position attribute, no index buffer, no textures, one
 * draw call. `gl.FILL` chooses filled triangles or wireframe lines so the same page
 * can separate vertex cost from rasterisation cost.
 */
const html = `<!doctype html>
<meta charset="utf-8">
<style>html,body{margin:0;background:#16181e;overflow:hidden}canvas{display:block;width:100vw;height:100vh}</style>
<canvas id="c"></canvas>
<script>
const TRIANGLES = ${triangleCount};
const ANTIALIAS = ${antialias};
const canvas = document.getElementById("c");
// ANTIALIAS matches the panel, which creates its renderer with antialias: true.
// On a software rasteriser MSAA multiplies fill cost, so the control has to be able
// to turn it on or it is not measuring the same thing.
const gl = canvas.getContext("webgl2", { antialias: ANTIALIAS, alpha: false });
function resize() {
  const dpr = ${pixelRatio};
  canvas.width = Math.floor(innerWidth * dpr);
  canvas.height = Math.floor(innerHeight * dpr);
  gl.viewport(0, 0, canvas.width, canvas.height);
}
resize();

// Build ${triangleCount} independent triangles laid out in a grid, so every vertex is
// visible and none are degenerate or off-screen.
const COVERAGE = ${coverage};
const perRow = Math.ceil(Math.sqrt(TRIANGLES / 2));
// Tile size such that COVERAGE screenfuls are covered by the whole batch.
const s = (2 * COVERAGE) / perRow;
const data = new Float32Array(TRIANGLES * 3 * 2);
let p = 0;
for (let i = 0; i < TRIANGLES; i++) {
  const cx = ((i % perRow) / perRow) * 2 - 1;
  const cy = (Math.floor(i / perRow) / perRow) * 2 - 1;
  data[p++] = cx;         data[p++] = cy;
  data[p++] = cx + s;     data[p++] = cy + s;
  data[p++] = cx;         data[p++] = cy + s * 2;
}
const buffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);

const vs = gl.createShader(gl.VERTEX_SHADER);
gl.shaderSource(vs, "attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }");
gl.compileShader(vs);
const fs = gl.createShader(gl.FRAGMENT_SHADER);
gl.shaderSource(fs, "precision mediump float; void main(){ gl_FragColor = vec4(0.6, 0.5, 0.4, 1.0); }");
gl.compileShader(fs);
const prog = gl.createProgram();
gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
gl.useProgram(prog);
const loc = gl.getAttribLocation(prog, "p");
gl.enableVertexAttribArray(loc);
gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
gl.clearColor(0.086, 0.094, 0.118, 1);

const dbg = gl.getExtension("WEBGL_debug_renderer_info");
window.__rawInfo = {
  glRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "unknown",
  drawingBuffer: [canvas.width, canvas.height],
  vertices: TRIANGLES * 3,
};

window.__measure = async (ms) => {
  const frames = await new Promise((done) => {
    let count = 0;
    const start = performance.now();
    const tick = () => {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, TRIANGLES * 3);
      count++;
      if (performance.now() - start < ms) requestAnimationFrame(tick);
      else done({ count, elapsed: performance.now() - start });
    };
    requestAnimationFrame(tick);
  });
  return { frameMs: Math.round((frames.elapsed / frames.count) * 100) / 100, fps: Math.round((frames.count * 1000) / frames.elapsed) };
};
</script>`;

const dir = mkdtempSync(resolve(tmpdir(), "voxel-bench-raw-"));
const page_path = resolve(dir, "index.html");
writeFileSync(page_path, html);

const browser = await chromium.launch({
  executablePath: CHROME,
  args: [
    "--no-sandbox",
    "--use-gl=swiftshader",
    "--enable-unsafe-swiftshader",
    "--disable-frame-rate-limit",
    "--disable-gpu-vsync",
  ],
});

const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: pixelRatio });
await page.goto(`file://${page_path}`, { waitUntil: "load" });
// Let the driver compile shaders and warm the pipeline before sampling.
await page.waitForTimeout(2000);
const timing = await page.evaluate(() => window.__measure(3000));
const info = await page.evaluate(() => window.__rawInfo);
await browser.close();

const result = {
  control: true,
  triangles: triangleCount,
  vertices: info.vertices,
  drawCalls: 1,
  frameMs: timing.frameMs,
  fps: timing.fps,
  pixelRatio,
  antialias,
  drawingBuffer: info.drawingBuffer,
  glRenderer: info.glRenderer,
};

if (asJson) {
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} else {
  process.stdout.write(
    [
      `control      bare WebGL, 1 draw call, no textures, no scene graph`,
      `triangles    ${triangleCount.toLocaleString()}`,
      `fps          ${result.fps}  (${result.frameMs} ms/frame)`,
      `buffer       ${result.drawingBuffer.join("x")} px`,
      `renderer     ${result.glRenderer}`,
    ].join("\n") + "\n",
  );
}
void repo;
