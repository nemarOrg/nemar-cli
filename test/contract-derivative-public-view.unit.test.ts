/**
 * The public view of a derivative (plan derivative-store-direct, card D6): which product files carry
 * runner hardware facts or the full digest of a file that does, and how their public copies are
 * made, held over the recipes' real products.
 * The products in `test/fixtures/derivative-public-view/` are nemar-process's own, byte for byte (its
 * README names the commit), and `public/` there holds the public copies an independent Python
 * implementation writes with the recipes' JSON settings (`generate_public.py`), so a public copy that
 * changes any other byte fails here.
 *
 * Real code, no mocks: the module is pure, so every test calls it.
 *
 * CI TIER: unit-pure. Offline: it reads the fixtures from disk.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import {
  FULL_DESCRIPTION_FORMAT,
  PRIVATE_FULL_FILES,
  PUBLIC_COPY_PASSES,
  PUBLIC_DESCRIPTION_FORMAT,
  PUBLIC_GENERATED_BY,
  PUBLIC_REDACTED_COLUMNS,
  PUBLIC_REDACTED_KEYS,
  PUBLIC_REDACTED_PARENTED,
  type PublicCopy,
  PublicViewError,
  isPrivateFull,
  publicCopies,
  publicDescription,
  publicDescriptionText,
  redactJson,
  redactProductFile,
  redactTsv,
  rewriteDigests,
} from "../shared/contract/derivative-public-view.js";

const FIXTURES = join(import.meta.dir, "fixtures", "derivative-public-view");
const PRODUCTS = ["nemar-ica", "nemar-floor"] as const;
const KEYS = new Set<string>(PUBLIC_REDACTED_KEYS);
const PARENTED = new Set(PUBLIC_REDACTED_PARENTED.map((p) => `${p.parent}.${p.member}`));
const COLUMNS = new Set<string>(PUBLIC_REDACTED_COLUMNS);
const HEX64 = /[0-9a-f]{64}/g;
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The error code a call throws, or "accepted". */
async function codeOf(call: () => unknown): Promise<string> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(PublicViewError);
    return (error as PublicViewError).code;
  }
  return "accepted";
}

function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

/**
 * Every member of a JSON value, at any depth, as its name and as `parent.name` (the parent being the
 * member whose value holds it): an independent walk over `JSON.parse`.
 */
function memberNames(value: unknown, parent: string | null = null, into = new Set<string>()) {
  if (Array.isArray(value)) for (const item of value) memberNames(item, null, into);
  else if (typeof value === "object" && value !== null) {
    for (const [name, inner] of Object.entries(value)) {
      into.add(name);
      if (parent !== null) into.add(`${parent}.${name}`);
      // an embedded table's columns, as `{name}_table.columns[{column}]`
      const columns = (inner as { columns?: unknown } | null)?.columns;
      if (name.endsWith("_table") && Array.isArray(columns)) {
        for (const column of columns) into.add(`${name}.columns[${column}]`);
      }
      memberNames(inner, name, into);
    }
  }
  return into;
}

function strip(value: unknown, parent: string | null = null): unknown {
  if (Array.isArray(value)) return value.map((item) => strip(item));
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = Object.fromEntries(
      Object.entries(value)
        .filter(([name]) => !KEYS.has(name) && !PARENTED.has(`${parent}.${name}`))
        .map(([name, inner]) => [name, strip(inner, name)]),
    );
    for (const [name, inner] of Object.entries(out)) {
      const table = inner as { columns?: unknown };
      if (!name.endsWith("_table") || !Array.isArray(table?.columns)) continue;
      const kept = table.columns.map((c) => !COLUMNS.has(c));
      table.columns = table.columns.filter((_, i) => kept[i]);
      const rows = out[name.slice(0, -"_table".length)];
      if (Array.isArray(rows)) {
        out[name.slice(0, -"_table".length)] = rows.map((row: unknown[]) =>
          row.filter((_, i) => kept[i]),
        );
      }
    }
    return out;
  }
  return value;
}

/** The listed members (a parented one as `parent.member`) or columns a product file holds. */
function listedIn(path: string, bytes: Uint8Array): string[] {
  const text = decode(bytes);
  if (path.endsWith(".json")) {
    return [...memberNames(JSON.parse(text))].filter(
      (n) =>
        KEYS.has(n) || PARENTED.has(n) || COLUMNS.has(n.match(/\.columns\[(.*)\]$/)?.[1] ?? ""),
    );
  }
  if (path.endsWith(".tsv")) {
    return text
      .split("\n")[0]
      .split("\t")
      .filter((n) => COLUMNS.has(n));
  }
  throw new Error(`a product file that is neither JSON nor TSV: ${path}`);
}

