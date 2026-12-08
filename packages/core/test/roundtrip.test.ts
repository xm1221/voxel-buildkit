import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeNbt, encodeNbt, encodeNbtPayload } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const FIXTURE_DIR = process.env.FIXTURE_CACHE_DIR
  ? resolve(process.env.FIXTURE_CACHE_DIR)
  : resolve(repo, ".cache/fixtures");

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".nbt")) out.push(p);
  }
  return out;
}

/**
 * Fixtures are Mojang assets and are not committed. When they are missing we must
 * say so loudly and skip — a silently passing round-trip test would be worse than
 * no test at all, because it would claim the codec was proven.
 */
const fixtures = walk(FIXTURE_DIR);
const haveFixtures = fixtures.length > 0;

if (!haveFixtures) {
  process.stderr.write(
    `\n[SKIP] round-trip test needs real vanilla structures.\n` +
      `       Looked in: ${FIXTURE_DIR}\n` +
      `       Fix: node scripts/fetch-fixtures.mjs\n` +
      `       (set VANILLA_MIRROR / MOJANG_* if Mojang is unreachable)\n\n`,
  );
}

test(
  "round-trip: real vanilla structures survive decode → encode byte-for-byte",
  { skip: haveFixtures ? false : `no fixtures in ${FIXTURE_DIR} — run: node scripts/fetch-fixtures.mjs` },
  () => {
    assert.ok(fixtures.length >= 100, `expected a real fixture corpus, got ${fixtures.length} files`);

    let exact = 0;
    let treeOk = 0;
    let totalBytes = 0;
    const failures = [];
    // Every file, not a sample: a codec that only round-trips nice inputs is not
    // proven. 1511 files take about a second.
    for (const path of fixtures) {
      const bytes = new Uint8Array(readFileSync(path));
      try {
        const decoded = decodeNbt(bytes);
        totalBytes += decoded.payload.length;

        // 1. Payload-level byte identity. This is the real assertion: the bytes of
        //    the decompressed NBT stream must be reproduced exactly.
        const reencoded = encodeNbtPayload(decoded.root);
        const a = Buffer.from(decoded.payload);
        const b = Buffer.from(reencoded);
        if (a.equals(b)) exact++;
        else failures.push(`${path}: payload ${a.length} → ${b.length} bytes`);

        // 2. Container-level: gzip output re-decodes to the same tree. The deflate
        //    stream itself is NOT reproducible — Java's Deflater and zlib differ —
        //    so this is the strongest claim available at the container level.
        const regz = encodeNbt(decoded.root, { compression: "gzip" });
        const again = decodeNbt(regz);
        const twice = Buffer.from(encodeNbtPayload(again.root)).equals(Buffer.from(reencoded));
        if (twice) treeOk++;
        else failures.push(`${path}: gzip re-decode changed the tree`);
      } catch (error) {
        failures.push(`${path}: ${error.message}`);
      }
    }

    process.stdout.write(
      `\n  fixtures: ${fixtures.length}\n` +
        `  payload byte-exact: ${exact}/${fixtures.length}\n` +
        `  gzip re-decode same tree: ${treeOk}/${fixtures.length}\n` +
        `  payload bytes: ${totalBytes}\n`,
    );

    assert.deepEqual(failures.slice(0, 10), [], `${failures.length} fixture(s) failed round-trip`);
    assert.equal(exact, fixtures.length, "every fixture must round-trip its payload exactly");
    assert.equal(treeOk, fixtures.length, "every fixture must survive a gzip re-encode");
  },
);

test(
  "round-trip: gzip container is not byte-reproducible (documented limitation)",
  { skip: haveFixtures ? false : "no fixtures" },
  () => {
    // This test exists so the limitation is asserted rather than assumed. If a
    // future Node/zlib change made it reproducible we would want to know.
    const sample = fixtures.find((f) => f.includes("igloo"));
    assert.ok(sample, "expected an igloo fixture");

    const original = new Uint8Array(readFileSync(sample));
    const decoded = decodeNbt(original);
    const recompressed = encodeNbt(decoded.root, { compression: "gzip" });

    const identical = Buffer.from(original).equals(Buffer.from(recompressed));
    process.stdout.write(
      `\n  sample: ${sample.split("/").slice(-2).join("/")}\n` +
        `  original gzip: ${original.length} bytes\n` +
        `  our gzip:      ${recompressed.length} bytes\n` +
        `  byte-identical container: ${identical}\n`,
    );

    // Both must decode to the same payload; the container bytes may differ.
    const a = Buffer.from(decodeNbt(original).payload);
    const b = Buffer.from(decodeNbt(recompressed).payload);
    assert.ok(a.equals(b), "both containers must decode to identical payloads");
    assert.equal(identical, false, "if this starts passing, revisit the docs");
  },
);

test("round-trip: encode is deterministic across runs", { skip: haveFixtures ? false : "no fixtures" }, () => {
  const sample = fixtures[0];
  const decoded = decodeNbt(new Uint8Array(readFileSync(sample)));
  const first = Buffer.from(encodeNbt(decoded.root, { compression: "gzip" }));
  const second = Buffer.from(encodeNbt(decoded.root, { compression: "gzip" }));
  assert.ok(first.equals(second), "our own gzip output must be reproducible (mtime is pinned to 0)");
});
