/**
 * NEMAR's one packing rule for a biosig-zarr store as a `.bzx` (ADR 0176 decision 6), and a reader of a
 * packed file's directory.
 *
 * A `.bzx` is a ZIP archive that holds exactly one directory-form store, every entry stored uncompressed,
 * so a reader reaches any chunk with Hypertext Transfer Protocol (HTTP) `Range` requests after reading the
 * central directory.
 * Every byte is fixed by the rule, so the same store always packs to the same bytes in every writer:
 * nemar-process's writer and `nemar dataset download --zarr` reproduce `bzx-pack-vectors.json` byte for
 * byte.
 *
 * - Entries: the store's objects only, no directory entries, each named by its store-relative path in
 *   UTF-8 with general-purpose flag bit 11 set.
 * - Order: the root `zarr.json`, then every other `zarr.json` by depth and then by the UTF-8 bytes of its
 *   path, then every other object by the UTF-8 bytes of its path.
 * - Fixed fields: method 0 (stored), the CRC-32, no data descriptor, version `0x002D` needed and made by,
 *   attributes 0, date `0x0021` and time `0x0000` (1980-01-01 00:00:00), no extended timestamp.
 * - ZIP64 everywhere: every local header has `0xFFFFFFFF` sizes and exactly the 20-byte ZIP64 field, so
 *   an entry's data begins at its local header's offset plus 50 plus its name's length; every central
 *   record has `0xFFFFFFFF` sizes and offset and exactly the 28-byte ZIP64 field; the ZIP64 end record
 *   and its locator are always written; the classic end record holds the `0xFFFF` and `0xFFFFFFFF`
 *   markers.
 * - The comment: the RFC 8785 canonical JSON `{"biosig-zarr":{"format":F,"format_version":V}}` with `F`
 *   and `V` as the store's root `zarr.json` states them.
 * - No encryption; served as `application/zip`.
 *
 * Pure: no clock, environment, file system or network; the packer never adds itself to `generated_by`
 * and changes no byte of an entry.
 */

import { canonicalJson, readIJson } from "./view-digest.js";

/** The media type a `.bzx` is served as; a type of its own is left to the RFC. */
export const BZX_MEDIA_TYPE = "application/zip";

/** Version needed and version made by: 4.5, host system 0. */
export const BZX_ZIP_VERSION = 0x002d;

/** An entry's data begins at its local header's offset plus this plus the UTF-8 length of its name. */
export const BZX_LOCAL_HEADER_BYTES = 50;

/** One object of a directory-form store: its store-relative path and its bytes. */
export interface BzxEntry {
  path: string;
  bytes: Uint8Array;
}

/** One entry as the central directory states it. */
export interface BzxDirectoryEntry {
  name: string;
  size: number;
  crc32: number;
  localHeaderOffset: number;
  /** `localHeaderOffset + 50 + ` the UTF-8 length of `name`. */
  dataOffset: number;
}

export interface BzxDirectory {
  /** In archive order, which is the packing order. */
  entries: BzxDirectoryEntry[];
  /** The archive comment's `format` and `format_version`. */
  format: string;
  formatVersion: number;
  centralDirectoryOffset: number;
  centralDirectorySize: number;
}

/** Why a store cannot be packed, or an archive is not a `.bzx` of this rule. */
export const BZX_REFUSALS = [
  "path",
  "duplicate_path",
  "no_root",
  "root_format",
  "not_bzx",
  "encrypted",
  "data_descriptor",
  "version",
  "field",
  "layout",
  "order",
  "comment",
] as const;
export type BzxRefusal = (typeof BZX_REFUSALS)[number];

