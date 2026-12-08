/**
 * NBT tag model.
 *
 * Minecraft's NBT format is untyped on the wire only in the sense that every
 * value carries a tag id byte; inside a compound the *value* type is implied by
 * that byte. To round-trip byte-for-byte we must keep the original tag id for
 * every scalar, and keep a list's element type even when the list is empty.
 *
 * Plain JS numbers and strings survive a decode/encode cycle (ints stay ints),
 * but they lose the distinction between, say, TAG_Int and TAG_Long. Anything
 * where that distinction matters must use the typed wrappers below.
 */

export const TAG_END = 0;
export const TAG_BYTE = 1;
export const TAG_SHORT = 2;
export const TAG_INT = 3;
export const TAG_LONG = 4;
export const TAG_FLOAT = 5;
export const TAG_DOUBLE = 6;
export const TAG_BYTE_ARRAY = 7;
export const TAG_STRING = 8;
export const TAG_LIST = 9;
export const TAG_COMPOUND = 10;
export const TAG_INT_ARRAY = 11;
export const TAG_LONG_ARRAY = 12;

export type TagId =
  | typeof TAG_END
  | typeof TAG_BYTE
  | typeof TAG_SHORT
  | typeof TAG_INT
  | typeof TAG_LONG
  | typeof TAG_FLOAT
  | typeof TAG_DOUBLE
  | typeof TAG_BYTE_ARRAY
  | typeof TAG_STRING
  | typeof TAG_LIST
  | typeof TAG_COMPOUND
  | typeof TAG_INT_ARRAY
  | typeof TAG_LONG_ARRAY;

export const TAG_NAMES: Readonly<Record<number, string>> = {
  [TAG_END]: "end",
  [TAG_BYTE]: "byte",
  [TAG_SHORT]: "short",
  [TAG_INT]: "int",
  [TAG_LONG]: "long",
  [TAG_FLOAT]: "float",
  [TAG_DOUBLE]: "double",
  [TAG_BYTE_ARRAY]: "byteArray",
  [TAG_STRING]: "string",
  [TAG_LIST]: "list",
  [TAG_COMPOUND]: "compound",
  [TAG_INT_ARRAY]: "intArray",
  [TAG_LONG_ARRAY]: "longArray",
};

/** A scalar that remembers which NBT tag it came from. */
export class Tag<T extends number | string | bigint = number | string | bigint> {
  readonly tag: TagId;
  readonly value: T;

  constructor(tag: TagId, value: T) {
    this.tag = tag;
    this.value = value;
  }
}

export const byte = (v: number) => new Tag(TAG_BYTE, v);
export const short = (v: number) => new Tag(TAG_SHORT, v);
export const int = (v: number) => new Tag(TAG_INT, v);
export const long = (v: number | bigint) => new Tag(TAG_LONG, v);
export const float = (v: number) => new Tag(TAG_FLOAT, v);
export const double = (v: number) => new Tag(TAG_DOUBLE, v);

/**
 * A typed list. `elemType` is preserved verbatim, including for empty lists —
 * an empty TAG_List still carries its element type byte on the wire.
 */
export class ListTag extends Array<unknown> {
  elemType: TagId;

  constructor(elemType: TagId = TAG_END, items: unknown[] = []) {
    super();
    this.elemType = elemType;
    for (const item of items) this.push(item);
  }
}

/** A byte array kept as a signed-byte view of its raw bytes. */
export class ByteArrayTag {
  readonly tag = TAG_BYTE_ARRAY;
  readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get length(): number {
    return this.bytes.length;
  }

  toArray(): number[] {
    return Array.from(this.bytes, (b) => (b > 127 ? b - 256 : b));
  }
}

export class IntArrayTag {
  readonly tag = TAG_INT_ARRAY;
  readonly values: Int32Array;

  constructor(values: Int32Array) {
    this.values = values;
  }

  get length(): number {
    return this.values.length;
  }

  toArray(): number[] {
    return Array.from(this.values);
  }
}

export class LongArrayTag {
  readonly tag = TAG_LONG_ARRAY;
  readonly values: BigInt64Array;

  constructor(values: BigInt64Array) {
    this.values = values;
  }

  get length(): number {
    return this.values.length;
  }

  toArray(): string[] {
    return Array.from(this.values, (v) => v.toString());
  }
}

export interface Compound {
  [key: string]: TagValue;
}

