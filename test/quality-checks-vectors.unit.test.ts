/**
 * The TypeScript replay of neuroschema 0.7.0's item checks and conformance checks
 * (shared/contract/quality-checks.ts, epic #2524 phase 1a): every case of the vendored vector files
 * gives exactly its findings, in order. The vectors are neuroschema's, copied by digest; a case added
 * there arrives here with the next vendoring and is replayed without a change to this file.
 */

import { describe, expect, test } from "bun:test";
import conformanceVectors from "../shared/contract/neuroschema/quality/vectors/conformance-checks.v1.json" with {
  type: "json",
};
import itemVectors from "../shared/contract/neuroschema/quality/vectors/item-checks.v1.json" with {
  type: "json",
};
import {
  CONFORMANCE_CHECKS_FORMAT,
  type CheckedConformance,
  type CheckedItem,
  ITEM_CHECKS_FORMAT,
  checkConformance,
  checkQualityItems,
} from "../shared/contract/quality-checks";

interface ItemCase {
  name: string;
  level: string;
  items: CheckedItem[];
  findings: { word: string; at: string }[];
}
interface ConformanceCase {
  name: string;
  document: CheckedConformance;
  findings: { word: string; at: string }[];
}

describe("item checks (nemar.quality-item-checks.v1)", () => {
  test("the vector file is the format this module replays", () => {
    expect(itemVectors.format).toBe(ITEM_CHECKS_FORMAT);
    expect(itemVectors.cases.length).toBeGreaterThan(10);
  });

  for (const c of itemVectors.cases as ItemCase[]) {
    test(c.name, () => {
      expect(checkQualityItems(c.items, c.level)).toEqual(c.findings);
    });
  }

  test("a level other than dataset or record throws", () => {
    expect(() => checkQualityItems([], "recording")).toThrow(/dataset or record/);
  });
});

describe("conformance checks (nemar.quality-conformance-checks.v1)", () => {
  test("the vector file is the format this module replays", () => {
    expect(conformanceVectors.format).toBe(CONFORMANCE_CHECKS_FORMAT);
    expect(conformanceVectors.cases.length).toBeGreaterThan(5);
  });

  for (const c of conformanceVectors.cases as ConformanceCase[]) {
    test(c.name, () => {
      expect(checkConformance(c.document)).toEqual(c.findings);
    });
  }
});
