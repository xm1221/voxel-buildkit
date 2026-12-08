#!/usr/bin/env node
/**
 * Build the chest demo used as the acceptance screenshot for `chest-facing-blocked`.
 *
 * The point of this structure is the top-left chest: it faces north into the wall,
 * so the rule fires. The screenshot has to make it obvious *why* — you have to be
 * able to see the latch pressed against the stone.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { StructureGrid, encodeNbt, validateStructure } from "../packages/core/dist/index.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const g = new StructureGrid(11, 4, 11);

for (let x = 0; x < 11; x++) {
  for (let z = 0; z < 11; z++) g.set(x, 0, z, "minecraft:stone_bricks", {});
}
// A single wall block, not a long wall: the camera has to look at the latch side of
// both chests at once, and a full wall would block the view of the offender instead
// of demonstrating it.
g.set(3, 1, 2, "minecraft:stone_bricks", {});

// 1. The offender: its latch is pressed into that block. `chest-facing-blocked` fires.
g.set(3, 1, 3, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });
// 2. The control, two blocks east and facing the same way, with air in front. Both
//    are seen from the north in the acceptance shot, so the difference is one frame:
//    the control shows a latch, the offender shows bare stone where its latch is.
g.set(6, 1, 3, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });
// 3. The rest of the family, to show the sheets differ but the shape does not.
g.set(2, 1, 7, "minecraft:chest", { facing: "east", type: "single", waterlogged: "false" });
g.set(4, 1, 7, "minecraft:trapped_chest", { facing: "west", type: "single", waterlogged: "false" });
g.set(6, 1, 7, "minecraft:ender_chest", { facing: "north", waterlogged: "false" });
g.set(8, 1, 7, "minecraft:copper_chest", { facing: "south", type: "single", waterlogged: "false" });

g.autoFinish();
g.meta.dataVersion = 3955;

const report = validateStructure(g, { locale: "en" });
const out = resolve(repo, "examples/samples/chests.nbt");
mkdirSync(resolve(repo, "examples/samples"), { recursive: true });
const bytes = encodeNbt(g.toRoot(), { compression: "gzip" });
writeFileSync(out, bytes);
writeFileSync(resolve(repo, "apps/web/public/templates/chests.nbt"), bytes);

process.stdout.write(`chests: ${g.cells.size} blocks -> ${out}\n`);
for (const finding of [...report.errors, ...report.warnings]) {
  process.stdout.write(`  ${finding.code} @ ${finding.pos}\n`);
}
