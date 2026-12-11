/**
 * NEMAR's packing rule for a biosig-zarr store as a `.bzx` (ADR 0176 decision 6), held to
 * `shared/contract/bzx-pack-vectors.json`: every fixture store packs to its vector's SHA-256 in any input
 * order, `readBzxDirectory` finds each entry's data at its local header's offset plus 50 plus its name's
 * length without reading a local header, the comment states the store's format and version, and an
 * archive outside the rule is refused. Never change a vector to make code pass.
 *
 * A second implementation checks the vectors: one `uv run --no-project --python 3.12 python -I -c
 * HARNESS` call packs every fixture with its own standard-library packer and lists the TypeScript
 * packer's bytes with Python's `zipfile`, which must find the same entries, CRC-32s, offsets and bytes.
 * That suite is skipped on a machine without `uv` and FAILS where `NEMAR_REQUIRE_SCRUB_TOOLS=1` (CI's
 * `unit-pure-shard` job sets it and installs `uv`). Needs network when `uv` has no Python 3.12.
 *
 * Real code, no mocks: the module is pure, so every test calls it.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BZX_LOCAL_HEADER_BYTES,
  type BzxEntry,
  BzxError,
  type BzxRefusal,
  crc32,
  packBzx,
  readBzxDirectory,
} from "../shared/contract/bzx-pack.js";
import { toolOrFail } from "./scrub/helpers/require-tools";

const CONTRACT = join(import.meta.dir, "../shared/contract");
const VECTORS_PATH = join(CONTRACT, "bzx-pack-vectors.json");

interface Vector {
  name: string;
  fixture: string;
  fixture_sha256: string;
  comment: string;
  entries: Array<{
    name: string;
    size: number;
    crc32: number;
    local_header_offset: number;
    data_offset: number;
  }>;
  central_directory_offset: number;
  central_directory_size: number;
  bzx_size: number;
  bzx_sha256: string;
}

const FILE = JSON.parse(readFileSync(VECTORS_PATH, "utf8")) as {
  format: string;
  note: string;
  rule: string;
  media_type: string;
  vectors: Vector[];
};

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const utf8 = new TextEncoder();

/** A fixture store's raw file and its entries in the file's own order. */
function fixture(vector: Vector): { raw: Uint8Array; entries: BzxEntry[] } {
  const raw = new Uint8Array(readFileSync(join(CONTRACT, vector.fixture)));
  const parsed = JSON.parse(new TextDecoder().decode(raw)) as {
    format: string;
    entries: Array<{ path: string; text?: string; base64?: string }>;
  };
  expect(parsed.format).toBe("nemar.bzx-pack-fixture.v1");
  const entries = parsed.entries.map((entry) => ({
    path: entry.path,
    bytes:
      entry.text !== undefined
        ? utf8.encode(entry.text)
        : new Uint8Array(Buffer.from(entry.base64 ?? "", "base64")),
  }));
  return { raw, entries };
}

/** A fixed permutation, so a failure reproduces. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

function refusalOf(call: () => unknown): BzxRefusal | "none" | "other" {
  try {
    call();
    return "none";
  } catch (err) {
    return err instanceof BzxError ? err.refusal : "other";
  }
}

const packed = (vector: Vector): Uint8Array => packBzx(fixture(vector).entries);
const minimal = FILE.vectors[0] as Vector;

/** The offset of entry `index`'s central directory record. */
function centralRecord(bytes: Uint8Array, index: number): number {
  const directory = readBzxDirectory(bytes);
  let at = directory.centralDirectoryOffset;
  for (let i = 0; i < index; i++) at += 46 + utf8.encode(directory.entries[i]?.name).length + 28;
  return at;
}

function edited(bytes: Uint8Array, edit: (view: DataView) => void): Uint8Array {
  const copy = bytes.slice();
  edit(new DataView(copy.buffer));
  return copy;
}

describe("the vectors file", () => {
  test("names its format and rule and says a vector is never changed to make code pass", () => {
    expect(FILE.format).toBe("nemar.bzx-pack-vectors.v1");
    expect(FILE.rule).toBe("ADR 0176 decision 6");
    expect(FILE.media_type).toBe("application/zip");
    expect(FILE.note).toContain("Never change a vector to make code pass");
  });

  test("holds the four stores the card asks for, each fixture at its SHA-256", () => {
    expect(FILE.vectors.map((v) => v.fixture)).toEqual([
      "bzx-pack-fixtures/minimal.json",
      "bzx-pack-fixtures/nested.json",
      "bzx-pack-fixtures/non-ascii.json",
      "bzx-pack-fixtures/empty-data.json",
    ]);
    for (const vector of FILE.vectors)
      expect(sha256(fixture(vector).raw)).toBe(vector.fixture_sha256);
    expect(FILE.vectors[3]?.entries.filter((e) => e.size === 0).length).toBe(2);
    expect(FILE.vectors[3]?.entries.at(-1)?.size).toBe(0);
  });
});

