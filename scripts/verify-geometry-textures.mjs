#!/usr/bin/env node
/**
 * Assert every texture path referenced in blocks-26.3.json resolves to a PNG
 * under apps/web/public/vanilla/26.3/ (or a known entity/chest exception).
 */

import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GEOM = join(repo, "apps/web/public/geometry/blocks-26.3.json");
const VANILLA = join(repo, "apps/web/public/vanilla/26.3");

/** Paths that are not block/*.png but are fetched separately. */
const KNOWN_EXCEPTIONS = new Set([
  "entity/chest/normal",
  "entity/chest/normal_left",
  "entity/chest/normal_right",
  "entity/chest/trapped",
  "entity/chest/trapped_left",
  "entity/chest/trapped_right",
  "entity/chest/ender",
  "entity/chest/copper",
  "entity/chest/copper_exposed",
  "entity/chest/copper_weathered",
  "entity/chest/copper_oxidized",
]);

function texturePng(rel) {
  if (rel.startsWith("entity/")) return join(VANILLA, `${rel}.png`);
  return join(VANILLA, "block", `${rel}.png`);
}

function main() {
  if (!existsSync(GEOM)) {
    console.error(`missing geometry table: ${GEOM}`);
    process.exit(1);
  }
  const { textures } = JSON.parse(readFileSync(GEOM, "utf8"));
  const missing = [];
  for (const name of textures) {
    if (KNOWN_EXCEPTIONS.has(name)) continue;
    const png = texturePng(name);
    if (!existsSync(png)) missing.push({ name, png });
  }
  if (missing.length) {
    console.error(`verify-geometry-textures: ${missing.length} unresolved texture(s):`);
    for (const m of missing.slice(0, 20)) console.error(`  ${m.name} → ${m.png}`);
    if (missing.length > 20) console.error(`  … and ${missing.length - 20} more`);
    process.exit(1);
  }
  console.log(`verify-geometry-textures: ok (${textures.length} textures)`);
}

main();

