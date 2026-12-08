/**
 * Geometry loading and mesh building.
 *
 * Two responsibilities, kept out of the React layer:
 *   1. fetch + index the generated geometry table (`public/geometry/*.json`);
 *   2. turn a list of blocks into three.js meshes with real per-face textures.
 *
 * The old renderer made one `BoxGeometry` per material family. This one builds a
 * `BufferGeometry` per (model, rotation) pair from the element data, with each
 * face carrying its own texture, so a crafting table gets its top on top and a
 * furnace gets its mouth on the side it faces.
 */

import * as THREE from "three";
import { BLOCK_COLORS, blockColor } from "@voxel-buildkit/core";

// ── table shapes (mirror scripts/derive-geometry.mjs) ───────────────────────

/** [texId, u0, v0, u1, v1, cullface|null, tintindex, rotation] */
type FaceData = [number, number, number, number, number, string | null, number, number];

type ElementRotation = { origin: [number, number, number]; axis: string; angle: number; rescale: boolean };

/** [x0, y0, z0, x1, y1, z1, rotation|null, faces[6]] */
type ElementData = [
  number,
  number,
  number,
  number,
  number,
  number,
  ElementRotation | null,
  Array<FaceData | null>,
];

interface ModelEntry {
  n: string;
  e: ElementData[];
}

export interface GeometryTable {
  version: number;
  textures: string[];
  models: ModelEntry[];
  blocks: Record<
    string,
    | { v: Record<string, Array<{ m: number; x?: number; y?: number; u?: number }>> }
    | {
        p: Array<{
          w: Record<string, unknown> | null;
          a: Array<{ m: number; x?: number; y?: number; u?: number }>;
        }>;
      }
  >;
}

/** Face order used by the generator. */
const FACE_ORDER = ["down", "up", "north", "south", "west", "east"] as const;

/**
 * Per-face vertex order and UV orientation.
 *
 * This is the step that goes wrong silently: get a single face backwards and the
 * grass on top of a block appears mirrored, or a furnace mouth points inward. The
 * four corners below are listed counter-clockwise as seen from *outside* the
 * cube, matching three.js's front-face winding, and the UV pair for each vertex is
 * chosen so the texture's top-left lands at the visually correct corner.
 *
 * Vanilla's textures are authored with (0,0) at the top-left of the image and V
 * increasing downward, while three.js UV space has V increasing upward, so the
 * V coordinate is flipped here (1 - v/16) rather than at the shader.
 */
const FACE_CORNERS: Record<
  (typeof FACE_ORDER)[number],
  { xyz: Array<[number, number, number]>; uv: Array<[number, number]> }
> = {
  // Corners are given in unit-cube space 0..1 and scaled by the element extent.
  up: { xyz: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], uv: [[0, 0], [0, 1], [1, 1], [1, 0]] },
  down: { xyz: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], uv: [[0, 0], [1, 0], [1, 1], [0, 1]] },
  north: { xyz: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], uv: [[0, 1], [0, 0], [1, 0], [1, 1]] },
  south: { xyz: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], uv: [[0, 1], [0, 0], [1, 0], [1, 1]] },
  west: { xyz: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], uv: [[0, 1], [0, 0], [1, 0], [1, 1]] },
  east: { xyz: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], uv: [[0, 1], [0, 0], [1, 0], [1, 1]] },
};

// ── state matching ──────────────────────────────────────────────────────────

function whenMatches(when: Record<string, unknown> | null, props: Record<string, string>): boolean {
  if (!when) return true;
  const or = when.OR;
  if (Array.isArray(or)) return or.some((w) => whenMatches(w as Record<string, unknown>, props));
  const and = when.AND;
  if (Array.isArray(and)) return and.every((w) => whenMatches(w as Record<string, unknown>, props));
  for (const [key, want] of Object.entries(when)) {
    if (key === "OR" || key === "AND") continue;
    const have = props[key];
    if (Array.isArray(want)) {
      if (!want.map(String).includes(String(have))) return false;
    } else if (String(have ?? "false") !== String(want)) {
      return false;
    }
  }
  return true;
}

/**
 * Find the model(s) that apply to a block state.
 *
 * `variants` keys are exact property lists; the vanilla convention is that a key
 * omits properties the block does not care about, so a state's key is built from
 * the properties the variants actually use.
 */
