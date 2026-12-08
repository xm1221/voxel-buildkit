#!/usr/bin/env node
/**
 * Build a showcase structure that exercises every interesting block shape.
 *
 * If the renderer draws this correctly, geometry and UV are both right: stairs
 * show steps, doors show a panel, fences show posts, and the blocks whose textures
 * prove per-face UV (grass on top, furnace mouth at the front, crafting table top,
 * pumpkin face, TNT fuse) read correctly in the screenshot.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { StructureGrid, encodeNbt } from "../packages/core/dist/index.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const g = new StructureGrid(21, 8, 17);

// A stone platform so the small blocks have something to sit on.
for (let x = 0; x < 21; x++) {
  for (let z = 0; z < 17; z++) g.set(x, 0, z, "minecraft:smooth_stone", {});
}

const row = (z) => 1;

// Stairs, four facings, so a wrong horizontal UV or rotation shows immediately.
g.setStairs(1, row(), 2, "minecraft:oak_stairs", "north");
g.setStairs(2, row(), 3, "minecraft:oak_stairs", "east");
g.setStairs(3, row(), 4, "minecraft:oak_stairs", "south");
g.setStairs(4, row(), 5, "minecraft:oak_stairs", "west");

// Slabs: bottom and top, to prove the Y extent is honoured.
g.setSlab(6, 1, 2, "minecraft:stone_slab", "bottom");
g.setSlab(7, 1, 2, "minecraft:stone_slab", "top");

// Fence run and a pane run, both connected.
for (let i = 0; i < 4; i++) {
  g.set(9 + i, 1, 2, "minecraft:oak_fence", { waterlogged: "false", north: "false", south: "false", east: "false", west: "false" });
  g.set(9 + i, 1, 5, "minecraft:glass_pane", { waterlogged: "false", north: "false", south: "false", east: "false", west: "false" });
}

// Door: both halves, facing the camera.
g.set(14, 1, 2, "minecraft:oak_door", { facing: "north", half: "lower", hinge: "left", open: "false", powered: "false" });
g.set(14, 2, 2, "minecraft:oak_door", { facing: "north", half: "upper", hinge: "left", open: "false", powered: "false" });

// Bed: foot + head.
g.setBed([16, 1, 2], "north", "minecraft:red_bed");

// Chest with a loot table, plus a barrel for contrast.
g.setChest(18, 1, 2, "south", "minecraft:chests/simple_dungeon");
g.set(18, 1, 4, "minecraft:barrel", { facing: "south", open: "false" });

// Torch and lantern: the two always-wrong shapes.
g.set(1, 1, 7, "minecraft:torch", {});
g.set(3, 1, 7, "minecraft:lantern", { hanging: "false", waterlogged: "false" });
g.set(5, 3, 7, "minecraft:chain", { axis: "y", waterlogged: "false" });
g.set(5, 2, 7, "minecraft:lantern", { hanging: "true", waterlogged: "false" });

// The UV witnesses: each has a different texture per face.
g.set(8, 1, 8, "minecraft:grass_block", { snowy: "false" });
g.set(10, 1, 8, "minecraft:furnace", { facing: "south", lit: "false" });
g.set(12, 1, 8, "minecraft:crafting_table", {});
g.set(14, 1, 8, "minecraft:pumpkin", {});
g.set(16, 1, 8, "minecraft:tnt", { unstable: "false" });
g.set(18, 1, 8, "minecraft:oak_log", { axis: "y" });

// A few more shapes with real depth.
g.set(2, 1, 11, "minecraft:oak_trapdoor", { facing: "north", half: "bottom", open: "true", powered: "false", waterlogged: "false" });
g.set(4, 1, 11, "minecraft:stone_stairs", { facing: "south", half: "bottom", shape: "straight", waterlogged: "false" });
g.set(6, 1, 11, "minecraft:oak_button", { face: "floor", facing: "north", powered: "false" });
g.set(8, 1, 11, "minecraft:stone_brick_wall", { up: "true", waterlogged: "false" });
g.set(10, 1, 11, "minecraft:iron_bars", { waterlogged: "false", north: "false", south: "false", east: "false", west: "false" });
g.set(12, 1, 11, "minecraft:hopper", { facing: "down", enabled: "true" });
g.set(14, 1, 11, "minecraft:anvil", { facing: "south" });

g.autoFinish();
g.meta.dataVersion = 3955;

const report = (await import("../packages/core/dist/index.js")).validateStructure(g, { locale: "en" });
mkdirSync(resolve(repo, "examples/samples"), { recursive: true });
const out = resolve(repo, "examples/samples/showcase.nbt");
writeFileSync(out, encodeNbt(g.toRoot(), { compression: "gzip" }));
writeFileSync(resolve(repo, "apps/web/public/templates/showcase.nbt"), encodeNbt(g.toRoot(), { compression: "gzip" }));
process.stdout.write(
  `showcase: ${g.cells.size} blocks, ${g.size.join("x")}, ${report.errors.length} validation errors -> ${out}\n`,
);
for (const e of report.errors.slice(0, 8)) process.stdout.write(`  ${e.code} @ ${e.pos}\n`);
