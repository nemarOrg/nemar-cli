/**
 * The quality inventory, its sentences and its reader (ADR 0146 decisions 3 and 4, epic #2524 phase 0a).
 *
 * Pins, then agreement: a corpus is judged by Ajv on `inventory.schema.json` and by zod, and both must
 * give the verdict the corpus names. Then the rules a schema cannot state (`qualityInventoryProblem`,
 * one broken fixture per word), the state words against the vendored neuroschema bundle, the producers'
 * versions against their sources, the keys the website reads, the copy, and the digest list the website
 * copies by. The metric names are held to what the recipes write in quality-inventory-metrics.unit.test.ts.
 */

import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020";
import { findRecipe } from "../shared/compute-recipes";
import * as contractIndex from "../shared/contract/index";
import { NEUROSCHEMA_VERSION } from "../shared/contract/index";
import {
  QUALITY_AXES,
  QUALITY_CONTRACT_FILES_FORMAT,
  QUALITY_COPY,
  QUALITY_COPY_FORMAT,
  QUALITY_COPY_PLACEHOLDERS,
  QUALITY_COPY_READ_PREFIXES,
  QUALITY_COUNT_UNITS,
  QUALITY_DATATYPES,
  QUALITY_DIRECTIONS,
  QUALITY_ELEMENT_AXES,
  QUALITY_EVIDENCE,
  QUALITY_FIXABILITY,
  QUALITY_INVENTORY,
  QUALITY_INVENTORY_FORMAT,
  QUALITY_INVENTORY_PROBLEMS,
  QUALITY_LEVELS,
  QUALITY_PRODUCER_KINDS,
  QUALITY_STATES,
  QUALITY_VALUES,
  QualityCopySchema,
  type QualityInventory,
  QualityInventorySchema,
  type ReadonlyQualityInventory,
  fillQualityCopy,
  qualityElementsFor,
  qualityInventoryProblem,
  qualityProducerVersion,
} from "../shared/contract/quality-inventory";
// @ts-expect-error: a plain ES module script, no declaration file
import * as sumsScript from "../shared/contract/quality/build-sums.mjs";
import inventorySchema from "../shared/contract/quality/inventory.schema.json";
import { METADATA_CHECKER } from "../shared/metadata-quality/version";

const ROOT = join(import.meta.dir, "..");
const QUALITY_DIR = join(ROOT, "shared/contract/quality");
const jsonOf = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const { contractSums, serializeSums, sumsDifferences, QUALITY_CONTRACT_FILES } = sumsScript as {
  contractSums: (bytes: Map<string, Buffer>) => {
    format: string;
    item_set_version: string;
    neuroschema_version: string;
    files: { path: string; size: number; sha256: string }[];
  };
  serializeSums: (sums: unknown) => Buffer;
  sumsDifferences: (
    dir: string,
    sums: { files: { path: string; size: number; sha256: string }[] },
  ) => string[];
  QUALITY_CONTRACT_FILES: string[];
};

const ajv = new Ajv2020({ allErrors: true, strict: true });
const ajvInventory = ajv.compile(inventorySchema);

/** A deep copy of the committed inventory and copy, to break one thing in. */
const committed = (): { inventory: QualityInventory; copy: Record<string, string> } => ({
  inventory: structuredClone(QUALITY_INVENTORY) as QualityInventory,
  copy: { ...QUALITY_COPY },
});
const elementOf = <I extends ReadonlyQualityInventory>(inventory: I, id: string) => {
  const found = inventory.elements.find((e) => e.id === id);
  if (!found) throw new Error(`no element ${id}`);
  return found;
};