export class BzxError extends Error {
  constructor(
    readonly refusal: BzxRefusal,
    detail: string,
  ) {
    super(`${refusal}: ${detail}`);
    this.name = "BzxError";
  }
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_ZIP64_END = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_END = 0x06054b50;

const FLAG_UTF8 = 0x0800;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const DOS_DATE = 0x0021;
const DOS_TIME = 0x0000;
const ZIP64_TAG = 0x0001;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;

const CENTRAL_FIXED = 46;
const LOCAL_ZIP64_EXTRA = 20;
const CENTRAL_ZIP64_EXTRA = 28;
const ZIP64_END_BYTES = 56;
const ZIP64_LOCATOR_BYTES = 20;
const END_FIXED = 22;

const ROOT = "zarr.json";

const utf8 = new TextEncoder();
const utf8Strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

let crcTable: Uint32Array | null = null;

/** The CRC-32 of ZIP (the reflected polynomial `0xEDB88320`), as an unsigned 32-bit integer. */
export function crc32(bytes: Uint8Array): number {
  if (crcTable === null) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  const table = crcTable;
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (table[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Why a path cannot name a store object, or null.
 * A name is a store-relative path with `/` separators: not empty, no leading or trailing `/` (so no
 * directory entry), no empty, `.` or `..` segment, no backslash, no lone surrogate (UTF-8 cannot hold
 * one), and at most 65535 UTF-8 bytes (the name field is 16 bits).
 */
function pathProblem(path: string): string | null {
  if (path.length === 0) return "is empty";
  if (path.startsWith("/") || path.endsWith("/")) return "starts or ends with /";
  if (path.includes("\\")) return "holds a backslash";
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..")
      return "has an empty, . or .. segment";
  }
  for (let i = 0; i < path.length; i++) {
    const unit = path.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = path.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return "holds a lone surrogate";
      i++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return "holds a lone surrogate";
    }
  }
  if (utf8.encode(path).length > MAX16) return "is longer than 65535 UTF-8 bytes";
  return null;
}

/** 0 for the root `zarr.json`, 1 for every other `zarr.json`, 2 for every other object. */
function rank(path: string): number {
  if (path === ROOT) return 0;
  return path.endsWith(`/${ROOT}`) ? 1 : 2;
}

function depth(path: string): number {
  let n = 0;
  for (let i = 0; i < path.length; i++) if (path.charCodeAt(i) === 0x2f) n++;
  return n;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] as number) - (b[i] as number);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

/** The rule's order of two distinct entries, by path and its UTF-8 bytes. */
function compareEntries(
  a: { path: string; name: Uint8Array },
  b: { path: string; name: Uint8Array },
): number {
  const ra = rank(a.path);
  const rb = rank(b.path);
  if (ra !== rb) return ra - rb;
  if (ra === 1) {
    const d = depth(a.path) - depth(b.path);
    if (d !== 0) return d;
  }
  return compareBytes(a.name, b.name);
}

/**
 * The archive comment for a store's root `zarr.json`: the canonical JSON of
 * `{"biosig-zarr":{"format":F,"format_version":V}}` with `F` the root's `attributes.format` (text) and `V`
 * its `attributes.format_version` (a non-negative integer).
 * The root is read as Internet JSON (I-JSON, RFC 7493), so a duplicate member is refused, not resolved.
 */
export function bzxComment(rootZarrJson: Uint8Array): string {
  let text: string;
  try {
    text = utf8Strict.decode(rootZarrJson);
  } catch {
    throw new BzxError("root_format", "the root zarr.json is not UTF-8");
  }
  const read = readIJson(text);
  if (!read.ok)
    throw new BzxError("root_format", `the root zarr.json is not I-JSON (${read.reason})`);
  const root = read.value;
  const attributes =
    typeof root === "object" && root !== null && !Array.isArray(root)
      ? (root as Record<string, unknown>).attributes
      : undefined;
  if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)) {
    throw new BzxError("root_format", "the root zarr.json has no attributes object");
  }
  const { format, format_version } = attributes as Record<string, unknown>;
  return commentText(format, format_version, "root_format");
}

function commentText(format: unknown, version: unknown, refusal: BzxRefusal): string {
  if (typeof format !== "string" || format.length === 0) {
    throw new BzxError(refusal, "format is not a non-empty text");
  }
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
    throw new BzxError(refusal, "format_version is not a non-negative integer");
  }
  try {
    return canonicalJson({ "biosig-zarr": { format, format_version: version } });
  } catch (err) {
    throw new BzxError(refusal, `format is not canonical JSON text (${(err as Error).message})`);
  }
}

/**
 * The `.bzx` bytes of a directory-form store, by ADR 0176 decision 6.
 * The entries may come in any order; a path the rule cannot name, two entries with one path, or a store
 * without a root `zarr.json` stating its format and version throw a `BzxError`.
 */