describe("packBzx", () => {
  for (const vector of FILE.vectors) {
    test(`${vector.name}: packs to the vector's SHA-256 and size`, () => {
      const bytes = packed(vector);
      expect(bytes.length).toBe(vector.bzx_size);
      expect(sha256(bytes)).toBe(vector.bzx_sha256);
    });

    test(`${vector.name}: shuffled and reversed input packs to the same bytes`, () => {
      const { entries } = fixture(vector);
      for (const order of [[...entries].reverse(), shuffled(entries, 7), shuffled(entries, 1234)]) {
        expect(sha256(packBzx(order))).toBe(vector.bzx_sha256);
      }
    });

    test(`${vector.name}: changes no byte of an entry`, () => {
      const { entries } = fixture(vector);
      const before = entries.map((e) => e.bytes.slice());
      const bytes = packBzx(entries);
      const directory = readBzxDirectory(bytes);
      entries.forEach((entry, index) => {
        expect(entry.bytes).toEqual(before[index] as Uint8Array);
        const found = directory.entries.find((e) => e.name === entry.path);
        expect(found).toBeDefined();
        if (found === undefined) return;
        expect(bytes.subarray(found.dataOffset, found.dataOffset + found.size)).toEqual(
          entry.bytes,
        );
      });
    });
  }

  test("the CRC-32 is ZIP's", () => {
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(utf8.encode("123456789"))).toBe(0xcbf43926);
  });

  const root = utf8.encode(
    JSON.stringify({
      zarr_format: 3,
      node_type: "group",
      attributes: { format: "f", format_version: 1 },
    }),
  );
  const withRoot = (rootBytes: Uint8Array, ...rest: BzxEntry[]) =>
    refusalOf(() => packBzx([{ path: "zarr.json", bytes: rootBytes }, ...rest]));
  const chunk = (path: string): BzxEntry => ({ path, bytes: new Uint8Array([1]) });

  test("refuses a path the rule cannot name, a duplicate and a store without a root", () => {
    expect(withRoot(root)).toBe("none");
    for (const bad of [
      "",
      "/a",
      "a/",
      "a//b",
      "a/./b",
      "../a",
      "a\\b",
      "a\ud800b",
      "x".repeat(65536),
    ]) {
      expect(withRoot(root, chunk(bad))).toBe("path");
    }
    expect(withRoot(root, chunk("a/c/0"), chunk("a/c/0"))).toBe("duplicate_path");
    expect(refusalOf(() => packBzx([chunk("a/zarr.json")]))).toBe("no_root");
    expect(refusalOf(() => packBzx([]))).toBe("no_root");
  });

  test("refuses a root that does not state its format and integer version", () => {
    const rootOf = (text: string) => withRoot(utf8.encode(text));
    expect(rootOf('{"attributes":{"format":"f","format_version":"1"}}')).toBe("root_format");
    expect(rootOf('{"attributes":{"format":"f","format_version":1.5}}')).toBe("root_format");
    expect(rootOf('{"attributes":{"format":"f","format_version":-1}}')).toBe("root_format");
    expect(rootOf('{"attributes":{"format":"","format_version":1}}')).toBe("root_format");
    expect(rootOf('{"attributes":{"format_version":1}}')).toBe("root_format");
    expect(rootOf('{"format":"f","format_version":1}')).toBe("root_format");
    expect(rootOf('{"attributes":{"format":"f","format":"g","format_version":1}}')).toBe(
      "root_format",
    );
    expect(rootOf("not json")).toBe("root_format");
    expect(withRoot(new Uint8Array([0xff, 0xfe]))).toBe("root_format");
    expect(rootOf('{"attributes":{"format":"f","format_version":2.0}}')).toBe("none");
  });
});