describe("the words and numbers are the contract's", () => {
  test("every exported constant is pinned", () => {
    expect(QUALITY_INVENTORY_FORMAT).toBe("nemar.quality-inventory.v1");
    expect(QUALITY_COPY_FORMAT).toBe("nemar.quality-copy.v1");
    expect(QUALITY_CONTRACT_FILES_FORMAT).toBe("nemar.contract-files.v1");
    expect(QUALITY_AXES).toEqual(["signal", "metadata", "annotation"]);
    expect(QUALITY_ELEMENT_AXES).toEqual(["signal", "metadata", "annotation", "precondition"]);
    expect(QUALITY_LEVELS).toEqual(["dataset", "recording", "channel", "component", "event"]);
    expect(QUALITY_DATATYPES).toEqual(["eeg", "meg", "ieeg", "emg", "nirs", "motion"]);
    expect(QUALITY_EVIDENCE).toEqual([
      "file_fact",
      "validator",
      "pipeline",
      "model_judged",
      "curated",
    ]);
    expect(QUALITY_FIXABILITY).toEqual(["author", "curator", "upstream", "intrinsic"]);
    expect(QUALITY_DIRECTIONS).toEqual(["higher_better", "lower_better", "none"]);
    expect(QUALITY_STATES).toEqual([
      "measured",
      "not_applicable",
      "not_supported",
      "not_processed",
      "not_computable",
      "failed",
      "unknown",
      "withheld",
    ]);
    expect(QUALITY_VALUES).toEqual(["present", "placeholder", "absent"]);
    expect(QUALITY_COUNT_UNITS).toEqual(["recordings", "participants", "dataset"]);
    expect(QUALITY_PRODUCER_KINDS).toEqual([
      "recipe",
      "checker",
      "validator",
      "reader",
      "platform",
      "person",
    ]);
    expect(QUALITY_COPY_PLACEHOLDERS).toEqual([
      "count",
      "total",
      "datatype",
      "reason",
      "code",
      "rule",
      "version",
      "old_version",
      "current_version",
      "checker",
      "old_checker_version",
      "current_checker_version",
      "variable",
      "display",
      "blocking",
      "errors",
      "warnings",
      "missing",
      "word",
      "present",
      "fix",
      "recorded",
    ]);
    expect(QUALITY_COPY_READ_PREFIXES).toEqual([
      "state.",
      "state_word.",
      "value.",
      "qualifier.",
      "tally.",
      "coverage.",
      "banner.",
      "not_computable.",
      "info.",
      "footer.",
      "proxy.",
      "precondition.",
      "axis.",
      "heading.",
      "legend.",
      "datatype.",
      "fix.mirror",
      "fix.docs_link",
    ]);
    expect(QUALITY_INVENTORY_PROBLEMS).toEqual([
      "id_repeated",
      "id_axis_mismatch",
      "supported_outside_applies",
      "not_applicable_reason_mismatch",
      "reason_unknown",
      "reason_state_mismatch",
      "prerequisite_unknown",
      "prerequisite_cycle",
      "profile_unknown",
      "fix_key_unknown",
      "fix_on_intrinsic",
      "copy_key_unknown",
      "copy_key_unread",
      "copy_placeholder_unknown",
      "precondition_level",
      "producer_unknown",
      "fix_href_missing",
    ]);
  });

  test("item set 1.0.0: 11 signal, 13 metadata, 7 annotation and 2 precondition elements, 25 reasons", () => {
    expect(QUALITY_INVENTORY.item_set_version).toBe("1.0.0");
    const byAxis = Object.fromEntries(
      QUALITY_ELEMENT_AXES.map((axis) => [
        axis,
        QUALITY_INVENTORY.elements.filter((e) => e.axis === axis).length,
      ]),
    );
    expect(byAxis).toEqual({ signal: 11, metadata: 13, annotation: 7, precondition: 2 });
    expect(QUALITY_INVENTORY.reasons).toHaveLength(25);
    // The legacy profile names the 13 rows of the renewal proposal's table.
    expect(
      QUALITY_INVENTORY.elements.filter((e) => e.profiles.includes("eeg-bids-metadata-stats-2024")),
    ).toHaveLength(13);
  });

  test("the reader is exported by shared/contract/index", () => {
    for (const name of [
      "QualityInventorySchema",
      "QualityElementSchema",
      "QualityProducerSchema",
      "QualityReasonSchema",
      "QualityProfileSchema",
      "QualityCopySchema",
      "QUALITY_INVENTORY",
      "QUALITY_COPY",
      "qualityInventoryProblem",
      "qualityElementsFor",
      "fillQualityCopy",
      "qualityProducerVersion",
    ]) {
      expect((contractIndex as Record<string, unknown>)[name], name).toBeDefined();
    }
  });

  test("the inventory's neuroschema_version is NEUROSCHEMA_VERSION", () => {
    expect(QUALITY_INVENTORY.neuroschema_version).toBe(NEUROSCHEMA_VERSION);
  });
});

describe("producers", () => {
  test("nemar-floor and nemar-ica carry the registry's recipe versions", () => {
    for (const name of ["nemar-floor", "nemar-ica"]) {
      const recipe = findRecipe(name);
      expect(recipe, name).not.toBeNull();
      expect(QUALITY_INVENTORY.producers[name], name).toEqual({
        kind: "recipe",
        current_version: recipe?.version ?? "(no recipe)",
      });
      expect(qualityProducerVersion(name)).toBe(recipe?.version ?? "(no recipe)");
    }
  });

  test("@bids/validator carries the validation workflow's pin (validator-version.json)", () => {
    const pin = jsonOf(join(ROOT, "validator-version.json")) as {
      version: string;
      specifier: string;
    };
    expect(pin.specifier).toBe("jsr:@bids/validator");
    expect(QUALITY_INVENTORY.producers["@bids/validator"]).toEqual({
      kind: "validator",
      current_version: pin.version,
    });
  });

  test("nemar-zarr carries the converter's ZARR_ENGINE_VERSION (scripts/zarr/zarr_queue.py)", () => {
    const text = readFileSync(join(ROOT, "scripts/zarr/zarr_queue.py"), "utf8");
    const found = [...text.matchAll(/^ZARR_ENGINE_VERSION = "([^"]+)"$/gm)];
    expect(found).toHaveLength(1);
    expect(QUALITY_INVENTORY.producers["nemar-zarr"]).toEqual({
      kind: "reader",
      current_version: found[0]?.[1] ?? "(none)",
    });
  });

  test("nemar-metadata carries the metadata checker's version (shared/metadata-quality/version.ts)", () => {
    expect(QUALITY_INVENTORY.producers["nemar-metadata"]).toEqual({
      kind: "checker",
      current_version: METADATA_CHECKER.version,
    });
    expect(METADATA_CHECKER.name).toBe("nemar-metadata");
  });

  test("the rest are declared with their kinds; the unbuilt ones and the curator say null", () => {
    expect(QUALITY_INVENTORY.producers).toMatchObject({
      "nemar-annotation": { kind: "checker", current_version: null },
      "nemar-annotations": { kind: "recipe", current_version: null },
      // 1.0.0 is today's integrity rule (data_complete and bytes_present, ADR 0005 and ADR 0064): a pull
      // request that changes the rule bumps this version, so results under the old rule read as stale.
      "nemar-data-plane": { kind: "platform", current_version: "1.0.0" },
      curator: { kind: "person", current_version: null },
    });
    expect(Object.keys(QUALITY_INVENTORY.producers)).toHaveLength(9);
    expect(qualityProducerVersion("curator")).toBeNull();
    expect(() => qualityProducerVersion("nobody")).toThrow(/not declared/);
    expect(() => qualityProducerVersion("toString")).toThrow(/not declared/);
  });

  test("every element's producers are declared; the floor metrics name both recipes (lead ruling 7)", () => {
    for (const e of QUALITY_INVENTORY.elements) {
      for (const p of e.producers)
        expect(QUALITY_INVENTORY.producers[p], `${e.id}: ${p}`).toBeDefined();
    }
    for (const id of [
      "signal.percentGoodChannels",
      "signal.percentGoodSamples",
      "signal.lineNoiseBeforeDb",
      "signal.lineNoiseAfterDb",
      "signal.nNotAssessedChannels",
      "signal.nNoiseOnlyChannels",
    ]) {
      expect(elementOf(QUALITY_INVENTORY, id).producers, id).toEqual(["nemar-floor", "nemar-ica"]);
    }
    expect(elementOf(QUALITY_INVENTORY, "signal.percentBrainComponents").producers).toEqual([
      "nemar-ica",
    ]);
  });
});

