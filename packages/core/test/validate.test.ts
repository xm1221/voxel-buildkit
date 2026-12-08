import { test } from "node:test";
import assert from "node:assert/strict";
import { StructureGrid, type Pos } from "../dist/grid.js";
import { validateStructure } from "../dist/validate.js";
import { applyFixes } from "../dist/autofix.js";

/**
 * A deliberately broken room used as the negative control for the validator.
 *
 * Every defect is placed so that a *neighbouring* cell proves the rule, not the
 * block itself: the chest is a perfectly ordinary chest, it is the wall in front
 * of the latch that makes it wrong. A validator that only inspects block names
 * cannot pass this fixture.
 */
function brokenRoom(): { grid: StructureGrid; expectations: Array<[string, Pos]> } {
  const grid = new StructureGrid(9, 6, 9);

  // Floor and walls, so most blocks have somewhere to stand.
  for (let x = 0; x < 9; x++) {
    for (let z = 0; z < 9; z++) {
      grid.set(x, 0, z, "minecraft:stone_bricks", {});
    }
  }
  for (let y = 1; y <= 3; y++) {
    for (let x = 0; x < 9; x++) {
      grid.set(x, y, 0, "minecraft:stone_bricks", {});
      grid.set(x, y, 8, "minecraft:stone_bricks", {});
    }
    for (let z = 0; z < 9; z++) {
      grid.set(0, y, z, "minecraft:stone_bricks", {});
      grid.set(8, y, z, "minecraft:stone_bricks", {});
    }
  }

  // 1. Chest with its latch facing into the wall it is nestled against.
  //    facing=north means the latch looks at z-1; the chest sits at z=1 so it
  //    looks at the wall at z=0. Classic "placed against the north wall and
  //    wrote facing=north" mistake.
  grid.set(2, 1, 1, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });

  // 2. Wall torch with nothing behind it: floating in mid-air, facing east.
  grid.set(4, 2, 4, "minecraft:wall_torch", { facing: "east" });

  // 3. A lantern hanging with no chain and no ceiling above it.
  grid.set(6, 3, 6, "minecraft:lantern", { hanging: "true", waterlogged: "false" });

  // 4. One half of a door only — the lower half, with no upper.
  grid.set(1, 1, 4, "minecraft:oak_door", {
    facing: "east",
    half: "lower",
    hinge: "left",
    open: "false",
    powered: "false",
  });

  // 5. Bed foot with no head.
  grid.set(1, 1, 2, "minecraft:red_bed", { facing: "east", part: "foot", occupied: "false" });

  // 6. Two stairs at a corner whose shape was never recomputed.
  grid.set(5, 1, 1, "minecraft:oak_stairs", { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" });
  grid.set(5, 1, 2, "minecraft:oak_stairs", { facing: "east", half: "bottom", shape: "straight", waterlogged: "false" });

  return {
    grid,
    expectations: [
      ["chest-facing-blocked", [2, 1, 1]],
      ["attachment-unsupported", [4, 2, 4]],
      ["lantern-hanging-unsupported", [6, 3, 6]],
      ["door-unpaired", [1, 1, 4]],
      ["bed-unpaired", [1, 1, 2]],
      ["stairs-shape-crack", [5, 1, 1]],
    ],
  };
}

test("negative control: every seeded defect is reported with its stable code", () => {
  const { grid, expectations } = brokenRoom();
  const report = validateStructure(grid);

  assert.equal(report.ok, false, "broken structure must not validate as ok");
  assert.ok(report.errors.length >= expectations.length, `expected >= ${expectations.length} errors, got ${report.errors.length}`);

  for (const [code, pos] of expectations) {
    const hit = report.errors.find((e) => e.code === code && e.pos && samePos(e.pos, pos));
    assert.ok(hit, `missing ${code} at (${pos.join(",")}) — got ${report.errors.map((e) => `${e.code}@${e.pos?.join(",")}`).join(" | ")}`);
    assert.ok(hit.message.length > 0, `${code} has an empty message`);
    assert.ok(hit.suggestion.length > 0, `${code} has an empty suggestion`);
  }
});

test("negative control: a clean room of the same shape validates with zero errors", () => {
  const grid = new StructureGrid(5, 4, 5);
  for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) grid.set(x, 0, z, "minecraft:stone_bricks", {});
  for (let x = 0; x < 5; x++) for (let y = 1; y <= 2; y++) grid.set(x, y, 0, "minecraft:stone_bricks", {});

  // Chest correctly placed: latch faces south (into the room), wall behind at z=0.
  grid.set(2, 1, 1, "minecraft:chest", { facing: "south", type: "single", waterlogged: "false" });
  // Torch correctly mounted on that wall, pointing south.
  grid.set(3, 2, 1, "minecraft:wall_torch", { facing: "south" });
  // Lantern standing on the floor.
  grid.set(1, 1, 3, "minecraft:lantern", { hanging: "false", waterlogged: "false" });

  const report = validateStructure(grid);
  assert.deepEqual(
    report.errors.map((e) => `${e.code}@${e.pos?.join(",")}`),
    [],
    "the well-formed room must produce no errors",
  );
});