describe("readBzxDirectory", () => {
  for (const vector of FILE.vectors) {
    test(`${vector.name}: answers the vector's entries, each with its data at offset plus 50 plus the name`, () => {
      const bytes = packed(vector);
      const directory = readBzxDirectory(bytes);
      expect(directory.centralDirectoryOffset).toBe(vector.central_directory_offset);
      expect(directory.centralDirectorySize).toBe(vector.central_directory_size);
      expect(
        directory.entries.map((e) => ({
          name: e.name,
          size: e.size,
          crc32: e.crc32,
          local_header_offset: e.localHeaderOffset,
          data_offset: e.dataOffset,
        })),
      ).toEqual(vector.entries);
      const { entries } = fixture(vector);
      for (const entry of directory.entries) {
        const name = utf8.encode(entry.name);
        expect(entry.dataOffset).toBe(
          entry.localHeaderOffset + BZX_LOCAL_HEADER_BYTES + name.length,
        );
        // The local header itself, read here and never by the reader: the name at 30 and a 20-byte extra.
        const view = new DataView(bytes.buffer, bytes.byteOffset);
        expect(view.getUint32(entry.localHeaderOffset, true)).toBe(0x04034b50);
        expect(view.getUint16(entry.localHeaderOffset + 28, true)).toBe(20);
        expect(
          bytes.subarray(entry.localHeaderOffset + 30, entry.localHeaderOffset + 30 + name.length),
        ).toEqual(name);
        const data = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.size);
        expect(data).toEqual(entries.find((e) => e.path === entry.name)?.bytes as Uint8Array);
        expect(crc32(data)).toBe(entry.crc32);
      }
    });

    test(`${vector.name}: the comment parses as the store's format and version`, () => {
      const bytes = packed(vector);
      const directory = readBzxDirectory(bytes);
      const rootBytes = fixture(vector).entries.find((e) => e.path === "zarr.json")?.bytes;
      const attributes = (
        JSON.parse(new TextDecoder().decode(rootBytes)) as {
          attributes: { format: string; format_version: number };
        }
      ).attributes;
      expect(directory.format).toBe(attributes.format);
      expect(directory.formatVersion).toBe(attributes.format_version);
      const comment = new TextDecoder().decode(
        bytes.subarray(bytes.length - utf8.encode(vector.comment).length),
      );
      expect(comment).toBe(vector.comment);
      expect(JSON.parse(comment)).toEqual({
        "biosig-zarr": { format: attributes.format, format_version: attributes.format_version },
      });
    });
  }

  test("never reads a local header: a broken local signature still reads", () => {
    const bytes = edited(packed(minimal), (v) => v.setUint32(0, 0, true));
    expect(readBzxDirectory(bytes).entries.length).toBe(minimal.entries.length);
  });

  test("refuses an encrypted entry, a data descriptor and a version other than 0x002D", () => {
    const bytes = packed(minimal);
    const second = centralRecord(bytes, 1);
    const flag = (bit: number) => edited(bytes, (v) => v.setUint16(second + 8, 0x0800 | bit, true));
    expect(refusalOf(() => readBzxDirectory(flag(0x0001)))).toBe("encrypted");
    expect(refusalOf(() => readBzxDirectory(flag(0x0040)))).toBe("field");
    expect(refusalOf(() => readBzxDirectory(flag(0x0008)))).toBe("data_descriptor");
    const madeBy = edited(bytes, (v) => v.setUint16(second + 4, 0x0314, true));
    const needed = edited(bytes, (v) => v.setUint16(second + 6, 0x0014, true));
    expect(refusalOf(() => readBzxDirectory(madeBy))).toBe("version");
    expect(refusalOf(() => readBzxDirectory(needed))).toBe("version");
    const zip64End = minimal.central_directory_offset + minimal.central_directory_size;
    const endVersion = edited(bytes, (v) => v.setUint16(zip64End + 12, 0x002e, true));
    expect(refusalOf(() => readBzxDirectory(endVersion))).toBe("version");
  });

  test("refuses every other field outside the rule", () => {
    const bytes = packed(minimal);
    const first = centralRecord(bytes, 0);
    const end = bytes.length - 22 - utf8.encode(minimal.comment).length;
    const cases: Array<[string, (v: DataView) => void, BzxRefusal]> = [
      ["no UTF-8 flag", (v) => v.setUint16(first + 8, 0, true), "field"],
      ["deflated", (v) => v.setUint16(first + 10, 8, true), "field"],
      ["a time", (v) => v.setUint16(first + 12, 1, true), "field"],
      ["a date", (v) => v.setUint16(first + 14, 0x0022, true), "field"],
      ["a 32-bit size", (v) => v.setUint32(first + 24, 5, true), "field"],
      ["an entry comment length", (v) => v.setUint16(first + 32, 1, true), "field"],
      ["a disk number", (v) => v.setUint16(first + 34, 1, true), "field"],
      ["an external attribute", (v) => v.setUint32(first + 38, 0x81a40000, true), "field"],
      ["a 32-bit offset", (v) => v.setUint32(first + 42, 0, true), "field"],
      ["an extended timestamp tag", (v) => v.setUint16(first + 46 + 9, 0x5455, true), "field"],
      ["a compressed size", (v) => v.setBigUint64(first + 46 + 9 + 12, 1n, true), "field"],
      [
        "a moved offset",
        (v) => v.setBigUint64(centralRecord(bytes, 1) + 46 + 19 + 20, 1n, true),
        "layout",
      ],
      ["end record counts", (v) => v.setUint16(end + 8, 5, true), "field"],
      ["end record offset", (v) => v.setUint32(end + 16, 0, true), "field"],
      ["two disks", (v) => v.setUint32(end - 20 + 16, 2, true), "field"],
      ["ZIP64 counts that differ", (v) => v.setBigUint64(end - 76 + 32, 9n, true), "field"],
      ["extensible data", (v) => v.setBigUint64(end - 76 + 4, 45n, true), "field"],
      ["no locator", (v) => v.setUint32(end - 20, 0, true), "not_bzx"],
    ];
    for (const [what, edit, refusal] of cases) {
      expect({ what, refusal: refusalOf(() => readBzxDirectory(edited(bytes, edit))) }).toEqual({
        what,
        refusal,
      });
    }
  });

  test("refuses an entry out of the rule's order", () => {
    // Swap the two chunk names of equal length in the central directory, and in the local headers so
    // the archive is otherwise a consistent ZIP: c/0/0 now follows c/1/0.
    const bytes = packed(minimal).slice();
    const a = utf8.encode("eeg_250hz/0/c/0/0");
    const b = utf8.encode("eeg_250hz/0/c/1/0");
    for (const [index, name] of [
      [3, b],
      [4, a],
    ] as const) {
      bytes.set(name, centralRecord(packed(minimal), index) + 46);
      bytes.set(name, (minimal.entries[index]?.local_header_offset as number) + 30);
    }
    expect(refusalOf(() => readBzxDirectory(bytes))).toBe("order");
  });

  test("refuses a comment that is not the rule's canonical text, and a cut or padded file", () => {
    const bytes = packed(minimal);
    const comment = utf8.encode(minimal.comment);
    const swapped = utf8.encode('{"biosig-zarr":{"format_version":2,"format":"biosigio-zarr"}}');
    expect(swapped.length).toBe(comment.length);
    const reordered = bytes.slice();
    reordered.set(swapped, bytes.length - comment.length);
    expect(refusalOf(() => readBzxDirectory(reordered))).toBe("comment");
    const padded = new Uint8Array(bytes.length + 1);
    padded.set(bytes);
    expect(refusalOf(() => readBzxDirectory(padded))).toBe("not_bzx");
    expect(refusalOf(() => readBzxDirectory(bytes.subarray(0, bytes.length - 1)))).toBe("not_bzx");
    expect(refusalOf(() => readBzxDirectory(new Uint8Array(40)))).toBe("not_bzx");
  });
});

