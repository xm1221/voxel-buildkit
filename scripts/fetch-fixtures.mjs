#!/usr/bin/env node
/**
 * Fetch vanilla structure `.nbt` fixtures for the round-trip tests.
 *
 * These are Mojang's files, so they live in `.cache/fixtures/` (git ignored) and
 * are pulled on demand. Tests that need them must **skip with a printed reason**
 * when they are absent — never silently pass, never fail the suite.
 *
 * Same environment contract as `fetch-assets.mjs`. Idempotent.
 */

import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { resolveSources, describeSources, rewriteToMirror } from "./lib/sources.mjs";
import { extractRemoteZip, ensureArchiveOnDisk, resolveFetchMode } from "./lib/remote-zip.mjs";

const PREFIXES = ["data/minecraft/structure/", "data/minecraft/structures/"];

function usage() {
  process.stdout.write(`fetch-fixtures — download vanilla structure .nbt files for tests

Usage:
  node scripts/fetch-fixtures.mjs [--force] [--quiet] [--limit N]

Environment (same as fetch-assets):
  MOJANG_MANIFEST_URL, MOJANG_PISTON_BASE, MOJANG_DATA_BASE, VANILLA_VERSION,
  VANILLA_MIRROR, FIXTURE_CACHE_DIR (default .cache/fixtures)

Output:
  .cache/fixtures/<version>/<relative path>.nbt

Fixtures are Mojang's; they are never committed. Tests skip when absent.
`);
}

function parseFlags(argv) {
  const limitAt = argv.indexOf("--limit");
  return {
    force: argv.includes("--force"),
    quiet: argv.includes("--quiet"),
    help: argv.includes("--help") || argv.includes("-h"),
    limit: limitAt !== -1 ? Number(argv[limitAt + 1]) : Infinity,
  };
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} → HTTP ${response.status}`);
  return response.json();
}

function assertNbt(name, data) {
  // Gzip member, or a bare TAG_Compound.
  const gzip = data.length > 2 && data[0] === 0x1f && data[1] === 0x8b;
  const bare = data.length > 0 && data[0] === 0x0a;
  if (!gzip && !bare) {
    throw new Error(`${name} is not NBT (starts with ${[...data.subarray(0, 4)].join(",")})`);
  }
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    usage();
    return 0;
  }

  const sources = resolveSources();
  const log = flags.quiet ? () => {} : (line) => process.stdout.write(line + "\n");
  const outDir = join(resolve(sources.fixtureCacheDir), sources.version);
  const markerPath = join(resolve(sources.fixtureCacheDir), `fixtures-${sources.version}.json`);

  if (!flags.force && existsSync(markerPath) && existsSync(outDir)) {
    const marker = JSON.parse(readFileSync(markerPath, "utf8"));
    process.stdout.write(
      `fixtures: already present (${sources.version}, ${marker.count} files) — skipping\n` +
        `  ${outDir}\n  pass --force to re-download\n`,
    );
    return 0;
  }

  process.stdout.write(`fixtures: fetching Minecraft ${sources.version} structures\n  ${describeSources(sources)}\n`);

  const manifest = await getJson(sources.manifestUrl);
  const entry = manifest?.versions?.find((v) => v.id === sources.version);
  if (!entry) throw new Error(`version ${sources.version} not in the manifest`);

  const meta = await getJson(rewriteToMirror(entry.url, sources));
  const clientUrl = meta?.downloads?.client?.url;
  if (!clientUrl) throw new Error("version metadata has no downloads.client.url");
  const finalUrl = rewriteToMirror(clientUrl, sources);

  const headers = { "User-Agent": "voxel-buildkit/0.1.0 (+https://github.com/xm1221/voxel-buildkit)" };
  const match = (name) => PREFIXES.some((p) => name.startsWith(p)) && name.endsWith(".nbt");

  const mode = resolveFetchMode(sources);
  const archivePath =
    mode === "whole" ? await ensureArchiveOnDisk(finalUrl, join(resolve(sources.fixtureCacheDir), "jar"), headers) : null;

  const all = [];
  await extractRemoteZip(finalUrl, match, () => {}, {
    headers,
    mode,
    archivePath,
    onList: (entries) => all.push(...entries),
  });
  const wanted = Number.isFinite(flags.limit) ? all.slice(0, flags.limit) : all;
  if (!wanted.length) throw new Error(`no structures inside the client jar (looked for ${PREFIXES.join(", ")})`);
  log(`  jar contains ${all.length} structures, taking ${wanted.length}`);

  mkdirSync(outDir, { recursive: true });
  const keep = new Set(wanted.map((w) => w.name));
  let count = 0;
  let bytes = 0;

  await extractRemoteZip(
    finalUrl,
    (name) => keep.has(name),
    (name, data) => {
      assertNbt(name, data);
      // data/minecraft/structure/village/x.nbt → <version>/village/x.nbt
      const relative = name.replace(/^data\/minecraft\/structures?\//, "");
      const target = join(outDir, relative);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
      count++;
      bytes += data.length;
    },
    { headers, mode, archivePath, onProgress: (done, total) => log(`  … ${done}/${total}`) },
  );

  writeFileSync(
    markerPath,
    JSON.stringify(
      {
        version: sources.version,
        count,
        bytes,
        fetchedAt: new Date().toISOString(),
        mirror: sources.mirror || null,
        clientJar: finalUrl,
      },
      null,
      2,
    ) + "\n",
  );

  process.stdout.write(`fixtures: wrote ${count} structures (${(bytes / 1048576).toFixed(2)} MB) to ${outDir}\n`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`\nfetch-fixtures failed: ${error.message}\n`);
    process.stderr.write(
      "  Round-trip tests will SKIP without fixtures. Set VANILLA_MIRROR or the MOJANG_* variables.\n",
    );
    process.exit(1);
  });
