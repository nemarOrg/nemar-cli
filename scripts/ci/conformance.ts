#!/usr/bin/env bun
/**
 * The conformance stage's reducer (ADR 0146, epic #2524 phase 1a.3), run by the central
 * `run-metadata-quality` workflow from nemar-cli `main` after the metadata check and the pinned BIDS
 * validator.
 *
 *   bun scripts/ci/conformance.ts --report <report.json> --validation <validation.json>
 *     --annex-files <annex-files> --annex-unresolved <annex-unresolved> [--symlinks-removed <file>]
 *
 * Reads the validator's `--json` output and the two NUL-delimited annex lists (`conformance-annex.ts`
 * writes them from git), reduces them to the neuroschema
 * `conformance` document (`shared/conformance/reduce.ts`) and adds it, with the count of errors set apart
 * as unreadable annexed content, to the report `metadata-quality.ts` wrote. The validator version is read
 * from this checkout's own `validator-version.json` (the version the workflow ran), never from an
 * argument or the dispatch. A run that cannot be reduced adds no document but the word for why
 * (`conformance_failure` in the metadata facts); the report still goes out, so a failed validator never
 * fails the run. A missing annex list is `validator_failed` too: without it every error on unreadable
 * annexed content would count as real. A document past the stored record's byte cap is
 * `validator_output_unexpected` (the reduction already truncates to fit; this is the second guard). A report that is an error outcome, or that does not parse, is left as it is.
 *
 * THE LOG IS PUBLIC. It prints the dataset id, the version, counts and fixed words: never a path, an
 * issue's text or an error message.
 *
 * Exit 0 when the report was handled, 2 for arguments it refuses.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONFORMANCE_CHECKER,
  type ConformanceFailure,
  conformanceInputSha256,
  listNul,
  reduceValidatorOutput,
} from "../../shared/conformance/reduce";
import {
  QUALITY_DOCUMENT_MAX_BYTES,
  QUALITY_REPORT_MAX_BYTES,
  type QualityReport,
  type QualityReportReported,
  parseQualityReport,
} from "../../shared/contract/quality-records";

/** This checkout's validator pin, the one the workflow read to run the validator. */
export const VALIDATOR_PIN = join(import.meta.dir, "..", "..", "validator-version.json");

export interface ConformanceArgs {
  report: string;
  validation: string;
  annexFiles: string;
  annexUnresolved: string;
  symlinksRemoved: string | null;
}

export function parseArgs(argv: readonly string[]): ConformanceArgs | { error: string } {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const report = value("--report");
  const validation = value("--validation");
  const annexFiles = value("--annex-files");
  const annexUnresolved = value("--annex-unresolved");
  if (!report || !validation || !annexFiles || !annexUnresolved) return { error: "paths_required" };
  return {
    report,
    validation,
    annexFiles,
    annexUnresolved,
    symlinksRemoved: value("--symlinks-removed") ?? null,
  };
}

