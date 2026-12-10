/**
 * The runner-fact contract of a derivative (plan derivative-store-direct, card D6): the private runner
 * file, the runner facts no other product file may hold and the check that finds them, which recipe
 * versions go direct, and the public description, held over the recipes' real products.
 * `test/fixtures/derivative-public-view/` holds a real nemar-floor 1.0.0-b5 product and the ICA views
 * fixture of nemar-process (its README names both sources).
 *
 * Real code, no mocks: the module is pure, so every test calls it.
 *
 * CI TIER: unit-pure. Offline: it reads the fixtures from disk.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import {
  FULL_DESCRIPTION_FORMAT,
  GRANDFATHERED_RECIPES,
  PRIVATE_FILES,
  PUBLIC_DESCRIPTION_FORMAT,
  PUBLIC_GENERATED_BY,
  PublicViewError,
  RUNNER_FACT_COLUMNS,
  RUNNER_FACT_KEYS,
  RUNNER_FACT_PARENTED,
  type RunnerFactProblem,
  SEPARATED_RECIPES,
  directRule,
  isPrivate,
  publicDescription,
  publicDescriptionText,
  runnerFactProblems,
} from "../shared/contract/derivative-public-view.js";

const FIXTURES = join(import.meta.dir, "fixtures", "derivative-public-view");
const encode = (text: string) => new TextEncoder().encode(text);

function product(name: string): { path: string; bytes: Uint8Array }[] {
  const root = join(FIXTURES, name);
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort()
    .map((path) => ({ path, bytes: new Uint8Array(readFileSync(join(root, path))) }));
}

/** Every problem of a product, as `path pointer` (or `path column ...` / `path unreadable`). */
function problemsOf(files: { path: string; bytes: Uint8Array }[]): string[] {
  return files.flatMap((file) =>
    runnerFactProblems(file.path, file.bytes).map((p: RunnerFactProblem) =>
      p.kind === "member"
        ? `${file.path} ${p.pointer}`
        : p.kind === "column"
          ? `${file.path} column ${p.column}`
          : `${file.path} unreadable`,
    ),
  );
}

const FLOOR = product("nemar-floor");
const ICA = product("nemar-ica");
const ENGINE = "/extensions/nemar/engine";
const ENGINE_FACTS = [
  `${ENGINE}/environment/MKL_NUM_THREADS`,
  `${ENGINE}/environment/NUMEXPR_NUM_THREADS`,
  `${ENGINE}/environment/OMP_NUM_THREADS`,
  `${ENGINE}/environment/OPENBLAS_NUM_THREADS`,
  `${ENGINE}/threadpools`,
  `${ENGINE}/threads`,
];
const FLOOR_RECORD = "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarfloor_signalJourney.json";
const ICA_RECORD = "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_signalJourney.json";
const ICA_DOCUMENT = "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_ica.json";

describe("runnerFactProblems over the real nemar-floor 1.0.0-b5 product", () => {
  test("the product is whole: records, table, decisions and per-recording files", () => {
    expect(FLOOR.map((f) => f.path)).toEqual([
      "desc-nemarfloor_dataquality.json",
      "desc-nemarfloor_decisions.json",
      "desc-nemarfloor_recordings.tsv",
      "desc-nemarfloor_signalJourney.json",
      "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarfloor_badsegments.tsv",
      "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarfloor_channels.tsv",
      "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarfloor_filters.json",
      "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarfloor_qc.json",
      "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarfloor_samplemask.tsv",
      FLOOR_RECORD,
    ]);
  });

  test("it finds the engine stamp's threads, threadpools and *_NUM_THREADS, and nothing else", () => {
    expect(problemsOf(FLOOR).sort()).toEqual(
      ["desc-nemarfloor_signalJourney.json", FLOOR_RECORD]
        .flatMap((path) => ENGINE_FACTS.map((pointer) => `${path} ${pointer}`))
        .sort(),
    );
  });

  test("no hardware fact: the members found are thread counts and pins only", () => {
    const members = FLOOR.flatMap((f) => runnerFactProblems(f.path, f.bytes)).map((p) =>
      p.kind === "member" ? p.member : p.kind,
    );
    expect(new Set(members)).toEqual(
      new Set([
        "threads",
        "threadpools",
        "MKL_NUM_THREADS",
        "NUMEXPR_NUM_THREADS",
        "OMP_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
      ]),
    );
  });
});

