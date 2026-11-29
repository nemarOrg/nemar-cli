/**
 * Which stored quality record a page shows (ADR 0146 decision 12, epic #2524 phase 1a.2): the pure
 * `selectQualityRecord`, by a table of cases. The newest checker's record of the latest dataset version,
 * a tie going to the later insert; else the same over the newest earlier version that has one; a record
 * of a version no longer listed is never shown. Nothing here derives or adds `stale`: a reader derives it
 * from the record's own provenance (the 0.7.0 schema has no such member).
 *
 * CI TIER: unit-pure. Pure functions, no database.
 */

import { describe, expect, test } from "bun:test";
import { compareVersions, selectQualityRecord } from "../src/services/quality-records";

interface Row {
  id: number;
  dataset_version: string;
  checker_version: string;
}

const row = (id: number, dataset_version: string, checker_version: string): Row => ({
  id,
  dataset_version,
  checker_version,
});

describe("compareVersions", () => {
  test.each([
    ["1.0.0", "1.0.0", 0],
    ["1.0.10", "1.0.9", 1],
    ["1.2.0", "1.10.0", -1],
    ["2.0.0", "1.99.99", 1],
  ])("%s against %s is %d", (a: string, b: string, want: number) => {
    expect(compareVersions(a, b)).toBe(want);
  });
});

describe("selectQualityRecord", () => {
  const VERSIONS = ["1.2.0", "1.1.0", "1.0.0"];

  const CASES: [string, Row[], number | null][] = [
    ["no rows", [], null],
    ["the latest version's only record", [row(1, "1.2.0", "1.0.0")], 1],
    [
      "the highest checker version wins over a later insert of an older checker",
      [row(1, "1.2.0", "1.10.0"), row(2, "1.2.0", "1.9.0")],
      1,
    ],
    [
      "a tie on the checker version goes to the later insert (the reader's facts arrived)",
      [row(3, "1.2.0", "1.0.0"), row(7, "1.2.0", "1.0.0")],
      7,
    ],
    [
      "the latest version wins over an older version with a newer checker",
      [row(1, "1.1.0", "2.0.0"), row(2, "1.2.0", "1.0.0")],
      2,
    ],
    [
      "with none for the latest version, the newest earlier version that has one",
      [row(1, "1.0.0", "1.0.0"), row(2, "1.1.0", "1.0.0")],
      2,
    ],
    ["a version that is not listed is never shown", [row(1, "9.9.9", "1.0.0")], null],
  ];

  test.each(CASES)("%s", (_name: string, rows: Row[], want: number | null) => {
    const picked = selectQualityRecord(rows, VERSIONS);
    expect(picked === null ? null : picked.id).toBe(want);
  });

  test("the order of the rows does not matter", () => {
    const rows = [row(4, "1.1.0", "1.0.0"), row(9, "1.2.0", "1.0.1"), row(2, "1.2.0", "1.0.0")];
    expect(selectQualityRecord(rows, VERSIONS)?.id).toBe(9);
    expect(selectQualityRecord([...rows].reverse(), VERSIONS)?.id).toBe(9);
  });
});
