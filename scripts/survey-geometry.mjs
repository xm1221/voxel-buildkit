#!/usr/bin/env node
/**
 * Measure how much of the vanilla block model geometry we can actually resolve.
 *
 * This is a survey, not a generator: it answers "can the model chain be parsed
 * for the blocks that are not simple cubes?" before any renderer work depends on
 * it. Every failure is classified, because "12% failed" is useless and
 * "12% failed because they are all `builtin/entity` and have no JSON geometry"
 * is actionable.
 *
 * Usage:
 *   node scripts/survey-geometry.mjs [--json]
 *
 * Reads .cache/vanilla/registry/{blockstates,models/block} (fetched by
 * scripts/derive-palette.mjs).
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REG = join(repo, ".cache/vanilla/registry");
const asJson = process.argv.includes("--json");

if (!existsSync(join(REG, "models/block"))) {
  console.error("survey-geometry: no registry data. Run: node scripts/derive-palette.mjs");
  process.exit(1);
}

// ── load the registry ───────────────────────────────────────────────────────

const load = (file) => JSON.parse(readFileSync(file, "utf8"));

const models = new Map();
for (const file of readdirSync(join(REG, "models/block"))) {
  if (!file.endsWith(".json")) continue;
  models.set(file.replace(/\.json$/, ""), load(join(REG, "models/block", file)));
}

const blockstates = new Map();
for (const file of readdirSync(join(REG, "blockstates"))) {
  if (!file.endsWith(".json")) continue;
  blockstates.set("minecraft:" + file.replace(/\.json$/, ""), load(join(REG, "blockstates", file)));
}

// ── resolve a model through its parent chain ────────────────────────────────

const PARENT_LIMIT = 16;

/**
 * Resolve one model to a self-contained {elements, textures}.
 *
 * Children win over parents for both keys, which is how vanilla resolves them:
 * a child's `textures` entry can override a parent's, and `elements` is inherited
 * whole (a child that defines elements does not merge them with the parent's).
 */
