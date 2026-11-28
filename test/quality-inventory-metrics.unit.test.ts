/**
 * The inventory's signal elements name metrics the recipes and plugins really write (ADR 0146
 * decision 3, epic #2524 phase 0a).
 *
 * The metric names come from nemar-process's own product, the pinned fixture
 * `test/fixtures/quality/ica-views/` (held byte for byte to nemar-process at its source_commit by
 * test/quality-documents-contract.unit.test.ts): the recording record's `extensions.nemar.metrics`
 * (the recipe metrics of nemar-floor and nemar-ica), every plugin metric (`<plugin>:<name>`) in its
 * `processingSteps[].qualityMetrics`, and the keys of the dataset summary's
 * `recipes.nemar-ica.distributions`. Every signal element's exported variable is in that set, every
 * distribution has an element, and each recipe metric's unit is the element's stored unit.
 *
 * The plugin manifests are read from a nemar-process checkout named by `NEMAR_PROCESS_DIR` (CI: the
 * sparse `process-copy` of `dev`): each parses under PluginManifestSchema and declares only metrics in
 * the set. Under `NEMAR_REQUIRE_PROCESS_RECIPES=1` a missing manifest fails; without the variable the
 * comparison skips, with its reason logged.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PluginManifestSchema } from "../shared/contract/plugin-manifest";
import {
  QUALITY_INVENTORY,
  type ReadonlyQualityElement,
} from "../shared/contract/quality-inventory";

const PRODUCT = join(import.meta.dir, "fixtures/quality/ica-views/product");
const RECORD = join(
  PRODUCT,
  "sub-CUCOV076/eeg/sub-CUCOV076_task-COVID_desc-nemarica_signalJourney.json",
);
const SUMMARY = join(PRODUCT, "desc-nemarica_dataquality.json");
const jsonOf = (path: string) => JSON.parse(readFileSync(path, "utf8"));

type Metric = { unit: string; recipe?: { name: string } };
const record = jsonOf(RECORD) as {
  extensions: { nemar: { metrics: Record<string, Metric> } };
  processingSteps: { qualityMetrics?: Record<string, unknown> }[];
};
const summary = jsonOf(SUMMARY) as {
  recipes: { "nemar-ica": { distributions: Record<string, { unit: string }> } };
};

const recipeMetrics = record.extensions.nemar.metrics;
const pluginMetrics = record.processingSteps.flatMap((step) =>
  Object.keys(step.qualityMetrics ?? {}).filter((name) => name.includes(":")),
);
const distributions = summary.recipes["nemar-ica"].distributions;
/** Every metric name the recipes and plugins write in the pinned product. */
const WRITTEN = new Set([
  ...Object.keys(recipeMetrics),
  ...pluginMetrics,
  ...Object.keys(distributions),
]);

const signal = QUALITY_INVENTORY.elements.filter((e) => e.axis === "signal");
const byVariable = new Map(
  QUALITY_INVENTORY.elements.flatMap((e) =>
    e.exported_variable === null ? [] : [[e.exported_variable, e] as const],
  ),
);

/**
 * How a stored unit reads in the inventory: a recipe's `count` is a number of components, iterations
 * or channels; a `fraction` is shown as % with display_scale 100; a `nat` is shown as nats.
 */
function storedUnitMatches(stored: string, element: ReadonlyQualityElement): boolean {
  switch (stored) {
    case "%":
    case "dB":
      return element.unit === stored && element.display_scale === null;
    case "count":
      return (
        ["components", "iterations", "channels"].includes(element.unit ?? "") &&
        element.display_scale === null
      );
    case "fraction":
      return element.unit === "%" && element.display_scale === 100;
    case "nat":
      return element.unit === "nats" && element.display_scale === null;
    default:
      return false;
  }
}

describe("the inventory's metrics are the ones the pinned product writes", () => {
  test("the product holds the recipe metrics, the plugin metrics and the distributions", () => {
    // Guards the guard: an empty set would make every comparison below pass.
    for (const name of [
      "percentGoodChannels",
      "percentGoodSamples",
      "lineNoiseBeforeDb",
      "lineNoiseAfterDb",
      "nNotAssessedChannels",
      "nNoiseOnlyChannels",
      "icaRank",
      "icaIterations",
      "asrBurstFraction",
    ]) {
      expect(Object.keys(recipeMetrics), name).toContain(name);
    }
    expect(pluginMetrics).toContain("nemar-quality:percentBrainComponents");
    expect(Object.keys(distributions).length).toBeGreaterThanOrEqual(8);
  });

  test("every signal element's exported variable is written", () => {
    expect(signal).toHaveLength(11);
    for (const e of signal) {
      expect(e.exported_variable, e.id).not.toBeNull();
      expect(WRITTEN.has(e.exported_variable as string), `${e.id}: ${e.exported_variable}`).toBe(
        true,
      );
    }
  });

  test("every distribution is some element's exported variable (an undeclared one would be dropped)", () => {
    for (const name of Object.keys(distributions)) {
      expect(byVariable.get(name)?.axis, name).toBe("signal");
    }
  });

  test("a plugin metric names the recipe it runs inside, and its plugin is the variable's prefix", () => {
    for (const e of signal.filter((x) => x.exported_variable?.includes(":"))) {
      expect(e.producers, e.id).toEqual(["nemar-ica"]);
      expect(e.exported_variable?.split(":")[0], e.id).toBe("nemar-quality");
    }
  });

  test("each recipe metric's stored unit is the element's unit (a unit change upstream fails here)", () => {
    for (const e of signal) {
      const variable = e.exported_variable as string;
      const stored = recipeMetrics[variable]?.unit ?? distributions[variable]?.unit;
      expect(stored, `${e.id}: no stored unit`).toBeDefined();
      expect(
        storedUnitMatches(stored as string, e),
        `${e.id}: stored ${stored}, shown ${e.unit}`,
      ).toBe(true);
    }
    // The recipe metrics and the distributions agree on the unit where both hold a metric.
    for (const [name, d] of Object.entries(distributions)) {
      if (recipeMetrics[name]) expect(recipeMetrics[name].unit, name).toBe(d.unit);
    }
  });
});

describe("the plugin manifests in nemar-process declare only written metrics", () => {
  const DIR = process.env.NEMAR_PROCESS_DIR;
  const required = process.env.NEMAR_REQUIRE_PROCESS_RECIPES === "1";
  const MANIFESTS = ["nemar_quality", "nemar_spectrum"].map(
    (p) => `recipes/nemar_process/plugins/${p}/manifest.json`,
  );
  const missing = DIR ? MANIFESTS.filter((m) => !existsSync(join(DIR, m))) : MANIFESTS;
  const reason = !DIR
    ? "NEMAR_PROCESS_DIR is not set"
    : missing.length > 0
      ? `the checkout lacks ${missing.join(", ")}`
      : null;
  // A skipped test's title is not printed by every reporter: the reason is logged as well.
  if (reason !== null && !required) {
    console.log(`[quality inventory] plugin manifest comparison skipped: ${reason}`);
  }

  test.skipIf(reason !== null && !required)(
    `each manifest parses and declares only written metrics${reason === null ? "" : ` (skipped: ${reason})`}`,
    () => {
      expect(reason, "NEMAR_REQUIRE_PROCESS_RECIPES=1 needs every plugin manifest").toBeNull();
      for (const m of MANIFESTS) {
        const manifest = PluginManifestSchema.parse(jsonOf(join(DIR as string, m)));
        for (const name of Object.keys(manifest.outputs.metrics ?? {})) {
          expect(WRITTEN.has(name), `${m}: ${name}`).toBe(true);
        }
      }
    },
  );
});
