/**
 * StructureGrid — an editable voxel grid backed by a vanilla structure `.nbt`.
 *
 * Coordinates match Minecraft's structure-block space: `x` east, `y` up,
 * `z` south, all zero-based from the structure origin. A cell that was never
 * set reads as air.
 */

import {
  ByteArrayTag,
  type Compound,
  IntArrayTag,
  ListTag,
  LongArrayTag,
  TAG_COMPOUND,
  TAG_INT,
  TAG_LIST,
  Tag,
  inferTagId,
  isCompound,
  isListTag,
  isTag,
  numeric,
  text,
  type RootNbt,
  type TagValue,
} from "./nbt/tags.js";
import { decodeNbt, encodeNbt, type Compression, type DecodedFile } from "./nbt/codec.js";

export type Pos = [number, number, number];
export type Dir = "north" | "south" | "west" | "east" | "up" | "down";
export type Props = Record<string, string>;

export const DIR_VEC: Readonly<Record<Dir, Pos>> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  west: [-1, 0, 0],
  east: [1, 0, 0],
  up: [0, 1, 0],
  down: [0, -1, 0],
};

export const OPP_DIR: Readonly<Record<Dir, Dir>> = {
  north: "south",
  south: "north",
  west: "east",
  east: "west",
  up: "down",
  down: "up",
};

/** Horizontal clockwise: north → east → south → west. */
export const CW_DIR: Readonly<Record<string, Dir>> = {
  north: "east",
  east: "south",
  south: "west",
  west: "north",
};

export const CCW_DIR: Readonly<Record<string, Dir>> = {
  north: "west",
  west: "south",
  south: "east",
  east: "north",
};

export const HORIZONTAL: readonly Dir[] = ["north", "south", "west", "east"];

export const AIR = "minecraft:air";

export interface BlockState {
  name: string;
  props: Props;
}

export interface Cell extends BlockState {
  /** Block-entity payload, when the block carries one. */
  nbt?: Compound;
}

/**
 * Which spelling a file uses for palette entries.
 *
 * Classic structures (≤ 1.20.x, and everything a structure block writes) use
 * `Name` / `Properties`. Minecraft 26.3 renamed them to `id` / `properties`, and
 * some of its structures carry several parallel palettes (one per rotation).
 * The grid remembers which dialect it read so `toRoot` can write it back.
 */
export type PaletteDialect = "classic" | "modern";

export interface StructureMeta {
  dataVersion: number;
  entities: ListTag;
  /** Key spelling for palette entries. Defaults to "classic". */
  dialect: PaletteDialect;
  /**
   * Extra palettes beyond the first, kept verbatim. Vanilla uses them for
   * rotation/mirror variants; they index the same blocks, so a grid that is
   * edited can no longer keep them consistent. `toRoot` drops them in that case
   * and sets `palettesDropped`.
   */
  extraPalettes?: ListTag[];
  /** True when the source had several palettes and the output no longer does. */
  palettesDropped?: boolean;
}

/**
 * Blocks that never count as a full solid face for support purposes, even when
 * they look solid. Mirrors the list the reference skill ships.
 */
export const NON_FULL_SOLIDS: ReadonlySet<string> = new Set([
  "minecraft:air",
  "minecraft:cave_air",
  "minecraft:void_air",
  "minecraft:water",
  "minecraft:lava",
  "minecraft:cobweb",
  "minecraft:grass",
  "minecraft:short_grass",
  "minecraft:tall_grass",
  "minecraft:dead_bush",
  "minecraft:vine",
  "minecraft:amethyst_cluster",
  "minecraft:large_amethyst_bud",
  "minecraft:medium_amethyst_bud",
  "minecraft:small_amethyst_bud",
  "minecraft:lantern",
  "minecraft:soul_lantern",
  "minecraft:chain",
  "minecraft:torch",
  "minecraft:wall_torch",
  "minecraft:soul_torch",
  "minecraft:soul_wall_torch",
  "minecraft:redstone_torch",
  "minecraft:redstone_wall_torch",
  "minecraft:iron_bars",
  "minecraft:glass_pane",
  "minecraft:ladder",
  "minecraft:hopper",
  "minecraft:chest",
  "minecraft:trapped_chest",
  "minecraft:jigsaw",
  "minecraft:structure_void",
  "minecraft:barrier",
  "minecraft:light",
]);