/** "minecraft:block/stone" → "stone", matching the filenames in models/block. */
function modelKey(name) {
  return name.replace(/^minecraft:/, "").replace(/^block\//, "");
}

const resolveCache = new Map();

function resolveModel(name, stack = []) {
  const bare = modelKey(name);
  if (stack.length === 0 && resolveCache.has(bare)) return resolveCache.get(bare);
  if (stack.includes(bare)) return { error: "parent-cycle", chain: stack };
  if (stack.length > PARENT_LIMIT) return { error: "parent-too-deep", chain: stack };

  const model = models.get(bare);
  if (!model) return { error: models.has(bare) ? "unknown" : "model-missing", chain: [...stack, bare] };

  let elements = Array.isArray(model.elements) ? model.elements : null;
  const textures = { ...(model.textures ?? {}) };
  let inheritedFrom = null;

  let result;
  if (model.parent) {
    const parent = resolveModel(model.parent, [...stack, bare]);
    if (parent.error) return { ...parent, chain: parent.chain ?? [...stack, bare] };
    if (!elements) {
      elements = parent.elements ?? null;
      if (elements) inheritedFrom = parent.resolvedFrom ?? model.parent;
    }
    // A child's textures override the parent's.
    for (const [key, value] of Object.entries(parent.textures ?? {})) {
      if (!(key in textures)) textures[key] = value;
    }
    result = {
      elements,
      textures,
      resolvedFrom: inheritedFrom ?? parent.resolvedFrom ?? model.parent,
      parentChain: parent.parentChain ?? [],
      parent: model.parent,
      guiLight: model.gui_light ?? parent.guiLight,
    };
  } else {
    result = { elements, textures, parent: null, parentChain: [], resolvedFrom: bare };
  }

  if (stack.length === 0) resolveCache.set(bare, result);
  return result;
}

/**
 * Follow a `#variable` texture reference to the concrete texture name, the way
 * vanilla does, and note when the chain dead-ends.
 */
function resolveTextureRef(ref, textures, depth = 0) {
  if (depth > 8) return { error: "texture-ref-too-deep" };

  // Minecraft 26.3 allows a texture value to be an object rather than a string:
  //   { "sprite": "minecraft:block/glass", "force_translucent": true }
  // 163 texture entries in the 26.3 jar use this form, so it has to be unwrapped
  // before the name can be followed.
  if (ref && typeof ref === "object" && typeof ref.sprite === "string") {
    return resolveTextureRef(ref.sprite, textures, depth + 1);
  }
  if (typeof ref !== "string") return { error: "texture-not-string" };

  if (!ref.startsWith("#")) return { texture: ref.replace(/^minecraft:/, "").replace(/^block\//, "") };
  const key = ref.slice(1);
  if (!(key in textures)) return { error: `texture-ref-dangling:#${key}` };
  return resolveTextureRef(textures[key], textures, depth + 1);
}

// ── survey ──────────────────────────────────────────────────────────────────

const failures = [];
const classified = new Map();
const bump = (key) => classified.set(key, (classified.get(key) ?? 0) + 1);

let selfContained = 0;
let withElements = 0;
let nonCubic = 0;
let cubic = 0;
let multiTexture = 0;
let withRotation = 0;
let withTint = 0;
let withCullface = 0;
let withUVPoint = 0; // `[x, y]` shorthand meaning "auto-tile this face"
let resolvedOk = 0;
let resolvedButNoElements = 0;

const nonCubicBlocks = [];
const multiTextureBlocks = [];
const rotatedBlocks = [];

/** Is the element the full 0..16 cube? */
function isFullCube(el) {
  const [fx, fy, fz] = el.from ?? [];
  const [tx, ty, tz] = el.to ?? [];
  return fx === 0 && fy === 0 && fz === 0 && tx === 16 && ty === 16 && tz === 16;
}

for (const [blockId, state] of blockstates) {
  // Resolve every model this block can use, through variants and multipart.
  const modelNames = new Set();
  const walkModels = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walkModels);
    for (const [key, value] of Object.entries(node)) {
      if (key === "model" && typeof value === "string") modelNames.add(value);
      else if (key === "models" && Array.isArray(value)) value.forEach((m) => typeof m === "string" && modelNames.add(m));
      else walkModels(value);
    }
  };
  walkModels(state);

  const rotations = [];
  const walkRotations = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walkRotations);
    for (const [key, value] of Object.entries(node)) {
      if ((key === "x" || key === "y") && typeof value === "number" && value !== 0) rotations.push({ [key]: value });
      else walkRotations(value);
    }
  };
  walkRotations(state);
  if (rotations.length) {
    withRotation += rotations.length;
    rotatedBlocks.push(blockId);
  }

  if (!modelNames.size) {
    bump("block-has-no-model");
    failures.push({ block: blockId, reason: "block-has-no-model" });
    continue;
  }

  // Does this block have a JSON model with real geometry at all?
  let blockHasElements = false;
  let blockNonCubic = false;
  let blockTextures = 0;
  let blockFailure = null;

  for (const modelName of modelNames) {
    const bare = modelKey(modelName);
    if (bare.startsWith("builtin/")) {
      blockFailure ??= `builtin:${bare}`;
      continue;
    }

    const resolved = resolveModel(modelName);
    if (resolved.error) {
      blockFailure ??= resolved.error;
      continue;
    }
    if (!resolved.elements) {
      resolvedButNoElements++;
      continue;
    }
    selfContained++;
    withElements++;

    let anyNonCubic = false;
    for (const el of resolved.elements) {
      if (!isFullCube(el)) {
        nonCubic++;
        anyNonCubic = true;
      } else cubic++;
      if (el.rotation) withRotation++;
      for (const face of Object.values(el.faces ?? {})) {
        if (face.tintindex !== undefined) withTint++;
        if (face.cullface !== undefined) withCullface++;
        if (Array.isArray(face.uv) && face.uv.length === 2) withUVPoint++;
        // Every face texture must resolve, or the face cannot be drawn.
        const ref = resolveTextureRef(face.texture, resolved.textures);
        if (ref.error) {
          blockFailure ??= ref.error;
        }
      }
    }
    if (anyNonCubic) blockNonCubic = true;

    // Distinct textures actually referenced by faces.
    const used = new Set();
    for (const el of resolved.elements) {
      for (const face of Object.values(el.faces ?? {})) {
        const ref = resolveTextureRef(face.texture, resolved.textures);
        if (ref.texture) used.add(ref.texture);
      }
    }
    blockTextures = Math.max(blockTextures, used.size);
    blockHasElements = true;
  }

  if (blockHasElements) {
    resolvedOk++;
    if (blockFailure) bump(blockFailure);
    else bump("ok");
  } else if (blockFailure) {
    bump(blockFailure);
    failures.push({ block: blockId, reason: blockFailure });
  } else {
    // A model with only a `particle` texture and no elements is drawn by the game
    // engine, not from JSON: air, water, banners, shulker boxes, chests, heads.
    // Those need a fallback box in the renderer, not a parser fix.
    const engineRendered = [...modelNames].some((name) => {
      const model = models.get(modelKey(name));
      const keys = Object.keys(model?.textures ?? {});
      return !model?.parent && !model?.elements && keys.length === 1 && keys[0] === "particle";
    });
    const reason = engineRendered ? "engine-rendered-no-json-geometry" : "no-elements-anywhere";
    bump(reason);
    failures.push({ block: blockId, reason });
  }

  if (blockNonCubic) nonCubicBlocks.push(blockId);
  if (blockTextures > 1) {
    multiTexture++;
    multiTextureBlocks.push({ block: blockId, textures: blockTextures });
  }
}