describe("runnerFactProblems over the ICA fixture", () => {
  const pointersOf = (path: string) => {
    const file = ICA.find((f) => f.path === path);
    if (file === undefined) throw new Error(`no fixture ${path}`);
    return runnerFactProblems(file.path, file.bytes).map((p) =>
      p.kind === "member" ? p.pointer : p.kind,
    );
  };

  test("the per-recording record names the GPU, the threads and the parallel width", () => {
    const found = pointersOf(ICA_RECORD);
    for (const pointer of [
      "/extensions/nemar/ica/gpu_name",
      "/extensions/nemar/ica/gpu_memory_cap_mb",
      "/extensions/nemar/ica/gpu_allocator_limit_mb",
      "/extensions/nemar/ica/threads",
      "/extensions/nemar/ica/parallel_width",
      "/extensions/nemar/ica/iclabel/onnxruntime_threads",
      ...ENGINE_FACTS,
    ]) {
      expect(found).toContain(pointer);
    }
  });

  test("_ica.json names the GPU and the threads", () => {
    expect(pointersOf(ICA_DOCUMENT)).toEqual([
      "/gpu_memory_cap_mb",
      "/gpu_name",
      "/iclabel/onnxruntime_threads",
      "/pamica/threads",
      "/threads",
    ]);
  });

  test("the dataset record names the width plan's width and limit, not its other members", () => {
    const found = pointersOf("desc-nemarica_signalJourney.json");
    expect(found).toContain("/extensions/nemar/ica_run/parallel/width");
    expect(found).toContain("/extensions/nemar/ica_run/parallel/allocator_limit_mb");
    expect(found).toContain("/extensions/nemar/ica_run/threads");
    for (const member of ["requested", "k", "context_mib", "r_bound", "r_mib"]) {
      expect(found).not.toContain(`/extensions/nemar/ica_run/parallel/${member}`);
    }
  });

  test("only the two records and _ica.json hold a runner fact", () => {
    const holding = ICA.filter((f) => runnerFactProblems(f.path, f.bytes).length > 0).map(
      (f) => f.path,
    );
    expect(holding).toEqual(["desc-nemarica_signalJourney.json", ICA_DOCUMENT, ICA_RECORD]);
  });
});

describe("runnerFactProblems on its own", () => {
  test("a width is found under parallel and nowhere else", () => {
    const text = JSON.stringify({
      parallel: { width: 2, k: 5 },
      transition: { width: 3 },
      width: 4,
      list: { parallel: [{ width: 5 }] },
    });
    expect(runnerFactProblems("x.json", encode(text))).toEqual([
      { kind: "member", member: "width", pointer: "/parallel/width" },
    ]);
  });

  test("names match exactly, keys are escaped in the pointer, and nesting is no limit", () => {
    const text = JSON.stringify({ "a/b": { "c~d": { threads: 1 } }, Threads: 1, gpu_names: 1 });
    expect(runnerFactProblems("x.json", encode(text))).toEqual([
      { kind: "member", member: "threads", pointer: "/a~1b/c~0d/threads" },
    ]);
    const deep = `${'{"a":'.repeat(2000)}{"gpu_name":"x"}${"}".repeat(2000)}`;
    const found = runnerFactProblems("x.json", encode(deep));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "member", member: "gpu_name" });
  });

  test("a file it cannot parse answers unreadable; any other file answers none", () => {
    expect(runnerFactProblems("x.json", encode('{"threads": 1,}'))).toEqual([
      { kind: "unreadable", reason: "not JSON" },
    ]);
    expect(runnerFactProblems("x.json", new Uint8Array([0x7b, 0xff, 0x7d]))).toEqual([
      { kind: "unreadable", reason: "not UTF-8" },
    ]);
    expect(runnerFactProblems("x.tsv", new Uint8Array([0xff]))).toEqual([
      { kind: "unreadable", reason: "not UTF-8" },
    ]);
    // it parses, never scans: a fact's name in text or in a value is not a member
    expect(runnerFactProblems("x.bin", encode('{"threads": 1}'))).toEqual([]);
    expect(runnerFactProblems("x.json", encode('{"note": "\\"threads\\": 8"}'))).toEqual([]);
    expect(runnerFactProblems("x.tsv", encode("path\tthreads\na\t1\n"))).toEqual([]);
  });

  test("the lists: no name twice, no column yet, one parented pair", () => {
    expect(new Set(RUNNER_FACT_KEYS).size).toBe(RUNNER_FACT_KEYS.length);
    expect(RUNNER_FACT_COLUMNS).toEqual([]);
    expect(RUNNER_FACT_PARENTED).toEqual([{ parent: "parallel", member: "width" }]);
    expect(RUNNER_FACT_KEYS).not.toContain("width");
    expect(RUNNER_FACT_KEYS).not.toContain("parallel");
  });
});

describe("the private file", () => {
  test("the runner file is private, every product file is not", () => {
    expect([...PRIVATE_FILES]).toEqual(["_runner.json"]);
    expect(isPrivate("desc-nemarica_runner.json")).toBe(true);
    expect(isPrivate("desc-nemarfloor_runner.json")).toBe(true);
    expect(isPrivate("sub-01/eeg/sub-01_signalJourney.json")).toBe(false);
    expect(isPrivate("desc-nemarica_runner.json.bak")).toBe(false);
    for (const file of [...FLOOR, ...ICA]) expect(isPrivate(file.path)).toBe(false);
  });
});

