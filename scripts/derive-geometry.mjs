#!/usr/bin/env node
/**
 * Generate real block geometry from the vanilla model JSON.
 *
 * The renderer used to draw every block as a 1×1×1 cube with one texture, which
 * is why stairs had no steps, doors had no panel, and a crafting table showed its
 * front texture on the top face. The geometry was never in the texture — it is in
 * the model JSON, and this script makes it available at runtime.
 *
 * Pipeline:
 *   blockstate (variants | multipart) → model + x/y rotation
 *   model → parent chain → { elements, textures }
 *   element → from/to (0..16) → cube-space corners, per-face uv/texture/rotation
 *
 * Output goes to `apps/web/public/geometry/` as lazily fetched JSON, not into the
 * bundle: the full table is a couple of megabytes and most sessions only load one
 * or two structures.
 *
 * Usage:
 *   node scripts/derive-geometry.mjs [--check] [--stats]
 */

import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chestBlockStates, chestModels } from "./geometry/chests.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REG = join(repo, ".cache/vanilla/registry");
const OUT_DIR = join(repo, "apps/web/public/geometry");
const CHECK = process.argv.includes("--check");
const STATS = process.argv.includes("--stats");

if (!existsSync(join(REG, "models/block"))) {
  console.error("derive-geometry: no registry data. Run: node scripts/fetch-assets.mjs && node scripts/derive-palette.mjs");
  process.exit(1);
}

// ── load ────────────────────────────────────────────────────────────────────

const loadJson = (p) => JSON.parse(readFileSync(p, "utf8"));

const models = new Map();
for (const file of readdirSync(join(REG, "models/block"))) {
  if (file.endsWith(".json")) models.set(file.replace(/\.json$/, ""), loadJson(join(REG, "models/block", file)));
}

const blockstates = new Map();
for (const file of readdirSync(join(REG, "blockstates"))) {
  if (file.endsWith(".json")) blockstates.set("minecraft:" + file.replace(/\.json$/, ""), loadJson(join(REG, "blockstates", file)));
}