const NON_FULL_SUFFIXES = [
  "_stairs",
  "_slab",
  "_bed",
  "_door",
  "_button",
  "_pressure_plate",
  "_fence",
  "_fence_gate",
  "_wall",
  "_carpet",
  "_trapdoor",
  "_sign",
  "_banner",
  "_candle",
  "_glazed_terracotta",
];

export function isAirName(name: string): boolean {
  return name === AIR || name.endsWith("air");
}

/** True when a block presents a full solid face — i.e. can hold a torch. */
export function isFullSolidName(name: string): boolean {
  if (NON_FULL_SOLIDS.has(name)) return false;
  if (name.endsWith("glass_pane")) return false;
  if (name.endsWith("_leaves")) return false;
  for (const suffix of NON_FULL_SUFFIXES) if (name.endsWith(suffix)) return false;
  return true;
}

/** Strip the namespace from a block id, keeping unknown namespaces intact. */
export function shortName(name: string): string {
  const at = name.indexOf(":");
  return at === -1 ? name : name.slice(at + 1);
}

export function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

/** Parse a "x,y,z" key back into a tuple. */
export function parseKey(key: string): Pos {
  const parts = key.split(",");
  return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
}

export class StructureGrid {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly cells = new Map<string, Cell>();
  meta: StructureMeta;

  constructor(sx: number, sy: number, sz: number, meta?: Partial<StructureMeta>) {
    if (!Number.isInteger(sx) || sx <= 0) throw new Error(`bad size x: ${sx}`);
    if (!Number.isInteger(sy) || sy <= 0) throw new Error(`bad size y: ${sy}`);
    if (!Number.isInteger(sz) || sz <= 0) throw new Error(`bad size z: ${sz}`);
    this.sx = sx;
    this.sy = sy;
    this.sz = sz;
    this.meta = {
      dataVersion: meta?.dataVersion ?? 3465,
      entities: meta?.entities ?? new ListTag(TAG_COMPOUND, []),
      dialect: meta?.dialect ?? "classic",
      extraPalettes: meta?.extraPalettes,
      palettesDropped: meta?.palettesDropped,
    };
  }

  get size(): Pos {
    return [this.sx, this.sy, this.sz];
  }

  get volume(): number {
    return this.sx * this.sy * this.sz;
  }

  inBounds(x: number, y: number, z: number): boolean {
    return x >= 0 && x < this.sx && y >= 0 && y < this.sy && z >= 0 && z < this.sz;
  }

  set(x: number, y: number, z: number, name: string, props: Props = {}, nbt?: Compound): void {
    if (!this.inBounds(x, y, z)) {
      throw new RangeError(`out of bounds (${x},${y},${z}) for ${this.sx}×${this.sy}×${this.sz}`);
    }
    const key = cellKey(x, y, z);
    if (isAirName(name) && nbt === undefined) {
      this.cells.delete(key);
      return;
    }
    this.cells.set(key, { name, props: { ...props }, nbt });
  }

  /** Read a cell; returns air for anything unset or out of bounds. */
  get(x: number, y: number, z: number): Cell {
    if (!this.inBounds(x, y, z)) return { name: AIR, props: {} };
    return this.cells.get(cellKey(x, y, z)) ?? { name: AIR, props: {} };
  }

  nameAt(x: number, y: number, z: number): string {
    return this.get(x, y, z).name;
  }

  propsAt(x: number, y: number, z: number): Props {
    return this.get(x, y, z).props;
  }

  delete(x: number, y: number, z: number): void {
    this.cells.delete(cellKey(x, y, z));
  }

