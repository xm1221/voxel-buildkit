#!/usr/bin/env node
/**
 * Rebuild the block colour table from the fetched textures.
 *
 * `packages/core/src/palette.ts` holds ~1282 numbers: the average colour of every
 * vanilla block texture, resolved through the real blockstate → model → texture
 * chain. They are committed because they are *data*, not assets — they contain no
 * texture pixels and they let anyone get sensible preview colours without
 * downloading a client jar. This script regenerates them.
 *
 * Prerequisites (both git-ignored, both fetched by a script):
 *   node scripts/fetch-assets.mjs      → apps/web/public/vanilla/<version>/block/*.png
 *   and the blockstate/model JSON from the same jar, which this script pulls
 *   into .cache/vanilla/registry/ on first run.
 *
 * Usage:
 *   node scripts/derive-palette.mjs [--check]
 *
 * `--check` regenerates in memory and fails if the committed file has drifted,
 * which is what CI runs.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { resolveSources, rewriteToMirror } from "./lib/sources.mjs";
import { extractRemoteZip, ensureArchiveOnDisk, resolveFetchMode } from "./lib/remote-zip.mjs";

const repo = resolve(import.meta.dirname, "..");
const checkOnly = process.argv.includes("--check");

// ── PNG decoding ────────────────────────────────────────────────────────────

function readChunks(buffer) {
  const out = [];
  let pos = 8; // skip signature
  while (pos + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString("ascii", pos + 4, pos + 8);
    out.push({ type, data: buffer.subarray(pos + 8, pos + 8 + length) });
    if (type === "IEND") break;
    pos += 12 + length;
  }
  return out;
}

/** Average colour of a PNG, alpha-weighted, supporting palettes and low bit depths. */
export function averagePng(buffer) {
  const chunks = readChunks(buffer);
  const ihdr = chunks.find((c) => c.type === "IHDR");
  if (!ihdr) throw new Error("no IHDR");
  const width = ihdr.data.readUInt32BE(0);
  const height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  const interlace = ihdr.data[12];
  if (interlace !== 0) throw new Error("interlaced PNG not supported");

  const palette = chunks.find((c) => c.type === "PLTE")?.data;
  const trns = chunks.find((c) => c.type === "tRNS")?.data;
  const idat = Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data));
  // PNG IDAT payloads are zlib-wrapped (RFC 1950), not bare deflate, so
  // inflateRawSync fails on them with "invalid stored block lengths".
  const raw = inflateSync(idat);

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported colour type ${colorType}`);
  const bytesPerPixel = Math.max(1, (channels * bitDepth) >> 3);
  const stride = Math.ceil((width * channels * bitDepth) / 8);

  let previous = Buffer.alloc(stride);
  let pos = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;

  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const line = Buffer.from(raw.subarray(pos, pos + stride));
    pos += stride;

    for (let i = 0; i < stride; i++) {
      const a = i >= bytesPerPixel ? line[i - bytesPerPixel] : 0;
      const up = previous[i];
      const c = i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0;
      switch (filter) {
        case 0:
          break;
        case 1:
          line[i] = (line[i] + a) & 255;
          break;
        case 2:
          line[i] = (line[i] + up) & 255;
          break;
        case 3:
          line[i] = (line[i] + ((a + up) >> 1)) & 255;
          break;
        case 4: {
          const p = a + up - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - c);
          line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
          break;
        }
        default:
          throw new Error(`bad filter ${filter}`);
      }
    }

    for (let x = 0; x < width; x++) {
      let rgb;
      let alpha = 255;
      if (bitDepth >= 8) {
        const step = bitDepth >> 3;
        const at = x * channels * step;
        if (colorType === 6) {
          rgb = [line[at], line[at + step], line[at + 2 * step]];
          alpha = line[at + 3 * step];
        } else if (colorType === 4) {
          rgb = [line[at], line[at], line[at]];
          alpha = line[at + step];
        } else if (colorType === 2) {
          rgb = [line[at], line[at + step], line[at + 2 * step]];
        } else if (colorType === 0) {
          rgb = [line[at], line[at], line[at]];
        } else {
          const idx = line[at];
          if (trns && idx < trns.length) alpha = trns[idx];
          rgb = [palette[idx * 3], palette[idx * 3 + 1], palette[idx * 3 + 2]];
        }
      } else {
        const perByte = 8 / bitDepth;
        const byte = line[Math.floor(x / perByte)];
        const shift = 8 - bitDepth * ((x % perByte) + 1);
        const value = (byte >> shift) & ((1 << bitDepth) - 1);
        if (colorType === 3) {
          if (trns && value < trns.length) alpha = trns[value];
          rgb = [palette[value * 3], palette[value * 3 + 1], palette[value * 3 + 2]];
        } else {
          const scaled = value * (255 / ((1 << bitDepth) - 1));
          rgb = [scaled, scaled, scaled];
        }
      }
      if (alpha < 16) continue;
      r += rgb[0] * alpha;
      g += rgb[1] * alpha;
      b += rgb[2] * alpha;
      n += alpha;
    }
    previous = line;
  }

  if (!n) return null;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

// ── registry (blockstate → model → texture) ─────────────────────────────────

const REGISTRY = join(repo, ".cache/vanilla/registry");

async function ensureRegistry(sources) {
  if (existsSync(join(REGISTRY, "blockstates"))) return;

  const headers = { "User-Agent": "voxel-buildkit/0.1.0" };
  const manifest = await (await fetch(sources.manifestUrl)).json();
  const entry = manifest.versions.find((v) => v.id === sources.version);
  const meta = await (await fetch(rewriteToMirror(entry.url, sources))).json();
  const jar = rewriteToMirror(meta.downloads.client.url, sources);

  const wanted = (name) =>
    (name.startsWith("assets/minecraft/blockstates/") || name.startsWith("assets/minecraft/models/block/")) &&
    name.endsWith(".json");

  const mode = resolveFetchMode(sources);
  const archivePath =
    mode === "whole" ? await ensureArchiveOnDisk(jar, join(resolve(sources.cacheDir), "jar"), headers) : null;

  const all = [];
  await extractRemoteZip(jar, wanted, () => {}, {
    headers,
    mode,
    archivePath,
    onList: (entries) => all.push(...entries),
  });
  process.stdout.write(`registry: extracting ${all.length} JSON files from the client jar\n`);
  const keep = new Set(all.map((e) => e.name));
  await extractRemoteZip(
    jar,
    (name) => keep.has(name),
    (name, data) => {
      const relative = name.replace("assets/minecraft/", "");
      const target = join(REGISTRY, relative);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, data);
    },
    { headers, mode, archivePath },
  );
}

// ── palette derivation ──────────────────────────────────────────────────────

const SPRITE_OVERRIDES = {
  "minecraft:torch": [255, 200, 96],
  "minecraft:wall_torch": [255, 200, 96],
  "minecraft:soul_torch": [120, 220, 230],
  "minecraft:soul_wall_torch": [120, 220, 230],
  "minecraft:redstone_torch": [210, 70, 60],
  "minecraft:redstone_wall_torch": [210, 70, 60],
  "minecraft:lantern": [255, 196, 84],
  "minecraft:soul_lantern": [110, 226, 232],
  "minecraft:chain": [90, 96, 108],
  "minecraft:iron_bars": [150, 152, 158],
  "minecraft:ladder": [150, 118, 70],
  "minecraft:cobweb": [220, 226, 234],
  "minecraft:glass": [188, 214, 222],
  "minecraft:glass_pane": [188, 214, 222],
  "minecraft:amethyst_cluster": [186, 148, 232],
  "minecraft:large_amethyst_bud": [176, 138, 224],
  "minecraft:medium_amethyst_bud": [166, 130, 214],
  "minecraft:small_amethyst_bud": [156, 122, 204],
};

function buildPalette() {
  const blockDir = join(repo, "apps/web/public/vanilla/26.3/block");
  if (!existsSync(blockDir)) {
    throw new Error("block textures missing — run: node scripts/fetch-assets.mjs");
  }

  const colors = new Map();
  for (const file of readdirSync(blockDir)) {
    if (!file.endsWith(".png")) continue;
    const avg = averagePng(readFileSync(join(blockDir, file)));
    if (avg) colors.set(file.replace(/\.png$/, ""), avg);
  }

  const statesDir = join(REGISTRY, "blockstates");
  const modelsDir = join(REGISTRY, "models/block");
  const blockIds = readdirSync(statesDir).filter((f) => f.endsWith(".json")).map((f) => "minecraft:" + f.replace(/\.json$/, ""));

  const modelTextures = new Map();
  for (const file of readdirSync(modelsDir)) {
    if (!file.endsWith(".json")) continue;
    try {
      const json = JSON.parse(readFileSync(join(modelsDir, file), "utf8"));
      if (json.textures) modelTextures.set(file.replace(/\.json$/, ""), json.textures);
    } catch {
      /* skip malformed */
    }
  }

  const clean = (value) => (typeof value === "string" ? value.replace(/^minecraft:/, "").replace(/^block\//, "") : null);

  /** The single texture a cube preview should use for this block. */
  const resolveTexture = (blockId) => {
    const id = blockId.replace("minecraft:", "");
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(statesDir, `${id}.json`), "utf8"));
    } catch {
      return null;
    }
    const refs = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      for (const [key, value] of Object.entries(node)) {
        if (key === "model" && typeof value === "string") {
          const name = clean(value)?.replace(/^block\//, "");
          if (name) refs.push(name);
        } else walk(value);
      }
    };
    walk(raw);

    const tex = {};
    for (const ref of refs) {
      for (const [key, value] of Object.entries(modelTextures.get(ref) ?? {})) {
        const name = clean(value);
        if (!name || name.startsWith("#")) continue;
        tex[key] ??= name;
      }
    }
    // A cube preview shows one face: prefer the generic/side/top texture.
    for (const key of ["all", "side", "top", "front", "particle", "bottom", "torch", "lantern", "edge", "pane", "up", "north", "east"]) {
      if (tex[key] && !tex[key].includes("/") && colors.has(tex[key])) return tex[key];
    }
    for (const value of Object.values(tex)) {
      if (!value.includes("/") && colors.has(value)) return value;
    }
    return null;
  };

  const resolveBlock = (blockId) => {
    const id = blockId.replace("minecraft:", "");
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(statesDir, `${id}.json`), "utf8"));
    } catch {
      return null;
    }
    const refs = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      for (const [key, value] of Object.entries(node)) {
        if (key === "model" && typeof value === "string") {
          const name = clean(value)?.replace(/^block\//, "");
          if (name) refs.push(name);
        } else walk(value);
      }
    };
    walk(raw);

    const tex = {};
    for (const ref of refs) {
      for (const [key, value] of Object.entries(modelTextures.get(ref) ?? {})) {
        const name = clean(value);
        if (!name || name.startsWith("#")) continue;
        tex[key] ??= name;
      }
    }
    for (const key of ["all", "side", "top", "front", "bottom", "particle", "torch", "lantern", "edge", "pane"]) {
      if (!tex[key]) continue;
      const direct = colors.get(tex[key]);
      if (direct) return direct;
      const stripped = colors.get(tex[key].replace(/_(top|bottom|side|front|back|end|inner|outer)$/, ""));
      if (stripped) return stripped;
    }
    for (const value of Object.values(tex)) {
      const direct = colors.get(value);
      if (direct) return direct;
    }
    return colors.get(id) ?? null;
  };

  const out = {};
  const textures = {};
  for (const blockId of blockIds.sort()) {
    const override = SPRITE_OVERRIDES[blockId];
    const rgb = override ?? resolveBlock(blockId);
    if (rgb) out[blockId] = rgb;
    const texture = resolveTexture(blockId);
    if (texture) textures[blockId] = texture;
  }
  return { out, textures, blockIds, colorCount: colors.size };
}

// ── render palette.ts ───────────────────────────────────────────────────────

function renderFile({ out, blockIds, colorCount }) {
  const lines = [];
  lines.push("/**");
  lines.push(" * Block colour table and vanilla block registry for previews.");
  lines.push(" *");
  lines.push(" * GENERATED FILE — do not edit by hand. Regenerate with:");
  lines.push(" *   node scripts/fetch-assets.mjs && node scripts/derive-palette.mjs");
  lines.push(" *");
  lines.push(" * `BLOCK_COLORS` is the alpha-weighted average sRGB of every vanilla block");
  lines.push(" * texture, resolved through the real blockstate → model → texture chain in the");
  lines.push(" * client jar. It is what a block looks like shrunk to a single pixel: good");
  lines.push(" * enough for an isometric preview, and the exact fallback the web panel uses");
  lines.push(" * when a texture fails to load.");
  lines.push(" *");
  lines.push(" * These are computed numbers (data), not assets: no texture pixels are stored");
  lines.push(" * here. Provenance: apps/web/public/vanilla/SOURCE.md");
  lines.push(" */");
  lines.push("");
  lines.push("export type Rgb = [number, number, number];");
  lines.push("");
  lines.push("/** Average colour of every vanilla block texture, keyed by full block id. */");
  lines.push("export const BLOCK_COLORS: Readonly<Record<string, Rgb>> = {");
  for (const id of Object.keys(out).sort()) {
    const [r, g, b] = out[id];
    lines.push(`  ${JSON.stringify(id)}: [${r}, ${g}, ${b}],`);
  }
  lines.push("};");
  lines.push("");
  lines.push("/** Every block id present in the vanilla registry. */");
  lines.push("export const VANILLA_BLOCKS: ReadonlySet<string> = new Set([");
  for (const id of blockIds) lines.push(`  ${JSON.stringify(id)},`);
  lines.push("]);");
  lines.push("");
  lines.push(`// ${Object.keys(out).length} coloured blocks from ${colorCount} textures; ${blockIds.length} registry entries.`);
  lines.push("");
  return lines.join("\n");
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  const sources = resolveSources();
  await ensureRegistry(sources);

  const data = buildPalette();
  const rendered = renderFile(data);
  const renderedTextures = renderTextureFile(data);

  const target = join(repo, "packages/core/src/palette.ts");

  // The hand-written half lives in scripts/palette-tail.ts and is always taken
  // from there, never from the file being regenerated — otherwise a stale tail
  // would keep re-embedding itself.
  const tail = defaultTail();
  const next = rendered + "\n" + tail;

  const existing = existsSync(target) ? readFileSync(target, "utf8") : "";

  if (checkOnly) {
    const textureTarget = join(repo, "packages/core/src/blocktextures.ts");
    const existingTextures = existsSync(textureTarget) ? readFileSync(textureTarget, "utf8") : "";
    if (existingTextures !== renderedTextures) {
      process.stderr.write(
        "derive-palette --check: packages/core/src/blocktextures.ts is out of date.\n" +
          "  Run: node scripts/derive-palette.mjs\n",
      );
      process.exitCode = 1;
      return;
    }
    if (existing !== next) {
      process.stderr.write(
        "derive-palette --check: packages/core/src/palette.ts is out of date.\n" +
          "  Run: node scripts/derive-palette.mjs\n",
      );
      process.exitCode = 1;
      return;
    }
    process.stdout.write("derive-palette --check: palette.ts is up to date\n");
    return;
  }

  writeFileSync(target, next);
  const textureTarget = join(repo, "packages/core/src/blocktextures.ts");
  writeFileSync(textureTarget, renderedTextures);
  const distinct = new Set(Object.values(data.textures)).size;
  process.stdout.write(
    `derive-palette: wrote ${Object.keys(data.out).length} colours from ${data.colorCount} textures ` +
      `(${data.blockIds.length} registry entries) → packages/core/src/palette.ts\n`,
  );
  process.stdout.write(
    `derive-palette: wrote ${Object.keys(data.textures).length} block→texture mappings ` +
      `(${distinct} distinct textures) → packages/core/src/blocktextures.ts\n`,
  );
}