/**
 * Producers an element with a non-empty `supported_for` names that are not built yet (the ADR index's
 * TOLERATED_GAPS pattern). Every producer of a supported element must have a non-null
 * `current_version`, or a reader cannot say a result is stale; these are the exceptions while the epic
 * builds them, each with a null version in inventory.json. The pull request that ships a producer sets
 * its version and deletes its entry; an entry whose producer is versioned, undeclared or names no
 * supported element fails below. The epic-to-dev seam review checks that this set is empty: an element
 * whose producer is still unbuilt then gets `supported_for: []` (lead ruling, 2026-11-28).
 */
const PRODUCERS_IN_THIS_EPIC: ReadonlySet<string> = new Set([
  "nemar-annotation", // phase 7, #2529
]);

/** The producers of supported elements that have no current version and no declared exception. */
function unversionedProducers(
  inventory: ReadonlyQualityInventory,
  excepted: ReadonlySet<string>,
): string[] {
  const named = new Set(
    inventory.elements.filter((e) => e.supported_for.length > 0).flatMap((e) => e.producers),
  );
  return [...named]
    .filter((p) => inventory.producers[p]?.current_version === null && !excepted.has(p))
    .sort();
}

/** Why each exception is left behind, read from the inventory alone: empty when every entry is due. */
function staleExceptions(
  inventory: ReadonlyQualityInventory,
  excepted: ReadonlySet<string>,
): string[] {
  const stale: string[] = [];
  for (const producer of [...excepted].sort()) {
    const declared = Object.hasOwn(inventory.producers, producer)
      ? inventory.producers[producer]
      : undefined;
    if (declared === undefined) {
      stale.push(`${producer} is not declared: delete its entry`);
    } else if (declared.current_version !== null) {
      stale.push(`${producer} is versioned: delete its entry`);
    }
    if (
      !inventory.elements.some((e) => e.supported_for.length > 0 && e.producers.includes(producer))
    ) {
      stale.push(`${producer} names no supported element: delete its entry`);
    }
  }
  return stale;
}

describe("every supported element's producer is versioned, or a declared exception", () => {
  test("no producer of a supported element lacks a current version outside the exceptions", () => {
    expect(unversionedProducers(QUALITY_INVENTORY, PRODUCERS_IN_THIS_EPIC)).toEqual([]);
  });

  test("no exception is left behind: each is declared, unversioned and names a supported element", () => {
    expect(PRODUCERS_IN_THIS_EPIC.size).toBeGreaterThan(0);
    expect(staleExceptions(QUALITY_INVENTORY, PRODUCERS_IN_THIS_EPIC)).toEqual([]);
  });

  test("the checks report a missing version and every kind of stale entry", () => {
    let { inventory } = committed();
    expect(unversionedProducers(inventory, new Set())).toEqual(["nemar-annotation"]);
    inventory.producers["nemar-zarr"] = { kind: "reader", current_version: null };
    expect(unversionedProducers(inventory, PRODUCERS_IN_THIS_EPIC)).toEqual(["nemar-zarr"]);
    // The curator produces only unsupported elements, so it needs no version; give it a supported one
    // and its missing version is reported.
    expect(unversionedProducers(inventory, PRODUCERS_IN_THIS_EPIC)).not.toContain("curator");
    elementOf(inventory, "annotation.c6_annotation_checked").supported_for = ["eeg"];
    expect(unversionedProducers(inventory, PRODUCERS_IN_THIS_EPIC)).toEqual([
      "curator",
      "nemar-zarr",
    ]);

    ({ inventory } = committed());
    inventory.producers["nemar-annotation"] = { kind: "checker", current_version: "1.0.0" };
    expect(staleExceptions(inventory, PRODUCERS_IN_THIS_EPIC)).toEqual([
      "nemar-annotation is versioned: delete its entry",
    ]);
    ({ inventory } = committed());
    expect(staleExceptions(inventory, new Set(["nobody"]))).toEqual([
      "nobody is not declared: delete its entry",
      "nobody names no supported element: delete its entry",
    ]);
    // nemar-annotations is declared and unversioned, but every element it produces is unsupported.
    expect(staleExceptions(inventory, new Set(["nemar-annotations"]))).toEqual([
      "nemar-annotations names no supported element: delete its entry",
    ]);
  });
});