  /** Replace properties on an existing cell in place. */
  setProps(x: number, y: number, z: number, props: Props): void {
    const cell = this.cells.get(cellKey(x, y, z));
    if (!cell) return;
    cell.props = { ...props };
  }

  entries(): Array<[Pos, Cell]> {
    const out: Array<[Pos, Cell]> = [];
    for (const [key, cell] of this.cells) out.push([parseKey(key), cell]);
    return out;
  }

  /** Sorted by y, then z, then x — the order vanilla writes blocks in. */
  sortedEntries(): Array<[Pos, Cell]> {
    return this.entries().sort((a, b) => a[0][1] - b[0][1] || a[0][2] - b[0][2] || a[0][0] - b[0][0]);
  }

  clone(): StructureGrid {
    const next = new StructureGrid(this.sx, this.sy, this.sz, {
      dataVersion: this.meta.dataVersion,
      dialect: this.meta.dialect,
      extraPalettes: this.meta.extraPalettes,
      palettesDropped: this.meta.palettesDropped,
    });
    for (const [pos, cell] of this.entries()) {
      next.set(pos[0], pos[1], pos[2], cell.name, cell.props, cell.nbt);
    }
    return next;
  }

  // ── placement helpers ────────────────────────────────────────────────────

  setStairs(x: number, y: number, z: number, name: string, facing: Dir, half: "bottom" | "top" = "bottom") {
    this.set(x, y, z, name, { facing, half, shape: "straight", waterlogged: "false" });
  }

  setSlab(x: number, y: number, z: number, name: string, type: "bottom" | "top" | "double" = "bottom") {
    this.set(x, y, z, name, { type, waterlogged: "false" });
  }

  setChest(x: number, y: number, z: number, facing: Dir, lootTable: string) {
    this.set(
      x,
      y,
      z,
      "minecraft:chest",
      { facing, type: "single", waterlogged: "false" },
      {
        id: "minecraft:chest",
        LootTable: lootTable,
        ...(this.meta.dataVersion >= 4189 ? {} : { LootTableSeed: new Tag(4, BigInt(0)) }),
      } as Compound,
    );
  }

  /** Place a bed whose `foot` half sits at `foot`. Head lands one step along `facing`. */
  setBed(foot: Pos, facing: Dir, name = "minecraft:red_bed") {
    const [fx, fy, fz] = foot;
    const [dx, , dz] = DIR_VEC[facing];
    this.set(fx, fy, fz, name, { facing, part: "foot", occupied: "false" }, {
      id: "minecraft:bed",
    } as Compound);
    this.set(fx + dx, fy, fz + dz, name, { facing, part: "head", occupied: "false" }, {
      id: "minecraft:bed",
    } as Compound);
  }

  // ── auto-finishers ───────────────────────────────────────────────────────

  /**
   * Port of `StairBlock.getStairsShape`.
   *
   * A stair whose facing side has a neighbouring stair of the same half turns
   * into an outer corner; one whose *back* has such a neighbour turns into an
   * inner corner. Getting this wrong leaves the triangular gap players see as
   * "cracked corners".
   */
  autoStairShapes(): number {
    let changed = 0;
    const isStair = (name: string) => name.endsWith("_stairs");
    const canTakeShape = (x: number, y: number, z: number, facing: string, half: string) => {
      const { name, props } = this.get(x, y, z);
      return !(isStair(name) && props.facing === facing && props.half === half);
    };

    for (const [[x, y, z], cell] of this.entries()) {
      if (!isStair(cell.name) || !cell.props.facing) continue;
      const facing = cell.props.facing as Dir;
      const half = cell.props.half ?? "bottom";
      const [dx, , dz] = DIR_VEC[facing];

      const inFront = this.get(x + dx, y, z + dz);
      if (isStair(inFront.name) && (inFront.props.half ?? "bottom") === half) {
        const bf = inFront.props.facing;
        if (bf && bf in CW_DIR && bf !== facing && bf !== OPP_DIR[facing]) {
          const [ox, , oz] = DIR_VEC[OPP_DIR[bf as Dir]];
          if (canTakeShape(x + ox, y, z + oz, facing, half)) {
            const shape = bf === CCW_DIR[facing] ? "outer_left" : "outer_right";
            if (cell.props.shape !== shape) {
              cell.props = { ...cell.props, shape };
              changed++;
            }
            continue;
          }
        }
      }

      const behind = this.get(x - dx, y, z - dz);
      if (isStair(behind.name) && (behind.props.half ?? "bottom") === half) {
        const ff = behind.props.facing;
        if (ff && ff in CW_DIR && ff !== facing && ff !== OPP_DIR[facing]) {
          const [fx, , fz] = DIR_VEC[ff as Dir];
          if (canTakeShape(x + fx, y, z + fz, facing, half)) {
            const shape = ff === CCW_DIR[facing] ? "inner_left" : "inner_right";
            if (cell.props.shape !== shape) {
              cell.props = { ...cell.props, shape };
              changed++;
            }
            continue;
          }
        }
      }

      if (cell.props.shape !== "straight") {
        cell.props = { ...cell.props, shape: "straight" };
        changed++;
      }
    }
    return changed;
  }