export function packBzx(entries: readonly BzxEntry[]): Uint8Array {
  const seen = new Set<string>();
  const items = entries.map((entry) => {
    const problem = pathProblem(entry.path);
    if (problem !== null) throw new BzxError("path", `${JSON.stringify(entry.path)} ${problem}`);
    if (seen.has(entry.path)) {
      throw new BzxError("duplicate_path", `${JSON.stringify(entry.path)} is given twice`);
    }
    seen.add(entry.path);
    if (!(entry.bytes instanceof Uint8Array)) {
      throw new BzxError("path", `${JSON.stringify(entry.path)} has no bytes`);
    }
    return { path: entry.path, name: utf8.encode(entry.path), bytes: entry.bytes };
  });
  const root = items.find((item) => item.path === ROOT);
  if (root === undefined) throw new BzxError("no_root", "the store has no root zarr.json");
  const comment = utf8.encode(bzxComment(root.bytes));
  items.sort(compareEntries);

  let localBytes = 0;
  let centralBytes = 0;
  for (const item of items) {
    localBytes += BZX_LOCAL_HEADER_BYTES + item.name.length + item.bytes.length;
    centralBytes += CENTRAL_FIXED + item.name.length + CENTRAL_ZIP64_EXTRA;
  }
  const total =
    localBytes + centralBytes + ZIP64_END_BYTES + ZIP64_LOCATOR_BYTES + END_FIXED + comment.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  const u16 = (at: number, v: number) => view.setUint16(at, v, true);
  const u32 = (at: number, v: number) => view.setUint32(at, v, true);
  const u64 = (at: number, v: number) => view.setBigUint64(at, BigInt(v), true);

  const offsets: number[] = [];
  const crcs: number[] = [];
  let at = 0;
  for (const item of items) {
    const crc = crc32(item.bytes);
    offsets.push(at);
    crcs.push(crc);
    u32(at, SIG_LOCAL);
    u16(at + 4, BZX_ZIP_VERSION);
    u16(at + 6, FLAG_UTF8);
    u16(at + 8, 0);
    u16(at + 10, DOS_TIME);
    u16(at + 12, DOS_DATE);
    u32(at + 14, crc);
    u32(at + 18, MAX32);
    u32(at + 22, MAX32);
    u16(at + 26, item.name.length);
    u16(at + 28, LOCAL_ZIP64_EXTRA);
    out.set(item.name, at + 30);
    const extra = at + 30 + item.name.length;
    u16(extra, ZIP64_TAG);
    u16(extra + 2, 16);
    u64(extra + 4, item.bytes.length);
    u64(extra + 12, item.bytes.length);
    out.set(item.bytes, extra + LOCAL_ZIP64_EXTRA);
    at = extra + LOCAL_ZIP64_EXTRA + item.bytes.length;
  }

  const centralOffset = at;
  items.forEach((item, index) => {
    u32(at, SIG_CENTRAL);
    u16(at + 4, BZX_ZIP_VERSION);
    u16(at + 6, BZX_ZIP_VERSION);
    u16(at + 8, FLAG_UTF8);
    u16(at + 10, 0);
    u16(at + 12, DOS_TIME);
    u16(at + 14, DOS_DATE);
    u32(at + 16, crcs[index] as number);
    u32(at + 20, MAX32);
    u32(at + 24, MAX32);
    u16(at + 28, item.name.length);
    u16(at + 30, CENTRAL_ZIP64_EXTRA);
    u16(at + 32, 0);
    u16(at + 34, 0);
    u16(at + 36, 0);
    u32(at + 38, 0);
    u32(at + 42, MAX32);
    out.set(item.name, at + CENTRAL_FIXED);
    const extra = at + CENTRAL_FIXED + item.name.length;
    u16(extra, ZIP64_TAG);
    u16(extra + 2, 24);
    u64(extra + 4, item.bytes.length);
    u64(extra + 12, item.bytes.length);
    u64(extra + 20, offsets[index] as number);
    at = extra + CENTRAL_ZIP64_EXTRA;
  });
  const centralSize = at - centralOffset;

  const zip64End = at;
  u32(at, SIG_ZIP64_END);
  u64(at + 4, ZIP64_END_BYTES - 12);
  u16(at + 12, BZX_ZIP_VERSION);
  u16(at + 14, BZX_ZIP_VERSION);
  u32(at + 16, 0);
  u32(at + 20, 0);
  u64(at + 24, items.length);
  u64(at + 32, items.length);
  u64(at + 40, centralSize);
  u64(at + 48, centralOffset);
  at += ZIP64_END_BYTES;

  u32(at, SIG_ZIP64_LOCATOR);
  u32(at + 4, 0);
  u64(at + 8, zip64End);
  u32(at + 16, 1);
  at += ZIP64_LOCATOR_BYTES;

  u32(at, SIG_END);
  u16(at + 4, 0);
  u16(at + 6, 0);
  u16(at + 8, MAX16);
  u16(at + 10, MAX16);
  u32(at + 12, MAX32);
  u32(at + 16, MAX32);
  u16(at + 20, comment.length);
  out.set(comment, at + END_FIXED);
  return out;
}