describe("the keys the website reads (website#625)", () => {
  // Literal on purpose: deleting any one of these from copy.json must fail here, naming it.
  const WEBSITE_KEYS = [
    ...QUALITY_STATES.map((s) => `state.${s}`),
    ...QUALITY_STATES.map((s) => `state_word.${s}`),
    ...QUALITY_VALUES.map((v) => `value.${v}`),
    ...QUALITY_AXES.flatMap((axis) =>
      QUALITY_STATES.filter((s) => s !== "measured").map((s) => `banner.${axis}.${s}`),
    ),
    ...QUALITY_AXES.map((axis) => `axis.${axis}`),
    "qualifier.stale_dataset",
    "qualifier.stale_unrecorded",
    "qualifier.stale_checker",
    "qualifier.stale_both",
    "qualifier.not_supported_part",
    // For an element whose supported_for is empty: names no modality (website#625 review).
    "qualifier.not_supported_any",
    "info.direction.higher_better",
    "info.direction.lower_better",
    "info.direction.none",
    "info.exported",
    "info.evidence.pattern",
    "precondition.integrity.present",
    // The catalog stores byte sizes, so the website fills this one with two sizes (website#625 review).
    "precondition.integrity.present_bytes",
    "precondition.integrity.complete",
    "precondition.integrity.incomplete",
    "precondition.integrity.not_audited",
    "precondition.conformance.not_stored",
    "precondition.conformance.passed",
    "precondition.conformance.failed",
    "legend.title",
    "footer.how_computed",
    "heading.version",
    "tally.part",
    "coverage.recordings",
    "coverage.participants",
    "coverage.summary_caption",
    "coverage.rest_not_applicable",
    ...QUALITY_COUNT_UNITS.map((u) => `not_computable.${u}`),
    ...QUALITY_COUNT_UNITS.map((u) => `not_computable.blocked_by.${u}`),
    ...QUALITY_DATATYPES.map((d) => `datatype.${d}`),
    "proxy.label",
    "fix.mirror",
    "fix.mirror_with",
    "fix.docs_link",
    ...QUALITY_INVENTORY.reasons.map((r) => `reason.${r.word}`),
  ];

  test("every key exists in copy.json (MUTATION: delete one, and this names it)", () => {
    expect(WEBSITE_KEYS.filter((k) => k.startsWith("banner."))).toHaveLength(21);
    for (const key of WEBSITE_KEYS) expect(Object.hasOwn(QUALITY_COPY, key), key).toBe(true);
    const { copy } = committed();
    Reflect.deleteProperty(copy, "legend.title");
    expect(WEBSITE_KEYS.filter((key) => !Object.hasOwn(copy, key))).toEqual(["legend.title"]);
  });

  test("the bytes integrity sentence and the modality-free not_supported sentence (website#625 review)", () => {
    expect(
      fillQualityCopy("precondition.integrity.present_bytes", {
        present: "1.2 GB",
        total: "1.5 GB",
      }),
    ).toBe("1.2 GB of 1.5 GB of data are present.");
    // The file-count sentence stays: the website's integrity line still reads it.
    expect(Object.hasOwn(QUALITY_COPY, "precondition.integrity.present")).toBe(true);
    // An element with an empty supported_for has no modality to name, so the sentence takes no value.
    // A qualifier, not a state.* key: state.* holds exactly the eight state words.
    expect(QUALITY_COPY["qualifier.not_supported_any"]).not.toContain("{");
    expect(fillQualityCopy("qualifier.not_supported_any")).toBe(
      "Not supported yet. This is not a pending run.",
    );
    expect(QUALITY_COPY["state.not_supported"]).toContain("{datatype}");
    expect(QUALITY_INVENTORY.elements.some((e) => e.supported_for.length === 0)).toBe(true);
  });

  test("every fix.* has an absolute docs.nemar.org .href with no placeholder", () => {
    const fixes = QUALITY_INVENTORY.elements.flatMap((e) => (e.fix === null ? [] : [e.fix]));
    expect(fixes).toHaveLength(16);
    for (const fix of fixes) {
      const href = QUALITY_COPY[`${fix}.href`];
      expect(href, fix).toStartWith("https://docs.nemar.org/");
      expect(href, fix).not.toContain("{");
    }
  });

  test("withheld: an anonymous deposit and a dataset the caller cannot see are withheld, by name", () => {
    for (const w of ["anonymous_deposit", "not_public", "small_cell"]) {
      expect(
        QUALITY_INVENTORY.reasons.find((r) => r.word === w),
        w,
      ).toEqual({ word: w, states: ["withheld"], copy: `reason.${w}`, blocks_on: null });
    }
  });
});