  /** Connect glass panes, iron bars, and fences to their neighbours. */
  autoConnectPanesAndFences(): number {
    let changed = 0;
    for (const [[x, y, z], cell] of this.entries()) {
      const isPane = cell.name.endsWith("glass_pane") || cell.name === "minecraft:iron_bars";
      const isFence = cell.name.endsWith("_fence");
      if (!isPane && !isFence) continue;
      const next: Props = { ...cell.props };
      next.waterlogged ??= "false";
      for (const dir of HORIZONTAL) {
        const [dx, , dz] = DIR_VEC[dir];
        const neighbour = this.nameAt(x + dx, y, z + dz);
        const connects = isPane
          ? neighbour.endsWith("glass_pane") || neighbour === "minecraft:iron_bars" || isFullSolidName(neighbour)
          : neighbour.endsWith("_fence") || isFullSolidName(neighbour);
        next[dir] = connects ? "true" : "false";
      }
      if (JSON.stringify(next) !== JSON.stringify(cell.props)) {
        cell.props = next;
        changed++;
      }
    }
    return changed;
  }

  /**
   * Recompute leaf `distance` with a BFS from every log, and pin the leaves in
   * place with `persistent="true"` so they never decay.
   */
  updateLeafDistances(): number {
    let changed = 0;
    const distance = new Map<string, number>();
    const queue: Pos[] = [];
    const isLog = (name: string) => name.endsWith("_log") || name.includes("_log_") || name.endsWith("_wood") || name.includes("_wood_");

    for (const [pos, cell] of this.entries()) {
      if (isLog(cell.name)) {
        distance.set(cellKey(...pos), 0);
        queue.push(pos);
      }
    }

    while (queue.length) {
      const [x, y, z] = queue.shift() as Pos;
      const d = distance.get(cellKey(x, y, z)) as number;
      if (d >= 6) continue;
      for (const [dx, dy, dz] of Object.values(DIR_VEC)) {
        const np: Pos = [x + dx, y + dy, z + dz];
        const key = cellKey(...np);
        if (distance.has(key)) continue;
        if (!this.nameAt(...np).endsWith("_leaves")) continue;
        distance.set(key, d + 1);
        queue.push(np);
      }
    }

    for (const [pos, cell] of this.entries()) {
      if (!cell.name.endsWith("_leaves")) continue;
      const raw = distance.get(cellKey(...pos));
      const wanted = String(raw === undefined ? 7 : Math.min(7, Math.max(1, raw)));
      const next: Props = { ...cell.props, distance: wanted, persistent: "true" };
      next.waterlogged ??= "false";
      if (JSON.stringify(next) !== JSON.stringify(cell.props)) {
        cell.props = next;
        changed++;
      }
    }
    return changed;
  }