const product = PRODUCTS.flatMap((name) =>
  filesUnder(join(FIXTURES, name)).map((path) => ({
    product: name,
    path,
    bytes: new Uint8Array(readFileSync(join(FIXTURES, name, path))),
  })),
);
const ofProduct = (name: string) => product.filter((f) => f.product === name);

/** The redacted copy of a product file of `nemar-ica`, as text. */
function redactedText(path: string): string {
  const file = product.find((f) => f.product === "nemar-ica" && f.path === path);
  if (file === undefined) throw new Error(`no fixture ${path}`);
  return decode(redactJson(file.bytes));
}

const RECORD = "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_signalJourney.json";
const ICA = "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_ica.json";
const DATASET_RECORD = "desc-nemarica_signalJourney.json";
const RECORDINGS = "desc-nemarica_recordings.tsv";
const DATAQUALITY = "desc-nemarica_dataquality.json";

/** The inventory of the real products: every file that holds a listed member or column, and which. */
const THREAD_VARIABLES = [
  "MKL_NUM_THREADS",
  "NUMEXPR_NUM_THREADS",
  "OMP_NUM_THREADS",
  "OPENBLAS_NUM_THREADS",
];
const INVENTORY: Record<string, string[]> = {
  [`nemar-ica/${RECORDINGS}`]: ["record_content_sha256"],
  [`nemar-ica/${DATASET_RECORD}`]: [
    ...THREAD_VARIABLES,
    "allocator_limit_mb",
    "num_threads",
    "parallel.width",
    "recordings_table.columns[record_content_sha256]",
    "threads",
  ],
  [`nemar-ica/${ICA}`]: ["gpu_memory_cap_mb", "gpu_name", "onnxruntime_threads", "threads"],
  [`nemar-ica/${RECORD}`]: [
    ...THREAD_VARIABLES,
    "gpu_allocator_limit_mb",
    "gpu_memory_cap_mb",
    "gpu_name",
    "num_threads",
    "onnxruntime_threads",
    "parallel_width",
    "threads",
  ],
};

/** Which file of the same product names which other file's full digest. */
const DIGEST_REFERENCES: Record<string, string[]> = {
  [`nemar-ica/${DATAQUALITY}`]: [DATASET_RECORD],
  [`nemar-ica/${DATASET_RECORD}`]: ["desc-nemarica_datagate.json", RECORDINGS],
  [`nemar-ica/${ICA}`]: ["sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_asr.json"],
};

function digestReferences(files: typeof product): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const file of files) {
    const held = new Set(decode(file.bytes).match(HEX64) ?? []);
    const named = files
      .filter((other) => other !== file && other.product === file.product)
      .filter((other) => held.has(sha256(other.bytes)))
      .map((other) => other.path);
    if (named.length > 0) found[`${file.product}/${file.path}`] = named.sort();
  }
  return found;
}

describe("the inventory over the real products", () => {
  test("the fixtures hold both products, every file", () => {
    expect(ofProduct("nemar-ica")).toHaveLength(21);
    expect(ofProduct("nemar-floor")).toHaveLength(3);
  });

  test("the listed members and columns found are the inventory, file by file", () => {
    const found: Record<string, string[]> = {};
    for (const file of product) {
      const names = listedIn(file.path, file.bytes);
      if (names.length > 0) found[`${file.product}/${file.path}`] = names.sort();
    }
    expect(found).toEqual(INVENTORY);
  });

  test("every file that holds a listed member or column is private-full", () => {
    for (const file of product) {
      if (listedIn(file.path, file.bytes).length > 0) expect(isPrivateFull(file.path)).toBe(true);
    }
  });

  test("every file that is not private-full holds no listed member or column", () => {
    const publicFull = product.filter((f) => !isPrivateFull(f.path));
    expect(publicFull).toHaveLength(19);
    for (const file of publicFull) expect(listedIn(file.path, file.bytes)).toEqual([]);
  });

  test("the digest references found are the inventory (the per-recording record's aside)", () => {
    const found = digestReferences(product);
    // the per-recording record names every other file of its recording; checked as a whole below
    const record = found[`nemar-ica/${RECORD}`];
    delete found[`nemar-ica/${RECORD}`];
    expect(found).toEqual(DIGEST_REFERENCES);
    expect(record).toContain(ICA);
    expect(record).toHaveLength(16);
  });

  test("no file outside PRIVATE_FULL_FILES holds the full digest of a file inside it", () => {
    const inside = new Set(
      product.filter((f) => isPrivateFull(f.path)).map((f) => sha256(f.bytes)),
    );
    expect(inside.size).toBe(5);
    for (const file of product.filter((f) => !isPrivateFull(f.path))) {
      expect((decode(file.bytes).match(HEX64) ?? []).filter((hex) => inside.has(hex))).toEqual([]);
    }
  });

  test("the patterns are suffixes of the product-relative path", () => {
    expect([...PRIVATE_FULL_FILES]).toEqual([
      "_signalJourney.json",
      "_ica.json",
      "_recordings.tsv",
      "_dataquality.json",
    ]);
    for (const path of [DATASET_RECORD, ICA, RECORD, RECORDINGS, DATAQUALITY]) {
      expect(isPrivateFull(path)).toBe(true);
    }
    expect(isPrivateFull("sub-01/eeg/sub-01_task-rest_desc-nemarfloor_signalJourney.json")).toBe(
      true,
    );
    expect(isPrivateFull("desc-nemarfloor_recordings.tsv")).toBe(true);
    expect(isPrivateFull("desc-nemarica_datagate.json")).toBe(false);
    expect(isPrivateFull("sub-01/eeg/sub-01_desc-nemarica_asr.json")).toBe(false);
    expect(isPrivateFull("sub-01/eeg/sub-01_desc-nemarica_ica.json.bak")).toBe(false);
  });

  test("the lists hold no name twice", () => {
    expect(new Set(PUBLIC_REDACTED_KEYS).size).toBe(PUBLIC_REDACTED_KEYS.length);
    expect(PARENTED.size).toBe(PUBLIC_REDACTED_PARENTED.length);
    expect(new Set(PUBLIC_REDACTED_COLUMNS).size).toBe(PUBLIC_REDACTED_COLUMNS.length);
    expect([...PARENTED]).toEqual(["parallel.width"]);
    expect(KEYS.has("width")).toBe(false);
    expect(KEYS.has("parallel")).toBe(false);
  });
});