// ── report ──────────────────────────────────────────────────────────────────

const total = blockstates.size;
const summary = {
  blocks: total,
  models: models.size,
  blocksWithResolvableGeometry: resolvedOk,
  blocksFailing: failures.length,
  modelsSelfContainedWithElements: selfContained,
  elementsTotal: nonCubic + cubic,
  elementsNonCubic: nonCubic,
  elementsCubic: cubic,
  blocksNonCubic: nonCubicBlocks.length,
  blocksMultiTexture: multiTexture,
  elementsWithRotation: withRotation,
  variantsWithRotation: withRotation,
  elementsWithTint: withTint,
  elementsWithCullface: withCullface,
  facesWithUVPoint: withUVPoint,
  modelsResolvedButNoElements: resolvedButNoElements,
  failureReasons: Object.fromEntries([...classified.entries()].sort((a, b) => b[1] - a[1])),
};

if (asJson) {
  process.stdout.write(
    JSON.stringify({ summary, nonCubicBlocks, multiTextureBlocks, failures }, null, 2) + "\n",
  );
} else {
  const pct = (n) => `${((n / total) * 100).toFixed(1)}%`;
  process.stdout.write(`\nvanilla ${total} blocks / ${models.size} block models\n\n`);
  process.stdout.write(`  blocks with resolvable geometry   ${summary.blocksWithResolvableGeometry}  (${pct(summary.blocksWithResolvableGeometry)})\n`);
  process.stdout.write(`  blocks that fail                  ${summary.blocksFailing}  (${pct(summary.blocksFailing)})\n`);
  process.stdout.write(`  blocks with non-cubic geometry    ${summary.blocksNonCubic}\n`);
  process.stdout.write(`  blocks with >1 texture            ${summary.blocksMultiTexture}\n`);
  process.stdout.write(`  elements total                    ${summary.elementsTotal}\n`);
  process.stdout.write(`    ├─ non-cubic                    ${summary.elementsNonCubic}\n`);
  process.stdout.write(`    └─ full cubes                   ${summary.elementsCubic}\n`);
  process.stdout.write(`  elements with per-face rotation   ${summary.elementsWithRotation}\n`);
  process.stdout.write(`  faces with tintindex              ${summary.elementsWithTint}\n`);
  process.stdout.write(`  faces with cullface               ${summary.elementsWithCullface}\n`);
  process.stdout.write(`  faces with [x,y] uv shorthand     ${summary.facesWithUVPoint}\n`);
  process.stdout.write(`\nfailure / status reasons:\n`);
  for (const [reason, count] of Object.entries(summary.failureReasons)) {
    process.stdout.write(`  ${String(count).padStart(5)}  ${reason}\n`);
  }
  process.stdout.write(`\nfirst failures:\n`);
  for (const f of failures.slice(0, 12)) process.stdout.write(`  ${f.block.padEnd(44)} ${f.reason}\n`);
}