describe("agreement: Ajv on inventory.schema.json and zod give the corpus's verdict", () => {
  type Mutate = (inventory: Record<string, unknown>, element: Record<string, unknown>) => void;
  const astral = "\u{1F9E0}";
  const CASES: [string, boolean, Mutate][] = [
    ["the committed inventory", true, () => {}],
    [
      "display_name of 48 code points with an astral character",
      true,
      (_, e) => {
        e.display_name = `${astral}${"a".repeat(47)}`;
      },
    ],
    [
      "display_precision 6",
      true,
      (_, e) => {
        e.display_precision = 6;
      },
    ],
    [
      "an unknown key on an element",
      false,
      (_, e) => {
        e.colour = "red";
      },
    ],
    [
      "an unknown key at the root",
      false,
      (i) => {
        i.extra = 1;
      },
    ],
    [
      "an id with a prefix that is no axis",
      false,
      (_, e) => {
        e.id = "quality.percentGoodChannels";
      },
    ],
    [
      "applies_to empty",
      false,
      (_, e) => {
        e.applies_to = [];
      },
    ],
    [
      "applies_to repeated",
      false,
      (_, e) => {
        e.applies_to = ["eeg", "eeg"];
      },
    ],
    [
      "an unknown datatype",
      false,
      (_, e) => {
        e.applies_to = ["eeg", "fmri"];
      },
    ],
    [
      "display_precision 7",
      false,
      (_, e) => {
        e.display_precision = 7;
      },
    ],
    [
      "display_precision 1.5",
      false,
      (_, e) => {
        e.display_precision = 1.5;
      },
    ],
    [
      "display_name of 49 code points with an astral character",
      false,
      (_, e) => {
        e.display_name = `${astral}${"a".repeat(48)}`;
      },
    ],
    [
      "a fix that does not start fix.",
      false,
      (_, e) => {
        e.fix = "readme";
      },
    ],
    [
      "producers empty",
      false,
      (_, e) => {
        e.producers = [];
      },
    ],
    [
      "a member missing",
      false,
      (_, e) => {
        e.count_unit = undefined;
      },
    ],
    [
      "an exported_variable with two colons",
      false,
      (_, e) => {
        e.exported_variable = "a:b:c";
      },
    ],
    [
      "a reason state that is no state",
      false,
      (i) => {
        (i.reasons as Record<string, unknown>[])[0].states = ["stale"];
      },
    ],
    [
      "a wrong format word",
      false,
      (i) => {
        i.format = "nemar.quality-inventory.v2";
      },
    ],
  ];

  test("both engines give every case its verdict", () => {
    expect(CASES.some(([, v]) => v)).toBe(true);
    expect(CASES.some(([, v]) => !v)).toBe(true);
    for (const [label, verdict, mutate] of CASES) {
      const doc = JSON.parse(JSON.stringify(QUALITY_INVENTORY)) as Record<string, unknown>;
      const element = (doc.elements as Record<string, unknown>[])[0];
      mutate(doc, element);
      const plain = JSON.parse(JSON.stringify(doc));
      expect(ajvInventory(plain), `${label} (Ajv): ${JSON.stringify(ajvInventory.errors)}`).toBe(
        verdict,
      );
      expect(QualityInventorySchema.safeParse(plain).success, `${label} (zod)`).toBe(verdict);
    }
  });

  test("both accept the committed inventory.json byte for byte, and zod accepts copy.json", () => {
    const raw = jsonOf(join(QUALITY_DIR, "inventory.json"));
    expect(ajvInventory(raw)).toBe(true);
    expect(QualityInventorySchema.parse(raw)).toEqual(QUALITY_INVENTORY);
    const copy = jsonOf(join(QUALITY_DIR, "copy.json"));
    expect(QualityCopySchema.parse(copy).copy).toEqual({ ...QUALITY_COPY });
    expect(QualityCopySchema.safeParse({ ...copy, extra: 1 }).success).toBe(false);
    expect(QualityCopySchema.safeParse({ ...copy, copy: { "No.Key": "x" } }).success).toBe(false);
    // copy.json is written with its keys sorted.
    const keys = Object.keys(copy.copy);
    expect(keys).toEqual([...keys].sort());
  });
});

describe("qualityInventoryProblem", () => {
  test("null for the committed files", () => {
    expect(qualityInventoryProblem(QUALITY_INVENTORY, QUALITY_COPY)).toBeNull();
  });

  type Break = (i: QualityInventory, c: Record<string, string>) => void;
  const BREAKS: [(typeof QUALITY_INVENTORY_PROBLEMS)[number], Break][] = [
    [
      "id_repeated",
      (i) => {
        i.elements.push(structuredClone(i.elements[0]));
      },
    ],
    [
      "id_axis_mismatch",
      (i) => {
        elementOf(i, "signal.icaRank").axis = "metadata";
      },
    ],
    [
      "supported_outside_applies",
      (i) => {
        elementOf(i, "signal.lineNoiseBeforeDb").supported_for.push("nirs");
      },
    ],
    [
      "not_applicable_reason_mismatch",
      (i) => {
        elementOf(i, "signal.icaRank").not_applicable_reason = "no_mains_pickup";
      },
    ],
    [
      "reason_unknown",
      (i) => {
        elementOf(i, "signal.lineNoiseBeforeDb").not_applicable_reason = "no_such_reason";
      },
    ],
    [
      "reason_state_mismatch",
      (i) => {
        elementOf(i, "signal.lineNoiseBeforeDb").not_applicable_reason = "small_cell";
      },
    ],
    [
      "prerequisite_unknown",
      (i) => {
        elementOf(i, "signal.icaRank").prerequisites.push("metadata.nothing");
      },
    ],
    [
      "prerequisite_cycle",
      (i) => {
        elementOf(i, "metadata.readme").prerequisites.push("metadata.ethics_statement");
      },
    ],
    [
      "profile_unknown",
      (i) => {
        elementOf(i, "metadata.readme").profiles.push("no-such-profile");
      },
    ],
    [
      "fix_key_unknown",
      (i) => {
        elementOf(i, "metadata.readme").fix = "fix.nothing";
      },
    ],
    [
      "fix_on_intrinsic",
      (i) => {
        elementOf(i, "metadata.readme").fixability = "intrinsic";
      },
    ],
    [
      "copy_key_unknown",
      (_, c) => {
        Reflect.deleteProperty(c, "reason.small_cell");
      },
    ],
    [
      "copy_key_unread",
      (_, c) => {
        c["stray.key"] = "A sentence nobody reads.";
      },
    ],
    [
      "copy_placeholder_unknown",
      (_, c) => {
        c["state.measured"] = "Measured {nope}";
      },
    ],
    [
      "precondition_level",
      (i) => {
        elementOf(i, "precondition.integrity").level = "recording";
      },
    ],
    [
      "producer_unknown",
      (i) => {
        elementOf(i, "signal.icaRank").producers = ["nobody"];
      },
    ],
    [
      "fix_href_missing",
      (_, c) => {
        Reflect.deleteProperty(c, "fix.readme.href");
      },
    ],
  ];

  test("one fixture per word, in order: each breaks exactly its rule", () => {
    expect(BREAKS.map(([word]) => word)).toEqual([...QUALITY_INVENTORY_PROBLEMS]);
    for (const [word, breakIt] of BREAKS) {
      const { inventory, copy } = committed();
      breakIt(inventory, copy);
      expect(qualityInventoryProblem(inventory, copy), word).toBe(word);
    }
  });

  test("the extra cases: a repeated reason word or profile id, an unknown blocks_on", () => {
    let { inventory, copy } = committed();
    inventory.reasons.push(structuredClone(inventory.reasons[0]));
    expect(qualityInventoryProblem(inventory, copy)).toBe("id_repeated");
    ({ inventory, copy } = committed());
    inventory.profiles.push(structuredClone(inventory.profiles[0]));
    expect(qualityInventoryProblem(inventory, copy)).toBe("id_repeated");
    ({ inventory, copy } = committed());
    inventory.reasons[0].blocks_on = "signal.nothing";
    expect(qualityInventoryProblem(inventory, copy)).toBe("prerequisite_unknown");
    ({ inventory, copy } = committed());
    inventory.reasons[0].blocks_on = "signal.icaRank";
    expect(qualityInventoryProblem(inventory, copy)).toBeNull();
    // A self-loop is a cycle.
    ({ inventory, copy } = committed());
    elementOf(inventory, "signal.icaRank").prerequisites.push("signal.icaRank");
    expect(qualityInventoryProblem(inventory, copy)).toBe("prerequisite_cycle");
  });
});

