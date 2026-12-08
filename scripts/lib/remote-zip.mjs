/**
 * Streaming ZIP extraction over HTTP.
 *
 * The client jar is 41 MB and we want 1300 small PNGs out of it. Reading the
 * whole thing into memory works but is wasteful, and writing it to disk is
 * exactly what the asset-isolation rule forbids. So: read the central directory
 * from the tail of the file with Range requests, then fetch only the byte ranges
 * of the entries we actually want.
 *
 * Only the two compression methods that appear in vanilla jars are supported
 * (0 = stored, 8 = deflate), which keeps this to a few dozen lines of actually
 * auditable code.
 */

import { inflateRawSync } from "node:zlib";

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

/** Ensure the server honoured our Range request, or give up clearly. */
async function fetchRange(url, start, end, headers = {}) {
  const response = await fetch(url, {
    headers: { ...headers, Range: `bytes=${start}-${end}` },
  });
  if (response.status === 206) {
    return new Uint8Array(await response.arrayBuffer());
  }
  if (response.status === 200) {
    // Server ignored Range and sent the whole body. Acceptable, just wasteful.
    const all = new Uint8Array(await response.arrayBuffer());
    return all.subarray(start, Math.min(end + 1, all.length));
  }
  throw new Error(`range request failed: HTTP ${response.status} for ${url}`);
}

async function contentLength(url, headers) {
  const head = await fetch(url, { method: "HEAD", headers });
  if (!head.ok) throw new Error(`HEAD ${url} failed: HTTP ${head.status}`);
  const length = Number(head.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0) {
    throw new Error(`no usable content-length for ${url}`);
  }
  return { length, headers: head.headers };
}

/** Read the end-of-central-directory record and the central directory. */
async function readCentralDirectory(url, headers) {
  const { length } = await contentLength(url, headers);
  const tailSize = Math.min(length, 65_536 + 22);
  const tail = await fetchRange(url, length - tailSize, length - 1, headers);

  // Scan backwards for the EOCD signature.
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("could not find ZIP end-of-central-directory record");

  const view = new DataView(tail.buffer, tail.byteOffset + eocd, 22);
  const entryCount = view.getUint16(8, true);
  const cdSize = view.getUint32(12, true);
  const cdOffset = view.getUint32(16, true);

  const cd = await fetchRange(url, cdOffset, cdOffset + cdSize - 1, headers);
  const entries = [];
  let p = 0;
  while (p + 46 <= cd.length) {
    const dv = new DataView(cd.buffer, cd.byteOffset + p);
    if (dv.getUint32(0, true) !== SIG_CEN) break;
    const method = dv.getUint16(10, true);
    const compressedSize = dv.getUint32(20, true);
    const uncompressedSize = dv.getUint32(24, true);
    const nameLen = dv.getUint16(28, true);
    const extraLen = dv.getUint16(30, true);
    const commentLen = dv.getUint16(32, true);
    const localOffset = dv.getUint32(42, true);
    const name = new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  if (entries.length !== entryCount) {
    // Not fatal — some zips carry a trailing record — but worth surfacing.
    process.stderr.write(`  note: central directory listed ${entries.length} entries, EOCD said ${entryCount}\n`);
  }
  return entries;
}

/**
 * Retry a flaky range fetch.
 *
 * A CDN occasionally returns a short body for a Range request, which surfaces as
 * "invalid stored block lengths" when inflating. That is a transport hiccup, not
 * a corrupt archive, so retry with a short backoff before giving up.
 */
async function withRetry(label, fn, attempts = 4) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      const wait = 250 * attempt;
      process.stderr.write(`  retry ${attempt}/${attempts - 1} for ${label}: ${error.message}\n`);
      await new Promise((done) => setTimeout(done, wait));
    }
  }
  throw new Error(`${label}: ${lastError?.message ?? "unknown error"}`);
}

/** Fetch and inflate one entry. */
async function readEntry(url, entry, headers) {
  // The local header repeats the name/extra lengths, which we need to find where
  // the payload actually starts.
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
  if (entry.method === 0) return raw;
  if (entry.method === 8) {
    try {
      return new Uint8Array(inflateRawSync(raw));
    } catch (error) {
      throw new Error(`inflate failed for ${entry.name} (${raw.length}/${entry.compressedSize} bytes, method ${entry.method}): ${error.message}`);
    }
  }
  throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`);
}

/**
 * List the entries in a remote ZIP whose names pass `filter`.
 */
export async function listRemoteZip(url, filter, headers = {}) {
  const entries = await readCentralDirectory(url, headers);
  return entries.filter((e) => filter(e.name));
}

/**
 * Extract every matching entry and hand each to `onEntry`.
 *
 * Sequential on purpose: a few hundred small range requests in parallel gets us
 * rate-limited by the CDN, and sequential progress is easier to read in CI logs.
 */
export async function extractRemoteZip(url, filter, onEntry, options = {}) {
  const headers = options.headers ?? {};
  const entries = await readCentralDirectory(url, headers);
  const wanted = entries.filter((e) => filter(e.name));

  if (options.onList) options.onList(wanted);

  let done = 0;
  for (const entry of wanted) {
    const data = await withRetry(entry.name, () => readEntry(url, entry, headers));
    await onEntry(entry.name, data, { index: done, total: wanted.length });
    done++;
    if (options.onProgress && (done % 100 === 0 || done === wanted.length)) {
      options.onProgress(done, wanted.length);
    }
  }
  return wanted.length;
}
