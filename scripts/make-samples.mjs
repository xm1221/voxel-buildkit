#!/usr/bin/env node
/**
 * Regenerate the committed sample structures under `examples/`.
 *
 * Everything here is built by this repository, block by block — no Mojang files
 * are copied in. The samples exist so the CLI, MCP server, and panel have
 * something to chew on straight after a clone, before anyone runs the network
 * fetch scripts.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { StructureGrid, TEMPLATES, encodeNbt, validateStructure } from "../packages/core/dist/index.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// 1. Starter templates, written to both places they are needed:
//    - examples/templates/ for the CLI and for browsing the repo;
//    - apps/web/public/templates/ so the built site can serve them as downloads.
//    One generator, two outputs: never hand-copy a second set.
const templatesDir = resolve(repo, "examples/templates");
const publicTemplatesDir = resolve(repo, "apps/web/public/templates");
mkdirSync(templatesDir, { recursive: true });
mkdirSync(publicTemplatesDir, { recursive: true });
for (const template of TEMPLATES) {
  const grid = template.build();
  const report = validateStructure(grid, { locale: "en" });
  if (!report.ok) {
    throw new Error(`${template.id} does not validate: ${report.errors.map((e) => e.code).join(", ")}`);
  }
  const bytes = encodeNbt(grid.toRoot(), { compression: "gzip" });
  writeFileSync(resolve(templatesDir, `${template.id}.nbt`), bytes);
  writeFileSync(resolve(publicTemplatesDir, `${template.id}.nbt`), bytes);
  process.stdout.write(`  ${template.id.padEnd(9)} ${grid.size.join("×").padEnd(10)} ${String(grid.cells.size).padStart(4)} blocks\n`);
}

// 2. The broken room: a deliberately defective fixture for tests and demos.
const broken = new StructureGrid(9, 6, 9);
for (let x = 0; x < 9; x++) for (let z = 0; z < 9; z++) broken.set(x, 0, z, "minecraft:stone_bricks", {});
for (let y = 1; y <= 3; y++) {
  for (let x = 0; x < 9; x++) {
    broken.set(x, y, 0, "minecraft:stone_bricks", {});
    broken.set(x, y, 8, "minecraft:stone_bricks", {});
  }
  for (let z = 0; z < 9; z++) {
    broken.set(0, y, z, "minecraft:stone_bricks", {});
    broken.set(8, y, z, "minecraft:stone_bricks", {});
  }
}
// Six seeded defects, one per rule family.
broken.set(2, 1, 1, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" }, {
  id: "minecraft:chest",
  LootTable: "minecraft:chests/simple_dungeon",
});
broken.set(4, 2, 4, "minecraft:wall_torch", { facing: "east" });
broken.set(6, 3, 6, "minecraft:lantern", { hanging: "true", waterlogged: "false" });
broken.set(1, 1, 4, "minecraft:oak_door", { facing: "east", half: "lower", hinge: "left", open: "false", powered: "false" });
broken.set(1, 1, 2, "minecraft:red_bed", { facing: "east", part: "foot", occupied: "false" }, { id: "minecraft:bed" });
broken.set(5, 1, 1, "minecraft:oak_stairs", { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" });
broken.set(5, 1, 2, "minecraft:oak_stairs", { facing: "east", half: "bottom", shape: "straight", waterlogged: "false" });
broken.meta.dataVersion = 3955;

// A sanity check in the generator itself: if the fixture ever stops being broken,
// every negative-control test silently becomes meaningless.
const brokenReport = validateStructure(broken, { locale: "en" });
const expected = [
  "chest-facing-blocked",
  "attachment-unsupported",
  "lantern-hanging-unsupported",
  "door-unpaired",
  "bed-unpaired",
  "stairs-shape-crack",
];
const missing = expected.filter((code) => !brokenReport.errors.some((e) => e.code === code));
if (missing.length) {
  throw new Error(`broken_room lost its defects, missing: ${missing.join(", ")}`);
}

mkdirSync(resolve(repo, "examples/samples"), { recursive: true });
writeFileSync(resolve(repo, "examples/samples/broken_room.nbt"), encodeNbt(broken.toRoot(), { compression: "gzip" }));
process.stdout.write(`  broken_room  ${broken.size.join("×").padEnd(10)} ${String(broken.cells.size).padStart(4)} blocks  (${brokenReport.errors.length} seeded errors)\n`);

// 3. A clean, non-template sample so tests have a second valid structure.
const clean = TEMPLATES[1].build();
writeFileSync(resolve(repo, "examples/samples/clean_tower.nbt"), encodeNbt(clean.toRoot(), { compression: "gzip" }));
process.stdout.write(`  clean_tower  ${clean.size.join("×").padEnd(10)} ${String(clean.cells.size).padStart(4)} blocks\n`);

process.stdout.write("\nsamples written to examples/\n");
