/**
 * Big-endian NBT codec.
 *
 * Isomorphic: no `node:zlib`, no `Buffer`, no `window`. Compression goes through
 * `fflate`'s gzip/zlib/unzlibSync/ungzipSync, which run identically in Node and
 * in the browser.
 *
 * Fidelity contract: `encodeNbt(decodeNbt(bytes).root)` reproduces `bytes`
 * exactly when `bytes` is the *decompressed* NBT payload. The gzip wrapper is
 * NOT reproducible — Java's `Deflater` and zlib/fflate emit different (equally
 * valid) deflate streams for the same input, so container bytes are allowed to
 * differ. See `docs/design-notes.md` for the measurements.
 */

import { gzipSync, gunzipSync, zlibSync, unzlibSync, inflateSync, deflateSync } from "fflate";
import {
  TAG_BYTE,
  TAG_BYTE_ARRAY,
  TAG_COMPOUND,
  TAG_DOUBLE,
  TAG_END,
  TAG_FLOAT,
  TAG_INT,
  TAG_INT_ARRAY,
  TAG_LIST,
  TAG_LONG,
  TAG_LONG_ARRAY,
  TAG_SHORT,
  TAG_STRING,
  ByteArrayTag,
  IntArrayTag,
  ListTag,
  LongArrayTag,
  Tag,
  inferTagId,
  isListTag,
  isTag,
  type Compound,
  type RootNbt,
  type TagId,
  type TagValue,
} from "./tags.js";

export class NbtError extends Error {
  readonly offset?: number;

  constructor(message: string, offset?: number) {
    super(message);
    this.name = "NbtError";
    this.offset = offset;
  }
}

