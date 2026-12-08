#!/usr/bin/env node
/**
 * Generate the full-solid block whitelist from vanilla block models.
 * Regenerate: node packages/core/scripts/generate-full-solids.mjs [--check]
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const REG = join(repo, ".cache/vanilla/registry");
const OUT = join(here, "../src/full-solids.generated.ts");
const checkOnly = process.argv.includes("--check");

function findTexturesRoot() {
  const candidates = [
    join(repo, ".cache/vanilla-extract/assets/minecraft/textures/block"),
    join(repo, "apps/web/public/vanilla/26.3/block"),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  const pub = join(repo, "apps/web/public/vanilla");
  if (existsSync(pub)) {
    for (const v of readdirSync(pub)) {
      const c = join(pub, v, "block");
      if (existsSync(c)) return c;
    }
  }
  return null;
}

const TEX_ROOT = findTexturesRoot();
if (!existsSync(join(REG, "blockstates"))) {
  console.error("generate-full-solids: missing .cache/vanilla/registry");
  process.exit(2);
}
if (!TEX_ROOT) {
  console.error("generate-full-solids: missing block textures");
  process.exit(2);
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const modelKey = (name) => String(name).replace(/^minecraft:/, "").replace(/^block\//, "");

const models = new Map();
for (const file of readdirSync(join(REG, "models/block"))) {
  if (file.endsWith(".json")) models.set(file.replace(/\.json$/, ""), readJson(join(REG, "models/block", file)));
}

const resolveCache = new Map();
function resolveModel(name, stack = []) {
  const key = modelKey(name);
  if (stack.length === 0 && resolveCache.has(key)) return resolveCache.get(key);
  if (stack.includes(key) || stack.length > 16) return null;
  const model = models.get(key);
  if (!model) return null;
  let elements = Array.isArray(model.elements) ? model.elements : null;
  const textures = { ...(model.textures ?? {}) };
  if (model.parent) {
    const parent = resolveModel(model.parent, [...stack, key]);
    if (!parent) return null;
    if (elements == null) elements = parent.elements;
    for (const [k, v] of Object.entries(parent.textures)) if (!(k in textures)) textures[k] = v;
  }
  const out = { elements, textures };
  if (stack.length === 0) resolveCache.set(key, out);
  return out;
}

function resolveTexture(textures, ref, depth = 0) {
  if (!ref || depth > 8) return null;
  if (typeof ref === "object") {
    if ("sprite" in ref) return resolveTexture(textures, ref.sprite, depth + 1);
    if ("texture" in ref) return resolveTexture(textures, ref.texture, depth + 1);
    return null;
  }
  const s = String(ref);
  if (s.startsWith("#")) return resolveTexture(textures, textures[s.slice(1)], depth + 1);
  return s.replace(/^minecraft:/, "").replace(/^block\//, "");
}

const alphaCache = new Map();
function textureIsOpaque(texName) {
  if (alphaCache.has(texName)) return alphaCache.get(texName);
  const p = join(TEX_ROOT, texName + ".png");
  if (!existsSync(p)) {
    alphaCache.set(texName, true);
    return true;
  }
  const buf = readFileSync(p);
  const chunks = [];
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    chunks.push({ type, data: buf.subarray(pos + 8, pos + 8 + len) });
    if (type === "IEND") break;
    pos += 12 + len;
  }
  const ihdr = chunks.find((c) => c.type === "IHDR");
  if (!ihdr) {
    alphaCache.set(texName, true);
    return true;
  }
  const w = ihdr.data.readUInt32BE(0);
  const h = ihdr.data.readUInt32BE(4);
  const bd = ihdr.data[8];
  const ct = ihdr.data[9];
  const il = ihdr.data[12];
  if (il !== 0) {
    alphaCache.set(texName, true);
    return true;
  }
  const trns = chunks.find((c) => c.type === "tRNS")?.data ?? null;
  if (ct === 2 || ct === 0) {
    alphaCache.set(texName, true);
    return true;
  }
  if (ct === 3 && !trns) {
    alphaCache.set(texName, true);
    return true;
  }
  const raw = inflateSync(Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data)));
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  const bpp = Math.max(1, (ch * bd) >> 3);
  const stride = Math.ceil((w * ch * bd) / 8);
  let prev = Buffer.alloc(stride);
  let off = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[off++];
    const line = Buffer.from(raw.subarray(off, off + stride));
    off += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const up = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (filter === 1) line[i] = (line[i] + a) & 255;
      else if (filter === 2) line[i] = (line[i] + up) & 255;
      else if (filter === 3) line[i] = (line[i] + ((a + up) >> 1)) & 255;
      else if (filter === 4) {
        const pr = a + up - c;
        const pa = Math.abs(pr - a);
        const pb = Math.abs(pr - up);
        const pc = Math.abs(pr - c);
        line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
      }
    }
    for (let x = 0; x < w; x++) {
      let alpha = 255;
      if (bd >= 8) {
        const step = bd >> 3;
        const at = x * ch * step;
        if (ct === 6) alpha = line[at + 3 * step];
        else if (ct === 4) alpha = line[at + step];
        else if (ct === 3) {
          const idx = line[at];
          if (trns && idx < trns.length) alpha = trns[idx];
        }
      } else {
        const perByte = 8 / bd;
        const byte = line[Math.floor(x / perByte)];
        const shift = 8 - bd * ((x % perByte) + 1);
        const v = (byte >> shift) & ((1 << bd) - 1);
        if (ct === 3 && trns && v < trns.length) alpha = trns[v];
      }
      if (alpha < 255) {
        alphaCache.set(texName, false);
        return false;
      }
    }
    prev = line;
  }
  alphaCache.set(texName, true);
  return true;
}

/** Return the base full-cube element if the model contains an unrotated 0..16 cube with all 6 cullfaces. */
function findFullCubeElement(elements) {
  if (!Array.isArray(elements) || elements.length === 0) return null;
  for (const e of elements) {
    const from = e.from;
    const to = e.to;
    if (!Array.isArray(from) || !Array.isArray(to)) continue;
    if (from[0] !== 0 || from[1] !== 0 || from[2] !== 0) continue;
    if (to[0] !== 16 || to[1] !== 16 || to[2] !== 16) continue;
    if (e.rotation) continue;
    const faces = e.faces;
    if (!faces) continue;
    let allSix = true;
    for (const f of ["down", "up", "north", "south", "west", "east"]) {
      const face = faces[f];
      // UV rotation (`face.rotation`) only spins the texture; the face is still a full cube side.
      if (!face || face.cullface !== f) {
        allSix = false;
        break;
      }
    }
    if (allSix) return e;
  }
  return null;
}