describe("redactJson over the real products", () => {
  const hardware = product.filter(
    (f) => f.path.endsWith(".json") && listedIn(f.path, f.bytes).length > 0,
  );

  test("it drops every listed member and keeps everything else", () => {
    expect(hardware.map((f) => f.path).sort()).toEqual([DATASET_RECORD, ICA, RECORD].sort());
    for (const file of hardware) {
      const out = decode(redactJson(file.bytes));
      expect(listedIn(file.path, encode(out))).toEqual([]);
      expect(JSON.parse(out)).toEqual(strip(JSON.parse(decode(file.bytes))));
      // numbers keep their written form: `80.0` would read back as `80` through JSON.stringify
      const floats = (text: string) => text.match(/(?<=[:\s[,])-?\d+\.0(?=[,\s\]}])/g) ?? [];
      expect(floats(out).length).toBeGreaterThan(0);
      expect(out.startsWith('{\n  "')).toBe(true);
      expect(out.endsWith("\n}\n")).toBe(true);
    }
  });

  test("the ICA record and _ica.json keep the device kind, the fallback and the versions", () => {
    const ica = JSON.parse(redactedText(ICA));
    expect(ica.device).toBe("cpu");
    expect(ica.device_reason).toBe("requested");
    expect(ica.device_requested).toBe("cpu");
    expect(ica.fallback).toBe(false);
    expect(ica.torch_version).toBe("2.12.1");
    expect("torch_cuda" in ica).toBe(true);
    expect("image_flavor" in ica).toBe(true);
    expect(ica.asr.maxmem_mb).toBe(1024);
    expect(ica.pamica.device).toBe("cpu");
    expect("threads" in ica.pamica).toBe(false);
    expect("onnxruntime_threads" in ica.iclabel).toBe(false);
    const record = JSON.parse(redactedText(RECORD));
    const nemar = record.extensions.nemar;
    expect(nemar.ica.device).toBe("cpu");
    expect("parallel_width" in nemar.ica).toBe(false);
    expect(nemar.engine.environment).toEqual({ PYTHONHASHSEED: null });
    expect(nemar.engine.threadpools).toEqual([{ api: "openmp", version: null }]);
    expect(nemar.engine.torch).toBe("2.12.1");
  });

  test("the dataset record's width plan keeps its data and constants, not the width or the limit", () => {
    const full = JSON.parse(
      decode(product.find((f) => f.path === DATASET_RECORD)?.bytes ?? encode("{}")),
    );
    expect(Object.keys(full.extensions.nemar.ica_run.parallel).sort()).toEqual([
      "allocator_limit_mb",
      "context_mib",
      "k",
      "r_bound",
      "r_mib",
      "requested",
      "width",
    ]);
    const dataset = JSON.parse(redactedText(DATASET_RECORD)).extensions.nemar;
    expect(dataset.ica_run.parallel).toEqual({
      context_mib: 494,
      k: 5,
      r_bound: null,
      r_mib: null,
      requested: "auto",
    });
    expect(dataset.ica_run.device_requested).toBe("cpu");
    expect("threads" in dataset.ica_run).toBe(false);
    expect(dataset.devices).toEqual({ cpu: 1 });
    expect(dataset.gpu_contention_mib).toBe(256);
  });

  test("a generic name is removed only under its parent", () => {
    const input =
      '{\n  "parallel": {\n    "k": 5,\n    "width": 2\n  },\n  "transition": {\n    "width": 2\n  },\n  "width": 3\n}\n';
    expect(decode(redactJson(encode(input)))).toBe(
      '{\n  "parallel": {\n    "k": 5\n  },\n  "transition": {\n    "width": 2\n  },\n  "width": 3\n}\n',
    );
    // an array under `parallel` is not its parent: the objects in it are not the plan
    const listed = encode('{"parallel": [{"width": 2}]}');
    expect(redactJson(listed)).toBe(listed);
  });

  test("an embedded table loses the listed columns from its columns and its rows", async () => {
    const input = encode(
      '{"recordings": [["a", "d1"], ["b", "d2"]], "recordings_table": {"columns": ["path", "record_content_sha256"], "size": 3}, "other": [["x", "y"]]}',
    );
    expect(decode(redactJson(input))).toBe(
      '{"recordings": [["a"], ["b"]], "recordings_table": {"columns": ["path"], "size": 3}, "other": [["x", "y"]]}',
    );
    const objects = encode(
      '{"rows": [{"path": "a", "record_content_sha256": "d"}], "rows_table": {"columns": ["path", "record_content_sha256"]}}',
    );
    expect(decode(redactJson(objects))).toBe(
      '{"rows": [{"path": "a"}], "rows_table": {"columns": ["path"]}}',
    );
    const ragged = encode(
      '{"rows": [["a"]], "rows_table": {"columns": ["path", "record_content_sha256"]}}',
    );
    expect(await codeOf(() => redactJson(ragged))).toBe("layout");
  });

  test("a file with no listed member comes back as it was, byte for byte", () => {
    for (const file of product.filter((f) => listedIn(f.path, f.bytes).length === 0)) {
      const redact = file.path.endsWith(".json") ? redactJson : redactTsv;
      expect(redact(file.bytes)).toBe(file.bytes);
      expect(redactProductFile(file.path, file.bytes)).toBe(file.bytes);
    }
  });

  test("the output is the same over two calls", () => {
    for (const file of hardware) {
      expect(Buffer.from(redactJson(file.bytes)).equals(redactJson(file.bytes))).toBe(true);
      expect(
        Buffer.from(redactProductFile(file.path, file.bytes)).equals(redactJson(file.bytes)),
      ).toBe(true);
    }
  });
});

