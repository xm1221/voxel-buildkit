import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import {
  resolveModels,
  whenMatches,
  hiddenMaskKey,
  instancedGeometryBatchKey,
  legacyInstancedGeometryBatchKeyByHiddenCount,
  mergeMultipartGeometries,
  rotateDirection,
  buildGeometry,
  textureUrl,
} from "../dist-test/geometry.js";

/**
 * Renderer geometry: imports production helpers from dist-test/geometry.js
 * (compiled from src/geometry.ts). Reverse controls document fixed defects.
 */

const here = dirname(fileURLToPath(import.meta.url));
const tablePath = resolve(here, "../public/geometry/blocks-26.3.json");

if (!existsSync(tablePath)) {
  test("geometry table (skipped)", (t) => {
    t.skip("apps/web/public/geometry/blocks-26.3.json is absent");
  });
} else {
  const table = JSON.parse(readFileSync(tablePath, "utf8"));

  // Face indices match FACE_ORDER in geometry.ts: west=4, east=5.
  const westHidden = new Set([4]);
  const eastHidden = new Set([5]);
  const modelStub = [{ m: 12, x: 0, y: 0 }];

  test("#1 batch suffix encodes which faces are hidden, not only how many", () => {
    assert.equal(westHidden.size, eastHidden.size, "control: same hidden count");
    assert.notEqual(
      instancedGeometryBatchKey(modelStub, westHidden),
      instancedGeometryBatchKey(modelStub, eastHidden),
      "different masks must not share a bucket key",
    );
    assert.equal(
      legacyInstancedGeometryBatchKeyByHiddenCount(modelStub, westHidden),
      legacyInstancedGeometryBatchKeyByHiddenCount(modelStub, eastHidden),
      "reverse: count-only keys collide (old bug)",
    );
  });

  test("#1 identical neighbour layouts share one batch suffix", () => {
    const a = new Set([4, 3]);
    const b = new Set([3, 4]);
    assert.equal(hiddenMaskKey(a), hiddenMaskKey(b));
    assert.equal(instancedGeometryBatchKey(modelStub, a), instancedGeometryBatchKey(modelStub, b));
  });

  function tinyPart(textureLabel) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
    );
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    geometry.setIndex([0, 1, 2]);
    geometry.addGroup(0, 3, 0);
    return { geometry, groupTextures: [textureLabel] };
  }

  test("#3 merged multipart geometry exposes one group per material", () => {
    const parts = [tinyPart("post"), tinyPart("rail")];
    const merged = mergeMultipartGeometries(parts);
    assert.equal(merged.groupTextures.length, 2);
    assert.equal(merged.geometry.groups.length, 2, "array materials need non-empty groups");
    assert.equal(merged.geometry.groups[0].materialIndex, 0);
    assert.equal(merged.geometry.groups[1].materialIndex, 1);
    merged.geometry.dispose();
    for (const part of parts) part.geometry.dispose();
  });

  test("#3 without addGroup the merged geometry is empty to InstancedMesh", () => {
    const parts = [tinyPart("a"), tinyPart("b")];
    const broken = mergeMultipartGeometries(parts, { writeMaterialGroups: false });
    assert.equal(broken.groupTextures.length, 2, "materials exist");
    assert.equal(broken.geometry.groups.length, 0, "reverse: old mergeParts drew nothing");
    broken.geometry.dispose();
    for (const part of parts) part.geometry.dispose();
  });

  test("#5 a multipart condition using 'a|b' matches either value", () => {
    const when = { segment_amount: "2|3" };
    assert.equal(whenMatches(when, { segment_amount: "2" }), true, "2 must match 2|3");
    assert.equal(whenMatches(when, { segment_amount: "3" }), true, "3 must match 2|3");
    assert.equal(whenMatches(when, { segment_amount: "4" }), false, "4 must not match 2|3");
  });

  test("#5 the table actually contains pipe conditions that resolve", () => {
    let pipeConditions = 0;
    let matching = 0;
    const failures = [];

    const stateFor = (when) => {
      const props = {};
      for (const [key, value] of Object.entries(when)) {
        if (key === "OR" || key === "AND") continue;
        if (Array.isArray(value)) props[key] = String(value[0]);
        else if (typeof value === "string") props[key] = value.split("|")[0];
      }
      return props;
    };

    for (const [block, entry] of Object.entries(table.blocks)) {
      if (!("p" in entry)) continue;
      for (const part of entry.p) {
        if (!part.w) continue;
        const props = stateFor(part.w);
        const hasPipe = Object.values(part.w).some((v) => typeof v === "string" && v.includes("|"));
        if (!hasPipe) continue;
        pipeConditions++;
        if (whenMatches(part.w, props)) matching++;
        else failures.push(`${block} ${JSON.stringify(part.w)}`);
      }
    }

    assert.ok(pipeConditions > 0, "the table should contain pipe-form conditions");
    assert.equal(matching, pipeConditions, `unmatched pipe conditions: ${failures.slice(0, 3).join(" | ")}`);
  });

  test("#5b weighted multipart alternates contribute one model per branch", () => {
    const models = resolveModels(table, "minecraft:chorus_plant", {
      north: "false",
      south: "false",
      east: "false",
      west: "false",
      up: "false",
      down: "false",
    });
    assert.equal(models.length, 6, `expected one model per matching branch (6), got ${models.length}`);

    for (const [block, entry] of Object.entries(table.blocks)) {
      if (!("p" in entry)) continue;
      const props = {};
      for (const part of entry.p) {
        if (!part.w) continue;
        for (const [key, value] of Object.entries(part.w)) {
          if (key === "OR" || key === "AND") continue;
          if (Array.isArray(value)) props[key] = props[key] ?? String(value[0]);
          else if (typeof value === "string") props[key] = props[key] ?? value.split("|")[0];
        }
      }
      const resolved = resolveModels(table, block, props);
      const matchingBranches = entry.p.filter((part) => whenMatches(part.w, props)).length;
      assert.ok(
        resolved.length <= matchingBranches,
        `${block} resolved ${resolved.length} models from ${matchingBranches} branches`,
      );
    }
  });

  test("#3 multipart blocks resolve to more than one model", () => {
    const multi = [
      ["minecraft:oak_fence", { north: "true", south: "true", east: "false", west: "false", waterlogged: "false" }],
      ["minecraft:glass_pane", { north: "true", south: "false", east: "false", west: "false", waterlogged: "false" }],
      ["minecraft:iron_bars", { north: "true", south: "false", east: "false", west: "false", waterlogged: "false" }],
      ["minecraft:stone_brick_wall", { up: "true", north: "low", south: "low", east: "low", west: "low", waterlogged: "false" }],
    ];
    for (const [block, props] of multi) {
      const models = resolveModels(table, block, props);
      assert.ok(models.length >= 2, `${block} should resolve to >= 2 parts, got ${models.length}`);
    }
  });

  test("#2 faces without a cullface are never cullable", () => {
    const models = resolveModels(table, "minecraft:oak_stairs", {
      facing: "north",
      half: "bottom",
      shape: "straight",
      waterlogged: "false",
    });
    const elements = table.models[models[0].m].e;
    let withoutCullface = 0;
    let withCullface = 0;
    for (const element of elements) {
      for (const face of element[7]) {
        if (!face) continue;
        if (face[5] === null) withoutCullface++;
        else withCullface++;
      }
    }
    assert.ok(withoutCullface > 0, "stairs must have faces with no cullface");
    assert.ok(withCullface > 0, "stairs must have faces with a cullface");
  });

  test("#2 the data still carries cullface for every face", () => {
    let withDir = 0;
    for (const model of table.models) {
      for (const element of model.e) {
        for (const face of element[7]) {
          if (face && typeof face[5] === "string") withDir++;
        }
      }
    }
    assert.ok(withDir > 5000, `expected thousands of cullface directions, got ${withDir}`);
  });

  function horizontalQuadsForTexture(built, textureName) {
    const uv = built.geometry.getAttribute("uv");
    const norm = built.geometry.getAttribute("normal");
    const materialIndex = built.groupTextures.indexOf(textureName);
    if (materialIndex < 0) return [];
    const out = [];
    let vertBase = 0;
    for (let g = 0; g < built.geometry.groups.length; g++) {
      const group = built.geometry.groups[g];
      const quadCount = group.count / 6;
      if (g === materialIndex) {
        for (let q = 0; q < quadCount; q++) {
          const v = vertBase + q * 4;
          const n = [norm.getX(v), norm.getY(v), norm.getZ(v)];
          if (Math.abs(n[0]) < 0.5 && Math.abs(n[2]) < 0.5) continue;
          const uvs = [];
          for (let i = 0; i < 4; i++) uvs.push([uv.getX(v + i), uv.getY(v + i)]);
          out.push({ n, uvs });
        }
      }
      vertBase += quadCount * 4;
    }
    return out;
  }

  const FURNACE_MODEL = table.blocks["minecraft:furnace"].v["facing=north,lit=false"][0].m;
  const CRAFTING_MODEL = table.blocks["minecraft:crafting_table"].v[""][0].m;

  test("#2 cullface null survives even when every world face is occluded", () => {
    const models = resolveModels(table, "minecraft:oak_stairs", {
      facing: "north",
      half: "bottom",
      shape: "straight",
      waterlogged: "false",
    });
    const allWorldFaces = new Set([0, 1, 2, 3, 4, 5]);
    const built = buildGeometry(table, models[0].m, 0, 0, false, allWorldFaces);
    assert.ok(built.geometry.getAttribute("position").count > 0, "inner stair faces must remain");
    built.geometry.dispose();
  });

  test("#2 rotated cullface culls against world east at y=90", () => {
    const northOccluded = new Set([2]);
    const eastOccluded = new Set([5]);
    const northBlock = buildGeometry(table, FURNACE_MODEL, 0, 90, false, northOccluded);
    const eastBlock = buildGeometry(table, FURNACE_MODEL, 0, 90, false, eastOccluded);
    assert.ok(
      horizontalQuadsForTexture(northBlock, "furnace_front").length > 0,
      "world north solid must not cull a furnace mouth facing east",
    );
    assert.equal(
      horizontalQuadsForTexture(eastBlock, "furnace_front").length,
      0,
      "world east solid must cull the mouth when the furnace faces east",
    );
    northBlock.geometry.dispose();
    eastBlock.geometry.dispose();
  });

  test("#2 y=0 cullface north still culls against world north, not east", () => {
    const northOccluded = new Set([2]);
    const eastOccluded = new Set([5]);
    const northBlock = buildGeometry(table, FURNACE_MODEL, 0, 0, false, northOccluded);
    const eastBlock = buildGeometry(table, FURNACE_MODEL, 0, 0, false, eastOccluded);
    assert.equal(horizontalQuadsForTexture(northBlock, "furnace_front").length, 0);
    assert.ok(horizontalQuadsForTexture(eastBlock, "furnace_front").length > 0);
    northBlock.geometry.dispose();
    eastBlock.geometry.dispose();
  });

  test("#4 y=90 rotates a north cullface onto east, not west", () => {
    assert.equal(rotateDirection("north", 0, 90), "east");
    assert.notEqual(rotateDirection("north", 0, 90), "west");
  });

  test("#4 furnace facing east puts furnace_front normal on +X without mirroring UV", () => {
    const north = buildGeometry(table, FURNACE_MODEL, 0, 0, false, new Set());
    const east = buildGeometry(table, FURNACE_MODEL, 0, 90, false, new Set());
    const northFront = horizontalQuadsForTexture(north, "furnace_front").find((q) => q.n[2] < -0.5);
    const eastFront = horizontalQuadsForTexture(east, "furnace_front").find((q) => q.n[0] > 0.5);
    assert.ok(northFront, "north-facing furnace must expose a north mouth quad");
    assert.ok(eastFront, "y=90 must expose furnace_front on +X");
    assert.deepEqual(eastFront.uvs, northFront.uvs, "mouth UV rectangle must not mirror when spun to east");
    north.geometry.dispose();
    east.geometry.dispose();
  });

  test("#4 element.rotation.rescale expands y-rotated cross models toward full width", () => {
    const saplingId = table.models.findIndex((m) => m.n === "acacia_sapling");
    assert.ok(saplingId >= 0, "fixture must include acacia_sapling");
    const built = buildGeometry(table, saplingId, 0, 0, false, new Set());
    const pos = built.geometry.getAttribute("position");
    let minx = 9;
    let maxx = -9;
    for (let i = 0; i < pos.count; i++) {
      minx = Math.min(minx, pos.getX(i));
      maxx = Math.max(maxx, pos.getX(i));
    }
    assert.ok(maxx - minx > 0.75, `rescale should widen 45deg crosses beyond shrink-wrapped quads (${maxx - minx})`);
    built.geometry.dispose();
  });

  test("#4 crafting_table side faces keep the same UV rectangle at y=90", () => {
    const north = buildGeometry(table, CRAFTING_MODEL, 0, 0, false, new Set());
    const east = buildGeometry(table, CRAFTING_MODEL, 0, 90, false, new Set());
    const pick = (built, axis) =>
      horizontalQuadsForTexture(built, "crafting_table_front").find((q) =>
        Math.sign(q.n[axis === "x" ? 0 : 2]) === (axis === "x" ? 1 : -1),
      );
    const northFace = pick(north, "z");
    const eastFace = pick(east, "x");
    assert.ok(northFace && eastFace, "crafting_table_front must appear on the rotated side");
    assert.deepEqual(eastFace.uvs, northFace.uvs);
    north.geometry.dispose();
    east.geometry.dispose();
  });

  test("#4 the registry agrees: furnace facing=east is y=90", () => {
    const variants = table.blocks["minecraft:furnace"].v;
    assert.equal(variants["facing=east,lit=false"][0].y, 90);
    assert.equal(variants["facing=south,lit=false"][0].y, 180);
    assert.equal(variants["facing=west,lit=false"][0].y, 270);
    assert.equal(variants["facing=north,lit=false"][0].y ?? 0, 0);
  });

  test("#4 four facings produce four distinct rotations", () => {
    const variants = table.blocks["minecraft:furnace"].v;
    const rotations = ["north", "east", "south", "west"].map(
      (facing) => variants[`facing=${facing},lit=false`][0].y ?? 0,
    );
    assert.equal(new Set(rotations).size, 4, `expected four distinct rotations, got ${rotations.join(",")}`);
  });

  test("chests use their entity sheet once geometry for them lands", () => {
    const hasChest = table.blocks["minecraft:chest"] !== undefined;
    if (!hasChest) return;

    for (const block of ["minecraft:chest", "minecraft:trapped_chest", "minecraft:ender_chest"]) {
      const entry = table.blocks[block];
      assert.ok(entry, `${block} must have geometry once chest data lands`);
      const models = resolveModels(table, block, { facing: "north", type: "single", waterlogged: "false" });
      assert.ok(models.length >= 1, `${block} must resolve for facing=north`);
      const model = table.models[models[0].m];
      const textures = new Set();
      for (const element of model.e) {
        for (const face of element[7]) if (face) textures.add(table.textures[face[0]]);
      }
      const usesEntitySheet = [...textures].some((name) => name.startsWith("entity/chest/"));
      assert.ok(usesEntitySheet, `${block} must paint from entity/chest, got ${[...textures].join(",")}`);
    }
  });

  test("blocks that truly have no JSON geometry still fall back", () => {
    for (const block of ["minecraft:white_banner", "minecraft:shulker_box", "minecraft:player_head"]) {
      assert.equal(table.blocks[block], undefined, `${block} should still have no geometry`);
    }
  });

  test("chests use clockwise y rotation matching vanilla (east=90, west=270)", () => {
    const variants = table.blocks["minecraft:chest"]?.v;
    assert.ok(variants, "chest variants must exist");
    assert.equal(variants["facing=north"][0].y ?? 0, 0);
    assert.equal(variants["facing=east"][0].y, 90);
    assert.equal(variants["facing=south"][0].y, 180);
    assert.equal(variants["facing=west"][0].y, 270);
  });

  test("textureUrl resolves entity/* without /block/ prefix", () => {
    assert.equal(textureUrl("/vanilla/26.3", "stone"), "/vanilla/26.3/block/stone.png");
    assert.equal(textureUrl("/vanilla/26.3", "entity/chest/normal"), "/vanilla/26.3/entity/chest/normal.png");
  });

  test("side-face north UV is not horizontally mirrored (top-left at +X gets u=0)", () => {
    const built = buildGeometry(table, FURNACE_MODEL, 0, 0, false, new Set());
    const pos = built.geometry.getAttribute("position");
    const uv = built.geometry.getAttribute("uv");
    const norm = built.geometry.getAttribute("normal");
    let foundTopLeft = false;
    let foundBottomRight = false;
    for (let i = 0; i < pos.count; i++) {
      if (norm.getZ(i) > -0.5) continue;
      // Viewed from outside the north face (-Z looking toward +Z), +X is left and -X is right.
      if (pos.getX(i) > 0 && pos.getY(i) > 0) {
        assert.ok(Math.abs(uv.getX(i) - 0) < 1e-6 && Math.abs(uv.getY(i) - 1) < 1e-6, `top-left UV expected (0,1), got (${uv.getX(i)},${uv.getY(i)})`);
        foundTopLeft = true;
      }
      if (pos.getX(i) < 0 && pos.getY(i) < 0) {
        assert.ok(Math.abs(uv.getX(i) - 1) < 1e-6 && Math.abs(uv.getY(i) - 0) < 1e-6, `bottom-right UV expected (1,0), got (${uv.getX(i)},${uv.getY(i)})`);
        foundBottomRight = true;
      }
    }
    assert.ok(foundTopLeft && foundBottomRight, "expected north face corners");
    built.geometry.dispose();
  });
}
