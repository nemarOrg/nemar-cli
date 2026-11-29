/**
 * The reduction of a BIDS validator run to the neuroschema 0.7.0 `conformance` document
 * (`shared/conformance/reduce.ts`; ADR 0146, epic #2524 phase 1a.3), over the cases of
 * test/fixtures/conformance/: goldens, nothing of a location or message in any output, warnings kept,
 * unparseable output and out-of-shape output refused with their words, and every document valid against
 * the vendored schema and the conformance checks.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  CONFORMANCE_CHECKER,
  CONFORMANCE_DOCUMENT_MAX_BYTES,
  CONFORMANCE_MAX_ISSUES,
  CONFORMANCE_VALIDATOR_NAME,
  type ReduceInput,
  conformanceInputSha256,
  listLines,
  reduceValidatorOutput,
} from "../shared/conformance/reduce";
import bundle from "../shared/contract/neuroschema/dataset.bundle.json" with { type: "json" };
import { checkConformance } from "../shared/contract/quality-checks";
import { QUALITY_DOCUMENT_MAX_BYTES } from "../shared/contract/quality-records";
import { SchemaSet, schemasReachableFrom } from "../shared/contract/schema-check";

const ROOT = join(import.meta.dir, "fixtures", "conformance");
const SCHEMA = "nsc:/extensions/conformance.schema.json";
const schemas = new SchemaSet(
  schemasReachableFrom((bundle as { schemas: Record<string, unknown>[] }).schemas, SCHEMA),
);

const COMMIT = "c".repeat(40);
const DIGEST = "d".repeat(64);

function inputOf(name: string, over: Partial<ReduceInput> = {}): ReduceInput {
  const dir = join(ROOT, name);
  return {
    validationText: readFileSync(join(dir, "validation.json"), "utf8"),
    annexFiles: listLines(readFileSync(join(dir, "annex-files.txt"), "utf8")),
    annexUnresolved: listLines(readFileSync(join(dir, "annex-unresolved.txt"), "utf8")),
    validatorVersion: "3.0.2",
    datasetVersion: "1.0.0",
    sourceCommit: COMMIT,
    computedAt: "2026-11-29T12:00:00Z",
    inputSha256: DIGEST,
    ...over,
  };
}

const expectedOf = (name: string) =>
  JSON.parse(readFileSync(join(ROOT, name, "expected.json"), "utf8")).reduction as Record<
    string,
    unknown
  >;

describe("goldens", () => {
  for (const name of readdirSync(ROOT).sort()) {
    test(name, () => {
      const want = expectedOf(name);
      const got = reduceValidatorOutput(inputOf(name));
      if ("failed" in want) {
        expect(got).toEqual({ ok: false, reason: want.failed as never });
        return;
      }
      if (!got.ok) throw new Error(`refused: ${got.reason}`);
      const { skipped, bids_schema_version, ...doc } = want;
      expect(got.facts).toEqual({ skipped: skipped as never });
      expect({
        passed: got.document.passed,
        counts: got.document.counts,
        issues: got.document.issues,
        issues_truncated: got.document.issues_truncated,
      }).toEqual(doc as never);
      expect(got.document.provenance).toEqual({
        checker: { ...CONFORMANCE_CHECKER },
        item_set_version: null,
        dataset_version: "1.0.0",
        source_commit: COMMIT,
        input_sha256: DIGEST,
        validator: { name: CONFORMANCE_VALIDATOR_NAME, version: "3.0.2" },
        bids_schema_version: bids_schema_version as string,
        computed_at: "2026-11-29T12:00:00Z",
      });
      expect(schemas.check(SCHEMA, got.document).valid).toBe(true);
      expect(checkConformance(got.document)).toEqual([]);
    });
  }
});

describe("nothing but codes, severities and counts", () => {
  test("no location, message, rule or file name survives", () => {
    for (const name of ["annex-mixed", "warnings-only"]) {
      const got = reduceValidatorOutput(inputOf(name));
      if (!got.ok) throw new Error(got.reason);
      const text = JSON.stringify(got);
      for (const planted of [
        "/sub-0",
        "Planted message",
        "rules.example",
        ".tsv",
        ".json",
        "/README",
      ])
        expect(text).not.toContain(planted);
    }
  });

  test("a sub-code outside the kept shape is dropped; the code still counts", () => {
    const got = reduceValidatorOutput(inputOf("annex-mixed"));
    if (!got.ok) throw new Error(got.reason);
    expect(JSON.stringify(got)).not.toContain("has.dot");
    expect(got.document.issues).toContainEqual({
      code: "TSV_ADDITIONAL_COLUMNS_UNDEFINED",
      sub_code: null,
      severity: "warning",
      count: 1,
    });
  });

  test("warnings are kept and counted; an ignored entry is dropped", () => {
    const got = reduceValidatorOutput(inputOf("warnings-only"));
    if (!got.ok) throw new Error(got.reason);
    expect(got.document.passed).toBe(true);
    expect(got.document.counts.warning).toBe(4);
    expect(JSON.stringify(got)).not.toContain("CITATION");
  });
});

describe("refusals", () => {
  test("no output, empty output or output that does not parse: validator_failed", () => {
    for (const validationText of [null, "", "   \n", "{not json", "[]", '{"issues": {}}']) {
      expect(reduceValidatorOutput(inputOf("pass", { validationText }))).toEqual({
        ok: false,
        reason: "validator_failed",
      });
    }
  });

  test("an out-of-shape code, an unknown severity, a non-object entry or no schema version: validator_output_unexpected", () => {
    const summary = { schemaVersion: "1.2.1" };
    const outputs = [
      { issues: { issues: [{ code: "lower_case", severity: "error" }] }, summary },
      { issues: { issues: [{ code: `A${"B".repeat(96)}`, severity: "error" }] }, summary },
      { issues: { issues: [{ code: "GOOD_CODE", severity: "fatal" }] }, summary },
      { issues: { issues: ["GOOD_CODE"] }, summary },
      { issues: { issues: [] } },
      { issues: { issues: [] }, summary: { schemaVersion: "1.2 beta /x" } },
    ];
    for (const o of outputs) {
      expect(reduceValidatorOutput(inputOf("pass", { validationText: JSON.stringify(o) }))).toEqual(
        { ok: false, reason: "validator_output_unexpected" },
      );
    }
    expect(reduceValidatorOutput(inputOf("pass", { validatorVersion: "3.0" }))).toEqual({
      ok: false,
      reason: "validator_output_unexpected",
    });
  });
});

describe("the issue cap", () => {
  test("past 512 codes the rest are counted as truncated, and the document stays valid", () => {
    const issues = Array.from({ length: 600 }, (_, i) => ({
      code: `CODE_${String(i).padStart(4, "0")}`,
      severity: i < 10 ? "error" : "warning",
      location: `/sub-01/file-${i}`,
    }));
    const got = reduceValidatorOutput(
      inputOf("pass", {
        validationText: JSON.stringify({ issues: { issues }, summary: { schemaVersion: "1.2.1" } }),
      }),
    );
    if (!got.ok) throw new Error(got.reason);
    expect(got.document.issues.length).toBe(CONFORMANCE_MAX_ISSUES);
    expect(got.document.issues_truncated).toBe(600 - CONFORMANCE_MAX_ISSUES);
    expect(got.document.issues.slice(0, 10).every((i) => i.severity === "error")).toBe(true);
    expect(got.document.counts).toEqual({ error: 10, warning: 590 });
    expect(got.document.passed).toBe(false);
    expect(schemas.check(SCHEMA, got.document).valid).toBe(true);
    expect(checkConformance(got.document)).toEqual([]);
  });
});

describe("the input digest", () => {
  test("it changes with the validator version and the output, and not otherwise", async () => {
    const base = inputOf("warnings-only");
    const a = await conformanceInputSha256(base);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await conformanceInputSha256(base)).toBe(a);
    expect(await conformanceInputSha256({ ...base, validatorVersion: "3.1.0" })).not.toBe(a);
    expect(
      await conformanceInputSha256({ ...base, validationText: `${base.validationText} ` }),
    ).not.toBe(a);
    expect(await conformanceInputSha256({ ...base, annexUnresolved: ["/x"] })).not.toBe(a);
  });
});

describe("the stored record's byte cap", () => {
  test("the reduction's cap is the stored record's", () => {
    expect(CONFORMANCE_DOCUMENT_MAX_BYTES).toBe(QUALITY_DOCUMENT_MAX_BYTES);
  });

  test("600 codes of the longest shape are truncated further until the document fits, and stay valid", () => {
    const issues = Array.from({ length: 600 }, (_, i) => ({
      code: `C${String(i).padStart(4, "0")}${"X".repeat(91)}`,
      subCode: `S${"y".repeat(95)}`,
      severity: i < 5 ? "error" : "warning",
      location: `/f-${i}`,
    }));
    const got = reduceValidatorOutput(
      inputOf("pass", {
        validationText: JSON.stringify({ issues: { issues }, summary: { schemaVersion: "1.2.7" } }),
      }),
    );
    if (!got.ok) throw new Error(got.reason);
    const bytes = new TextEncoder().encode(JSON.stringify(got.document)).length;
    expect(bytes).toBeLessThanOrEqual(QUALITY_DOCUMENT_MAX_BYTES);
    expect(got.document.issues.length).toBeLessThan(CONFORMANCE_MAX_ISSUES);
    expect(got.document.issues.length + got.document.issues_truncated).toBe(600);
    // The errors are listed first, so they are the last to go.
    expect(got.document.issues.slice(0, 5).every((i) => i.severity === "error")).toBe(true);
    expect(schemas.check(SCHEMA, got.document).valid).toBe(true);
    expect(checkConformance(got.document)).toEqual([]);
  });
});