export function resolveModels(
  table: GeometryTable,
  blockName: string,
  props: Record<string, string>,
): Array<{ m: number; x?: number; y?: number; u?: number }> {
  const entry = table.blocks[blockName];
  if (!entry) return [];

  if ("v" in entry) {
    // Try progressively weaker keys: full key, then each property subset the file
    // actually uses, then the empty key (a block with a single model).
    const keys = Object.keys(entry.v);
    // An empty key with several entries means vanilla picks one at random (stone
    // ships four: normal/mirrored × 0°/180°). Drawing all four would stack four
    // identical cubes and z-fight, so take the first — deterministic and correct.
    if (keys.length === 1 && keys[0] === "") return entry.v[""].slice(0, 1);

    // Work out which properties the variant keys mention.
    const used = new Set<string>();
    for (const key of keys) {
      for (const pair of key.split(",")) {
        const [name] = pair.split("=");
        if (name) used.add(name.trim());
      }
    }
    const ordered = [...used].sort();
    // Most files list every combination, so an exact join wins.
    const exact = ordered.map((name) => `${name}=${props[name] ?? "false"}`).join(",");
    if (entry.v[exact]) return entry.v[exact].slice(0, 1);
    // Fall back to the first key whose own pairs all match.
    for (const key of keys) {
      if (key === "") continue;
      const pairs = key.split(",").map((p) => p.split("="));
      if (pairs.every(([name, value]) => String(props[name ?? ""] ?? "false") === String(value))) {
        return entry.v[key].slice(0, 1);
      }
    }
    return (entry.v[""] ?? []).slice(0, 1);
  }

  const out: Array<{ m: number; x?: number; y?: number; u?: number }> = [];
  for (const part of entry.p) {
    if (whenMatches(part.w, props)) out.push(...part.a);
  }
  return out;
}

// ── mesh building ───────────────────────────────────────────────────────────

export interface BuiltMesh {
  geometry: THREE.BufferGeometry;
  /** Texture name per geometry group, in group order. */
  groupTextures: string[];
}

/** Key that identifies a reusable geometry: model id plus applied rotations. */
function geometryKey(modelIndex: number, rotationX: number, rotationY: number, uvlock: boolean): string {
  return `${modelIndex}|${rotationX}|${rotationY}|${uvlock ? 1 : 0}`;
}

/**
 * Build a BufferGeometry for one model + blockstate rotation.
 *
 * Each face becomes one quad with its own UV rect. Faces are grouped by texture so
 * the geometry has one material group per distinct texture, which is what lets a
 * crafting table use four different images on one block.
 */
/**
 * Which cube faces of a block can be skipped, given a neighbour test.
 *
 * Vanilla model faces carry `cullface`; when a full block sits on that side the
 * face can never be seen. Dropping them is the difference between drawing six
 * quads per block and drawing ~2 for a solid wall.
 */
export function hiddenFaces(isOpaque: (dx: number, dy: number, dz: number) => boolean): Set<number> {
  const hidden = new Set<number>();
  const DELTA: Array<[number, number, number]> = [
    [0, -1, 0], // down
    [0, 1, 0], // up
    [0, 0, -1], // north
    [0, 0, 1], // south
    [-1, 0, 0], // west
    [1, 0, 0], // east
  ];
  for (let face = 0; face < DELTA.length; face++) {
    const [dx, dy, dz] = DELTA[face];
    if (isOpaque(dx, dy, dz)) hidden.add(face);
  }
  return hidden;
}