describe("publicCopies over the real products", () => {
  for (const name of PRODUCTS) {
    test(`${name}: each private-full copy is the Python implementation's, byte for byte`, async () => {
      const files = ofProduct(name);
      const copies = await publicCopies(files);
      expect(copies.map((c) => c.path)).toEqual(files.map((f) => f.path));
      for (const [i, copy] of copies.entries()) {
        expect(copy.redacted).toBe(isPrivateFull(copy.path));
        expect(copy.size).toBe(copy.bytes.length);
        expect(copy.sha256).toBe(sha256(copy.bytes));
        if (copy.redacted) {
          const expected = readFileSync(join(FIXTURES, "public", name, copy.path));
          expect(Buffer.from(copy.bytes).equals(expected)).toBe(true);
        } else {
          expect(copy.bytes).toBe(files[i].bytes);
        }
      }
    });
  }

  test("every file the floor golden holds stays as written", async () => {
    const files = ofProduct("nemar-floor");
    for (const [i, copy] of (await publicCopies(files)).entries()) {
      expect(copy.bytes).toBe(files[i].bytes);
    }
  });

  describe("nemar-ica", () => {
    const files = ofProduct("nemar-ica");
    const copiesOnce = publicCopies(files);
    const changedFull = async () => {
      const copies = await copiesOnce;
      return new Set(
        files.filter((f, i) => sha256(f.bytes) !== copies[i].sha256).map((f) => sha256(f.bytes)),
      );
    };

    test("the five private-full files change, the others do not", async () => {
      const copies = await copiesOnce;
      const changed = copies.filter((c, i) => c.sha256 !== sha256(files[i].bytes));
      expect(changed.map((c) => c.path).sort()).toEqual(
        [DATAQUALITY, RECORDINGS, DATASET_RECORD, ICA, RECORD].sort(),
      );
    });

    test("no public copy contains a full digest of a changed file", async () => {
      const changed = await changedFull();
      expect(changed.size).toBe(5);
      for (const copy of await copiesOnce) {
        expect((decode(copy.bytes).match(HEX64) ?? []).filter((hex) => changed.has(hex))).toEqual(
          [],
        );
      }
    });

    test("no public copy contains a record content digest", async () => {
      const recordings = decode(
        files.find((f) => f.path === RECORDINGS)?.bytes ?? new Uint8Array(),
      );
      const [header, ...rows] = recordings.trimEnd().split("\n");
      const column = header.split("\t").indexOf("record_content_sha256");
      const digests = rows.map((row) => row.split("\t")[column]);
      expect(digests).toHaveLength(1);
      expect(digests[0]).toMatch(/^[0-9a-f]{64}$/);
      for (const copy of await copiesOnce) {
        for (const digest of digests) expect(decode(copy.bytes)).not.toContain(digest);
      }
    });

    test("every reference names the public digest and size", async () => {
      const copies = await copiesOnce;
      const byDigest = new Map<string, PublicCopy>(copies.map((c) => [c.sha256, c]));
      let references = 0;
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (typeof value === "object" && value !== null) {
          const entries = Object.entries(value);
          for (const [, inner] of entries) {
            const named =
              typeof inner === "string" ? byDigest.get(inner.replace(/^sha256:/, "")) : undefined;
            if (named === undefined) continue;
            references++;
            const size = (value as Record<string, unknown>).size;
            if (size !== undefined) expect(size).toBe(named.size);
          }
          for (const [, inner] of entries) walk(inner);
        }
      };
      for (const copy of copies.filter((c) => c.path.endsWith(".json"))) {
        walk(JSON.parse(decode(copy.bytes)));
      }
      // the per-recording record's 16 outputs and 9 view inputs, the dataset record's 2, and the
      // data quality document's 1 (the ASR state named by `_ica.json` is unchanged)
      expect(references).toBeGreaterThanOrEqual(19);
      const dataquality = JSON.parse(
        decode(copies.find((c) => c.path === DATAQUALITY)?.bytes ?? encode("{}")),
      );
      const record = copies.find((c) => c.path === DATASET_RECORD);
      expect(dataquality.recipes["nemar-ica"].record_sha256).toBe(record?.sha256);
      const recordOutputs = JSON.parse(
        decode(copies.find((c) => c.path === RECORD)?.bytes ?? encode("{}")),
      );
      const icaCopy = copies.find((c) => c.path === ICA);
      expect(
        recordOutputs.extensions.nemar.outputs.find(
          (o: { location: string }) => o.location === ICA,
        ),
      ).toMatchObject({
        sha256: icaCopy?.sha256,
        size: icaCopy?.size,
      });
    });

    test("the public table drops the content digest column and nothing else", async () => {
      const copy = (await copiesOnce).find((c) => c.path === RECORDINGS);
      const [header] = decode(copy?.bytes ?? new Uint8Array()).split("\n");
      const [fullHeader] = decode(
        files.find((f) => f.path === RECORDINGS)?.bytes ?? new Uint8Array(),
      ).split("\n");
      expect(header.split("\t")).toEqual(
        fullHeader.split("\t").filter((n) => n !== "record_content_sha256"),
      );
    });

    test("the copies are the same over two calls", async () => {
      const again = await publicCopies(files);
      for (const [i, copy] of (await copiesOnce).entries()) {
        expect(Buffer.from(again[i].bytes).equals(copy.bytes)).toBe(true);
      }
    });
  });
});