describe("states: the inventory's words are neuroschema's", () => {
  const bundle = jsonOf(join(ROOT, "shared/contract/neuroschema/dataset.bundle.json")) as {
    schemas: ({ $id: string } & Record<string, unknown>)[];
  };
  const schemaOf = (id: string) => {
    const found = bundle.schemas.find((s) => s.$id === id);
    if (!found) throw new Error(`${id} is not in the bundle`);
    return found as Record<string, unknown>;
  };

  test("QUALITY_STATES, the copy's state.* and state_word.* keys and qualityState's enum are the same eight", () => {
    const words = schemaOf("nsc:/definitions/qualityState.schema.json").enum as string[];
    expect(words).toHaveLength(8);
    expect([...QUALITY_STATES]).toEqual(words);
    const keysOf = (prefix: string) =>
      Object.keys(QUALITY_COPY)
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
        .sort();
    expect(keysOf("state.")).toEqual([...words].sort());
    expect(keysOf("state_word.")).toEqual([...words].sort());
    for (const r of QUALITY_INVENTORY.reasons) {
      for (const s of r.states) expect(words, r.word).toContain(s);
    }
  });

  test("QUALITY_VALUES is qualityItemResult.value's enum without null, and so are the value.* keys", () => {
    const item = schemaOf("nsc:/definitions/qualityItemResult.schema.json") as {
      properties: { value: { enum: (string | null)[] } };
    };
    const values = item.properties.value.enum.filter((v): v is string => v !== null);
    expect([...QUALITY_VALUES]).toEqual(values);
    const keys = Object.keys(QUALITY_COPY).filter((k) => k.startsWith("value."));
    expect(keys.map((k) => k.slice("value.".length)).sort()).toEqual([...values].sort());
  });

  test("every element id is a valid qualityItemResult id, and every reason word a failureCode", () => {
    const item = schemaOf("nsc:/definitions/qualityItemResult.schema.json") as {
      properties: { id: { pattern: string } };
    };
    const idRe = new RegExp(item.properties.id.pattern, "u");
    for (const e of QUALITY_INVENTORY.elements) expect(idRe.test(e.id), e.id).toBe(true);
    const types = schemaOf("nsc:/definitions/processingTypes.schema.json") as {
      $defs: { failureCode: { pattern: string }; metricName: { pattern: string } };
    };
    const codeRe = new RegExp(types.$defs.failureCode.pattern, "u");
    for (const r of QUALITY_INVENTORY.reasons) expect(codeRe.test(r.word), r.word).toBe(true);
    const metricRe = new RegExp(types.$defs.metricName.pattern, "u");
    for (const e of QUALITY_INVENTORY.elements) {
      if (e.exported_variable !== null) {
        expect(metricRe.test(e.exported_variable), e.exported_variable).toBe(true);
      }
    }
  });
});