test("negative control: the validator distinguishes a good chest from a blocked one", () => {
  // Same chest, same facing — only the cell in front of the latch differs.
  const make = (frontBlock: string | null) => {
    const grid = new StructureGrid(3, 3, 3);
    grid.set(1, 1, 1, "minecraft:stone_bricks", {});
    grid.set(1, 1, 0, "minecraft:stone_bricks", {}); // wall the chest backs onto
    grid.set(1, 1, 2, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });
    if (frontBlock) grid.set(1, 1, 1 + 1, frontBlock, {});
    return grid;
  };

  // Chest at z=2, facing north → latch looks at z=1, which holds stone.
  const blocked = validateStructure(make(null));
  assert.ok(blocked.errors.some((e) => e.code === "chest-facing-blocked"), "wall in front of the latch must error");

  // Same grid with the latch-side cell cleared.
  const clear = new StructureGrid(3, 3, 3);
  clear.set(1, 1, 0, "minecraft:stone_bricks", {});
  clear.set(1, 1, 2, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });
  const ok = validateStructure(clear);
  assert.ok(!ok.errors.some((e) => e.code === "chest-facing-blocked"), "clear latch must not error");
});

test("autofix repairs the seeded defects and the result validates clean", () => {
  const { grid } = brokenRoom();
  const before = validateStructure(grid);
  assert.ok(before.errors.length > 0, "fixture must start broken");

  const result = applyFixes(grid, { locale: "en" });

  assert.ok(result.changes.length > 0, "autofix must report what it changed");
  assert.ok(result.report.errors.length < before.errors.length, "autofix must reduce the error count");

  // Every repairable code from the fixture must be gone.
  const repairable = [
    "chest-facing-blocked",
    "attachment-unsupported",
    "lantern-hanging-unsupported",
    "door-unpaired",
    "bed-unpaired",
    "stairs-shape-crack",
  ];
  const stillThere = result.report.errors.filter((e) => repairable.includes(e.code));
  assert.deepEqual(
    stillThere.map((e) => `${e.code}@${e.pos?.join(",")}`),
    [],
    "no repairable defect may survive autofix",
  );
});

test("autofix turns the chest to face air rather than deleting it", () => {
  const { grid } = brokenRoom();
  const result = applyFixes(grid, { locale: "en" });
  const chest = grid.get(2, 1, 1);
  assert.equal(chest.name, "minecraft:chest", "the chest must survive the fix");
  const latchChange = result.changes.find((c) => c.code === "chest-facing-blocked");
  assert.ok(latchChange, "the blocked latch must appear in the change log");
  const facing = chest.props.facing;
  const front: Pos =
    facing === "north" ? [2, 1, 0] : facing === "south" ? [2, 1, 2] : facing === "west" ? [1, 1, 1] : [3, 1, 1];
  assert.equal(grid.nameAt(...front), "minecraft:air", `latch must end up facing air, facing=${facing}`);
});

test("blockentity budget: 301 block entities fails, 300 passes", () => {
  const build = (count: number) => {
    const grid = new StructureGrid(20, 20, 20);
    for (let i = 0; i < count; i++) {
      const x = i % 20;
      const y = 1 + Math.floor(i / 400);
      const z = Math.floor(i / 20) % 20;
      grid.set(x, y, z, "minecraft:chest", { facing: "south" }, { id: "minecraft:chest" });
    }
    return grid;
  };

  const at300 = validateStructure(build(300), { maxBlockEntities: 300 });
  assert.ok(!at300.errors.some((e) => e.code === "blockentity-budget"), "300 must pass");

  const at301 = validateStructure(build(301), { maxBlockEntities: 300 });
  assert.ok(at301.errors.some((e) => e.code === "blockentity-budget"), "301 must fail");
});

function samePos(a: Pos, b: Pos): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