/** Render `blocktextures.ts`. */
function renderTextureFile({ textures }) {
  const names = [...new Set(Object.values(textures))].sort();
  const lines = [];
  lines.push("/**");
  lines.push(" * Which vanilla texture a block should be drawn with.");
  lines.push(" *");
  lines.push(" * GENERATED FILE — do not edit. Regenerate with:");
  lines.push(" *   node scripts/fetch-assets.mjs && node scripts/derive-palette.mjs");
  lines.push(" *");
  lines.push(" * Derived from the real blockstate → model → texture chain inside the client jar:");
  lines.push(" * a block with several textures (a crafting table has a front, a side, and a top)");
  lines.push(" * resolves to the one a cube preview should show. Guessing by stripping suffixes");
  lines.push(" * gets exactly those multi-texture blocks wrong.");
  lines.push(" *");
  lines.push(" * Values are texture names under `vanilla/<version>/block/`, without the .png.");
  lines.push(" */");
  lines.push("");
  lines.push("export const BLOCK_TEXTURES: Readonly<Record<string, string>> = {");
  for (const id of Object.keys(textures).sort()) {
    lines.push(`  ${JSON.stringify(id)}: ${JSON.stringify(textures[id])},`);
  }
  lines.push("};");
  lines.push("");
  lines.push("/** Every texture name referenced by `BLOCK_TEXTURES`. */");
  lines.push("export const TEXTURE_NAMES: ReadonlySet<string> = new Set([");
  for (const name of names) lines.push(`  ${JSON.stringify(name)},`);
  lines.push("]);");
  lines.push("");
  lines.push(`// ${Object.keys(textures).length} blocks → ${names.length} distinct textures.`);
  lines.push("");
  return lines.join("\n");
}

/** The hand-written half of palette.ts, used when regenerating from scratch. */
function defaultTail() {
  return readFileSync(join(import.meta.dirname, "palette-tail.ts"), "utf8");
}

main().catch((error) => {
  process.stderr.write(`derive-palette failed: ${error.message}\n`);
  process.exit(1);
});