describe("rewriteDigests", () => {
  const full = "1".repeat(64);
  const other = "2".repeat(64);
  const map = new Map([[full, { sha256: "a".repeat(64), size: 7 }]]);

  test("bare and prefixed, in objects and arrays, with the size or bytes beside it", () => {
    const input = `{\n  "a": {\n    "sha256": "${full}",\n    "size": 10.0\n  },\n  "b": {\n    "bytes": 10,\n    "digest": "sha256:${full}"\n  },\n  "c": [\n    "${full}",\n    "${other}"\n  ],\n  "d": {\n    "sha256": "${other}",\n    "size": 10\n  }\n}\n`;
    const out = decode(rewriteDigests(encode(input), map));
    const pub = "a".repeat(64);
    expect(out).toBe(
      `{\n  "a": {\n    "sha256": "${pub}",\n    "size": 7\n  },\n  "b": {\n    "bytes": 7,\n    "digest": "sha256:${pub}"\n  },\n  "c": [\n    "${pub}",\n    "${other}"\n  ],\n  "d": {\n    "sha256": "${other}",\n    "size": 10\n  }\n}\n`,
    );
  });

  test("the input itself when it names none, and the same output over two calls", () => {
    const none = encode(`{"sha256":"${other}","size":3}`);
    expect(rewriteDigests(none, map)).toBe(none);
    const some = encode(`{"sha256":"${full}","size":3}`);
    expect(decode(rewriteDigests(some, map))).toBe(`{"sha256":"${"a".repeat(64)}","size":7}`);
    expect(Buffer.from(rewriteDigests(some, map)).equals(rewriteDigests(some, map))).toBe(true);
  });

  test("an uppercase or escaped form is not a digest of the map", () => {
    const upper = encode(`{"sha256": "${"A".repeat(64)}"}`);
    expect(rewriteDigests(upper, new Map([["a".repeat(64), { sha256: full, size: 1 }]]))).toBe(
      upper,
    );
  });

  test("two rewritten digests beside one size are refused", async () => {
    const two = new Map([...map, [other, { sha256: "b".repeat(64), size: 8 }]]);
    const input = encode(`{"a": "${full}", "b": "${other}", "size": 1}`);
    expect(await codeOf(() => rewriteDigests(input, two))).toBe("digest");
  });
});

