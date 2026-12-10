/**
 * The public view of a derivative (plan derivative-store-direct, card D6): which product files carry
 * runner hardware facts, and how they are redacted, held over the recipes' real products.
 * The products in `test/fixtures/derivative-public-view/` are nemar-process's own, byte for byte (its
 * README names the commit), and `public/` there holds the redacted copies Python's `json` writes
 * with the recipes' settings, so a redaction that changes any other byte fails here.
 *
 * Real code, no mocks: the module is pure, so every test calls it.
 *
 * CI TIER: unit-pure. Offline: it reads the fixtures from disk.
 */

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import {
  FULL_DESCRIPTION_FORMAT,
  PRIVATE_FULL_FILES,
  PUBLIC_DESCRIPTION_FORMAT,
  PUBLIC_GENERATED_BY,
  PUBLIC_REDACTED_COLUMNS,
  PUBLIC_REDACTED_KEYS,
  PublicViewError,
  isPrivateFull,
  publicDescription,
  publicDescriptionText,
  redactJson,
  redactProductFile,
  redactTsv,
} from "../shared/contract/derivative-public-view.js";

const FIXTURES = join(import.meta.dir, "fixtures", "derivative-public-view");
const PRODUCTS = ["nemar-ica", "nemar-floor"] as const;
const KEYS = new Set<string>(PUBLIC_REDACTED_KEYS);
const COLUMNS = new Set<string>(PUBLIC_REDACTED_COLUMNS);
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

/** Every member name of a JSON value, at any depth: an independent walk over `JSON.parse`. */
function memberNames(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) memberNames(item, into);
  else if (typeof value === "object" && value !== null) {
    for (const [name, inner] of Object.entries(value)) {
      into.add(name);
      memberNames(inner, into);
    }
  }
  return into;
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([name]) => !KEYS.has(name))
        .map(([name, inner]) => [name, strip(inner)]),
    );
  }
  return value;
}

/** The listed members or columns a product file holds. */
function listedIn(path: string, bytes: Uint8Array): string[] {
  const text = decode(bytes);
  if (path.endsWith(".json")) return [...memberNames(JSON.parse(text))].filter((n) => KEYS.has(n));
  if (path.endsWith(".tsv"))
    return text
      .split("\n")[0]
      .split("\t")
      .filter((n) => COLUMNS.has(n));
  throw new Error(`a product file that is neither JSON nor TSV: ${path}`);
}

const product = PRODUCTS.flatMap((name) =>
  filesUnder(join(FIXTURES, name)).map((path) => ({
    product: name,
    path,
    bytes: new Uint8Array(readFileSync(join(FIXTURES, name, path))),
  })),
);

/** The redacted copy of a product file of `nemar-ica`, as text. */
function redactedText(path: string): string {
  const file = product.find((f) => f.product === "nemar-ica" && f.path === path);
  if (file === undefined) throw new Error(`no fixture ${path}`);
  return decode(redactJson(file.bytes));
}

const RECORD = "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_signalJourney.json";
const ICA = "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_ica.json";
const DATASET_RECORD = "desc-nemarica_signalJourney.json";

