/**
 * The rules of a quality document that JSON Schema cannot state, as neuroschema 0.7.0 declares them:
 * the item checks (`nemar.quality-item-checks.v1`) of a `metadataQuality` or `annotationQuality`
 * namespace's `items`, and the conformance checks (`nemar.quality-conformance-checks.v1`) of a
 * `conformance` document. A TypeScript replay of neuroschema's Python reference
 * (`neuroschema.quality.check_items`, `check_conformance`), held to the vendored vectors
 * (`shared/contract/neuroschema/quality/vectors/`) by test/quality-checks-vectors.unit.test.ts.
 *
 * A writer runs them before it stores a document and a reader before it shows one, after the schema
 * has passed; each input is a schema-valid document. Pure: no I/O.
 */

export const ITEM_CHECKS_FORMAT = "nemar.quality-item-checks.v1";
export const CONFORMANCE_CHECKS_FORMAT = "nemar.quality-conformance-checks.v1";

/** The item-check words, in the order a row's findings are listed. */
export const ITEM_CHECK_WORDS = [
  "row_repeated",
  "counts_at_record_level",
  "coverage_missing",
  "with_exceeds_of",
  "counts_exceed_of",
] as const;
export type ItemCheckWord = (typeof ITEM_CHECK_WORDS)[number];

export const CONFORMANCE_CHECK_WORDS = [
  "error_issue_when_passed",
  "issue_counts_mismatch",
] as const;
export type ConformanceCheckWord = (typeof CONFORMANCE_CHECK_WORDS)[number];

export interface QualityCheckFinding<W extends string = string> {
  word: W;
  /** `items/<index>`, `issues/<index>`, `counts/<severity>` or `issues_truncated`. */
  at: string;
}

/** The members of one item row the checks read. */
export interface CheckedItem {
  id: string;
  state: string;
  with: number | null;
  of: number | null;
  counts?: Readonly<Record<string, number>> | null;
}

/**
 * The findings of a namespace's items at `level`: the rows in order, each row's findings in
 * {@link ITEM_CHECK_WORDS} order; an empty list passes.
 *
 * - `row_repeated`: a row whose id an earlier row has;
 * - `counts_at_record_level`: a record-level row with `with` or `of` not null, or with `counts`;
 * - `coverage_missing`: a measured dataset-level row whose `with` and `of` are both null;
 * - `with_exceeds_of`: a dataset-level row whose `with` exceeds `of`, or one of them is null and the
 *   other is not;
 * - `counts_exceed_of`: a dataset-level row whose counts sum to more than `of`, or that carries
 *   counts while `of` is null.
 *
 * Throws on a level other than `dataset` or `record`.
 */
export function checkQualityItems(
  items: readonly CheckedItem[],
  level: string,
): QualityCheckFinding<ItemCheckWord>[] {
  if (level !== "dataset" && level !== "record") {
    throw new Error(`level is dataset or record, not ${JSON.stringify(level)}`);
  }
  const findings: QualityCheckFinding<ItemCheckWord>[] = [];
  const seen = new Set<string>();
  items.forEach((row, index) => {
    const at = `items/${index}`;
    const w = row.with ?? null;
    const of = row.of ?? null;
    const counts = row.counts ?? null;
    if (seen.has(row.id)) findings.push({ word: "row_repeated", at });
    seen.add(row.id);
    if (level === "record") {
      if (w !== null || of !== null || counts !== null) {
        findings.push({ word: "counts_at_record_level", at });
      }
      return;
    }
    if (row.state === "measured" && w === null && of === null) {
      findings.push({ word: "coverage_missing", at });
    }
    if ((w === null) !== (of === null) || (w !== null && of !== null && w > of)) {
      findings.push({ word: "with_exceeds_of", at });
    }
    if (counts !== null) {
      const sum = Object.values(counts).reduce((a, b) => a + b, 0);
      if (of === null || sum > of) findings.push({ word: "counts_exceed_of", at });
    }
  });
  return findings;
}

/** The members of a conformance document the checks read. */
export interface CheckedConformance {
  passed?: boolean;
  counts?: Readonly<Partial<Record<"error" | "warning", number>>>;
  issues?: readonly { severity: string; count: number }[];
  issues_truncated?: number;
}

const SEVERITIES = ["error", "warning"] as const;

/**
 * The findings of a conformance document: the issues in order, then the counts by severity (`error`,
 * then `warning`), then `issues_truncated`; an empty list passes.
 *
 * - `error_issue_when_passed`: an `error` issue in a document whose `passed` is true;
 * - `issue_counts_mismatch`: the listed issues of one severity, summed over their `count`, differ
 *   from `counts.<severity>` while nothing was left out, or exceed it while issues were left out;
 *   or issues were left out and the counts the listed issues leave unexplained, over both
 *   severities, are fewer than `issues_truncated` (each code left out occurred at least once).
 */
export function checkConformance(
  document: CheckedConformance,
): QualityCheckFinding<ConformanceCheckWord>[] {
  const findings: QualityCheckFinding<ConformanceCheckWord>[] = [];
  const issues = document.issues ?? [];
  if (document.passed === true) {
    issues.forEach((issue, index) => {
      if (issue.severity === "error") {
        findings.push({ word: "error_issue_when_passed", at: `issues/${index}` });
      }
    });
  }
  const truncated = document.issues_truncated ?? 0;
  const counts = document.counts ?? {};
  let room = 0;
  for (const severity of SEVERITIES) {
    const listed = issues
      .filter((i) => i.severity === severity)
      .reduce((sum, i) => sum + i.count, 0);
    const declared = counts[severity] ?? 0;
    if (listed > declared || (!truncated && listed !== declared)) {
      findings.push({ word: "issue_counts_mismatch", at: `counts/${severity}` });
    }
    room += Math.max(declared - listed, 0);
  }
  if (truncated && room < truncated) {
    findings.push({ word: "issue_counts_mismatch", at: "issues_truncated" });
  }
  return findings;
}