describe("copy", () => {
  test("every fix and reason copy key exists, no key is unread, every placeholder is in the vocabulary", () => {
    for (const e of QUALITY_INVENTORY.elements) {
      if (e.fix !== null) expect(Object.hasOwn(QUALITY_COPY, e.fix), e.id).toBe(true);
    }
    for (const r of QUALITY_INVENTORY.reasons) {
      expect(Object.hasOwn(QUALITY_COPY, r.copy), r.word).toBe(true);
    }
    const referenced = new Set([
      ...QUALITY_INVENTORY.reasons.map((r) => r.copy),
      ...QUALITY_INVENTORY.elements.flatMap((e) =>
        e.fix === null ? [] : [e.fix, `${e.fix}.href`],
      ),
    ]);
    for (const key of Object.keys(QUALITY_COPY)) {
      const read =
        referenced.has(key) || QUALITY_COPY_READ_PREFIXES.some((prefix) => key.startsWith(prefix));
      expect(read, key).toBe(true);
    }
    const vocabulary: readonly string[] = QUALITY_COPY_PLACEHOLDERS;
    for (const [key, sentence] of Object.entries(QUALITY_COPY)) {
      for (const [, name] of sentence.matchAll(/\{([^{}]*)\}/g)) {
        expect(vocabulary, `${key}: {${name}}`).toContain(name);
      }
    }
    // Every fix.* sentence that counts says {count}, the recordings still missing the item.
    expect(QUALITY_COPY["fix.task_description"]).toContain("{count}");
  });

  test("fillQualityCopy fills, and throws on an unknown key and on a missing value", () => {
    expect(fillQualityCopy("state.not_computable", { reason: "x" })).toBe("Not computable: x.");
    expect(fillQualityCopy("state.measured")).toBe("Measured");
    expect(fillQualityCopy("coverage.recordings", { count: 0, total: 1 })).toBe(
      "0 of 1 recordings",
    );
    expect(() => fillQualityCopy("state.stale")).toThrow(/not declared/);
    expect(() => fillQualityCopy("toString")).toThrow(/not declared/);
    expect(() => fillQualityCopy("not_computable.recordings", { count: 3, total: 40 })).toThrow(
      /\{reason\}/,
    );
    // A value that looks like a placeholder is not filled again.
    expect(fillQualityCopy("state.failed", { code: "{reason}" })).toBe("Failed: {reason}.");
  });
});

describe("qualityElementsFor", () => {
  test("metadata for MEG: labels_1020 is not applicable, readability applies", () => {
    const rows = qualityElementsFor("metadata", ["meg"]);
    expect(rows.map((r) => r.element.id)).toEqual(
      QUALITY_INVENTORY.elements.filter((e) => e.axis === "metadata").map((e) => e.id),
    );
    const row = (id: string) => rows.find((r) => r.element.id === id);
    expect(row("metadata.labels_1020")).toMatchObject({
      applies: [],
      notApplicable: ["meg"],
      notSupported: [],
    });
    expect(row("metadata.readability")).toMatchObject({
      applies: ["meg"],
      notApplicable: [],
      notSupported: [],
    });
  });

  test("signal for MEG: every element is not supported, but brain components, which is not applicable", () => {
    const rows = qualityElementsFor("signal", ["meg"]);
    expect(rows).toHaveLength(11);
    for (const r of rows) {
      if (r.element.id === "signal.percentBrainComponents") {
        expect(r).toMatchObject({ applies: [], notApplicable: ["meg"], notSupported: [] });
      } else {
        expect(r, r.element.id).toMatchObject({
          applies: [],
          notApplicable: [],
          notSupported: ["meg"],
        });
      }
    }
  });

  test("several datatypes split per element; unknown and repeated datatypes count once or not at all", () => {
    const rows = qualityElementsFor("signal", ["nirs", "eeg", "fmri", "eeg"]);
    const line = rows.find((r) => r.element.id === "signal.lineNoiseBeforeDb");
    expect(line).toMatchObject({ applies: ["eeg"], notApplicable: ["nirs"], notSupported: [] });
    expect(qualityElementsFor("signal", ["fmri"])).toEqual([]);
    expect(qualityElementsFor("precondition", ["eeg"]).map((r) => r.element.id)).toEqual([
      "precondition.integrity",
      "precondition.conformance",
    ]);
  });
});

describe("display names and count units in the sentences", () => {
  test("every datatype has a display name in BIDS casing, and callers fill {datatype} with it", () => {
    expect(QUALITY_DATATYPES.map((d) => QUALITY_COPY[`datatype.${d}`])).toEqual([
      "EEG",
      "MEG",
      "iEEG",
      "EMG",
      "NIRS",
      "motion",
    ]);
    expect(
      Object.keys(QUALITY_COPY)
        .filter((k) => k.startsWith("datatype."))
        .sort(),
    ).toEqual(QUALITY_DATATYPES.map((d) => `datatype.${d}`).sort());
    expect(
      fillQualityCopy("banner.metadata.not_supported", {
        datatype: fillQualityCopy("datatype.meg"),
      }),
    ).toBe("Metadata completeness is not available for MEG yet: NEMAR has no checker for it.");
  });

  test("not_supported banners say nothing is pending, on every axis", () => {
    expect(QUALITY_COPY["banner.signal.not_supported"]).toContain("NEMAR assesses EEG today");
    for (const axis of ["metadata", "annotation"]) {
      expect(QUALITY_COPY[`banner.${axis}.not_supported`], axis).toEndWith(
        ": NEMAR has no checker for it.",
      );
    }
  });

  test("not-computable sentences come per count unit: a dataset element never reads 1 of 1 recordings", () => {
    for (const unit of QUALITY_COUNT_UNITS) {
      expect(Object.hasOwn(QUALITY_COPY, `not_computable.${unit}`), unit).toBe(true);
      expect(Object.hasOwn(QUALITY_COPY, `not_computable.blocked_by.${unit}`), unit).toBe(true);
    }
    expect(QUALITY_COPY["state.not_computable"]).not.toContain("recordings");
    const values = { count: 3, total: 40, reason: "x", display: "Brain components", blocking: "y" };
    expect(fillQualityCopy("not_computable.recordings", values)).toBe(
      "Not computable for 3 of 40 recordings: x.",
    );
    expect(fillQualityCopy("not_computable.blocked_by.recordings", values)).toBe(
      "Brain components not computable for 3 recordings: no y.",
    );
    expect(fillQualityCopy("not_computable.dataset", values)).toBe(
      "Not computable for this dataset: x.",
    );
    expect(fillQualityCopy("not_computable.blocked_by.dataset", values)).toBe(
      "Brain components not computable for this dataset: no y.",
    );
    for (const unit of ["participants", "dataset"]) {
      expect(QUALITY_COPY[`not_computable.${unit}`], unit).not.toContain("recordings");
      expect(QUALITY_COPY[`not_computable.blocked_by.${unit}`], unit).not.toContain("recordings");
    }
    // The six dataset-level elements with prerequisites, which a hard-coded "recordings" would misread.
    expect(
      QUALITY_INVENTORY.elements
        .filter((e) => e.count_unit === "dataset" && e.prerequisites.length > 0)
        .map((e) => e.id),
    ).toEqual([
      "metadata.ethics_statement",
      "metadata.channel_consistency",
      "annotation.c2_hed_declared",
      "annotation.c3_hed_valid",
      "annotation.c5_hed_richness",
      "annotation.c6_annotation_checked",
    ]);
  });
});

