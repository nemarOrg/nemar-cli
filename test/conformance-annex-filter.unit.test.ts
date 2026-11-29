/**
 * The annex classifier ported from the deployed `run-bids-validation.yml` jq program
 * (`shared/conformance/annex-filter.ts`; ADR 0146, epic #2524 phase 1a.3).
 *
 * Port parity: every case of test/fixtures/conformance/ gives the counts its `expected.json` names. The
 * five `synthetic-*` cases are copied from `nemarDatasets/.github`'s `scripts/fixtures/bids-annex/` (at
 * commit 1c8c9c8f) with their `expected.env` counts; the real-run cases there carry dataset paths and are
 * not copied. The NEMAR cases (`annex-mixed`, `pass`, `warnings-only`, `unexpected-code`) had their
 * counts taken by running the deployed jq program over them.
 *
 * Mutations, as the deployed Python test does them: the classifier's own source with the path-only guard
 * or the unreadable gate weakened, imported from a temporary copy, must change some case's counts.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANNEX_CONTENT_READ_CODES,
  ANNEX_PATH_ONLY_CODES,
  annexCounts,
  classifyIssues,
} from "../shared/conformance/annex-filter";
import { listLines } from "../shared/conformance/reduce";

const ROOT = join(import.meta.dir, "fixtures", "conformance");
const SOURCE = join(import.meta.dir, "..", "shared", "conformance", "annex-filter.ts");

interface Case {
  name: string;
  validation: unknown;
  files: string[];
  unresolved: string[];
  annex: Record<string, number>;
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const name of readdirSync(ROOT).sort()) {
    const dir = join(ROOT, name);
    const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as {
      annex: Record<string, number> | null;
    };
    // An output that does not parse has no counts in the deployed step either (it stops before them).
    if (expected.annex === null) continue;
    out.push({
      name,
      validation: JSON.parse(readFileSync(join(dir, "validation.json"), "utf8")),
      files: listLines(readFileSync(join(dir, "annex-files.txt"), "utf8")),
      unresolved: listLines(readFileSync(join(dir, "annex-unresolved.txt"), "utf8")),
      annex: expected.annex,
    });
  }
  return out;
}

const ALL = cases();
type Classify = typeof classifyIssues;
const countsWith = (fn: Classify, c: Case) => annexCounts(fn(c.validation, c.files, c.unresolved));

describe("port parity with the deployed classifier", () => {
  test("the five synthetic cases of the deployed fixtures are all here", () => {
    expect(ALL.filter((c) => c.name.startsWith("synthetic-")).map((c) => c.name)).toEqual([
      "synthetic-fetched-content-error-kept",
      "synthetic-i2-file-read-on-sidecar",
      "synthetic-i2-file-read-then-empty",
      "synthetic-i3-tracked-datafile-annexed-sidecar",
      "synthetic-pathonly-on-unreadable-tsv",
    ]);
  });

  for (const c of ALL) {
    test(`${c.name}: real, skipped and annex-located errors as expected`, () => {
      expect(countsWith(classifyIssues, c)).toEqual(c.annex as never);
    });
  }

  test("warnings are not classified, and the errors keep the output's order", () => {
    const validation = {
      issues: {
        issues: [
          { code: "B_CODE", severity: "error", location: "/b" },
          { code: "W_CODE", severity: "warning", location: "/w" },
          { code: "A_CODE", severity: "error", location: "/a" },
        ],
      },
    };
    expect(classifyIssues(validation, [], []).map((i) => [i.code, i.annexClass])).toEqual([
      ["B_CODE", "real"],
      ["A_CODE", "real"],
    ]);
  });

  test("an output without an issue list classifies nothing", () => {
    expect(classifyIssues({}, ["/a"], ["/a"])).toEqual([]);
    expect(classifyIssues(null, [], [])).toEqual([]);
  });

  test("the code lists are the deployed step's, verbatim", () => {
    expect(ANNEX_CONTENT_READ_CODES.length).toBe(10);
    expect(ANNEX_PATH_ONLY_CODES.length).toBe(17);
    expect(ANNEX_CONTENT_READ_CODES).toContain("JSON_INVALID");
    expect(ANNEX_PATH_ONLY_CODES).toContain("EMPTY_FILE");
    expect(ANNEX_CONTENT_READ_CODES).not.toContain("FILE_READ");
  });
});

describe("mutations of the classifier are caught", () => {
  const made: string[] = [];
  afterAll(() => {
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });

  async function mutated(old: string, replacement: string): Promise<Classify> {
    const src = readFileSync(SOURCE, "utf8");
    expect(src).toContain(old);
    const dir = mkdtempSync(join(tmpdir(), "annex-mutant-"));
    made.push(dir);
    const file = join(dir, "annex-filter.ts");
    writeFileSync(file, src.replace(old, replacement));
    return ((await import(file)) as { classifyIssues: Classify }).classifyIssues;
  }

  const flipped = (fn: Classify) =>
    ALL.filter((c) => JSON.stringify(countsWith(fn, c)) !== JSON.stringify(c.annex)).map(
      (c) => c.name,
    );

  test("the path-only guard removed", async () => {
    const fn = await mutated(
      'if (inputs.has(l) && !pathOnly.has(c)) return "skipped";',
      'if (inputs.has(l)) return "skipped";',
    );
    expect(flipped(fn).length).toBeGreaterThan(0);
  });

  test("the unreadable gate removed", async () => {
    const fn = await mutated('if (!unreadable.has(l)) return "annex_real";', "");
    expect(flipped(fn).length).toBeGreaterThan(0);
  });
});
