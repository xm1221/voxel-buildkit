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
import { BLOCK_COLORS, blockColor, isFullSolidName, type StructureGrid } from "@voxel-buildkit/core";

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
  north: { xyz: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], uv: [[1, 1], [1, 0], [0, 0], [0, 1]] },
  south: { xyz: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], uv: [[1, 1], [1, 0], [0, 0], [0, 1]] },
  west: { xyz: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], uv: [[1, 1], [1, 0], [0, 0], [0, 1]] },
  east: { xyz: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], uv: [[1, 1], [1, 0], [0, 0], [0, 1]] },
};

// ── state matching ──────────────────────────────────────────────────────────

export function whenMatches(when: Record<string, unknown> | null, props: Record<string, string>): boolean {
  if (!when) return true;
  const or = when.OR;
  if (Array.isArray(or)) return or.some((w) => whenMatches(w as Record<string, unknown>, props));
  const and = when.AND;
  if (Array.isArray(and)) return and.every((w) => whenMatches(w as Record<string, unknown>, props));
  for (const [key, want] of Object.entries(when)) {
    if (key === "OR" || key === "AND") continue;
    const have = String(props[key] ?? "false");
    if (Array.isArray(want)) {
      if (!want.map(String).includes(have)) return false;
    } else if (typeof want === "string" && want.includes("|")) {
      // Vanilla spells a multi-value condition as a pipe-separated STRING:
      // `"north": "low|tall"` matches either state. Comparing it as one exact string
      // never matched, so those wall connection segments were dropped entirely.
      if (!want.split("|").includes(have)) return false;
    } else if (have !== String(want)) {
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
    if (!whenMatches(part.w, props)) continue;
    // A multipart `apply` can be an array of weighted alternates just like a
    // variant can. Emitting all of them stacks coincident geometry and z-fights,
    // so take one — the same rule the variants branch already applies.
    out.push(...part.a.slice(0, 1));
  }
  return out;
}

/** Sorted face-index digits for a hidden-face set; used in geometry cache and batch keys. */
export function hiddenMaskKey(hidden: ReadonlySet<number>): string {
  return [...hidden].sort((a, b) => a - b).join("");
}

/** InstancedMesh bucket key: model rotations plus the full hidden-face mask (not a count). */
export function instancedGeometryBatchKey(
  models: Array<{ m: number; x?: number; y?: number }>,
  hidden: ReadonlySet<number>,
): string {
  return `g:${models.map((m) => `${m.m}|${m.x ?? 0}|${m.y ?? 0}`).join("+")}|h${hiddenMaskKey(hidden)}`;
}

/** Pre-fix batch key (hidden.size only); tests use this as a reverse control for #1. */
export function legacyInstancedGeometryBatchKeyByHiddenCount(
  models: Array<{ m: number; x?: number; y?: number }>,
  hidden: ReadonlySet<number>,
): string {
  return `g:${models.map((m) => `${m.m}|${m.x ?? 0}|${m.y ?? 0}`).join("+")}|h${hidden.size}`;
}

// ── mesh building ───────────────────────────────────────────────────────────

export interface BuiltMesh {
  geometry: THREE.BufferGeometry;
  /** Texture name per geometry group, in group order. */
  groupTextures: string[];
}

/**
 * Merge multipart model parts into one BufferGeometry.
 *
 * When `writeMaterialGroups` is true (default), each part contributes material groups so
 * InstancedMesh with an array of materials actually draws. The old renderer omitted
 * addGroup and multipart blocks vanished.
 */
export function mergeMultipartGeometries(
  parts: BuiltMesh[],
  options?: { writeMaterialGroups?: boolean },
): BuiltMesh {
  const writeMaterialGroups = options?.writeMaterialGroups !== false;
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const groupTextures: string[] = [];
  const groups: Array<{ start: number; count: number; materialIndex: number }> = [];
  let vertexOffset = 0;
  let indexOffset = 0;
  let materialIndex = 0;

  for (const part of parts) {
    const position = part.geometry.getAttribute("position");
    const uv = part.geometry.getAttribute("uv");
    const normal = part.geometry.getAttribute("normal");
    const index = part.geometry.index!;
    for (let i = 0; i < position.count; i++) {
      positions.push(position.getX(i), position.getY(i), position.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
    }
    for (let i = 0; i < index.count; i++) indices.push(index.getX(i) + vertexOffset);

    const sourceGroups = part.geometry.groups;
    if (sourceGroups.length) {
      for (const group of sourceGroups) {
        groups.push({ start: indexOffset + group.start, count: group.count, materialIndex });
        materialIndex++;
      }
    } else {
      groups.push({ start: indexOffset, count: index.count, materialIndex });
      materialIndex++;
    }

    indexOffset += index.count;
    vertexOffset += position.count;
    groupTextures.push(...part.groupTextures);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  if (writeMaterialGroups) {
    for (const group of groups) geometry.addGroup(group.start, group.count, group.materialIndex);
  }

  return { geometry, groupTextures };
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
/** Whether a neighbour counts as solid for culling, respecting cutY / slice-only visibility. */
export function neighbourSolidForFaceCull(
  grid: StructureGrid,
  pos: [number, number, number],
  cutY: number | null,
  sliceOnly: number | null,
  dx: number,
  dy: number,
  dz: number,
): boolean {
  const isVisibleY = (y: number): boolean => {
    if (sliceOnly !== null) return y === sliceOnly;
    if (cutY !== null) return y <= cutY;
    return true;
  };
  const ny = pos[1] + dy;
  if (!isVisibleY(ny)) return false;
  const neighbour = grid.nameAt(pos[0] + dx, ny, pos[2] + dz);
  return isFullSolidName(neighbour);
}

/** Layer index when slice-only is enabled but the cut slider is still at "all". */
export function defaultSliceLayerY(grid: StructureGrid): number {
  const maxY = grid.sy - 1;
  return Math.max(0, Math.floor(maxY / 2));
}

/** Dispose an instanced mesh and its materials; shared texture maps must stay alive. */
export function disposeInstancedMeshResources(mesh: THREE.InstancedMesh): void {
  mesh.dispose();
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const material of mats) material.dispose();
}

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
  uvlock: boolean,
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

      // Culling used to test `skipFaces.has(faceIdx)` — the model-LOCAL face index
      // against a WORLD-space neighbour set — and it threw away the fifth element of
      // the face tuple, which is `cullface`. Both were wrong:
      //
      //   * `cullface` is the only thing that may hide a face. A face with
      //     `cullface: null` (stair inner steps, fence posts, slab inner faces) is
      //     visible from outside the block's own box and must never be culled.
      //   * `cullface` is written in the model's local frame, so it has to be
      //     rotated by the blockstate's x/y before being compared with a neighbour.
      const cullface = face[5];
      if (cullface) {
        const worldDir = rotateDirection(cullface, rotationX, rotationY);
        const worldIdx = (FACE_ORDER as readonly string[]).indexOf(worldDir);
        if (worldIdx !== -1 && skipFaces?.has(worldIdx)) continue;
      }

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

      // Face-local `rotation` plus blockstate UV spin when uvlock is false (vanilla keeps
      // up/down textures world-aligned). Side faces keep face-local UV with blockstate rotation;
      // directional blocks like furnaces bake that into the model north face.
      const blockUvDegrees = uvlock ? 0 : blockstateUvRotation(faceName, rotationX, rotationY);
      const rotated = rotateUV(uvCorners, (faceRotation ?? 0) + blockUvDegrees);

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
          if (rotation.rescale && angle !== 0) {
            const factor = 1 / Math.abs(cos);
            if (rotation.axis === "x") {
              dy *= factor;
              dz *= factor;
            } else if (rotation.axis === "y") {
              dx *= factor;
              dz *= factor;
            } else {
              dx *= factor;
              dy *= factor;
            }
          }
          if (rotation.axis === "x") {
            const ny = dy * cos - dz * sin;
            const nz = dy * sin + dz * cos;
            dy = ny;
            dz = nz;
          } else if (rotation.axis === "y") {
            const nx = dx * cos - dz * sin;
            const nz = dx * sin + dz * cos;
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
          // Vanilla's `y` is CLOCKWISE seen from above: at y=90 the model's north
          // face (0,0,-1) must land on east (+1,0,0). The old signs produced west,
          // which turned every directional block the wrong way round — verified
          // against the registry, where `furnace[facing=east]` uses y=90 and the
          // oven mouth is the model's north face.
          const nx = x * cos - z * sin;
          const nz = x * sin + z * cos;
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

/**
 * Rotate a face direction through a blockstate's x/y rotation.
 *
 * `cullface` is authored in the model's local frame; a neighbour can only hide that
 * face once the direction has been carried into the frame the grid lives in. A
 * furnace rotated to face east must cull against its EASTERN neighbour, not its
 * northern one.
 *
 * Signs and order match the vertex transform below; if these ever disagree, blocks
 * cull against a side they do not actually touch.
 */
export function rotateDirection(direction: string, rotationX: number, rotationY: number): string {
  const vectors: Record<string, [number, number, number]> = {
    down: [0, -1, 0],
    up: [0, 1, 0],
    north: [0, 0, -1],
    south: [0, 0, 1],
    west: [-1, 0, 0],
    east: [1, 0, 0],
  };
  const v = vectors[direction];
  if (!v) return direction;

  let [x, y, z] = v;
  if (rotationX) {
    const rx = (rotationX * Math.PI) / 180;
    const ny = y * Math.cos(rx) - z * Math.sin(rx);
    const nz = y * Math.sin(rx) + z * Math.cos(rx);
    y = ny;
    z = nz;
  }
  if (rotationY) {
    const ry = (rotationY * Math.PI) / 180;
    // Clockwise viewed from above: north(0,0,-1) at y=90 becomes east(+1,0,0).
    const nx = x * Math.cos(ry) - z * Math.sin(ry);
    const nz = x * Math.sin(ry) + z * Math.cos(ry);
    x = nx;
    z = nz;
  }

  const rounded: [number, number, number] = [Math.round(x), Math.round(y), Math.round(z)];
  for (const [name, vec] of Object.entries(vectors)) {
    if (vec[0] === rounded[0] && vec[1] === rounded[1] && vec[2] === rounded[2]) return name;
  }
  return direction;
}

/**
 * Degrees to add to a face's texture rotation when `uvlock` is false.
 *
 * Vanilla only re-spins up/down UVs from blockstate x/y. Side faces keep their model
 * rects and follow geometry rotation (furnaces, crafting tables, doors). X-only states on
 * horizontal faces are out of scope for this table-driven batch.
 */
export function blockstateUvRotation(
  faceName: (typeof FACE_ORDER)[number],
  rotationX: number,
  rotationY: number,
): number {
  if (faceName !== "up" && faceName !== "down") return 0;
  if (rotationX === 0 && rotationY === 0) return 0;
  const y = ((rotationY % 360) + 360) % 360;
  let degrees = 0;
  if (y === 90) degrees = 270;
  else if (y === 180) degrees = 180;
  else if (y === 270) degrees = 90;
  const x = ((rotationX % 360) + 360) % 360;
  if (x === 180) degrees = (degrees + 180) % 360;
  return degrees;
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

/** Resolve a geometry-table texture key to its PNG URL under `base`. */
export function textureUrl(base: string, textureName: string): string {
  return textureName.startsWith("entity/")
    ? `${base}/${textureName}.png`
    : `${base}/block/${textureName}.png`;
}

/** Load a texture if needed. Returns null on the first call and populates later. */
export function requestTexture(base: string | null, textureName: string, onReady: () => void): THREE.Texture | null {
  const cached = textureCache.get(textureName);
  if (cached) return cached;
  if (!base || !loader) return null;

  const texture = loader.load(
    textureUrl(base, textureName),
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
/**
 * How a texture's alpha channel should be treated.
 *
 * `MeshLambertMaterial` ignores alpha unless told otherwise, so every cutout —
 * leaves, flowers, glass, doors, iron bars, torches — rendered its transparent
 * texels as opaque black. The two cases are genuinely different:
 *
 *   cutout      — fully opaque or fully transparent per texel. Discard below the
 *                 threshold, but keep writing depth so leaves still occlude.
 *   translucent — real partial alpha. Blend, and do NOT write depth, or you cannot
 *                 see through several layers of glass.
 *
 * Both are drawn double-sided: a leaf face, a pane or a torch is a flat sheet, not
 * a closed box, so back-face culling would erase it from one side.
 */
export type AlphaMode = "opaque" | "cutout" | "translucent";

const TRANSLUCENT = /(^|\/)glass(?!_pane$)|stained_glass|(^|\/)ice$|tinted_glass|frosted_ice|(^|\/)water$|slime_block|honey_block/;

const CUTOUT =
  /leaves|sapling|_door|iron_bars|glass_pane|flower|tulip|dandelion|poppy|orchid|allium|azure_bluet|lily|fern|grass|seagrass|kelp|vine|cobweb|torch|lantern|ladder|rail|chain|candle|stem|bamboo|sugar_cane|sweet_berry|sprouts|wheat|carrot|potato|beetroot|crop|coral|sea_pickle|roots|propagule|sculk_vein|moss|petals|litter|blossom|dripleaf|pitcher|torchflower|mushroom|amethyst|dripstone|repeater|comparator|lever|button|tripwire|hook|redstone|scaffolding|snow|egg|daylight|bell|rod|lightning|spore|cactus|bush|sprout/;

const OPAQUE_OVERRIDE =
  /(^|\/)((grass_block_(top|side|snow)|snow|moss_block|pale_moss_block|redstone_block|redstone_lamp(_on)?|redstone_ore|deepslate_redstone_ore|amethyst_block|budding_amethyst|dripstone_block|bamboo_(block|planks|mosaic)|stripped_bamboo_block|mushroom_stem|(brown|red)_mushroom_block)$|mossy_)|_coral_block$/;

export function alphaModeFor(textureName: string): AlphaMode {
  if (TRANSLUCENT.test(textureName)) return "translucent";
  if (OPAQUE_OVERRIDE.test(textureName)) return "opaque";
  if (CUTOUT.test(textureName)) return "cutout";
  return "opaque";
}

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

    const alpha = alphaModeFor(textureName);
    return new THREE.MeshLambertMaterial({
      map: texture,
      // Tinted faces multiply the grayscale texture by the colormap colour.
      color,
      alphaTest: alpha === "cutout" ? 0.5 : 0,
      transparent: alpha === "translucent",
      depthWrite: alpha !== "translucent",
      side: alpha === "opaque" ? THREE.FrontSide : THREE.DoubleSide,
    });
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
