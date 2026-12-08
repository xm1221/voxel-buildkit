/**
 * ZIP reading, two ways.
 *
 * **Range mode (default):** read the central directory from the tail with HTTP
 * Range requests, then pull only the entries we want. The 41 MB client jar never
 * touches disk, which is what keeps the asset-isolation rule honest.
 *
 * **Whole-file mode:** stream the jar once into a cache file and read it locally.
 * Mirrors aggressively rate-limit hundreds of small Range requests — BMCLAPI
 * answers 429 after a burst — so range mode simply cannot work against them. One
 * 41 MB GET plus local reads is faster and kinder to the mirror.
 *
 * `resolveFetchMode()` picks whole-file whenever a mirror is configured, so the
 * documented `VANILLA_MIRROR=bmclapi pnpm fetch-assets` path actually works.
 * `ZIP_FETCH_MODE=range|whole` overrides the guess.
 *
 * Both modes produce identical bytes; callers do not care which ran. Only the two
 * compression methods that appear in vanilla jars are supported (0 stored, 8
 * deflate).
 */

import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join, dirname } from "node:path";
import { inflateRawSync } from "node:zlib";

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

/** Retry, with a longer pause when the failure looks like rate limiting. */
async function withRetry(label, fn, attempts = 6) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      const rateLimited = /\b429\b|rate.?limit/i.test(error.message);
      const wait = rateLimited ? 2000 * attempt : 250 * attempt;
      process.stderr.write(
        `  retry ${attempt}/${attempts - 1} for ${label}${rateLimited ? " (rate limited)" : ""}: ${error.message}\n`,
      );
      await delay(wait);
    }
  }
  throw new Error(`${label}: ${lastError?.message ?? "unknown error"}`);
}

// ── central directory ───────────────────────────────────────────────────────