/** "minecraft:block/stone" → "stone" */
const modelKey = (name) => name.replace(/^minecraft:/, "").replace(/^block\//, "");

// ── model resolution ────────────────────────────────────────────────────────

const resolveCache = new Map();

/**
 * Resolve a model through its parent chain.
 *
 * Vanilla rules: `elements` is inherited whole (a child that defines elements
 * replaces the parent's, it does not merge), while `textures` merge with the
 * child winning per key.
 */
function resolveModel(name, stack = []) {
  const key = modelKey(name);
  if (stack.length === 0 && resolveCache.has(key)) return resolveCache.get(key);
  if (stack.includes(key)) return { error: "parent-cycle" };
  if (stack.length > 16) return { error: "parent-too-deep" };

  const model = models.get(key);
  if (!model) return { error: "model-missing" };

  let elements = Array.isArray(model.elements) ? model.elements : null;
  const textures = { ...(model.textures ?? {}) };

  if (model.parent) {
    const parent = resolveModel(model.parent, [...stack, key]);
    if (parent.error) return parent;
    if (!elements) elements = parent.elements ?? null;
    for (const [k, v] of Object.entries(parent.textures ?? {})) if (!(k in textures)) textures[k] = v;
  }

  const result = { elements, textures };
  if (stack.length === 0) resolveCache.set(key, result);
  return result;
}

/**
 * Follow a `#variable` to a concrete texture name.
 *
 * 26.3 allows a texture value to be an object (`{sprite, force_translucent}`),
 * which appears 163 times in the jar.
 */
function resolveTextureRef(ref, textures, depth = 0) {
  if (depth > 8) return null;
  if (ref && typeof ref === "object" && typeof ref.sprite === "string") return resolveTextureRef(ref.sprite, textures, depth + 1);
  if (typeof ref !== "string") return null;
  if (ref.startsWith("#")) {
    const next = textures[ref.slice(1)];
    if (next === undefined) return null;
    return resolveTextureRef(next, textures, depth + 1);
  }
  // Some models (e.g. heavy_core) use a bare texture-map key (`"all"`) instead of `#all`.
  if (textures[ref] !== undefined) return resolveTextureRef(textures[ref], textures, depth + 1);
  return ref.replace(/^minecraft:/, "").replace(/^block\//, "");
}

// ── blockstate → models ─────────────────────────────────────────────────────

const FACES = ["down", "up", "north", "south", "west", "east"];

/** Does a multipart `when` block match this state? */
function whenMatches(when, state) {
  if (!when) return true;
  if (Array.isArray(when.OR)) return when.OR.some((w) => whenMatches(w, state));
  if (Array.isArray(when.AND)) return when.AND.every((w) => whenMatches(w, state));
  for (const [k, v] of Object.entries(when)) {
    if (k === "OR" || k === "AND") continue;
    const have = state[k];
    if (Array.isArray(v)) {
      if (!v.map(String).includes(String(have))) return false;
    } else if (String(have) !== String(v)) {
      return false;
    }
  }
  return true;
}

/** Canonical string for a state property map, e.g. "facing=north,half=bottom". */
function stateKey(props) {
  const entries = Object.entries(props).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!entries.length) return "";
  return entries.map(([k, v]) => `${k}=${v}`).join(",");
}

/**
 * Reduce a blockstate file to the set of models it can use, keyed by the
 * properties that select them.
 *
 * `variants` keys are either "" (one model for the whole block) or a
 * comma-separated property list. `multipart` is a list of {when, apply} whose
 * matching parts union together.
 */
function buildBlockState(blockId, json) {
  if (json.variants) {
    const variants = {};
    for (const [key, raw] of Object.entries(json.variants)) {
      const list = Array.isArray(raw) ? raw : [raw];
      // Weights: vanilla picks randomly among the weighted list. Keeping the first
      // is deterministic and looks right; the variants are alternate textures of
      // the same shape (e.g. stone / stone_mirrored).
      variants[key] = list.map((v) => ({
        model: modelKey(v.model),
        x: v.x ? Number(v.x) : 0,
        y: v.y ? Number(v.y) : 0,
        uvlock: v.uvlock === true,
      }));
    }
    return { kind: "variants", variants };
  }

  if (json.multipart) {
    const multipart = json.multipart.map((part) => {
      const apply = Array.isArray(part.apply) ? part.apply : [part.apply];
      return {
        when: part.when ?? null,
        apply: apply.map((a) => ({
          model: modelKey(a.model),
          x: a.x ? Number(a.x) : 0,
          y: a.y ? Number(a.y) : 0,
          uvlock: a.uvlock === true,
        })),
      };
    });
    return { kind: "multipart", multipart };
  }

  return null;
}

// ── emit ────────────────────────────────────────────────────────────────────

/** Texture name → index, so faces store integers instead of strings. */
const textureIndex = new Map();
const textureList = [];
function texId(name) {
  let id = textureIndex.get(name);
  if (id === undefined) {
    id = textureList.length;
    textureIndex.set(name, id);
    textureList.push(name);
  }
  return id;
}

/**
 * Emit one model as compact element data.
 *
 * Element shape: [x0,y0,z0, x1,y1,z1, rotationIndex|null, faces]
 *   where faces = [downId, upId, northId, southId, westId, eastId],
 *   each face either null or [texId, u0,v0,u1,v1, cullface, tintindex, rotation]
 *
 * Coordinates are converted from the 0..16 model space to -0.5..0.5 cube space
 * here so the renderer does no arithmetic per vertex.
 */
const modelIndex = new Map();
const modelList = [];

function emitModel(key) {
  if (modelIndex.has(key)) return modelIndex.get(key);

  const resolved = resolveModel(key);
  if (resolved.error || !resolved.elements) return null;

  const id = modelList.length;
  modelIndex.set(key, id);

  const elements = resolved.elements.map((element) => {
    const from = element.from ?? [0, 0, 0];
    const to = element.to ?? [16, 16, 16];
    const conv = (v) => (Number(v) - 8) / 16;

    let rotation = null;
    if (element.rotation && element.rotation.angle) {
      const r = element.rotation;
      const origin = r.origin ?? [8, 8, 8];
      rotation = {
        origin: [conv(origin[0]), conv(origin[1]), conv(origin[2])],
        axis: r.axis ?? "y",
        angle: Number(r.angle ?? 0),
        rescale: r.rescale === true,
      };
    }

    const faces = FACES.map((faceName) => {
      const face = element.faces?.[faceName];
      if (!face) return null;
      const texture = resolveTextureRef(face.texture, resolved.textures);
      if (!texture) return null;

      // `uv` is 0..16 texture coordinates. The `[x, y]` shorthand means "auto-tile
      // this face from that corner", which we expand to the element's own extent.
      let uv = face.uv;
      if (!Array.isArray(uv) || uv.length !== 4) {
        const extent = faceName === "down" || faceName === "up"
          ? [from[0], from[2], to[0], to[2]]
          : faceName === "north" || faceName === "south"
            ? [from[0], 16 - to[1], to[0], 16 - from[1]]
            : [from[2], 16 - to[1], to[2], 16 - from[1]];
        const start = Array.isArray(uv) && uv.length === 2 ? [uv[0], uv[1]] : [extent[0], extent[1]];
        uv = [start[0], start[1], start[0] + (extent[2] - extent[0]), start[1] + (extent[3] - extent[1])];
      }

      return [
        texId(texture),
        Number(uv[0]),
        Number(uv[1]),
        Number(uv[2]),
        Number(uv[3]),
        face.cullface ?? null,
        face.tintindex ?? -1,
        face.rotation ?? 0,
      ];
    });

    // Skip elements whose faces all failed to resolve a texture.
    if (faces.every((f) => f === null)) return null;

    return [
      conv(from[0]), conv(from[1]), conv(from[2]),
      conv(to[0]), conv(to[1]), conv(to[2]),
      rotation,
      faces,
    ];
  }).filter(Boolean);

  if (!elements.length) {
    modelIndex.delete(key);
    return null;
  }

  modelList[id] = { name: key, elements };
  return id;
}

// ── build the tables ────────────────────────────────────────────────────────

const stateTable = {};

// Hand-written shapes go in first. Their model names come from the same table the
// registry sweep writes into, so the block entries below can be plain data.
const handSheets = new Map();
for (const model of chestModels()) {
  const id = modelList.length;
  modelIndex.set(model.name, id);
  const elements = model.elements.map((element) => {
    const conv = (v) => (Number(v) - 8) / 16;
    const faces = FACES.map((faceName) => {
      const spec = element.faces[faceName];
      if (!spec) return null;
      const [texture] = spec;
      return [texId(texture), spec[1], spec[2], spec[3], spec[4], null, -1, 0];
    });
    return [
      conv(element.from[0]), conv(element.from[1]), conv(element.from[2]),
      conv(element.to[0]), conv(element.to[1]), conv(element.to[2]),
      null,
      faces,
    ];
  });
  modelList[id] = { name: model.name, elements };
  handSheets.set(model.sheet, id);
}

const handBlockStates = chestBlockStates((sheet) => handSheets.get(sheet));
let blocksWithGeometry = 0;
let blocksEngineRendered = 0;
let blocksSkipped = 0;
let variantEntries = 0;
let multipartEntries = 0;

const NON_RENDERING = new Set([
  "minecraft:air", "minecraft:cave_air", "minecraft:void_air", "minecraft:structure_void",
  "minecraft:barrier", "minecraft:light", "minecraft:water", "minecraft:lava",
  "minecraft:bubble_column", "minecraft:end_portal", "minecraft:end_gateway",
]);

for (const [blockId, json] of blockstates) {
  if (NON_RENDERING.has(blockId)) {
    blocksSkipped++;
    continue;
  }

  const state = buildBlockState(blockId, json);
  if (!state) {
    blocksEngineRendered++;
    continue;
  }

  if (state.kind === "variants") {
    const out = {};
    let any = false;
    for (const [key, list] of Object.entries(state.variants)) {
      const entries = list
        .map((v) => {
          const id = emitModel(v.model);
          return id === null ? null : { m: id, x: v.x || undefined, y: v.y || undefined, u: v.uvlock ? 1 : undefined };
        })
        .filter(Boolean);
      if (!entries.length) continue;
      out[key] = entries;
      any = true;
      variantEntries++;
    }
    if (any) {
      stateTable[blockId] = { v: out };
      blocksWithGeometry++;
    } else {
      blocksEngineRendered++;
    }
  } else {
    const parts = [];
    for (const part of state.multipart) {
      const entries = part.apply
        .map((v) => {
          const id = emitModel(v.model);
          return id === null ? null : { m: id, x: v.x || undefined, y: v.y || undefined, u: v.uvlock ? 1 : undefined };
        })
        .filter(Boolean);
      if (!entries.length) continue;
      parts.push({ w: part.when, a: entries });
      multipartEntries++;
    }
    if (parts.length) {
      stateTable[blockId] = { p: parts };
      blocksWithGeometry++;
    } else {
      blocksEngineRendered++;
    }
  }
}

// ── hand-written block entries ──────────────────────────────────────────────
//
// Applied after the sweep so a real JSON model, if a future version ships one,
// always wins over the hand-authored approximation.
let handApplied = 0;
for (const [blockId, entry] of Object.entries(handBlockStates)) {
  if (!stateTable[blockId]) {
    handApplied++;
    blocksEngineRendered--;
    blocksWithGeometry++;
  }
  stateTable[blockId] = entry;
}

// ── write ───────────────────────────────────────────────────────────────────

const payload = {
  version: 1,
  generatedFrom: "Minecraft Java 26.3 client.jar blockstates + models/block",
  textures: textureList,
  models: modelList.map((m) => ({ n: m.name, e: m.elements })),
  blocks: stateTable,
};

const rendered = JSON.stringify(payload);
const target = join(OUT_DIR, "blocks-26.3.json");

if (CHECK) {
  const existing = existsSync(target) ? readFileSync(target, "utf8") : "";
  if (existing !== rendered) {
    process.stderr.write(
      "derive-geometry --check: apps/web/public/geometry/blocks-26.3.json is out of date.\n" +
        "  Run: node scripts/derive-geometry.mjs\n",
    );
    process.exitCode = 1;
    process.exit();
  }
  process.stdout.write("derive-geometry --check: geometry table is up to date\n");
  process.exit();
}

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(target, rendered);

const mb = (rendered.length / 1048576).toFixed(2);
process.stdout.write(
  [
    `derive-geometry: wrote ${target}`,
    `  blocks with geometry   ${blocksWithGeometry} / ${blockstates.size}`,
    `  engine-rendered        ${blocksEngineRendered}`,
    `  non-rendering skipped  ${blocksSkipped}`,
    `  variant entries        ${variantEntries}`,
    `  multipart entries      ${multipartEntries}`,
    `  models emitted         ${modelList.length}`,
    `  distinct textures      ${textureList.length}`,
    `  payload                ${mb} MB raw`,
  ].join("\n") + "\n",
);

if (STATS) {
  const gz = (await import("node:zlib")).gzipSync(Buffer.from(rendered)).length;
  process.stdout.write(`  gzip over the wire     ${(gz / 1048576).toFixed(2)} MB\n`);
}
