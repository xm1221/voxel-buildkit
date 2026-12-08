#!/usr/bin/env node
/**
 * Fetch the vanilla block textures the web panel renders with.
 *
 * Nothing here is committed: the textures are Mojang's copyrighted assets, so
 * they are pulled at build time into `apps/web/public/vanilla/<version>/` (git
 * ignored) and only `SOURCE.md` lives in the repository.
 *
 * Every URL is environment-overridable — see `scripts/lib/sources.mjs`. Run with
 * `--help` for the list. Idempotent: a second run is a no-op.
 */

import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { resolveSources, describeSources, rewriteToMirror } from "./lib/sources.mjs";
import { extractRemoteZip, ensureArchiveOnDisk, resolveFetchMode } from "./lib/remote-zip.mjs";

/**
 * Which textures the panel needs.
 *
 * `block/` covers the JSON-model chain. `entity/chest/` is here because chests have
 * no JSON geometry at all — the game draws them in code — so the renderer builds
 * their shape by hand and paints it with these sheets. Without them a chest falls
 * back to a flat coloured cube, which defeats `chest-facing-blocked`: a rule about
 * which way the latch points is useless if you cannot see a latch.
 */
const WANTED_PREFIXES = [
  "assets/minecraft/textures/block/",
  "assets/minecraft/textures/colormap/",
  "assets/minecraft/textures/entity/chest/",
];

/**
 * Chest sheets the renderer actually has geometry for.
 *
 * The `_left` / `_right` doubles need the double-chest layout, which this build
 * does not draw; they are listed so a future double-chest implementation has the
 * art already fetched, but nothing reads them yet.
 */
const CHEST_SHEETS = new Set(["normal", "trapped", "ender"]);

/** The public directory the web build copies from. */
const TARGET_ROOT = resolve(process.cwd(), "apps/web/public/vanilla");

/** A marker recording exactly what we fetched, so re-runs can be trusted. */
const MARKER = ".fetched.json";

function usage() {
  process.stdout.write(`fetch-assets — download vanilla block textures for the web panel

Usage:
  node scripts/fetch-assets.mjs [--force] [--quiet]

Environment:
  MOJANG_MANIFEST_URL   version manifest        (default https://piston-meta.mojang.com/mc/game/version_manifest_v2.json)
  MOJANG_PISTON_BASE    metadata host           (default https://piston-meta.mojang.com)
  MOJANG_DATA_BASE      object host             (default https://piston-data.mojang.com)
  VANILLA_VERSION       Minecraft version       (default 26.3)
  VANILLA_MIRROR        "bmclapi" or a base URL; replaces the Mojang hosts wholesale
  ASSET_CACHE_DIR       scratch/cache directory (default .cache/vanilla)

Flags:
  --force   ignore an existing marker and re-download
  --quiet   only print the final summary

Output:
  apps/web/public/vanilla/<version>/block/*.png
  apps/web/public/vanilla/<version>/colormap/*.png

The textures are Mojang's. They are fetched, never committed — see
apps/web/public/vanilla/SOURCE.md.
`);
}