  /** Run all three finishers in the documented order. */
  autoFinish(): { stairs: number; connectors: number; leaves: number } {
    const stairs = this.autoStairShapes();
    const connectors = this.autoConnectPanesAndFences();
    const leaves = this.updateLeafDistances();
    return { stairs, connectors, leaves };
  }

  // ── (de)serialisation ────────────────────────────────────────────────────

  static fromNbtFile(bytes: Uint8Array): { grid: StructureGrid; file: DecodedFile } {
    const file = decodeNbt(bytes);
    return { grid: StructureGrid.fromRoot(file.root), file };
  }

  static fromRoot(root: RootNbt): StructureGrid {
    const size = root.value.size;
    if (!(size instanceof ListTag) && !Array.isArray(size)) {
      throw new Error("structure is missing a `size` int list");
    }
    const dims = Array.from(size as unknown as ArrayLike<TagValue>, (v) => Number(numeric(v)));
    if (dims.length !== 3 || dims.some((n) => !Number.isFinite(n))) {
      throw new Error(`structure \`size\` is not three integers: ${JSON.stringify(dims)}`);
    }
    const dataVersion = Number(numeric(root.value.DataVersion) ?? 0);

    // `palettes` (plural) is the 26.3 multi-palette form: an array of parallel
    // palettes. The first one is the canonical, unrotated variant.
    const plural = root.value.palettes;
    let palette: unknown;
    let extraPalettes: ListTag[] | undefined;
    if (plural instanceof ListTag) {
      if (plural.length === 0) throw new Error("structure has an empty `palettes` list");
      palette = plural[0];
      extraPalettes = plural.slice(1) as unknown as ListTag[];
    } else {
      palette = root.value.palette;
    }

    const blocks = root.value.blocks;
    if (!(palette instanceof ListTag) || !(blocks instanceof ListTag)) {
      throw new Error("structure is missing `palette`/`palettes` or `blocks`");
    }
    const entitiesRaw = root.value.entities;
    const entities = entitiesRaw instanceof ListTag ? entitiesRaw : new ListTag(TAG_COMPOUND, []);

    const dialect = detectDialect(palette);
    const grid = new StructureGrid(dims[0], dims[1], dims[2], {
      dataVersion,
      entities: entities as ListTag,
      dialect,
      extraPalettes,
    });
    const states = Array.from(palette as unknown as unknown[]).map((entry) => parsePaletteEntry(entry as TagValue));

    for (const blockRaw of blocks) {
      if (!isCompound(blockRaw)) continue;
      const posRaw = blockRaw.pos;
      if (!(posRaw instanceof ListTag)) continue;
      const [x, y, z] = Array.from(posRaw as unknown as unknown[], (v) => Number(numeric(v)));
      const stateIndex = Number(numeric(blockRaw.state ?? 0));
      const state = states[stateIndex];
      if (!state) continue;
      const be = blockRaw.nbt;
      grid.set(x, y, z, state.name, state.props, isCompound(be) ? be : undefined);
    }
    return grid;
  }