function splitCentralDirectory(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i >= buffer.length - 70000; i--) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("could not find ZIP end-of-central-directory record");

  const entryCount = buffer.readUInt16LE(eocd + 8);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  const cd = buffer.subarray(cdOffset, cdOffset + cdSize);

  const entries = [];
  let p = 0;
  while (p + 46 <= cd.length) {
    if (cd.readUInt32LE(p) !== SIG_CEN) break;
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    entries.push({
      name: cd.toString("utf8", p + 46, p + 46 + nameLen),
      method: cd.readUInt16LE(p + 10),
      compressedSize: cd.readUInt32LE(p + 20),
      uncompressedSize: cd.readUInt32LE(p + 24),
      localOffset: cd.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (entries.length !== entryCount) {
    process.stderr.write(`  note: central directory listed ${entries.length} entries, EOCD said ${entryCount}\n`);
  }
  return entries;
}

/** Decode one entry out of a complete zip buffer. */
function readEntryFromBuffer(buffer, entry) {
  const p = entry.localOffset;
  if (buffer.readUInt32LE(p) !== SIG_LOC) throw new Error(`bad local header for ${entry.name}`);
  const nameLen = buffer.readUInt16LE(p + 26);
  const extraLen = buffer.readUInt16LE(p + 28);
  const dataStart = p + 30 + nameLen + extraLen;
  if (entry.compressedSize === 0 && entry.uncompressedSize === 0) return new Uint8Array(0);

  const raw = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  if (raw.length !== entry.compressedSize) {
    throw new Error(`short read: got ${raw.length} of ${entry.compressedSize} bytes`);
  }
  return inflateEntry(raw, entry);
}

function inflateEntry(raw, entry) {
  if (entry.method === 0) return new Uint8Array(raw);
  if (entry.method === 8) {
    try {
      return new Uint8Array(inflateRawSync(raw));
    } catch (error) {
      throw new Error(`inflate failed for ${entry.name} (${raw.length} bytes): ${error.message}`);
    }
  }
  throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`);
}

// ── range mode ──────────────────────────────────────────────────────────────

async function fetchRange(url, start, end, headers = {}) {
  const response = await fetch(url, { headers: { ...headers, Range: `bytes=${start}-${end}` } });
  if (response.status === 206) return new Uint8Array(await response.arrayBuffer());
  if (response.status === 200) {
    const all = new Uint8Array(await response.arrayBuffer());
    return all.subarray(start, Math.min(end + 1, all.length));
  }
  throw new Error(`range request failed: HTTP ${response.status} for ${url}`);
}

async function readCentralDirectoryByRange(url, headers) {
  const head = await fetch(url, { method: "HEAD", headers });
  if (!head.ok) throw new Error(`HEAD ${url} failed: HTTP ${head.status}`);
  const length = Number(head.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0) throw new Error(`no usable content-length for ${url}`);

  const tailSize = Math.min(length, 65_536 + 22);
  const tail = await fetchRange(url, length - tailSize, length - 1, headers);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("could not find ZIP end-of-central-directory record");

  const entryCount = view.getUint16(eocd + 8, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const cd = await fetchRange(url, cdOffset, cdOffset + cdSize - 1, headers);

  const entries = [];
  let p = 0;
  while (p + 46 <= cd.length) {
    const dv = new DataView(cd.buffer, cd.byteOffset + p);
    if (dv.getUint32(0, true) !== SIG_CEN) break;
    const nameLen = dv.getUint16(28, true);
    const extraLen = dv.getUint16(30, true);
    const commentLen = dv.getUint16(32, true);
    entries.push({
      name: new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nameLen)),
      method: dv.getUint16(10, true),
      compressedSize: dv.getUint32(20, true),
      uncompressedSize: dv.getUint32(24, true),
      localOffset: dv.getUint32(42, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (entries.length !== entryCount) {
    process.stderr.write(`  note: central directory listed ${entries.length} entries, EOCD said ${entryCount}\n`);
  }
  return entries;
}

async function readEntryByRange(url, entry, headers) {
  const headerBytes = await fetchRange(url, entry.localOffset, entry.localOffset + 29, headers);
  const dv = new DataView(headerBytes.buffer, headerBytes.byteOffset);
  if (dv.getUint32(0, true) !== SIG_LOC) throw new Error(`bad local header for ${entry.name}`);
  const nameLen = dv.getUint16(26, true);
  const extraLen = dv.getUint16(28, true);
  const dataStart = entry.localOffset + 30 + nameLen + extraLen;
  if (entry.compressedSize === 0 && entry.uncompressedSize === 0) return new Uint8Array(0);

  const raw = await fetchRange(url, dataStart, dataStart + entry.compressedSize - 1, headers);
  if (raw.length !== entry.compressedSize) {
    throw new Error(`short read: got ${raw.length} of ${entry.compressedSize} bytes`);
  }
  return inflateEntry(raw, entry);
}

// ── mode selection ──────────────────────────────────────────────────────────

/**
 * Which mode to use. A configured mirror implies whole-file, because mirrors
 * rate-limit range bursts. `ZIP_FETCH_MODE` overrides.
 */
export function resolveFetchMode(sources) {
  const explicit = process.env.ZIP_FETCH_MODE?.trim().toLowerCase();
  if (explicit === "whole" || explicit === "range") return explicit;
  return sources?.mirror ? "whole" : "range";
}

/**
 * Make sure the jar is on disk for whole-file mode.
 *
 * Content-addressed by Mojang's object hash, so a repeat run is a no-op. Renamed
 * into place only after a complete download, so a partial file is never reused.
 */
export async function ensureArchiveOnDisk(url, cacheDir, headers = {}) {
  const name = url.split("/").pop() ?? "archive.jar";
  const target = join(cacheDir, name);
  if (existsSync(target)) return target;

  const partial = `${target}.part`;
  process.stderr.write(`  downloading once into the cache (${name})…\n`);
  await withRetry(name, async () => {
    const response = await fetch(url, { headers });
    if (!response.ok || !response.body) throw new Error(`GET ${url} → HTTP ${response.status}`);
    mkdirSync(dirname(target), { recursive: true });
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
  });
  renameSync(partial, target);
  return target;
}

// ── public API ──────────────────────────────────────────────────────────────

/**
 * List the entries in a ZIP whose names pass `filter`.
 *
 * `options.mode === "whole"` requires `options.archivePath`.
 */
export async function listRemoteZip(url, filter, headers = {}, options = {}) {
  if (options.mode === "whole") {
    return splitCentralDirectory(readFileSync(options.archivePath)).filter((e) => filter(e.name));
  }
  return (await readCentralDirectoryByRange(url, headers)).filter((e) => filter(e.name));
}

/**
 * Extract every matching entry and hand each to `onEntry`.
 *
 * `options.mode === "whole"` requires `options.archivePath`.
 */
export async function extractRemoteZip(url, filter, onEntry, options = {}) {
  const headers = options.headers ?? {};

  if (options.mode === "whole") {
    const buffer = readFileSync(options.archivePath);
    const wanted = splitCentralDirectory(buffer).filter((e) => filter(e.name));
    if (options.onList) options.onList(wanted);
    let done = 0;
    for (const entry of wanted) {
      const data = await withRetry(entry.name, async () => readEntryFromBuffer(buffer, entry));
      await onEntry(entry.name, data, { index: done, total: wanted.length });
      done++;
      if (options.onProgress && (done % 200 === 0 || done === wanted.length)) {
        options.onProgress(done, wanted.length);
      }
    }
    return wanted.length;
  }

  const wanted = (await readCentralDirectoryByRange(url, headers)).filter((e) => filter(e.name));
  if (options.onList) options.onList(wanted);

  // A mirror that is generous enough for range mode still benefits from a small gap.
  const delayMs = options.delayMs ?? Number(process.env.ZIP_REQUEST_DELAY_MS ?? 0);
  let done = 0;
  for (const entry of wanted) {
    const data = await withRetry(entry.name, () => readEntryByRange(url, entry, headers));
    await onEntry(entry.name, data, { index: done, total: wanted.length });
    done++;
    if (delayMs > 0) await delay(delayMs);
    if (options.onProgress && (done % 100 === 0 || done === wanted.length)) {
      options.onProgress(done, wanted.length);
    }
  }
  return wanted.length;
}