function collectModelRefs(blockstate) {
  const refs = [];
  const push = (v) => {
    if (!v) return;
    if (Array.isArray(v)) v.forEach(push);
    else if (v.model) refs.push(v.model);
  };
  if (blockstate.variants) for (const v of Object.values(blockstate.variants)) push(v);
  if (Array.isArray(blockstate.multipart)) for (const part of blockstate.multipart) push(part.apply);
  return refs;
}

function modelIsFullSolid(modelRef) {
  const resolved = resolveModel(modelRef);
  const base = resolved ? findFullCubeElement(resolved.elements) : null;
  if (!resolved || !base) return false;
  const refs = new Set();
  for (const face of Object.values(base.faces)) {
    const tex = resolveTexture(resolved.textures, face.texture);
    if (tex) refs.add(tex);
  }
  for (const tex of refs) if (!textureIsOpaque(tex)) return false;
  return refs.size > 0;
}

/** Blocks that are never treated as full-solid support/occluder cubes even if their texture is opaque. */
const NON_SOLID_EXCLUSIONS = new Set(["minecraft:jigsaw"]);

const fullSolid = [];
const notFull = [];
for (const file of readdirSync(join(REG, "blockstates")).sort()) {
  if (!file.endsWith(".json")) continue;
  const name = "minecraft:" + file.replace(/\.json$/, "");
  if (name.endsWith("_leaves") || NON_SOLID_EXCLUSIONS.has(name)) {
    notFull.push(name);
    continue;
  }
  const bs = readJson(join(REG, "blockstates", file));
  const refs = collectModelRefs(bs);
  if (refs.length === 0 || !refs.every(modelIsFullSolid)) notFull.push(name);
  else fullSolid.push(name);
}

fullSolid.sort();
const out = `/**
 * Generated full-solid block whitelist.
 * Regenerate: node packages/core/scripts/generate-full-solids.mjs
 */
export const FULL_SOLID_BLOCKS: ReadonlySet<string> = new Set(${JSON.stringify(fullSolid, null, 2)});
`;

if (checkOnly) {
  const existing = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  if (existing !== out) {
    console.error("full-solids.generated.ts drift — run generate-full-solids.mjs");
    process.exit(1);
  }
  console.log(`ok ${fullSolid.length} full-solid`);
} else {
  writeFileSync(OUT, out);
  console.log(`wrote ${fullSolid.length} full-solid, ${notFull.length} not (${OUT})`);
}