  /**
   * Serialise back to a vanilla structure compound.
   *
   * `includeAir` defaults to false: vanilla only writes non-air blocks, and a
   * filled grid would balloon the file for no gameplay benefit.
   */
  toRoot(options: { includeAir?: boolean } = {}): RootNbt {
    const includeAir = options.includeAir ?? false;
    const paletteList: Compound[] = [];
    const paletteIndex = new Map<string, number>();
    const blocksList: Array<Compound> = [];

    // Match the file we read: 26.3 spells these `id`/`properties`, older files
    // (and anything a structure block writes) use `Name`/`Properties`.
    const nameKey = this.meta.dialect === "modern" ? "id" : "Name";
    const propsKey = this.meta.dialect === "modern" ? "properties" : "Properties";

    const stateIndex = (name: string, props: Props): number => {
      const entries = Object.entries(props).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const key = `${name}|${JSON.stringify(entries)}`;
      const existing = paletteIndex.get(key);
      if (existing !== undefined) return existing;
      const index = paletteList.length;
      paletteIndex.set(key, index);
      const entry: Compound = { [nameKey]: name };
      if (entries.length) entry[propsKey] = Object.fromEntries(entries);
      paletteList.push(entry);
      return index;
    };

    for (const [pos, cell] of this.sortedEntries()) {
      if (!includeAir && isAirName(cell.name)) continue;
      const entry: Compound = {
        pos: new ListTag(TAG_INT, pos.map((n) => new Tag(TAG_INT, n))),
        state: new Tag(TAG_INT, stateIndex(cell.name, cell.props)),
      };
      if (cell.nbt) entry.nbt = cell.nbt;
      blocksList.push(entry);
    }

    const builtPalette = new ListTag(TAG_COMPOUND, paletteList);
    // A structure that arrived with parallel palettes can only keep them when the
    // blocks still line up; anything else would leave the rotations describing a
    // different grid. Say so instead of silently writing something wrong.
    const keepExtra = this.meta.extraPalettes?.length && !this.meta.palettesDropped;
    const palettesOut = keepExtra
      ? new ListTag(TAG_LIST, [builtPalette, ...this.meta.extraPalettes!])
      : undefined;

    const value: Compound = {
      size: new ListTag(TAG_INT, [this.sx, this.sy, this.sz].map((n) => new Tag(TAG_INT, n))),
      entities: this.meta.entities,
      blocks: new ListTag(TAG_COMPOUND, blocksList),
    };
    if (palettesOut) value.palettes = palettesOut;
    else value.palette = builtPalette;
    value.DataVersion = new Tag(TAG_INT, this.meta.dataVersion);

    return { name: "", value };
  }

  toNbtBytes(compression: Compression = "gzip"): Uint8Array {
    return encodeNbt(this.toRoot(), { compression });
  }

  /** Counts used by `info` and by the web panel's header strip. */
  summary() {
    const blockEntities: string[] = [];
    const names = new Map<string, number>();
    for (const [, cell] of this.entries()) {
      names.set(cell.name, (names.get(cell.name) ?? 0) + 1);
      if (cell.nbt) blockEntities.push(cell.name);
    }
    const jigsaws = this.entries().filter(([, c]) => c.name === "minecraft:jigsaw").length;
    return {
      size: this.size,
      volume: this.volume,
      dataVersion: this.meta.dataVersion,
      blocks: this.cells.size,
      blockEntities: blockEntities.length,
      jigsaws,
      entities: this.meta.entities.length,
      palette: names.size,
      blockNames: [...names.entries()].sort((a, b) => b[1] - a[1]),
    };
  }
}

/** True when palette entries use 26.3's `id`/`properties` spelling. */
function detectDialect(palette: ListTag): PaletteDialect {
  for (const entry of palette) {
    if (!isCompound(entry)) continue;
    if (entry.id !== undefined && entry.Name === undefined) return "modern";
    if (entry.Name !== undefined) return "classic";
  }
  return "classic";
}

/**
 * Read one palette entry. Accepts both the classic `Name`/`Properties` spelling
 * and 26.3's `id`/`properties`, since both appear in the wild.
 */
function parsePaletteEntry(entry: TagValue): BlockState {
  if (!isCompound(entry)) return { name: AIR, props: {} };
  const name = text(entry.Name) ?? text(entry.id) ?? AIR;
  const props: Props = {};
  const rawProps = entry.Properties ?? entry.properties;
  if (isCompound(rawProps)) {
    for (const [key, value] of Object.entries(rawProps)) {
      const asText = text(value);
      if (asText !== undefined) props[key] = asText;
    }
  }
  return { name, props };
}

/** Re-export the tag primitives so consumers need only one import. */
export {
  ByteArrayTag,
  IntArrayTag,
  LongArrayTag,
  ListTag,
  TAG_COMPOUND,
  TAG_INT,
  Tag,
  inferTagId,
  isListTag,
  isTag,
  numeric,
  text,
};