describe("publicCopies refusals", () => {
  /** A chain: the first file holds a listed member, each next one names the one before. */
  const chain = (length: number) => {
    const files = [{ path: "f0_signalJourney.json", bytes: encode('{"threads": 1}\n') }];
    for (let i = 1; i <= length; i++) {
      const before = files[i - 1];
      files.push({
        path: `f${i}_signalJourney.json`,
        bytes: encode(`{"sha256": "${sha256(before.bytes)}", "size": ${before.bytes.length}}\n`),
      });
    }
    return files;
  };

  test(`a chain settles within ${PUBLIC_COPY_PASSES} passes, and a longer one is refused`, async () => {
    const settled = await publicCopies(chain(PUBLIC_COPY_PASSES - 1));
    for (const [i, copy] of settled.entries()) {
      if (i === 0) continue;
      expect(JSON.parse(decode(copy.bytes))).toEqual({
        sha256: settled[i - 1].sha256,
        size: settled[i - 1].size,
      });
    }
    expect(await codeOf(() => publicCopies(chain(PUBLIC_COPY_PASSES)))).toBe("fixpoint");
  });

  test("a file the patterns do not cover that names a changed file is refused", async () => {
    const record = { path: "x_signalJourney.json", bytes: encode('{"threads": 1}\n') };
    const outside = { path: "x_qc.json", bytes: encode(`{"sha256": "${sha256(record.bytes)}"}\n`) };
    expect(await codeOf(() => publicCopies([record, outside]))).toBe("routing");
    const table = {
      path: "x_recordings.tsv",
      bytes: encode(`path\tref\na\t${sha256(record.bytes)}\n`),
    };
    expect(await codeOf(() => publicCopies([record, table]))).toBe("routing");
  });
});