describe("the shared inventory is frozen", () => {
  test("a push or an assignment on the inventory or a returned element throws", () => {
    expect(Object.isFrozen(QUALITY_INVENTORY)).toBe(true);
    expect(Object.isFrozen(QUALITY_COPY)).toBe(true);
    const element = qualityElementsFor("signal", ["eeg"])[0]?.element;
    expect(element).toBe(QUALITY_INVENTORY.elements[0]);
    // The types refuse these too (readonly); the casts are for the runtime check.
    expect(() => (QUALITY_INVENTORY.elements as unknown as unknown[]).push({})).toThrow(TypeError);
    expect(() => {
      (element as { display_name: string }).display_name = "x";
    }).toThrow(TypeError);
    expect(() => (element?.applies_to as unknown as string[]).push("x")).toThrow(TypeError);
    expect(() => {
      (QUALITY_INVENTORY.producers as Record<string, unknown>).nobody = {};
    }).toThrow(TypeError);
    expect(() => {
      (QUALITY_COPY as Record<string, string>)["state.measured"] = "x";
    }).toThrow(TypeError);
    expect(QUALITY_INVENTORY.elements[0]?.display_name).toBe("Good channels");
    // A copy for a test to break is a plain, writable clone.
    const { inventory } = committed();
    inventory.elements.push(structuredClone(inventory.elements[0]));
    expect(inventory.elements).toHaveLength(QUALITY_INVENTORY.elements.length + 1);
  });
});

describe("SHA256SUMS.json, the list the website copies by", () => {
  const sumsBytes = readFileSync(join(QUALITY_DIR, "SHA256SUMS.json"));
  const sums = JSON.parse(sumsBytes.toString("utf8"));

  test("format, versions, file list and every size and digest", () => {
    expect(sums.format).toBe(QUALITY_CONTRACT_FILES_FORMAT);
    expect(sums.generated_by).toBe("shared/contract/quality/build-sums.mjs");
    expect(sums.item_set_version).toBe(QUALITY_INVENTORY.item_set_version);
    expect(sums.neuroschema_version).toBe(QUALITY_INVENTORY.neuroschema_version);
    expect(sums).not.toHaveProperty("source_commit");
    expect(sums.files.map((f: { path: string }) => f.path)).toEqual([
      "copy.json",
      "inventory.json",
      "inventory.schema.json",
    ]);
    expect(QUALITY_CONTRACT_FILES).toEqual(sums.files.map((f: { path: string }) => f.path));
    const bytes = new Map<string, Buffer>(
      QUALITY_CONTRACT_FILES.map((p) => [p, readFileSync(join(QUALITY_DIR, p))]),
    );
    for (const f of sums.files as { path: string; size: number; sha256: string }[]) {
      const b = bytes.get(f.path) as Buffer;
      expect(b.length, f.path).toBe(f.size);
      expect(new Bun.CryptoHasher("sha256").update(b).digest("hex"), f.path).toBe(f.sha256);
    }
    expect(serializeSums(contractSums(bytes)).equals(sumsBytes)).toBe(true);
    expect(sumsDifferences(QUALITY_DIR, sums)).toEqual([]);
  });

  test("the comparison reports a flipped byte, a missing file and an unlisted one (MUTATION)", () => {
    const dir = mkdtempSync(join(tmpdir(), "nemar-quality-sums-"));
    try {
      for (const p of [...QUALITY_CONTRACT_FILES, "SHA256SUMS.json"]) {
        copyFileSync(join(QUALITY_DIR, p), join(dir, p));
      }
      expect(sumsDifferences(dir, sums)).toEqual([]);
      const target = join(dir, "copy.json");
      const original = readFileSync(target);
      const flipped = Buffer.from(original);
      flipped[10] ^= 1;
      writeFileSync(target, flipped);
      expect(sumsDifferences(dir, sums)).toEqual(["copy.json differs from its SHA-256"]);
      rmSync(target);
      expect(sumsDifferences(dir, sums)).toEqual(["copy.json is missing"]);
      writeFileSync(target, original);
      writeFileSync(join(dir, "extra.json"), "{}\n");
      expect(sumsDifferences(dir, sums)).toEqual(["extra.json is not listed"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A generous timeout: the spawn starts bun and git cold, which right after `bun install` can take
  // longer than the default five seconds.
  test("build-sums.mjs --check exits 0 on the committed files", () => {
    const r = Bun.spawnSync(["bun", join(QUALITY_DIR, "build-sums.mjs"), "--check"], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(r.exitCode, r.stderr.toString()).toBe(0);
  }, 30_000);
});