/**
 * The second implementation: a packer of its own from the rule's text with `struct` and `zlib`, and
 * Python's `zipfile` reading the TypeScript packer's bytes (sent on stdin as base64).
 * `String.raw` keeps the Python backslashes as written.
 */
const HARNESS = String.raw`
import base64, hashlib, io, json, os, struct, sys, zipfile, zlib

vectors_path = sys.argv[1]
with open(vectors_path, encoding="utf-8") as handle:
    vectors = json.load(handle)["vectors"]
archives = json.load(sys.stdin)

def order_key(path):
    name = path.encode("utf-8")
    if path == "zarr.json":
        return (0, 0, name)
    if path.endswith("/zarr.json"):
        return (1, path.count("/"), name)
    return (2, 0, name)

def pack(entries, comment):
    local = bytearray()
    central = bytearray()
    paths = sorted(entries, key=order_key)
    for path in paths:
        name = path.encode("utf-8")
        data = entries[path]
        crc = zlib.crc32(data) & 0xFFFFFFFF
        offset = len(local)
        local += struct.pack("<IHHHHHIIIHH", 0x04034B50, 0x2D, 0x800, 0, 0, 0x21, crc,
                             0xFFFFFFFF, 0xFFFFFFFF, len(name), 20)
        local += name + struct.pack("<HHQQ", 1, 16, len(data), len(data)) + data
        central += struct.pack("<IHHHHHHIIIHHHHHII", 0x02014B50, 0x2D, 0x2D, 0x800, 0, 0, 0x21, crc,
                               0xFFFFFFFF, 0xFFFFFFFF, len(name), 28, 0, 0, 0, 0, 0xFFFFFFFF)
        central += name + struct.pack("<HHQQQ", 1, 24, len(data), len(data), offset)
    count = len(paths)
    zip64_end = len(local) + len(central)
    tail = struct.pack("<IQHHIIQQQQ", 0x06064B50, 44, 0x2D, 0x2D, 0, 0, count, count,
                       len(central), len(local))
    tail += struct.pack("<IIQI", 0x07064B50, 0, zip64_end, 1)
    text = comment.encode("utf-8")
    tail += struct.pack("<IHHHHIIH", 0x06054B50, 0, 0, 0xFFFF, 0xFFFF, 0xFFFFFFFF, 0xFFFFFFFF, len(text))
    return bytes(local + central + tail + text)

answers = []
for vector, archive in zip(vectors, archives):
    path = os.path.join(os.path.dirname(vectors_path), vector["fixture"])
    with open(path, "rb") as handle:
        store = json.loads(handle.read().decode("utf-8"))
    entries = {}
    for entry in store["entries"]:
        entries[entry["path"]] = (entry["text"].encode("utf-8") if "text" in entry
                                  else base64.b64decode(entry["base64"]))
    attributes = json.loads(entries["zarr.json"])["attributes"]
    comment = json.dumps({"biosig-zarr": {"format": attributes["format"],
                                          "format_version": attributes["format_version"]}},
                         separators=(",", ":"), sort_keys=True, ensure_ascii=False)
    own = pack(entries, comment)
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(archive))) as zf:
        listing = [{
            "name": info.filename, "crc32": info.CRC, "size": info.file_size,
            "compress_size": info.compress_size, "compress_type": info.compress_type,
            "flag_bits": info.flag_bits, "header_offset": info.header_offset,
            "create_version": info.create_version, "extract_version": info.extract_version,
            "create_system": info.create_system, "date_time": list(info.date_time),
            "external_attr": info.external_attr, "internal_attr": info.internal_attr,
        } for info in zf.infolist()]
        same_bytes = all(zf.read(info) == entries[info.filename] for info in zf.infolist())
        answers.append({
            "own_sha256": hashlib.sha256(own).hexdigest(), "own_size": len(own),
            "listing": listing, "same_bytes": same_bytes,
            "names": sorted(entries) == sorted(i["name"] for i in listing),
            "testzip": zf.testzip(), "comment": zf.comment.decode("utf-8"),
        })
print(json.dumps(answers))
`;