describe("redactJson keeps the input's layout", () => {
  const value = '{"a": 1.0, "b": [], "c": {"threads": 4, "d": "\\u00e9t\u00e9"}, "gpu_name": "X"}';
  // Python's json.dumps layouts, written out by hand so the input is not JavaScript's own
  const python = (indent: string | null, final: boolean): string => {
    const nl = (level: number) => (indent === null ? "" : `\n${indent.repeat(level)}`);
    const key = indent === null ? ":" : ": ";
    return `{${nl(1)}"a"${key}1.0,${nl(1)}"b"${key}[],${nl(1)}"c"${key}{${nl(2)}"threads"${key}4,${nl(2)}"d"${key}"\\u00e9t\u00e9"${nl(1)}},${nl(1)}"gpu_name"${key}"X"${nl(0)}}${final ? "\n" : ""}`;
  };
  const redacted = (indent: string | null, final: boolean): string => {
    const nl = (level: number) => (indent === null ? "" : `\n${indent.repeat(level)}`);
    const key = indent === null ? ":" : ": ";
    return `{${nl(1)}"a"${key}1.0,${nl(1)}"b"${key}[],${nl(1)}"c"${key}{${nl(2)}"d"${key}"\\u00e9t\u00e9"${nl(1)}}${nl(0)}}${final ? "\n" : ""}`;
  };

  for (const [label, indent] of [
    ["none", null],
    ["two spaces", "  "],
    ["four spaces", "    "],
  ] as const) {
    for (const final of [true, false]) {
      test(`${label}, ${final ? "with" : "without"} a final newline`, () => {
        expect(decode(redactJson(encode(python(indent, final))))).toBe(redacted(indent, final));
      });
    }
  }

  test("the one-line layout with spaces after the separators", () => {
    expect(decode(redactJson(encode(`${value}\n`)))).toBe(
      '{"a": 1.0, "b": [], "c": {"d": "\\u00e9t\u00e9"}}\n',
    );
  });

  test("a member removed from an array's objects, and an object left empty", () => {
    const input = '[\n  {\n    "threads": 1\n  },\n  {\n    "x": 2,\n    "threads": 3\n  }\n]\n';
    expect(decode(redactJson(encode(input)))).toBe('[\n  {},\n  {\n    "x": 2\n  }\n]\n');
  });

  test("a CUDA run's device facts lose the model, the cap, the limit and the threads", () => {
    const facts = {
      device_requested: "auto",
      device: "cuda",
      device_reason: "gpu_idle",
      fallback: false,
      gpu_memory_cap_mb: 8192,
      gpu_allocator_limit_mb: 8192,
      gpu_name: "Example GPU 4000",
      torch_version: "2.12.1",
      torch_cuda: "12.8",
      threads: 1,
      image_flavor: "cuda",
    };
    const out = JSON.parse(decode(redactJson(encode(`${JSON.stringify(facts, null, 2)}\n`))));
    expect(out).toEqual({
      device_requested: "auto",
      device: "cuda",
      device_reason: "gpu_idle",
      fallback: false,
      torch_version: "2.12.1",
      torch_cuda: "12.8",
      image_flavor: "cuda",
    });
  });

  test("a fallback event keeps its kind and path and loses the widths and the memory", () => {
    const event = {
      event: "gpu_contended",
      path: "sub-01/eeg/sub-01_task-rest_eeg.edf",
      baseline_bytes: 1,
      others_bytes: 2,
      baseline_mib: 0,
      others_mib: 0,
      width_before: 2,
      width_after: 1,
    };
    const input = encode(`${JSON.stringify({ fallbacks: [event] }, null, 2)}\n`);
    expect(JSON.parse(decode(redactJson(input)))).toEqual({
      fallbacks: [{ event: "gpu_contended", path: "sub-01/eeg/sub-01_task-rest_eeg.edf" }],
    });
  });

  test("a layout it cannot reproduce is refused, never reformatted", () => {
    const threeSpaces = '{\n   "threads": 1,\n   "a": 2\n}\n';
    expect(() => redactJson(encode(threeSpaces))).toThrow(PublicViewError);
    try {
      redactJson(encode(threeSpaces));
    } catch (error) {
      expect((error as PublicViewError).code).toBe("layout");
    }
    // the same file with nothing to remove is returned as it is
    const plain = encode('{\n   "a": 2\n}\n');
    expect(redactJson(plain)).toBe(plain);
  });

  test("an input that is not JSON or not UTF-8 is refused", () => {
    for (const [bytes, code] of [
      [encode('{"threads": NaN}'), "not_json"],
      [encode('{"threads": 1,}'), "not_json"],
      [encode('{"threads": 1} x'), "not_json"],
      [encode(`${"[".repeat(300)}${"]".repeat(300)}`), "not_json"],
      [new Uint8Array([0x7b, 0xff, 0x7d]), "not_utf8"],
    ] as const) {
      try {
        redactJson(bytes);
        throw new Error("not refused");
      } catch (error) {
        expect(error).toBeInstanceOf(PublicViewError);
        expect((error as PublicViewError).code).toBe(code);
      }
    }
  });
});

describe("redactTsv", () => {
  const table = "path\tdevice\tgpu_name\tthreads\nsub-01\tcuda\tExample\t4\nsub-02\tcpu\tn/a\t1\n";

  test("the content digest column only; a table without it is the input itself", () => {
    expect(PUBLIC_REDACTED_COLUMNS).toEqual(["record_content_sha256"]);
    const bytes = encode(table);
    expect(redactTsv(bytes)).toBe(bytes);
    expect(decode(redactTsv(encode("a\trecord_content_sha256\tb\n1\tx\t2\n")))).toBe(
      "a\tb\n1\t2\n",
    );
  });

  test("removes the listed columns by header, keeping the rest and the final newline", () => {
    expect(decode(redactTsv(encode(table), ["gpu_name", "threads"]))).toBe(
      "path\tdevice\nsub-01\tcuda\nsub-02\tcpu\n",
    );
    expect(decode(redactTsv(encode(table.slice(0, -1)), ["gpu_name"]))).toBe(
      "path\tdevice\tthreads\nsub-01\tcuda\t4\nsub-02\tcpu\t1",
    );
  });

  test("keeps a carriage-return line ending, and is the same over two calls", () => {
    const crlf = encode(table.replaceAll("\n", "\r\n"));
    const once = redactTsv(crlf, ["device"]);
    expect(decode(once)).toBe(
      "path\tgpu_name\tthreads\r\nsub-01\tExample\t4\r\nsub-02\tn/a\t1\r\n",
    );
    expect(Buffer.from(once).equals(redactTsv(crlf, ["device"]))).toBe(true);
  });

  test("a row whose width is not the header's is refused", () => {
    expect(() => redactTsv(encode("a\tb\n1\n"), ["b"])).toThrow(PublicViewError);
    expect(() => redactTsv(encode("a\tb\r\n1\t2\n3\t4\r\n"), ["b"])).toThrow(PublicViewError);
  });
});

