/**
 * The metadata checker's goldens (epic #2524 phase 1a.1, issue #2526): each synthetic BIDS tree under
 * test/fixtures/metadata-quality/ gives exactly its `expected.json`, the document is valid against the
 * vendored neuroschema 0.7.0 `metadataQuality` schema with the Worker's own checker and passes the item
 * checks, no value read from a file reaches the output, and the output is the same for a shuffled
 * listing. Regenerate the goldens with `UPDATE_GOLDENS=1 bun test <this file>`, never by hand, and
 * read the diff.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import bundle from "../shared/contract/neuroschema/dataset.bundle.json" with { type: "json" };
import { checkQualityItems } from "../shared/contract/quality-checks";
import { SchemaSet, schemasReachableFrom } from "../shared/contract/schema-check";
import { checkMetadata, inputSha256 } from "../shared/metadata-quality";
import {
  FIXTURE_ROOT,
  fixtureCases,
  fixtureFiles,
  inputFromFixture,
} from "./helpers/metadata-quality-fixture";

const METADATA_QUALITY_ID = "nsc:/extensions/metadataQuality.schema.json";
const SCHEMAS = new SchemaSet(
  schemasReachableFrom(
    (bundle as { schemas: Record<string, unknown>[] }).schemas,
    METADATA_QUALITY_ID,
  ),
);

const CASES = [
  "broken",
  "eeg-complete",
  "eeg-inheritance",
  "eeg-placeholders",
  "eeg-small-cells",
  "legacy-profile",
  "meg-only",
  "mixed-eeg-ieeg",
  "reader-match",
  "reader-other-commit",
];

async function run(name: string) {
  const input = await inputFromFixture(name);
  return checkMetadata(input, await inputSha256(input));
}

/** The case's result, as the golden file stores it. */
const serialize = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("metadata checker goldens", () => {
  test("the fixture directory holds exactly the listed cases", () => {
    expect(fixtureCases()).toEqual(CASES);
  });

  for (const name of CASES) {
    test(`${name}: equals expected.json, schema-valid, item checks pass`, async () => {
      const result = await run(name);
      const golden = join(FIXTURE_ROOT, name, "expected.json");
      if (process.env.UPDATE_GOLDENS === "1") writeFileSync(golden, serialize(result));
      expect(serialize(result)).toBe(readFileSync(golden, "utf8"));
      expect(SCHEMAS.check(METADATA_QUALITY_ID, result.document)).toEqual({ valid: true });
      expect(checkQualityItems(result.document.items, "dataset")).toEqual([]);
    });
  }
});

/**
 * Distinctive strings planted in the fixtures: an age, sidecar texts, a reference name, channel and
 * electrode names, subject labels, a file name. None may appear in any output.
 */
const PLANTED = [
  '"37"',
  "QX7",
  "RZ9",
  "synthetic operator",
  "Fp1",
  "MLC11",
  "LA1",
  "sub-01",
  "task-rest",
  "Example University",
  "institutional review board",
];

describe("records hold class words and counts, never values", () => {
  test("no planted value, name or path appears in any result", async () => {
    for (const name of CASES) {
      const text = JSON.stringify(await run(name));
      for (const planted of PLANTED)
        expect(text.includes(planted), `${name}: ${planted}`).toBe(false);
    }
  });

  test("the planted strings really are in the fixtures, so the check above can fail", () => {
    const all = CASES.map((name) => JSON.stringify(fixtureFiles(name))).join("\n");
    for (const planted of PLANTED) {
      expect(all.includes(planted.replaceAll('"', "")), planted).toBe(true);
    }
  });
});

describe("determinism", () => {
  test("two runs give the same bytes; a shuffled listing and shuffled texts give the same bytes", async () => {
    for (const name of ["eeg-inheritance", "mixed-eeg-ieeg", "reader-match"]) {
      const input = await inputFromFixture(name);
      const first = JSON.stringify(checkMetadata(input, await inputSha256(input)));
      expect(JSON.stringify(checkMetadata(input, await inputSha256(input)))).toBe(first);
      // A fixed permutation (reverse, then interleave halves), not a random one.
      const reversed = [...input.tree].reverse();
      const half = Math.ceil(reversed.length / 2);
      const shuffled = reversed
        .flatMap((_, i) => (i % 2 === 0 ? [reversed[i / 2]] : [reversed[half + (i - 1) / 2]]))
        .filter((e) => e !== undefined);
      expect(shuffled).toHaveLength(input.tree.length);
      const texts = new Map([...input.texts.entries()].reverse());
      const other = { ...input, tree: shuffled, texts };
      expect(JSON.stringify(checkMetadata(other, await inputSha256(other)))).toBe(first);
    }
  });
});