/** The pinned validator version, or null when the pin cannot be read. */
export function pinnedValidatorVersion(pin: string = VALIDATOR_PIN): string | null {
  try {
    const v = (JSON.parse(readFileSync(pin, "utf8")) as { version?: unknown }).version;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

/** The prune step's count as a fact, when the file holds a whole number. */
function symlinkCount(text: string | null | undefined): { symlinks_removed?: number } {
  const n = text === null || text === undefined ? Number.NaN : Number(text.trim());
  return Number.isInteger(n) && n >= 0 ? { symlinks_removed: n } : {};
}

const readOrNull = (path: string): string | null =>
  existsSync(path) ? readFileSync(path, "utf8") : null;

/** Now, as the schema's `computed_at` wants it: RFC 3339 UTC to the second. */
const nowUtc = (): string => `${new Date().toISOString().slice(0, 19)}Z`;

/** The report with the metadata facts naming why there is no conformance document. */
function withFailure(report: QualityReportReported, reason: ConformanceFailure): QualityReport {
  const { conformance: _d, ...documents } = report.documents;
  const { conformance: _f, ...facts } = report.facts;
  return {
    ...report,
    documents,
    facts: { ...facts, metadataQuality: { ...facts.metadataQuality, conformance_failure: reason } },
  };
}

/**
 * The report with the conformance stage's result added. Never throws: anything the reduction cannot
 * reduce, or a document that would take the report out of the contract or past the body cap, becomes
 * the failure word.
 */
export async function addConformance(
  report: QualityReport,
  inputs: {
    validationText: string | null;
    annexFiles: string | null;
    annexUnresolved: string | null;
    validatorVersion: string | null;
    /** The prune step's count of symlinks removed from the tree, or null when not known. */
    symlinksRemoved?: string | null;
  },
  computedAt: string = nowUtc(),
): Promise<{ report: QualityReport; summary: string }> {
  if (report.outcome !== "reported") return { report, summary: "unchanged (no record)" };
  if (
    inputs.validatorVersion === null ||
    inputs.annexFiles === null ||
    inputs.annexUnresolved === null
  ) {
    return { report: withFailure(report, "validator_failed"), summary: "failed validator_failed" };
  }
  const annexFiles = listNul(inputs.annexFiles);
  const annexUnresolved = listNul(inputs.annexUnresolved);
  const base = {
    validationText: inputs.validationText,
    annexFiles,
    annexUnresolved,
    validatorVersion: inputs.validatorVersion,
  };
  const reduced = reduceValidatorOutput({
    ...base,
    datasetVersion: report.version,
    sourceCommit: report.source_commit,
    computedAt,
    inputSha256: await conformanceInputSha256(base),
  });
  if (!reduced.ok) {
    return { report: withFailure(report, reduced.reason), summary: `failed ${reduced.reason}` };
  }
  const next: QualityReport = {
    ...report,
    documents: {
      ...report.documents,
      conformance: reduced.document as unknown as Record<string, unknown>,
    },
    facts: {
      ...report.facts,
      conformance: { ...reduced.facts, ...symlinkCount(inputs.symlinksRemoved) },
    },
  };
  const encoder = new TextEncoder();
  if (
    !parseQualityReport(next).ok ||
    encoder.encode(JSON.stringify(reduced.document)).length > QUALITY_DOCUMENT_MAX_BYTES ||
    encoder.encode(JSON.stringify(next)).length > QUALITY_REPORT_MAX_BYTES
  ) {
    return {
      report: withFailure(report, "validator_output_unexpected"),
      summary: "failed validator_output_unexpected",
    };
  }
  const d = reduced.document;
  return {
    report: next,
    summary: `${CONFORMANCE_CHECKER.name} validator=${d.provenance.validator.version} passed=${d.passed} errors=${d.counts.error} warnings=${d.counts.warning} codes=${d.issues.length} truncated=${d.issues_truncated} annex_unreadable=${reduced.facts.skipped.annex_unreadable}`,
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if ("error" in args) {
    console.error(`conformance: ${args.error}`);
    return 2;
  }
  const text = readOrNull(args.report);
  let parsed: ReturnType<typeof parseQualityReport> = { ok: false, reason: "report_invalid" };
  try {
    parsed = text === null ? parsed : parseQualityReport(JSON.parse(text));
  } catch {
    // Left as it is: the post step reports what it finds.
  }
  if (!parsed.ok) {
    console.log("conformance: no report to add to; left unchanged");
    return 0;
  }
  const { report, summary } = await addConformance(parsed.report, {
    validationText: readOrNull(args.validation),
    annexFiles: readOrNull(args.annexFiles),
    annexUnresolved: readOrNull(args.annexUnresolved),
    validatorVersion: pinnedValidatorVersion(),
    symlinksRemoved: args.symlinksRemoved === null ? null : readOrNull(args.symlinksRemoved),
  });
  writeFileSync(args.report, JSON.stringify(report));
  console.log(`conformance: ${report.dataset_id}@${report.version} ${summary}`);
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