/** Growable big-endian writer built on a plain Uint8Array. */
class Writer {
  private buf = new Uint8Array(1024);
  private len = 0;
  private view = new DataView(this.buf.buffer);

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number) {
    this.ensure(1);
    this.view.setUint8(this.len, v & 0xff);
    this.len += 1;
  }

  i8(v: number) {
    this.ensure(1);
    this.view.setInt8(this.len, v);
    this.len += 1;
  }

  i16(v: number) {
    this.ensure(2);
    this.view.setInt16(this.len, v, false);
    this.len += 2;
  }

  i32(v: number) {
    this.ensure(4);
    this.view.setInt32(this.len, v, false);
    this.len += 4;
  }

  i64(v: number | bigint) {
    this.ensure(8);
    this.view.setBigInt64(this.len, BigInt(v as bigint), false);
    this.len += 8;
  }

  f32(v: number) {
    this.ensure(4);
    this.view.setFloat32(this.len, v, false);
    this.len += 4;
  }

  f64(v: number) {
    this.ensure(8);
    this.view.setFloat64(this.len, v, false);
    this.len += 8;
  }

  /** NBT strings are modified-UTF-8 in the spec; vanilla writes plain UTF-8. */
  str(s: string) {
    const bytes = new TextEncoder().encode(s);
    if (bytes.length > 0xffff) throw new NbtError(`string too long: ${bytes.length} bytes`);
    this.i16(bytes.length);
    this.ensure(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
  }

  raw(bytes: Uint8Array) {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

function writePayload(w: Writer, tag: TagId, value: unknown) {
  switch (tag) {
    case TAG_BYTE: {
      const v = typeof value === "boolean" ? (value ? 1 : 0) : Number(isTag(value) ? value.value : value);
      w.i8(v);
      return;
    }
    case TAG_SHORT:
      w.i16(Number(isTag(value) ? value.value : value));
      return;
    case TAG_INT:
      w.i32(Number(isTag(value) ? value.value : value));
      return;
    case TAG_LONG:
      w.i64((isTag(value) ? value.value : value) as number | bigint);
      return;
    case TAG_FLOAT:
      w.f32(Number(isTag(value) ? value.value : value));
      return;
    case TAG_DOUBLE:
      w.f64(Number(isTag(value) ? value.value : value));
      return;
    case TAG_BYTE_ARRAY: {
      const arr = value instanceof ByteArrayTag ? value.bytes : Uint8Array.from(value as number[], (n) => n & 0xff);
      w.i32(arr.length);
      w.raw(arr);
      return;
    }
    case TAG_STRING:
      w.str(String(isTag(value) ? value.value : value));
      return;
    case TAG_LIST: {
      const list = isListTag(value) ? value : new ListTag(inferTagId((value as unknown[])[0]), value as unknown[]);
      const items = Array.from(list);
      // An empty list keeps whatever element type it was decoded with.
      const elem = items.length === 0 ? list.elemType : list.elemType || inferTagId(items[0]);
      w.u8(elem);
      w.i32(items.length);
      for (const item of items) writePayload(w, elem, item);
      return;
    }
    case TAG_COMPOUND: {
      const compound = value as Compound;
      for (const key of Object.keys(compound)) {
        const child = compound[key];
        if (child === undefined) continue;
        const childTag = inferTagId(child);
        if (childTag === TAG_END) throw new NbtError(`cannot write TAG_End for key '${key}'`);
        w.u8(childTag);
        w.str(key);
        writePayload(w, childTag, child);
      }
      w.u8(TAG_END);
      return;
    }
    case TAG_INT_ARRAY: {
      const arr = value instanceof IntArrayTag ? value.values : Int32Array.from(value as number[]);
      w.i32(arr.length);
      for (let i = 0; i < arr.length; i++) w.i32(arr[i]);
      return;
    }
    case TAG_LONG_ARRAY: {
      const arr =
        value instanceof LongArrayTag ? value.values : BigInt64Array.from((value as (number | bigint)[]).map((n) => BigInt(n)));
      w.i32(arr.length);
      for (let i = 0; i < arr.length; i++) w.i64(arr[i]);
      return;
    }
    default:
      throw new NbtError(`unsupported tag id ${tag}`);
  }
}

function readPayload(view: DataView, state: { pos: number }, tag: TagId, depth: number): TagValue {
  if (depth > 512) throw new NbtError("NBT nesting deeper than 512", state.pos);
  switch (tag) {
    case TAG_BYTE: {
      const v = view.getInt8(state.pos);
      state.pos += 1;
      return new Tag(TAG_BYTE, v);
    }
    case TAG_SHORT: {
      const v = view.getInt16(state.pos, false);
      state.pos += 2;
      return new Tag(TAG_SHORT, v);
    }
    case TAG_INT: {
      const v = view.getInt32(state.pos, false);
      state.pos += 4;
      return new Tag(TAG_INT, v);
    }
    case TAG_LONG: {
      const v = view.getBigInt64(state.pos, false);
      state.pos += 8;
      return new Tag(TAG_LONG, v);
    }
    case TAG_FLOAT: {
      const v = view.getFloat32(state.pos, false);
      state.pos += 4;
      return new Tag(TAG_FLOAT, v);
    }
    case TAG_DOUBLE: {
      const v = view.getFloat64(state.pos, false);
      state.pos += 8;
      return new Tag(TAG_DOUBLE, v);
    }
    case TAG_BYTE_ARRAY: {
      const n = view.getInt32(state.pos, false);
      state.pos += 4;
      if (n < 0 || state.pos + n > view.byteLength) throw new NbtError(`byte array length ${n} runs past end`, state.pos);
      const bytes = new Uint8Array(view.buffer, view.byteOffset + state.pos, n).slice();
      state.pos += n;
      return new ByteArrayTag(bytes);
    }
    case TAG_STRING: {
      const n = view.getUint16(state.pos, false);
      state.pos += 2;
      if (state.pos + n > view.byteLength) throw new NbtError(`string length ${n} runs past end`, state.pos);
      const raw = new Uint8Array(view.buffer, view.byteOffset + state.pos, n);
      state.pos += n;
      return new TextDecoder("utf-8", { fatal: false }).decode(raw);
    }
    case TAG_LIST: {
      const elem = view.getUint8(state.pos) as TagId;
      state.pos += 1;
      const n = view.getInt32(state.pos, false);
      state.pos += 4;
      if (n < 0) throw new NbtError(`negative list length ${n}`, state.pos);
      const list = new ListTag(elem, []);
      for (let i = 0; i < n; i++) list.push(readPayload(view, state, elem, depth + 1));
      return list;
    }
    case TAG_COMPOUND: {
      const out: Compound = {};
      for (;;) {
        if (state.pos >= view.byteLength) throw new NbtError("unterminated compound", state.pos);
        const childTag = view.getUint8(state.pos) as TagId;
        state.pos += 1;
        if (childTag === TAG_END) break;
        const nameLen = view.getUint16(state.pos, false);
        state.pos += 2;
        const name = new TextDecoder("utf-8", { fatal: false }).decode(
          new Uint8Array(view.buffer, view.byteOffset + state.pos, nameLen),
        );
        state.pos += nameLen;
        out[name] = readPayload(view, state, childTag, depth + 1);
      }
      return out;
    }
    case TAG_INT_ARRAY: {
      const n = view.getInt32(state.pos, false);
      state.pos += 4;
      if (n < 0 || state.pos + n * 4 > view.byteLength) throw new NbtError(`int array length ${n} runs past end`, state.pos);
      const values = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        values[i] = view.getInt32(state.pos, false);
        state.pos += 4;
      }
      return new IntArrayTag(values);
    }
    case TAG_LONG_ARRAY: {
      const n = view.getInt32(state.pos, false);
      state.pos += 4;
      if (n < 0 || state.pos + n * 8 > view.byteLength) throw new NbtError(`long array length ${n} runs past end`, state.pos);
      const values = new BigInt64Array(n);
      for (let i = 0; i < n; i++) {
        values[i] = view.getBigInt64(state.pos, false);
        state.pos += 8;
      }
      return new LongArrayTag(values);
    }
    default:
      throw new NbtError(`unsupported tag id ${tag}`, state.pos);
  }
}

/** Decode a decompressed NBT payload. Throws `NbtError` on malformed input. */
export function decodeNbtPayload(payload: Uint8Array): RootNbt {
  if (payload.length < 3) throw new NbtError("payload too short to be NBT");
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const state = { pos: 0 };
  const rootTag = view.getUint8(state.pos) as TagId;
  state.pos += 1;
  if (rootTag !== TAG_COMPOUND) {
    throw new NbtError(`root tag must be TAG_Compound (10), got ${rootTag}`, 0);
  }
  const nameLen = view.getUint16(state.pos, false);
  state.pos += 2;
  const name = new TextDecoder("utf-8", { fatal: false }).decode(
    new Uint8Array(payload.buffer, payload.byteOffset + state.pos, nameLen),
  );
  state.pos += nameLen;
  const value = readPayload(view, state, TAG_COMPOUND, 0) as Compound;
  if (state.pos !== payload.length) {
    throw new NbtError(`trailing ${payload.length - state.pos} bytes after root compound`, state.pos);
  }
  return { name, value };
}

/** Encode to a decompressed NBT payload. */
export function encodeNbtPayload(root: RootNbt): Uint8Array {
  const w = new Writer();
  w.u8(TAG_COMPOUND);
  w.str(root.name ?? "");
  writePayload(w, TAG_COMPOUND, root.value);
  return w.finish();
}

export type Compression = "gzip" | "zlib" | "none";

export interface DecodedFile {
  root: RootNbt;
  /** Which container the bytes arrived in. */
  compression: Compression;
  /** Decompressed payload, exactly as decoded. */
  payload: Uint8Array;
}

export function detectCompression(bytes: Uint8Array): Compression {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return "gzip";
  if (bytes.length >= 2 && (bytes[0] & 0x0f) === 8 && ((bytes[0] << 8) | bytes[1]) % 31 === 0) return "zlib";
  if (bytes.length >= 1 && bytes[0] === TAG_COMPOUND) return "none";
  return "none";
}

/** Error thrown when the bytes are recognisable but not NBT we can read. */
export class NotNbtError extends Error {
  readonly hint: string;

  constructor(message: string, hint: string) {
    super(message);
    this.name = "NotNbtError";
    this.hint = hint;
  }
}

/**
 * Decode a `.nbt` file from disk or from a browser drop, transparently handling
 * gzip, zlib, and uncompressed payloads.
 */
export function decodeNbt(bytes: Uint8Array): DecodedFile {
  const compression = detectCompression(bytes);
  let payload: Uint8Array;
  try {
    if (compression === "gzip") payload = gunzipSync(bytes);
    else if (compression === "zlib") payload = unzlibSync(bytes);
    else payload = bytes;
  } catch (error) {
    throw new NotNbtError(
      `could not decompress ${compression} input: ${(error as Error).message}`,
      compression === "gzip" ? "gzip-header-but-broken" : "zlib-header-but-broken",
    );
  }

  if (payload.length === 0) {
    throw new NotNbtError("file is empty after decompression", "empty");
  }
  if (payload[0] !== TAG_COMPOUND) {
    const asText = safePreview(bytes);
    if (asText && /\{|\bsize\b/.test(asText)) {
      throw new NotNbtError(
        `这是 SNBT 或 JSON 文本，不是二进制 NBT`,
        "snbt-or-json-text",
      );
    }
    throw new NotNbtError(
      `根标签应为 TAG_Compound(10)，实际是 ${payload[0]}（${TAG_NAMES_SAFE(payload[0])}）`,
      "wrong-root-tag",
    );
  }
  try {
    return { root: decodeNbtPayload(payload), compression, payload };
  } catch (error) {
    if (error instanceof NbtError) {
      throw new NotNbtError(`NBT 结构损坏：${error.message}`, "corrupt-payload");
    }
    throw error;
  }
}

function TAG_NAMES_SAFE(id: number): string {
  const names = [
    "end",
    "byte",
    "short",
    "int",
    "long",
    "float",
    "double",
    "byteArray",
    "string",
    "list",
    "compound",
    "intArray",
    "longArray",
  ];
  return names[id] ?? "unknown";
}

function safePreview(bytes: Uint8Array): string | null {
  try {
    const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 256));
    // Non-printable noise means it is binary, not text.
    const printable = head.replace(/[^\x09\x0a\x0d\x20-\x7e]/g, "");
    if (printable.length < head.length * 0.8) return null;
    return head;
  } catch {
    return null;
  }
}

export interface EncodeOptions {
  compression?: Compression;
  level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

/**
 * Encode a root compound back to file bytes.
 *
 * Round-trip guarantee: `decodeNbt(encodeNbt(root, {compression}))` yields the
 * same tree. Byte identity holds for `compression: "none"`; gzip/zlib output is
 * a valid but not necessarily bit-identical re-compression.
 */
export function encodeNbt(root: RootNbt, options: EncodeOptions = {}): Uint8Array {
  const compression = options.compression ?? "gzip";
  const payload = encodeNbtPayload(root);
  if (compression === "none") return payload;
  if (compression === "zlib") return zlibSync(payload, { level: options.level ?? 6 });
  // mtime: 0 keeps our own output reproducible run to run.
  return gzipSync(payload, { level: options.level ?? 6, mtime: 0 });
}

/** Round-trip helper used by tests and by `nbt_fix`: decode, mutate, encode. */
export function cloneNbt(root: RootNbt): RootNbt {
  return encodeNbt(root, { compression: "none" }).length
    ? decodeNbtPayload(encodeNbt(root, { compression: "none" }))
    : root;
}

export { deflateSync, inflateSync };
