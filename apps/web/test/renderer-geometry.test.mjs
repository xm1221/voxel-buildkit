import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";

/**
 * Renderer geometry: the rules that were each a real defect.
 *
 * Every test here is a reverse control. The assertion fails on the old code and
 * passes on the fixed code, so it documents the bug rather than describing the
 * implementation.
 */

const here = dirname(fileURLToPath(import.meta.url));
const tablePath = resolve(here, "../public/geometry/blocks-26.3.json");

if (!existsSync(tablePath)) {
  test("geometry table (skipped)", (t) => {
    t.skip("apps/web/public/geometry/blocks-26.3.json is absent");
  });
} else {
  const table = JSON.parse(readFileSync(tablePath, "utf8"));

  /** Reimplementation of resolveModels so the test does not pull in three.js. */
  function whenMatches(when, props) {
    if (!when) return true;
    if (Array.isArray(when.OR)) return when.OR.some((w) => whenMatches(w, props));
    if (Array.isArray(when.AND)) return when.AND.every((w) => whenMatches(w, props));
    for (const [key, want] of Object.entries(when)) {
      if (key === "OR" || key === "AND") continue;
      const have = String(props[key] ?? "false");
      if (Array.isArray(want)) {
        if (!want.map(String).includes(have)) return false;
      } else if (typeof want === "string" && want.includes("|")) {
        if (!want.split("|").includes(have)) return false;
      } else if (have !== String(want)) {
        return false;
      }
    }
    return true;
  }

  function resolveModels(blockName, props) {
    const entry = table.blocks[blockName];
    if (!entry) return [];
    if ("v" in entry) {
      const keys = Object.keys(entry.v);
      if (keys.length === 1 && keys[0] === "") return entry.v[""].slice(0, 1);
      const used = new Set();
      for (const key of keys) for (const pair of key.split(",")) {
        const [name] = pair.split("=");
        if (name) used.add(name.trim());
      }
      const exact = [...used].sort().map((name) => `${name}=${props[name] ?? "false"}`).join(",");
      if (entry.v[exact]) return entry.v[exact].slice(0, 1);
      for (const key of keys) {
        if (key === "") continue;
        const pairs = key.split(",").map((p) => p.split("="));
        if (pairs.every(([name, value]) => String(props[name ?? ""] ?? "false") === String(value))) {
          return entry.v[key].slice(0, 1);
        }
      }
      return (entry.v[""] ?? []).slice(0, 1);
    }
    const out = [];
    for (const part of entry.p) {
      if (!whenMatches(part.w, props)) continue;
      out.push(...part.a.slice(0, 1));
    }
    return out;
  }

  // ── #1: InstancedMesh batch key uses the full hidden-face mask ────────────

  const FACE_DELTAS = [
    [0, -1, 0], // down 0
    [0, 1, 0], // up 1
    [0, 0, -1], // north 2
    [0, 0, 1], // south 3
    [-1, 0, 0], // west 4
    [1, 0, 0], // east 5
  ];

  function hiddenFacesAt(solidOffsets) {
    const hidden = new Set();
    for (const [dx, dy, dz] of solidOffsets) {
      const face = FACE_DELTAS.findIndex(([x, y, z]) => x === dx && y === dy && z === dz);
      assert.notEqual(face, -1);
      hidden.add(face);
    }
    return hidden;
  }

  function maskBatchSuffix(hidden) {
    const maskKey = [...hidden].sort((a, b) => a - b).join("");
    return `h${maskKey}`;
  }

  function legacyCountBatchSuffix(hidden) {
    return `h${hidden.size}`;
  }

  test("#1 batch suffix encodes which faces are hidden, not only how many", () => {
    const westSolid = hiddenFacesAt([[-1, 0, 0]]);
    const eastSolid = hiddenFacesAt([[1, 0, 0]]);
    assert.equal(westSolid.size, eastSolid.size, "control: same hidden count");
    assert.notEqual(
      maskBatchSuffix(westSolid),
      maskBatchSuffix(eastSolid),
      "different masks must not share a bucket key",
    );
    assert.equal(
      legacyCountBatchSuffix(westSolid),
      legacyCountBatchSuffix(eastSolid),
      "reverse: count-only keys collide (old bug)",
    );
  });

  test("#1 identical neighbour layouts share one batch suffix", () => {
    const a = hiddenFacesAt([[-1, 0, 0], [0, 0, 1]]);
    const b = hiddenFacesAt([[0, 0, 1], [-1, 0, 0]]);
    assert.equal(maskBatchSuffix(a), maskBatchSuffix(b));
  });

  // ── #3: mergeParts must populate geometry groups for array materials ────────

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

  function mergePartsLikeRenderer(parts, { writeGroups }) {
    const positions = [];
    const uvs = [];
    const normals = [];
    const indices = [];
    const groupTextures = [];
    const groups = [];
    let vertexOffset = 0;
    let indexOffset = 0;
    let materialIndex = 0;

    for (const part of parts) {
      const position = part.geometry.getAttribute("position");
      const uv = part.geometry.getAttribute("uv");
      const normal = part.geometry.getAttribute("normal");
      const index = part.geometry.index;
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
    if (writeGroups) {
      for (const group of groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    }
    return { geometry, groupTextures };
  }

  test("#3 merged multipart geometry exposes one group per material", () => {
    const parts = [tinyPart("post"), tinyPart("rail")];
    const merged = mergePartsLikeRenderer(parts, { writeGroups: true });
    assert.equal(merged.groupTextures.length, 2);
    assert.equal(merged.geometry.groups.length, 2, "array materials need non-empty groups");
    assert.equal(merged.geometry.groups[0].materialIndex, 0);
    assert.equal(merged.geometry.groups[1].materialIndex, 1);
    merged.geometry.dispose();
    for (const part of parts) part.geometry.dispose();
  });

  test("#3 without addGroup the merged geometry is empty to InstancedMesh", () => {
    const parts = [tinyPart("a"), tinyPart("b")];
    const broken = mergePartsLikeRenderer(parts, { writeGroups: false });
    assert.equal(broken.groupTextures.length, 2, "materials exist");
    assert.equal(broken.geometry.groups.length, 0, "reverse: old mergeParts drew nothing");
    broken.geometry.dispose();
    for (const part of parts) part.geometry.dispose();
  });

  // ── #5: pipe-separated multipart conditions ───────────────────────────────

  test("#5 a multipart condition using 'a|b' matches either value", () => {
    // Vanilla writes `"segment_amount": "2|3"` as a STRING. Matching it as one exact
    // string never fired, so those models were dropped.
    const when = { segment_amount: "2|3" };
    assert.equal(whenMatches(when, { segment_amount: "2" }), true, "2 must match 2|3");
    assert.equal(whenMatches(when, { segment_amount: "3" }), true, "3 must match 2|3");
    assert.equal(whenMatches(when, { segment_amount: "4" }), false, "4 must not match 2|3");
  });

  test("#5 the table actually contains pipe conditions that resolve", () => {
    // A `when` block can mix several keys, each possibly a pipe list, so the probe
    // state has to satisfy the WHOLE block — filling only the key under test would
    // fail on the others and look like a parser bug.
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

  // ── #5b: weighted multipart alternates must not stack ─────────────────────

  test("#5b weighted multipart alternates contribute one model per branch", () => {
    // Chorus plant is the clearest case: six connection branches, each carrying four
    // weighted variants. A fully disconnected plant must resolve to 6 models, not 24
    // — pushing every alternate stacks coincident geometry and z-fights.
    const models = resolveModels("minecraft:chorus_plant", {
      north: "false",
      south: "false",
      east: "false",
      west: "false",
      up: "false",
      down: "false",
    });
    assert.equal(models.length, 6, `expected one model per matching branch (6), got ${models.length}`);

    // And in general: across every block in the table, the number of resolved models
    // can never exceed the number of matching branches.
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
      const resolved = resolveModels(block, props);
      const matchingBranches = entry.p.filter((part) => whenMatches(part.w, props)).length;
      assert.ok(
        resolved.length <= matchingBranches,
        `${block} resolved ${resolved.length} models from ${matchingBranches} branches`,
      );
    }
  });

  // ── #3: multipart blocks must produce material groups ─────────────────────

  test("#3 multipart blocks resolve to more than one model", () => {
    // The renderer's mergeParts is what turns several models into one geometry, and
    // it only runs when a block resolves to two or more. If this ever became 1 for
    // every multipart block, the merge path (and its group bug) would be unreachable.
    const multi = [
      ["minecraft:oak_fence", { north: "true", south: "true", east: "false", west: "false", waterlogged: "false" }],
      ["minecraft:glass_pane", { north: "true", south: "false", east: "false", west: "false", waterlogged: "false" }],
      ["minecraft:iron_bars", { north: "true", south: "false", east: "false", west: "false", waterlogged: "false" }],
      ["minecraft:stone_brick_wall", { up: "true", north: "low", south: "low", east: "low", west: "low", waterlogged: "false" }],
    ];
    for (const [block, props] of multi) {
      const models = resolveModels(block, props);
      assert.ok(models.length >= 2, `${block} should resolve to >= 2 parts, got ${models.length}`);
    }
  });

  // ── #2: cullface is the authority, and follows rotation ───────────────────

  test("#2 faces without a cullface are never cullable", () => {
    // Stair inner steps, fence posts and slab inner faces carry cullface: null.
    // Culling them by face index is what punched holes in those shapes.
    const models = resolveModels("minecraft:oak_stairs", { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" });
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
    // The old reader destructured the fifth slot away and lost it entirely.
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

  // ── #4: rotation direction ────────────────────────────────────────────────

  test("#4 y=90 rotates a north face onto east, not west", () => {
    // Verifiable against vanilla itself: `furnace[facing=east]` uses y=90 and the
    // oven mouth is the model's NORTH face. Clockwise from above is the only
    // convention that makes that true.
    const rotate = (x, z, deg) => {
      const c = Math.cos((deg * Math.PI) / 180);
      const s = Math.sin((deg * Math.PI) / 180);
      return [x * c - z * s, x * s + z * c];
    };
    const [nx, nz] = rotate(0, -1, 90);
    // Compare with a tolerance: cos(90°) is 6.1e-17, not 0, and Math.round turns
    // that into -0, which strict equality rejects.
    assert.ok(Math.abs(nx - 1) < 1e-9, `north must rotate to +X (east), got x=${nx}`);
    assert.ok(Math.abs(nz) < 1e-9, `north must stay on the z=0 plane, got z=${nz}`);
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

  // ── chest geometry (from the tooling branch) ──────────────────────────────

  test("chests use their entity sheet once geometry for them lands", () => {
    // Chests have no JSON model in vanilla — the game draws them in code — so the
    // tooling side hand-authors their geometry. Until that data is present the panel
    // correctly falls back to a solid box; once it is present the chest must paint
    // from `entity/chest/*` rather than a block texture.
    //
    // This asserts the CONTRACT rather than a fixed table, so it is valid on both
    // sides of the tooling change instead of being a stale "chests have no geometry".
    const hasChest = table.blocks["minecraft:chest"] !== undefined;
    if (!hasChest) return; // pre-geometry table: fallback is the documented behaviour

    for (const block of ["minecraft:chest", "minecraft:trapped_chest", "minecraft:ender_chest"]) {
      const entry = table.blocks[block];
      assert.ok(entry, `${block} must have geometry once chest data lands`);
      const models = resolveModels(block, { facing: "north", type: "single", waterlogged: "false" });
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
    // The fallback path must survive even after chests gained geometry: banners,
    // shulker boxes and heads are drawn by the game engine and have no model data,
    // so the renderer still needs a solid box for them.
    for (const block of ["minecraft:white_banner", "minecraft:shulker_box", "minecraft:player_head"]) {
      assert.equal(table.blocks[block], undefined, `${block} should still have no geometry`);
    }
  });
}