export type TagValue =
  | Tag
  | ListTag
  | ByteArrayTag
  | IntArrayTag
  | LongArrayTag
  | Compound
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined;

export interface RootNbt {
  /** Root compound name. Vanilla structure files always use "". */
  name: string;
  value: Compound;
}

export function isTag(value: unknown): value is Tag {
  return value instanceof Tag;
}

export function isListTag(value: unknown): value is ListTag {
  return value instanceof ListTag;
}

export function isCompound(value: unknown): value is Compound {
  return (
    typeof value === "object" &&
    value !== null &&
    !isTag(value) &&
    !isListTag(value) &&
    !(value instanceof ByteArrayTag) &&
    !(value instanceof IntArrayTag) &&
    !(value instanceof LongArrayTag) &&
    !Array.isArray(value)
  );
}

/** Unwrap a Tag to its plain JS value; leaves non-Tag values untouched. */
export function unbox(value: unknown): unknown {
  return isTag(value) ? value.value : value;
}

/** Read a numeric value out of any tag shape. Returns `undefined` when absent. */
export function numeric(value: unknown): number | undefined {
  const raw = unbox(value);
  if (typeof raw === "number") return raw;
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "boolean") return raw ? 1 : 0;
  return undefined;
}

export function text(value: unknown): string | undefined {
  const raw = unbox(value);
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "bigint") return String(raw);
  return undefined;
}

/** Infer the tag id a plain JS value should be written as. */
/** JSON.stringify replacer: BigInt → decimal string (NBT long tags). */
export function nbtJsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

export function nbtStringify(value: unknown): string {
  return JSON.stringify(value, nbtJsonReplacer);
}

export function inferTagId(value: unknown): TagId {
  if (isTag(value)) return value.tag;
  if (value instanceof ByteArrayTag) return TAG_BYTE_ARRAY;
  if (value instanceof IntArrayTag) return TAG_INT_ARRAY;
  if (value instanceof LongArrayTag) return TAG_LONG_ARRAY;
  if (isListTag(value)) return TAG_LIST;
  if (Array.isArray(value)) return TAG_LIST;
  if (typeof value === "string") return TAG_STRING;
  if (typeof value === "boolean") return TAG_BYTE;
  if (typeof value === "number") {
    return Number.isInteger(value) ? TAG_INT : TAG_DOUBLE;
  }
  if (typeof value === "bigint") return TAG_LONG;
  if (typeof value === "object" && value !== null) return TAG_COMPOUND;
  throw new TypeError(`cannot infer NBT tag for ${typeof value}`);
}

/** Structural equality that respects tag ids and list element types. */
export function tagEquals(a: unknown, b: unknown): boolean {
  if (isTag(a) || isTag(b)) {
    if (!isTag(a) || !isTag(b)) return false;
    if (a.tag !== b.tag) return false;
    return String(a.value) === String(b.value);
  }
  if (a instanceof ByteArrayTag || b instanceof ByteArrayTag) {
    if (!(a instanceof ByteArrayTag) || !(b instanceof ByteArrayTag)) return false;
    if (a.bytes.length !== b.bytes.length) return false;
    for (let i = 0; i < a.bytes.length; i++) if (a.bytes[i] !== b.bytes[i]) return false;
    return true;
  }
  if (a instanceof IntArrayTag || b instanceof IntArrayTag) {
    if (!(a instanceof IntArrayTag) || !(b instanceof IntArrayTag)) return false;
    if (a.values.length !== b.values.length) return false;
    for (let i = 0; i < a.values.length; i++) if (a.values[i] !== b.values[i]) return false;
    return true;
  }
  if (a instanceof LongArrayTag || b instanceof LongArrayTag) {
    if (!(a instanceof LongArrayTag) || !(b instanceof LongArrayTag)) return false;
    if (a.values.length !== b.values.length) return false;
    for (let i = 0; i < a.values.length; i++) if (a.values[i] !== b.values[i]) return false;
    return true;
  }
  if (isListTag(a) || isListTag(b)) {
    if (isListTag(a) && isListTag(b)) {
      if (a.elemType !== b.elemType) return false;
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!tagEquals(a[i], b[i])) return false;
      return true;
    }
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!tagEquals(a[i], b[i])) return false;
    return true;
  }
  if (isCompound(a) && isCompound(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const key of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!tagEquals(a[key], b[key])) return false;
    }
    return true;
  }
  return a === b;
}