/**
 * The entries of a `.bzx` and its comment, read from the end records and the central directory only,
 * never from a local header.
 * Every field the rule fixes is checked, and an archive outside the rule throws a `BzxError`:
 * `encrypted` for an encrypted entry, `data_descriptor` for one written with a data descriptor,
 * `version` for a version other than `0x002D`, `field` for any other fixed field, `layout` when the
 * entries do not lie back to back from byte 0 up to the central directory, `order` when they are not in
 * the rule's order, `comment` for a comment that is not the rule's, and `not_bzx` when the end records
 * are missing or inconsistent.
 */
export function readBzxDirectory(bytes: Uint8Array): BzxDirectory {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = bytes.length;
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number, what: string) => {
    const v = view.getBigUint64(at, true);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new BzxError("not_bzx", `${what} is too large`);
    return Number(v);
  };
  const minimum = ZIP64_END_BYTES + ZIP64_LOCATOR_BYTES + END_FIXED;
  if (length < minimum) throw new BzxError("not_bzx", "the file is shorter than its end records");

  // The end record is the one that ends exactly at the end of the file; its comment is canonical JSON,
  // which escapes every control character, so it cannot hold the end record's signature.
  let end = -1;
  for (let at = length - END_FIXED; at >= Math.max(0, length - END_FIXED - MAX16); at--) {
    if (u32(at) === SIG_END && at + END_FIXED + u16(at + 20) === length) {
      end = at;
      break;
    }
  }
  if (end < ZIP64_END_BYTES + ZIP64_LOCATOR_BYTES) {
    throw new BzxError("not_bzx", "no end of central directory record ends the file");
  }
  if (
    u16(end + 4) !== 0 ||
    u16(end + 6) !== 0 ||
    u16(end + 8) !== MAX16 ||
    u16(end + 10) !== MAX16 ||
    u32(end + 12) !== MAX32 ||
    u32(end + 16) !== MAX32
  ) {
    throw new BzxError("field", "the end of central directory record is not the rule's");
  }

  const locator = end - ZIP64_LOCATOR_BYTES;
  if (u32(locator) !== SIG_ZIP64_LOCATOR) throw new BzxError("not_bzx", "no ZIP64 locator");
  const zip64End = locator - ZIP64_END_BYTES;
  if (u32(locator + 4) !== 0 || u32(locator + 16) !== 1) {
    throw new BzxError("field", "the ZIP64 locator names more than one disk");
  }
  if (u64(locator + 8, "the ZIP64 end record's offset") !== zip64End) {
    throw new BzxError("layout", "the ZIP64 end record does not lie just before its locator");
  }
  if (u32(zip64End) !== SIG_ZIP64_END) throw new BzxError("not_bzx", "no ZIP64 end record");
  if (u64(zip64End + 4, "the ZIP64 end record's size") !== ZIP64_END_BYTES - 12) {
    throw new BzxError("field", "the ZIP64 end record has extensible data");
  }
  if (u16(zip64End + 12) !== BZX_ZIP_VERSION || u16(zip64End + 14) !== BZX_ZIP_VERSION) {
    throw new BzxError("version", "the ZIP64 end record's versions are not 0x002D");
  }
  if (u32(zip64End + 16) !== 0 || u32(zip64End + 20) !== 0) {
    throw new BzxError("field", "the ZIP64 end record names a disk other than 0");
  }
  const count = u64(zip64End + 24, "the entry count");
  if (u64(zip64End + 32, "the entry count") !== count) {
    throw new BzxError("field", "the ZIP64 end record's two counts differ");
  }
  const centralSize = u64(zip64End + 40, "the central directory's size");
  const centralOffset = u64(zip64End + 48, "the central directory's offset");
  if (centralOffset + centralSize !== zip64End) {
    throw new BzxError("layout", "the central directory does not end at the ZIP64 end record");
  }
  if (count === 0) throw new BzxError("no_root", "the archive has no entry");

  const entries: BzxDirectoryEntry[] = [];
  const names: Uint8Array[] = [];
  let at = centralOffset;
  let expectedOffset = 0;
  for (let index = 0; index < count; index++) {
    if (at + CENTRAL_FIXED > zip64End || u32(at) !== SIG_CENTRAL) {
      throw new BzxError("not_bzx", `central directory record ${index} is missing`);
    }
    const flags = u16(at + 8);
    if (flags & FLAG_ENCRYPTED) throw new BzxError("encrypted", `entry ${index} is encrypted`);
    if (flags & FLAG_DATA_DESCRIPTOR) {
      throw new BzxError("data_descriptor", `entry ${index} has a data descriptor`);
    }
    if (u16(at + 4) !== BZX_ZIP_VERSION || u16(at + 6) !== BZX_ZIP_VERSION) {
      throw new BzxError("version", `entry ${index}'s versions are not 0x002D`);
    }
    if (
      flags !== FLAG_UTF8 ||
      u16(at + 10) !== 0 ||
      u16(at + 12) !== DOS_TIME ||
      u16(at + 14) !== DOS_DATE ||
      u32(at + 20) !== MAX32 ||
      u32(at + 24) !== MAX32 ||
      u16(at + 30) !== CENTRAL_ZIP64_EXTRA ||
      u16(at + 32) !== 0 ||
      u16(at + 34) !== 0 ||
      u16(at + 36) !== 0 ||
      u32(at + 38) !== 0 ||
      u32(at + 42) !== MAX32
    ) {
      throw new BzxError("field", `entry ${index}'s central directory record is not the rule's`);
    }
    const nameLength = u16(at + 28);
    const extra = at + CENTRAL_FIXED + nameLength;
    if (extra + CENTRAL_ZIP64_EXTRA > zip64End) {
      throw new BzxError("layout", `entry ${index}'s record runs past the central directory`);
    }
    if (u16(extra) !== ZIP64_TAG || u16(extra + 2) !== 24) {
      throw new BzxError("field", `entry ${index}'s extra field is not the 28-byte ZIP64 field`);
    }
    const nameBytes = bytes.subarray(at + CENTRAL_FIXED, extra);
    let name: string;
    try {
      name = utf8Strict.decode(nameBytes);
    } catch {
      throw new BzxError("path", `entry ${index}'s name is not UTF-8`);
    }
    const problem = pathProblem(name);
    if (problem !== null) throw new BzxError("path", `${JSON.stringify(name)} ${problem}`);
    const size = u64(extra + 4, "an entry's size");
    if (u64(extra + 12, "an entry's size") !== size) {
      throw new BzxError("field", `entry ${index} is compressed`);
    }
    const localHeaderOffset = u64(extra + 20, "an entry's offset");
    if (localHeaderOffset !== expectedOffset) {
      throw new BzxError("layout", `entry ${index} does not follow the one before it`);
    }
    const dataOffset = localHeaderOffset + BZX_LOCAL_HEADER_BYTES + nameLength;
    expectedOffset = dataOffset + size;
    if (index > 0) {
      const previous = entries[index - 1] as BzxDirectoryEntry;
      const order = compareEntries(
        { path: previous.name, name: names[index - 1] as Uint8Array },
        { path: name, name: nameBytes },
      );
      if (order >= 0) throw new BzxError("order", `${JSON.stringify(name)} is out of order`);
    } else if (name !== ROOT) {
      throw new BzxError("order", "the first entry is not the root zarr.json");
    }
    entries.push({ name, size, crc32: u32(at + 16), localHeaderOffset, dataOffset });
    names.push(nameBytes);
    at = extra + CENTRAL_ZIP64_EXTRA;
  }
  if (at !== zip64End)
    throw new BzxError("layout", "the central directory has bytes after its records");
  if (expectedOffset !== centralOffset) {
    throw new BzxError("layout", "the last entry does not end at the central directory");
  }

  let comment: string;
  try {
    comment = utf8Strict.decode(bytes.subarray(end + END_FIXED));
  } catch {
    throw new BzxError("comment", "the comment is not UTF-8");
  }
  const read = readIJson(comment);
  const outer = read.ok ? read.value : null;
  const inner =
    typeof outer === "object" && outer !== null && !Array.isArray(outer)
      ? (outer as Record<string, unknown>)["biosig-zarr"]
      : undefined;
  if (typeof inner !== "object" || inner === null || Array.isArray(inner)) {
    throw new BzxError("comment", "the comment is not a biosig-zarr object");
  }
  const { format, format_version } = inner as Record<string, unknown>;
  if (commentText(format, format_version, "comment") !== comment) {
    throw new BzxError("comment", "the comment is not the rule's canonical text");
  }
  return {
    entries,
    format: format as string,
    formatVersion: format_version as number,
    centralDirectoryOffset: centralOffset,
    centralDirectorySize: centralSize,
  };
}