export function buildGeometry(
  table: GeometryTable,
  modelIndex: number,
  rotationX: number,
  rotationY: number,
  _uvlock: boolean,
  skipFaces?: ReadonlySet<number>,
): BuiltMesh {
  const model = table.models[modelIndex];
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const groups: Array<{ start: number; count: number; texture: string }> = [];
  /** Which of the six faces each quad came from, parallel to the index order. */
  const quadFaces: number[] = [];

  // Bucket quads by texture so each texture is one contiguous group.
  const byTexture = new Map<
    string,
    Array<{
      corners: Array<[number, number, number]>;
      uv: Array<[number, number]>;
      normal: [number, number, number];
      /** Index into FACE_ORDER, so the renderer can cull by neighbour. */
      face: number;
    }>
  >();

  const rotX = (rotationX * Math.PI) / 180;
  const rotY = (rotationY * Math.PI) / 180;

  for (const element of model.e) {
    const [x0, y0, z0, x1, y1, z1, rotation, faces] = element;

    for (let faceIdx = 0; faceIdx < FACE_ORDER.length; faceIdx++) {
      const face = faces[faceIdx];
      if (!face) continue;
      if (skipFaces?.has(faceIdx)) continue;
      const [texId, u0, v0, u1, v1, , tintIndex, faceRotation] = face;
      const faceName = FACE_ORDER[faceIdx];
      const spec = FACE_CORNERS[faceName];

      // Build the quad corners from the element extent.
      const corners: Array<[number, number, number]> = spec.xyz.map(([cx, cy, cz]) => [
        cx === 0 ? x0 : x1,
        cy === 0 ? y0 : y1,
        cz === 0 ? z0 : z1,
      ]);

      // Map each corner into the face's UV rect. `su`/`sv` are 0..1 positions
      // within the quad; the rect itself is in 0..16 texture space. Vanilla's V
      // runs downward from the image top, three.js V runs upward, so V is flipped
      // once, here, rather than in a shader.
      const uu = (u: number) => u / 16;
      const vv = (v: number) => 1 - v / 16;
      const uvCorners: Array<[number, number]> = spec.uv.map(([su, sv]) => {
        const u = u0 + (u1 - u0) * su;
        const v = v0 + (v1 - v0) * sv;
        return [uu(u), vv(v)];
      });

      // Face-local `rotation` rotates the texture within the face (0/90/180/270).
      const rotated = rotateUV(uvCorners, faceRotation ?? 0);

      // Element rotation, applied about its origin.
      const applyRotation = (p: [number, number, number]): [number, number, number] => {
        let [x, y, z] = p;
        if (rotation) {
          const [ox, oy, oz] = rotation.origin;
          const angle = (rotation.angle * Math.PI) / 180;
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          let dx = x - ox;
          let dy = y - oy;
          let dz = z - oz;
          if (rotation.axis === "x") {
            const ny = dy * cos - dz * sin;
            const nz = dy * sin + dz * cos;
            dy = ny;
            dz = nz;
          } else if (rotation.axis === "y") {
            const nx = dx * cos + dz * sin;
            const nz = -dx * sin + dz * cos;
            dx = nx;
            dz = nz;
          } else {
            const nx = dx * cos - dy * sin;
            const ny = dx * sin + dy * cos;
            dx = nx;
            dy = ny;
          }
          x = dx + ox;
          y = dy + oy;
          z = dz + oz;
        }
        return [x, y, z];
      };

      // Blockstate rotation (x then y) about the block centre, which is the origin
      // of our cube space.
      const applyStateRotation = (p: [number, number, number]): [number, number, number] => {
        let [x, y, z] = p;
        if (rotX !== 0) {
          const cos = Math.cos(rotX);
          const sin = Math.sin(rotX);
          const ny = y * cos - z * sin;
          const nz = y * sin + z * cos;
          y = ny;
          z = nz;
        }
        if (rotY !== 0) {
          const cos = Math.cos(rotY);
          const sin = Math.sin(rotY);
          const nx = x * cos + z * sin;
          const nz = -x * sin + z * cos;
          x = nx;
          z = nz;
        }
        return [x, y, z];
      };

      const finalCorners = corners.map((c) => applyStateRotation(applyRotation(c)));

      // Normal from the first three corners, then rotated the same way.
      const normal = computeNormal(finalCorners[0], finalCorners[1], finalCorners[2]);

      const texture = table.textures[texId];
      const tint = tintIndex;
      const textureKey = tint >= 0 ? `${texture}#${tint}` : texture;
      if (!byTexture.has(textureKey)) byTexture.set(textureKey, []);
      byTexture.get(textureKey)!.push({ corners: finalCorners, uv: rotated, normal, face: faceIdx });
    }
  }

  let vertexCursor = 0;
  for (const [texture, quads] of byTexture) {
    const start = vertexCursor;
    for (const quad of quads) {
      for (let i = 0; i < 4; i++) {
        positions.push(...quad.corners[i]);
        uvs.push(...quad.uv[i]);
        normals.push(...quad.normal);
      }
      indices.push(vertexCursor, vertexCursor + 1, vertexCursor + 2, vertexCursor, vertexCursor + 2, vertexCursor + 3);
      quadFaces.push(quad.face);
      vertexCursor += 4;
    }
    groups.push({ start, count: (vertexCursor - start) / 4 * 6, texture });
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.clearGroups();
  let offset = 0;
  for (let index = 0; index < groups.length; index++) {
    geometry.addGroup(offset, groups[index].count, index);
    offset += groups[index].count;
  }
  (geometry.userData as { groupCount?: number }).groupCount = groups.length;

  (geometry.userData as { quadFaces?: number[] }).quadFaces = quadFaces;
  return { geometry, groupTextures: groups.map((group) => group.texture) };
}

function rotateUV(uv: Array<[number, number]>, degrees: number): Array<[number, number]> {
  const turns = ((degrees % 360) + 360) % 360;
  if (turns === 0) return uv;
  const [a, b, c, d] = uv;
  if (turns === 90) return [b, c, d, a];
  if (turns === 180) return [c, d, a, b];
  return [d, a, b, c];
}

function computeNormal(a: [number, number, number], b: [number, number, number], c: [number, number, number]): [number, number, number] {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// ── textures ────────────────────────────────────────────────────────────────

const textureCache = new Map<string, THREE.Texture>();
let loader: THREE.TextureLoader | null = null;

function fallbackColor(textureName: string): THREE.Color {
  // A texture name usually matches a block id's texture; use the palette for it.
  const rgb = BLOCK_COLORS[`minecraft:${textureName}`] ?? blockColor(`minecraft:${textureName}`);
  return new THREE.Color(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
}

export function setTextureLoader(instance: THREE.TextureLoader) {
  loader = instance;
}

/** Load a texture if needed. Returns null on the first call and populates later. */
export function requestTexture(base: string | null, textureName: string, onReady: () => void): THREE.Texture | null {
  const cached = textureCache.get(textureName);
  if (cached) return cached;
  if (!base || !loader) return null;

  const texture = loader.load(
    `${base}/block/${textureName}.png`,
    (loaded) => {
      loaded.magFilter = THREE.NearestFilter;
      loaded.minFilter = THREE.NearestFilter;
      loaded.colorSpace = THREE.SRGBColorSpace;
      textureCache.set(textureName, loaded);
      onReady();
    },
    undefined,
    () => {
      // Missing texture: leave it uncached so the flat colour path stays active.
    },
  );
  return null;
}

export function hasTexture(textureName: string): boolean {
  return textureCache.has(textureName);
}

/**
 * Build materials for one mesh from the current texture cache.
 *
 * Called on every rebuild rather than cached, because textures arrive
 * asynchronously: a material captured before its texture loads would keep a null
 * map forever and the whole panel would render flat colours.
 */
export function materialsFor(groupTextures: string[]): THREE.Material[] {
  return groupTextures.map((key) => {
    // Fallback boxes pass `__solid__:<blockName>`; there is no texture for them.
    if (key.startsWith("__solid__:")) {
      const rgb = blockColor(key.slice("__solid__:".length));
      return new THREE.MeshLambertMaterial({ color: new THREE.Color(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255) });
    }

    // A `#<tintindex>` suffix marks a face the game tints with a biome colormap.
    // Without it, grass, leaves, vines, and stems all render grey, because the
    // stored texture is grayscale and the colour comes from the tint.
    const hashAt = key.indexOf("#");
    const textureName = hashAt === -1 ? key : key.slice(0, hashAt);
    const tintIndex = hashAt === -1 ? -1 : Number(key.slice(hashAt + 1));

    const texture = textureCache.get(textureName) ?? null;
    const color = tintIndex >= 0 ? tintColor(tintIndex, textureName) : texture ? WHITE : fallbackColor(textureName);

    // Tinted faces are multiplied by the tint, so the grayscale texture becomes
    // green/foliage coloured exactly like the game.
    return new THREE.MeshLambertMaterial({ map: texture, color, side: THREE.FrontSide });
  });
}

const WHITE = new THREE.Color(0xffffff);

/**
 * Biome colormap colour for a tint index.
 *
 * Index 0 is the grass colormap and 1 is foliage; stems use 0 too. The values are
 * the plains sample read from `colormap/*.png` at temperature 0.8 / humidity 0.4,
 * matching `GRASS_TINT` / `FOLIAGE_TINT` in the core palette.
 */
function tintColor(tintIndex: number, textureName: string): THREE.Color {
  // Grass-block side overlay and short grass use the grass map; leaves the foliage
  // map. Anything leaf-shaped or explicitly foliage goes to index 1.
  const foliage = /leaves|vine|fern|_stem|bamboo/i.test(textureName);
  const rgb = tintIndex === 1 || foliage ? [85, 178, 37] : [118, 194, 81];
  // sRGB → linear, because three.js multiplies in linear space with SRGBColorSpace.
  const toLinear = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return new THREE.Color(toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2]));
}

/** Blocks that need a solid box because they have no JSON geometry. */
export function needsFallbackBox(table: GeometryTable | null, blockName: string): boolean {
  if (!table) return true;
  return table.blocks[blockName] === undefined;
}

export { FACE_ORDER };