describe("publicDescription", () => {
  const ica = product.filter((f) => f.product === "nemar-ica");
  const full = {
    format: FULL_DESCRIPTION_FORMAT,
    key_text: "nemar.derivative-key.v1\n...",
    key: "a".repeat(64),
    GeneratedBy: {
      recipe: "nemar-ica",
      recipe_version: "1.0.0-b5",
      engine: "eegprep==0.5.0",
      image_digest: `sha256:${"b".repeat(64)}`,
      job_id: "job-1",
      process: { build: "source", commit: null, version: "0.1.10-dev2" },
    },
    SourceDatasets: [
      {
        id: "nm099996",
        version: "1.0.0",
        doi: null,
        license: "CC0-1.0",
        license_tier: "public",
      },
    ],
    Profile: "archive",
    Citation: "Derived from nm099996 version 1.0.0 by NEMAR's nemar-ica 1.0.0-b5.",
    Attribution: "A dataset, by its authors, version 1.0.0, CC0-1.0.",
    files: ica.map((f) => ({ path: f.path, size: f.bytes.length, sha256: sha256(f.bytes) })),
  };
  let publicFiles: { path: string; size: number; sha256: string }[] = [];
  beforeAll(async () => {
    publicFiles = (await publicCopies(ica)).map(({ path, size, sha256 }) => ({
      path,
      size,
      sha256,
    }));
  });

  test("the format matches the full description's describe writes", () => {
    const source = readFileSync(
      join(import.meta.dir, "..", "backend", "src", "services", "compute-derivatives.ts"),
      "utf8",
    );
    expect(source).toContain(
      `export const DERIVATIVE_DESCRIPTION_FORMAT = "${FULL_DESCRIPTION_FORMAT}";`,
    );
  });

  test("lists the redacted files' public sizes and digests, and keeps the full's members", () => {
    const out = publicDescription(full, publicFiles);
    expect(out.format).toBe(PUBLIC_DESCRIPTION_FORMAT);
    expect(Object.keys(out)).toEqual(Object.keys(full));
    expect(out.GeneratedBy).toEqual({
      recipe: "nemar-ica",
      recipe_version: "1.0.0-b5",
      engine: "eegprep==0.5.0",
      image_digest: `sha256:${"b".repeat(64)}`,
      job_id: "job-1",
    });
    expect(Object.keys(out.GeneratedBy)).toEqual([...PUBLIC_GENERATED_BY]);
    expect(out.SourceDatasets).toEqual(full.SourceDatasets);
    expect(out.Attribution).toBe(full.Attribution);
    expect(out.files.map((f) => f.path)).toEqual(full.files.map((f) => f.path));
    for (const [index, file] of out.files.entries()) {
      const source = ica[index];
      expect(file.redacted).toBe(isPrivateFull(file.path));
      if (file.redacted) {
        const expected = readFileSync(join(FIXTURES, "public", "nemar-ica", file.path));
        expect(file.size).toBe(expected.length);
        expect(file.sha256).toBe(sha256(expected));
        expect(file.sha256).not.toBe(full.files[index].sha256);
      } else {
        expect(file.size).toBe(source.bytes.length);
        expect(file.sha256).toBe(full.files[index].sha256);
      }
    }
    expect(out.files.filter((f) => f.redacted)).toHaveLength(5);
    const text = publicDescriptionText(out);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).not.toContain('"process"');
    expect(publicDescriptionText(publicDescription(full, publicFiles))).toBe(text);
  });

  test("refuses public files that are not the full description's", () => {
    const refused = (files: typeof publicFiles, input: unknown = full) => {
      try {
        publicDescription(input, files);
      } catch (error) {
        expect(error).toBeInstanceOf(PublicViewError);
        return (error as PublicViewError).code;
      }
      return "accepted";
    };
    expect(refused(publicFiles.slice(1))).toBe("description");
    expect(refused([...publicFiles, { path: "extra.tsv", size: 1, sha256: "c".repeat(64) }])).toBe(
      "description",
    );
    expect(refused([...publicFiles, publicFiles[0]])).toBe("description");
    const changed = publicFiles.map((f) =>
      f.path === "desc-nemarica_datagate.json" ? { ...f, sha256: "d".repeat(64) } : f,
    );
    expect(refused(changed)).toBe("description");
    expect(refused(publicFiles, { ...full, format: PUBLIC_DESCRIPTION_FORMAT })).toBe(
      "description",
    );
    const { job_id: _dropped, ...lacking } = full.GeneratedBy;
    expect(refused(publicFiles, { ...full, GeneratedBy: lacking })).toBe("description");
    expect(refused(publicFiles)).toBe("accepted");
  });
});