function parseFlags(argv) {
  return {
    force: argv.includes("--force"),
    quiet: argv.includes("--quiet"),
    help: argv.includes("--help") || argv.includes("-h"),
  };
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} → HTTP ${response.status}`);
  return response.json();
}

/** Reject anything that is not a real PNG, so a mirror error page never lands on disk. */
function assertPng(name, data) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length < 8 || sig.some((b, i) => data[i] !== b)) {
    throw new Error(`${name} is not a PNG (got ${data.length} bytes starting ${[...data.subarray(0, 4)].join(",")})`);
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

  const versionDir = join(TARGET_ROOT, sources.version);
  const markerPath = join(TARGET_ROOT, MARKER);

  if (!flags.force && existsSync(markerPath) && existsSync(versionDir)) {
    try {
      const marker = JSON.parse(readFileSync(markerPath, "utf8"));
      const blocksDir = join(versionDir, "block");
      // A marker written before the chest sheets were part of the fetch would skip
      // the download and leave the panel without them, so the skip also checks that
      // every sheet this renderer needs is actually on disk.
      const chestOk = [...CHEST_SHEETS].every((name) => existsSync(join(versionDir, "entity/chest", `${name}.png`)));
      if (marker.version === sources.version && existsSync(blocksDir) && chestOk) {
        process.stdout.write(
          `assets: already present (${marker.version}, ${marker.blockFiles} block PNGs) — skipping\n` +
            `  ${versionDir}\n` +
            `  pass --force to re-download\n`,
        );
        return 0;
      }
      if (!chestOk) log("assets: chest sheets missing, re-fetching");
    } catch {
      log("assets: marker unreadable, re-fetching");
    }
  }

  process.stdout.write(`assets: fetching Minecraft ${sources.version} block textures\n  ${describeSources(sources)}\n`);

  // 1. Version manifest → the metadata URL for this version.
  const manifest = await getJson(sources.manifestUrl);
  const entry = manifest?.versions?.find((v) => v.id === sources.version);
  if (!entry) {
    const available = (manifest?.versions ?? [])
      .slice(0, 8)
      .map((v) => v.id)
      .join(", ");
    throw new Error(`version ${sources.version} not in manifest; first entries: ${available}`);
  }
  log(`  manifest lists ${sources.version} (${entry.type})`);

  // 2. Version metadata → the client jar URL.
  const metaUrl = rewriteToMirror(entry.url, sources);
  const meta = await getJson(metaUrl);
  const clientUrl = meta?.downloads?.client?.url;
  if (!clientUrl) throw new Error("version metadata has no downloads.client.url");
  const finalClientUrl = rewriteToMirror(clientUrl, sources);
  log(`  client jar ${(meta.downloads.client.size / 1e6).toFixed(1)} MB`);

  // 3. Extract the entries we want. Range mode streams them straight out of the
  //    remote jar; whole-file mode (used with a mirror) downloads it once instead.
  const headers = { "User-Agent": "voxel-buildkit/0.1.0 (+https://github.com/xm1221/voxel-buildkit)" };
  const mode = resolveFetchMode(sources);
  const jarcache = join(resolve(sources.cacheDir), "jar");
  if (mode === "whole") {
    log(`  mode: whole-file (mirror in use; range requests would be throttled)`);
  }
  const archivePath = mode === "whole" ? await ensureArchiveOnDisk(finalClientUrl, jarcache, headers) : null;

  const wanted = [];
  await extractRemoteZip(
    finalClientUrl,
    (name) => WANTED_PREFIXES.some((prefix) => name.startsWith(prefix)) && name.endsWith(".png"),
    () => {},
    { headers, mode, archivePath, onList: (entries) => wanted.push(...entries) },
  );
  if (!wanted.length) {
    throw new Error(`no matching textures inside the client jar (looked for ${WANTED_PREFIXES.join(", ")})`);
  }
  log(`  jar contains ${wanted.length} matching PNGs`);

  // Start clean so a version bump never leaves stale files behind.
  if (existsSync(versionDir)) rmSync(versionDir, { recursive: true, force: true });

  let blockFiles = 0;
  let colormapFiles = 0;
  let entityFiles = 0;
  let totalBytes = 0;

  await extractRemoteZip(
    finalClientUrl,
    (name) => WANTED_PREFIXES.some((prefix) => name.startsWith(prefix)) && name.endsWith(".png"),
    (name, data) => {
      assertPng(name, data);
      // assets/minecraft/textures/block/stone.png → <version>/block/stone.png
      const relative = name.replace("assets/minecraft/textures/", "");
      const out = join(versionDir, relative);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, data);
      totalBytes += data.length;
      if (relative.startsWith("block/")) blockFiles++;
      else if (relative.startsWith("entity/chest/")) entityFiles++;
      else colormapFiles++;
    },
    {
      headers,
      mode,
      archivePath,
      onProgress: (done, total) => log(`  … ${done}/${total}`),
    },
  );

  if (!blockFiles) throw new Error("downloaded zero block textures — refusing to write a marker");
  // The chest sheets are load-bearing for the panel, not decoration: without them
  // the chest renders as a plain box and the latch rule has nothing to point at.
  const missingChest = [...CHEST_SHEETS].filter((name) => !existsSync(join(versionDir, "entity/chest", `${name}.png`)));
  if (missingChest.length) {
    throw new Error(`chest textures missing from the jar: ${missingChest.join(", ")}`);
  }

  writeFileSync(
    markerPath,
    JSON.stringify(
      {
        version: sources.version,
        blockFiles,
        colormapFiles,
        entityFiles,
        bytes: totalBytes,
        fetchedAt: new Date().toISOString(),
        manifestUrl: sources.manifestUrl,
        pistonBase: sources.pistonBase,
        dataBase: sources.dataBase,
        mirror: sources.mirror || null,
        fetchMode: mode,
        clientJar: finalClientUrl,
      },
      null,
      2,
    ) + "\n",
  );

  process.stdout.write(
    `assets: wrote ${blockFiles} block + ${colormapFiles} colormap + ${entityFiles} entity PNGs ` +
      `(${(totalBytes / 1048576).toFixed(2)} MB) to apps/web/public/vanilla/${sources.version}/\n`,
  );
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`\nfetch-assets failed: ${error.message}\n`);
    process.stderr.write(
      "  The panel needs these textures; a build without them renders flat colours.\n" +
        "  Set VANILLA_MIRROR or the MOJANG_* variables if Mojang is unreachable.\n",
    );
    process.exit(1);
  });