/** The inventory of the real products: every file that holds a listed member, and which. */
const THREAD_VARIABLES = [
  "MKL_NUM_THREADS",
  "NUMEXPR_NUM_THREADS",
  "OMP_NUM_THREADS",
  "OPENBLAS_NUM_THREADS",
];
const INVENTORY: Record<string, string[]> = {
  [`nemar-ica/${DATASET_RECORD}`]: [
    ...THREAD_VARIABLES,
    "allocator_limit_mb",
    "num_threads",
    "parallel",
    "r_mib",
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

describe("the inventory over the real products", () => {
  test("the fixtures hold both products, every file", () => {
    expect(product.filter((f) => f.product === "nemar-ica")).toHaveLength(21);
    expect(product.filter((f) => f.product === "nemar-floor")).toHaveLength(3);
  });

  test("the listed members found are the inventory, file by file", () => {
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
    expect(publicFull).toHaveLength(21);
    for (const file of publicFull) expect(listedIn(file.path, file.bytes)).toEqual([]);
  });

  test("the patterns are suffixes of the product-relative path", () => {
    expect([...PRIVATE_FULL_FILES]).toEqual(["_signalJourney.json", "_ica.json"]);
    expect(isPrivateFull(DATASET_RECORD)).toBe(true);
    expect(isPrivateFull(ICA)).toBe(true);
    expect(isPrivateFull("sub-01/eeg/sub-01_task-rest_desc-nemarfloor_signalJourney.json")).toBe(
      true,
    );
    expect(isPrivateFull("desc-nemarica_recordings.tsv")).toBe(false);
    expect(isPrivateFull("sub-01/eeg/sub-01_desc-nemarica_asr.json")).toBe(false);
    expect(isPrivateFull("sub-01/eeg/sub-01_desc-nemarica_ica.json.bak")).toBe(false);
  });

  test("the lists hold no name twice", () => {
    expect(new Set(PUBLIC_REDACTED_KEYS).size).toBe(PUBLIC_REDACTED_KEYS.length);
    expect(new Set(PUBLIC_REDACTED_COLUMNS).size).toBe(PUBLIC_REDACTED_COLUMNS.length);
  });
});

describe("redactJson over the real products", () => {
  const privateFull = product.filter((f) => isPrivateFull(f.path));

  test("the redacted copies are what the recipes' own writer gives without the members", () => {
    expect(privateFull.map((f) => f.path).sort()).toEqual([DATASET_RECORD, ICA, RECORD].sort());
    for (const file of privateFull) {
      const expected = readFileSync(join(FIXTURES, "public", file.product, file.path));
      const out = redactJson(file.bytes);
      expect(out).not.toBe(file.bytes);
      expect(Buffer.from(out).equals(expected)).toBe(true);
    }
  });

  test("they drop every listed member and keep everything else", () => {
    for (const file of privateFull) {
      const out = decode(redactJson(file.bytes));
      expect([...memberNames(JSON.parse(out))].filter((n) => KEYS.has(n))).toEqual([]);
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
    const dataset = JSON.parse(redactedText(DATASET_RECORD));
    expect(dataset.extensions.nemar.devices).toEqual({ cpu: 1 });
    expect(dataset.extensions.nemar.gpu_contention_mib).toBe(256);
    expect(dataset.extensions.nemar.ica_run).toEqual({
      device_requested: "cpu",
      engine: "pamica-torch",
      max_iter: dataset.extensions.nemar.ica_run.max_iter,
    });
  });

  test("a file with no listed member comes back as it was, byte for byte", () => {
    for (const file of product.filter((f) => !isPrivateFull(f.path))) {
      const redact = file.path.endsWith(".json") ? redactJson : redactTsv;
      expect(redact(file.bytes)).toBe(file.bytes);
      expect(redactProductFile(file.path, file.bytes)).toBe(file.bytes);
    }
  });

  test("the output is the same over two calls", () => {
    for (const file of privateFull) {
      expect(Buffer.from(redactJson(file.bytes)).equals(redactJson(file.bytes))).toBe(true);
      expect(
        Buffer.from(redactProductFile(file.path, file.bytes)).equals(redactJson(file.bytes)),
      ).toBe(true);
    }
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

  test("no listed column: the input itself (the recordings tables today)", () => {
    expect(PUBLIC_REDACTED_COLUMNS).toEqual([]);
    const bytes = encode(table);
    expect(redactTsv(bytes)).toBe(bytes);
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
  const publicFiles = ica.map((f) => {
    const bytes = redactProductFile(f.path, f.bytes);
    return { path: f.path, size: bytes.length, sha256: sha256(bytes) };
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
    expect(out.files.filter((f) => f.redacted)).toHaveLength(3);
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
      f.path === "desc-nemarica_recordings.tsv" ? { ...f, sha256: "d".repeat(64) } : f,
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
