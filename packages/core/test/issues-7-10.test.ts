import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeNbt, StructureGrid, isAirName, isFullSolidName } from "../dist/index.js";
import { applyFixes } from "../dist/autofix.js";
import { findJigsawY } from "../dist/worldgen.js";
import { validateStructure } from "../dist/validate.js";
import { long } from "../dist/nbt/tags.js";
import { FULL_SOLID_BLOCKS } from "../dist/full-solids.generated.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const FIXTURE_DIR = process.env.FIXTURE_CACHE_DIR ? resolve(process.env.FIXTURE_CACHE_DIR) : resolve(repo, ".cache/fixtures/26.3");

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".nbt")) out.push(p);
  }
  return out;
}

const sortProps = (p: Record<string, string>) => Object.fromEntries(Object.entries(p).sort());

function gridSnapshot(grid: StructureGrid) {
  return grid
    .entries()
    .sort((a, b) => a[0][1] - b[0][1] || a[0][2] - b[0][2] || a[0][0] - b[0][0])
    .map(([pos, cell]) => ({
      pos,
      name: cell.name,
      props: sortProps(cell.props),
      nbt: cell.nbt ?? null,
    }));
}

function assertGridEqual(a: StructureGrid, b: StructureGrid, hint: string) {
  assert.equal(a.cells.size, b.cells.size, `${hint}: block count`);
  for (const [pos, cell] of a.entries()) {
    const other = b.get(...pos);
    assert.equal(cell.name, other.name, `${hint} name @ ${pos.join(",")}`);
    assert.deepEqual(sortProps(cell.props), sortProps(other.props), `${hint} props @ ${pos.join(",")}`);
  }
}

const multiPalettePaths = walk(FIXTURE_DIR).filter((f) => {
  try {
    return decodeNbt(readFileSync(f)).root.value.palettes?.length > 1;
  } catch {
    return false;
  }
});

const haveMulti = multiPalettePaths.length > 0;

test("#7 clone() copies entities", () => {
  const g = new StructureGrid(2, 2, 2);
  g.meta.entities.push({ id: "minecraft:armor_stand" });
  const c = g.clone();
  assert.equal(g.meta.entities.length, 1);
  assert.equal(c.meta.entities.length, 1);
});

test(
  "#7 multi-palette load → toRoot → load is lossless for all plural-palette fixtures",
  { skip: haveMulti ? false : "no multi-palette fixtures" },
  () => {
    assert.ok(multiPalettePaths.length >= 20, `expected ≥20 multi-palette files, got ${multiPalettePaths.length}`);
    for (const path of multiPalettePaths) {
      const bytes = readFileSync(path);
      const g1 = StructureGrid.fromNbtFile(bytes).grid;
      const g2 = StructureGrid.fromRoot(g1.toRoot());
      assertGridEqual(g1, g2, path);
      const out = g1.toRoot();
      assert.ok(out.value.palettes, `${path} should keep palettes`);
      assert.equal(out.value.palettes!.length, 1 + (g1.meta.extraPalettes?.length ?? 0));
    }
  },
);

test("#8 door unpaired at top edge does not throw", () => {
  const grid = new StructureGrid(3, 2, 3);
  grid.set(1, 1, 1, "minecraft:oak_door", {
    facing: "north",
    half: "lower",
    hinge: "left",
    open: "false",
    powered: "false",
  });
  assert.doesNotThrow(() => applyFixes(grid, { autoFinish: false }));
});

test("#8 chest-lid-blocked with NBT blocker logs once (no 6-pass loop)", () => {
  const grid = new StructureGrid(3, 3, 3);
  for (let z = 0; z < 3; z++) for (let x = 0; x < 3; x++) grid.set(x, 0, z, "minecraft:stone_bricks", {});
  grid.set(1, 1, 1, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });
  grid.set(1, 2, 1, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" }, {
    id: "minecraft:chest",
    CustomName: long(0n),
  });
  const result = applyFixes(grid, { autoFinish: false });
  const lid = result.changes.filter((c) => c.code === "chest-lid-blocked");
  assert.equal(lid.length, 1, "expected a single skip log");
  assert.ok(result.passes < 6, "should converge without maxPasses");
});

test("#8 chest-lid fix respects structure_void in protect set", () => {
  const grid = new StructureGrid(3, 3, 3);
  grid.set(1, 1, 1, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });
  grid.set(1, 2, 1, "minecraft:structure_void", {});
  applyFixes(grid, { autoFinish: false, protect: ["minecraft:structure_void"] });
  assert.equal(grid.nameAt(1, 2, 1), "minecraft:structure_void");
});

test("#9 isFullSolidName / isAirName regression", () => {
  for (const [name, full] of [
    ["minecraft:glass", false],
    ["minecraft:ice", false],
    ["minecraft:rail", false],
    ["minecraft:lever", false],
    ["minecraft:anvil", false],
    ["minecraft:short_grass", false],
    ["minecraft:campfire", false],
    ["minecraft:flower_pot", false],
    ["minecraft:stone", true],
    ["minecraft:oak_planks", true],
    ["minecraft:stone_bricks", true],
    ["minecraft:grass_block", true],
    ["minecraft:oak_log", true],
    ["minecraft:spruce_log", true],
    ["minecraft:stripped_oak_log", true],
    ["minecraft:spruce_leaves", false],
  ] as const) {
    assert.equal(isFullSolidName(name), full, name);
  }
  assert.equal(isAirName("test:chair"), false);
  assert.equal(isAirName("mymod:stair"), false);
  assert.ok(FULL_SOLID_BLOCKS.size > 200);
});

test(
  "#10 findJigsawY reads block-entity name on real fixture",
  { skip: existsSync(join(FIXTURE_DIR, "village/plains/houses/plains_small_house_1.nbt")) ? false : "fixture missing" },
  () => {
    const path = join(FIXTURE_DIR, "village/plains/houses/plains_small_house_1.nbt");
    const grid = StructureGrid.fromNbtFile(readFileSync(path)).grid;
    const y = findJigsawY(grid, "minecraft:building_entrance");
    assert.equal(y, 0);
    assert.notEqual(findJigsawY(grid, "minecraft:bottom"), null);
  },
);

test("#10 validateStructure with BigInt NBT does not throw", () => {
  const grid = new StructureGrid(2, 2, 2);
  const baseline = grid.clone();
  grid.set(
    0,
    0,
    0,
    "minecraft:jigsaw",
    { orientation: "up_north" },
    { name: "minecraft:x", final_state: "minecraft:stone", joint: "rollable", target: "a", pool: "b", Seed: long(1n) },
  );
  baseline.set(0, 0, 0, "minecraft:jigsaw", { orientation: "up_north" }, {
    name: "minecraft:x",
    final_state: "minecraft:stone",
    joint: "rollable",
    target: "a",
    pool: "b",
  });
  assert.doesNotThrow(() => validateStructure(grid, { baseline }));
});