describe("directRule", () => {
  test("floor b5 is published as written; nothing else goes direct today", () => {
    expect(directRule("nemar-floor", "1.0.0-b5")).toBe("as_written");
    expect(directRule("nemar-floor", "1.0.0-b6")).toBeNull();
    expect(directRule("nemar-floor", "1.0.0-b4")).toBeNull();
    expect(directRule("nemar-floor", "1.0.0-b5 ")).toBeNull();
    expect(directRule("nemar-floor", "1.0.0")).toBeNull();
    expect(directRule("nemar-ica", "1.0.0-b5")).toBeNull();
    expect(directRule("other", "1.0.0")).toBeNull();
    expect(SEPARATED_RECIPES).toEqual([]);
  });

  test("a version added to the separated list is checked, by exact match only", () => {
    const lists = {
      grandfathered: GRANDFATHERED_RECIPES,
      separated: [...SEPARATED_RECIPES, { recipe: "nemar-ica", recipe_version: "1.0.0-b6" }],
    };
    expect(directRule("nemar-ica", "1.0.0-b6", lists)).toBe("checked");
    expect(directRule("nemar-ica", "1.0.0-b7", lists)).toBeNull();
    expect(directRule("nemar-ica", "1.0.0", lists)).toBeNull();
    expect(directRule("nemar-floor", "1.0.0-b5", lists)).toBe("as_written");
  });

  test("no version is in both lists", () => {
    for (const g of GRANDFATHERED_RECIPES) {
      const both = SEPARATED_RECIPES.some(
        (s) => s.recipe === g.recipe && s.recipe_version === g.recipe_version,
      );
      expect(both).toBe(false);
    }
  });
});

describe("publicDescription", () => {
  const files = [
    { path: "desc-nemarfloor_runner.json", size: 120, sha256: "c".repeat(64) },
    ...FLOOR.map((f, i) => ({
      path: f.path,
      size: f.bytes.length,
      sha256: (i + 1).toString(16).padStart(64, "0"),
    })),
  ];
  const full = {
    format: FULL_DESCRIPTION_FORMAT,
    key_text: "nemar.derivative-key.v1\n...",
    key: "a".repeat(64),
    GeneratedBy: {
      recipe: "nemar-floor",
      recipe_version: "1.0.0-b5",
      engine: "eegprep==0.5.0",
      image_digest: `sha256:${"b".repeat(64)}`,
      job_id: "job-1",
      process: { build: "source", commit: null, version: "0.1.10" },
    },
    SourceDatasets: [
      { id: "nm099996", version: "1.0.0", doi: null, license: "CC0-1.0", license_tier: "public" },
    ],
    Profile: "archive",
    Citation: "Derived from nm099996 version 1.0.0 by NEMAR's nemar-floor 1.0.0-b5.",
    Attribution: "A dataset, by its authors, version 1.0.0, CC0-1.0.",
    files,
  };

  test("the format matches the full description's describe writes", () => {
    const source = readFileSync(
      join(import.meta.dir, "..", "backend", "src", "services", "compute-derivatives.ts"),
      "utf8",
    );
    expect(source).toContain(
      `export const DERIVATIVE_DESCRIPTION_FORMAT = "${FULL_DESCRIPTION_FORMAT}";`,
    );
  });

  test("drops the runner file and keeps every other file's size and digest unchanged", () => {
    const out = publicDescription(full);
    expect(out.format).toBe(PUBLIC_DESCRIPTION_FORMAT);
    expect(Object.keys(out)).toEqual(Object.keys(full));
    expect(out.GeneratedBy).toEqual({
      recipe: "nemar-floor",
      recipe_version: "1.0.0-b5",
      engine: "eegprep==0.5.0",
      image_digest: `sha256:${"b".repeat(64)}`,
      job_id: "job-1",
    });
    expect(Object.keys(out.GeneratedBy)).toEqual([...PUBLIC_GENERATED_BY]);
    expect(out.SourceDatasets).toEqual(full.SourceDatasets);
    expect(out.Attribution).toBe(full.Attribution);
    expect(out.files).toEqual(files.slice(1));
    const text = publicDescriptionText(out);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).not.toContain("_runner.json");
    expect(text).not.toContain('"process"');
    expect(publicDescriptionText(publicDescription(full))).toBe(text);
  });

  test("refuses a description it cannot read", () => {
    const refused = (input: unknown) => {
      try {
        publicDescription(input);
      } catch (error) {
        expect(error).toBeInstanceOf(PublicViewError);
        return (error as PublicViewError).code;
      }
      return "accepted";
    };
    expect(refused(full)).toBe("accepted");
    expect(refused({ ...full, format: PUBLIC_DESCRIPTION_FORMAT })).toBe("description");
    const { job_id: _dropped, ...lacking } = full.GeneratedBy;
    expect(refused({ ...full, GeneratedBy: lacking })).toBe("description");
    expect(refused({ ...full, files: [...files, files[1]] })).toBe("description");
    expect(refused({ ...full, files: [{ path: "a", size: -1, sha256: "c".repeat(64) }] })).toBe(
      "description",
    );
    expect(refused({ ...full, files: undefined })).toBe("description");
  });
});
