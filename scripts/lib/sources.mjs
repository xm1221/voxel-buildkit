/**
 * Resolve every external asset source from the environment.
 *
 * All three Mojang hosts can be swapped as a group by setting `VANILLA_MIRROR`,
 * which is how the build works behind a mirror or an offline cache. Individual
 * hosts can still be overridden on their own.
 */

const DEFAULT_MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const DEFAULT_PISTON_BASE = "https://piston-meta.mojang.com";
const DEFAULT_DATA_BASE = "https://piston-data.mojang.com";
const DEFAULT_VERSION = "26.3";
const DEFAULT_CACHE = ".cache/vanilla";
const DEFAULT_FIXTURE_CACHE = ".cache/fixtures";

function trimSlash(url) {
  return url.replace(/\/+$/, "");
}

/**
 * Known mirrors. `VANILLA_MIRROR` may be one of these short names or a full base
 * URL; a short name keeps the CI variable readable.
 */
const MIRRORS = {
  // BMCLAPI mirrors Mojang's piston metadata and objects.
  bmclapi: {
    manifest: "https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json",
    piston: "https://bmclapi2.bangbang93.com",
    data: "https://bmclapi2.bangbang93.com",
  },
};

export function resolveSources(env = process.env) {
  const manifest = env.MOJANG_MANIFEST_URL?.trim() || DEFAULT_MANIFEST;
  const piston = trimSlash(env.MOJANG_PISTON_BASE?.trim() || DEFAULT_PISTON_BASE);
  const data = trimSlash(env.MOJANG_DATA_BASE?.trim() || DEFAULT_DATA_BASE);
  const version = env.VANILLA_VERSION?.trim() || DEFAULT_VERSION;
  const mirror = env.VANILLA_MIRROR?.trim() || "";
  const cacheDir = env.ASSET_CACHE_DIR?.trim() || DEFAULT_CACHE;
  const fixtureCacheDir = env.FIXTURE_CACHE_DIR?.trim() || DEFAULT_FIXTURE_CACHE;

  const sources = {
    manifestUrl: manifest,
    pistonBase: piston,
    dataBase: data,
    version,
    mirror,
    cacheDir,
    fixtureCacheDir,
  };

  if (mirror) {
    const named = MIRRORS[mirror.toLowerCase()];
    if (named) {
      sources.manifestUrl = named.manifest;
      sources.pistonBase = named.piston;
      sources.dataBase = named.data;
      sources.mirrorName = mirror;
    } else if (/^https?:\/\//i.test(mirror)) {
      // A full base URL replaces the whole host set. Some mirrors only serve the
      // piston-data objects, so honour the per-host overrides if they were set.
      const base = trimSlash(mirror);
      sources.pistonBase = base;
      sources.dataBase = base;
      sources.manifestUrl = `${base}/mc/game/version_manifest_v2.json`;
      if (env.MOJANG_MANIFEST_URL?.trim()) sources.manifestUrl = env.MOJANG_MANIFEST_URL.trim();
      sources.mirrorName = base;
    } else {
      throw new Error(
        `VANILLA_MIRROR="${mirror}" is neither a known mirror (${Object.keys(MIRRORS).join(", ")}) nor an http(s) URL`,
      );
    }
  }

  return sources;
}

/** Rewrite a Mojang URL onto the configured mirror, keeping its path. */
export function rewriteToMirror(url, sources) {
  if (!sources.mirror) return url;
  try {
    const parsed = new URL(url);
    const dataHost = new URL(sources.dataBase).host;
    const pistonHost = new URL(sources.pistonBase).host;
    if (parsed.host === dataHost || parsed.host === pistonHost) return url;
    // Point any piston/piston-data URL at the mirror, preserving host-relative path.
    const target = parsed.hostname.includes("piston-data") ? sources.dataBase : sources.pistonBase;
    return `${trimSlash(target)}${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/** Human-readable summary of where things come from, for logs and the report. */
export function describeSources(sources) {
  return [
    `version   ${sources.version}`,
    `manifest  ${sources.manifestUrl}`,
    `piston    ${sources.pistonBase}`,
    `objects   ${sources.dataBase}`,
    `cache     ${sources.cacheDir}`,
    `fixtures  ${sources.fixtureCacheDir}`,
    sources.mirror ? `mirror    ${sources.mirrorName}` : "mirror    (none, using Mojang directly)",
  ].join("\n  ");
}

export function isMirrorConfigured(env = process.env) {
  return Boolean(env.VANILLA_MIRROR?.trim());
}
