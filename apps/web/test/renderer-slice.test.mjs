import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { StructureGrid, isFullSolidName } from "@voxel-buildkit/core";
import {
  alphaModeFor,
  defaultSliceLayerY,
  disposeInstancedMeshResources,
  hiddenFaces,
  materialsFor,
  neighbourSolidForFaceCull,
} from "../dist-test/geometry.js";

test("#6 sliceOnly treats blocks above the visible layer as air for face culling", () => {
  const grid = new StructureGrid(1, 3, 1);
  for (let y = 0; y < 3; y++) {
    grid.set(0, y, 0, "minecraft:stone");
  }
  const pos = [0, 0, 0];
  const sliceOnly = 0;
  const cutY = null;

  const hiddenWithCut = hiddenFaces((dx, dy, dz) =>
    neighbourSolidForFaceCull(grid, pos, cutY, sliceOnly, dx, dy, dz),
  );
  const hiddenNaive = hiddenFaces((dx, dy, dz) => {
    const ny = pos[1] + dy;
    const neighbour = grid.nameAt(pos[0] + dx, ny, pos[2] + dz);
    return isFullSolidName(neighbour);
  });

  assert.ok(!hiddenWithCut.has(1), "the cut surface must keep its upward face");
  assert.ok(hiddenNaive.has(1), "reverse: neighbours hidden by the slice must not cull the cut face");
});

test("#6 alphaModeFor classifies cutout vs translucent textures", () => {
  assert.equal(alphaModeFor("oak_leaves"), "cutout");
  assert.equal(alphaModeFor("iron_bars"), "cutout");
  assert.equal(alphaModeFor("glass"), "translucent");
  assert.equal(alphaModeFor("tinted_glass"), "translucent");
  assert.equal(alphaModeFor("stone"), "opaque");
  assert.equal(alphaModeFor("grass_block_top"), "opaque");
  assert.equal(alphaModeFor("grass_block_side"), "opaque");
  assert.equal(alphaModeFor("grass_block_side_overlay"), "cutout");
  assert.equal(alphaModeFor("moss_block"), "opaque");
  assert.equal(alphaModeFor("snow"), "opaque");
  assert.equal(alphaModeFor("redstone_block"), "opaque");
  assert.equal(alphaModeFor("redstone_lamp"), "opaque");
  assert.equal(alphaModeFor("amethyst_block"), "opaque");
  assert.equal(alphaModeFor("amethyst_cluster"), "cutout");
});

test("#6 materialsFor applies alphaTest for cutouts and blending for glass", () => {
  const cutout = materialsFor(["oak_leaves"])[0];
  assert.equal(cutout.alphaTest, 0.5);
  assert.equal(cutout.transparent, false);
  assert.equal(cutout.depthWrite, true);
  assert.equal(cutout.side, THREE.DoubleSide);

  const glass = materialsFor(["glass"])[0];
  assert.equal(glass.alphaTest, 0);
  assert.equal(glass.transparent, true);
  assert.equal(glass.depthWrite, false);
  assert.equal(glass.side, THREE.DoubleSide);
});

test("#6 disposeInstancedMeshResources disposes materials but not shared maps", () => {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const map = new THREE.Texture();
  let mapDisposed = false;
  const originalMapDispose = map.dispose.bind(map);
  map.dispose = () => {
    mapDisposed = true;
    originalMapDispose();
  };
  const material = new THREE.MeshLambertMaterial({ map });
  let materialDisposed = false;
  const originalMaterialDispose = material.dispose.bind(material);
  material.dispose = () => {
    materialDisposed = true;
    originalMaterialDispose();
  };
  const mesh = new THREE.InstancedMesh(geometry, material, 1);

  disposeInstancedMeshResources(mesh);

  assert.ok(materialDisposed, "material must be disposed on rebuild");
  assert.equal(mapDisposed, false, "shared texture maps must survive mesh/material disposal");
  geometry.dispose();
});

test("#12 defaultSliceLayerY picks the middle layer", () => {
  const grid = new StructureGrid(1, 5, 1);
  assert.equal(defaultSliceLayerY(grid), 2);
  const short = new StructureGrid(1, 1, 1);
  assert.equal(defaultSliceLayerY(short), 0);
});