const uvAvailable = toolOrFail("uv", spawnSync("uv", ["--version"]).status === 0);

describe.skipIf(!uvAvailable)("a second implementation in Python", () => {
  let python: Array<{
    own_sha256: string;
    own_size: number;
    listing: Array<Record<string, unknown>>;
    same_bytes: boolean;
    names: boolean;
    testzip: string | null;
    comment: string;
  }>;

  beforeAll(() => {
    const input = JSON.stringify(
      FILE.vectors.map((v) => Buffer.from(packed(v)).toString("base64")),
    );
    const run = spawnSync(
      "uv",
      ["run", "--no-project", "--python", "3.12", "python", "-I", "-c", HARNESS, VECTORS_PATH],
      { input, encoding: "utf8", timeout: 300_000 },
    );
    if (run.status !== 0) {
      throw new Error(`the Python harness failed (status ${run.status}): ${run.stderr}`);
    }
    python = JSON.parse(run.stdout);
  }, 310_000);

  FILE.vectors.forEach((vector, index) => {
    test(`${vector.name}: Python's own packer gives the vector's bytes`, () => {
      expect(python[index]?.own_sha256).toBe(vector.bzx_sha256);
      expect(python[index]?.own_size).toBe(vector.bzx_size);
    });

    test(`${vector.name}: Python's zipfile lists the same entries, CRC-32s, offsets and bytes`, () => {
      const answer = python[index];
      expect(answer?.names).toBe(true);
      expect(answer?.same_bytes).toBe(true);
      expect(answer?.testzip).toBeNull();
      expect(answer?.comment).toBe(vector.comment);
      expect(answer?.listing).toEqual(
        vector.entries.map((e) => ({
          name: e.name,
          crc32: e.crc32,
          size: e.size,
          compress_size: e.size,
          compress_type: 0,
          flag_bits: 0x0800,
          header_offset: e.local_header_offset,
          create_version: 45,
          extract_version: 45,
          create_system: 0,
          date_time: [1980, 1, 1, 0, 0, 0],
          external_attr: 0,
          internal_attr: 0,
        })),
      );
    });
  });
});
