#!/usr/bin/env bun
/**
 * The metadata completeness check's runner (ADR 0146, epic #2524 phase 1a.2), run by the central
 * `run-metadata-quality` workflow from nemar-cli `main` (never from a ref the dispatch names).
 *
 *   bun scripts/ci/metadata-quality.ts --repo-dir <dir> --commit <sha> --dataset <id> --version <X.Y.Z>
 *     --tool-commit <sha> --out <report.json> [--reader-index <index.json>]
 *
 * Reads the fetched repository (`metadata-quality-git.ts`: the listing, the metadata texts the checker
 * names, never a data byte), the reader's index when the claim handed one over, computes the input
 * digest, runs the pure checker (`shared/metadata-quality`) and writes the report of
 * `shared/contract/quality-records.ts`: the `metadataQuality` document and the facts beside it, or an
 * error word (`checker_failed`, `report_too_large`). The workflow's next step posts the file; this
 * script holds no token and makes no request.
 *
 * THE LOG IS PUBLIC. It prints the dataset id, the version, counts and fixed words: never a path, a
 * file's content, a value or an error message (which can quote a path).
 *
 * Exit 0 when a report (of either outcome) was written, 2 for arguments it refuses.
 */

import { readFileSync, writeFileSync } from "node:fs";
import {
  type MetadataQualityReportError,
  QUALITY_REPORT_MAX_BYTES,
  type QualityReport,
  parseQualityReport,
} from "../../shared/contract/quality-records";
import { checkMetadata, inputSha256 } from "../../shared/metadata-quality";
import { collectInput } from "./metadata-quality-git";

const DATASET_ID = /^(nm|on|xx)[0-9]{6}$/;
const VERSION = /^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$/;
const COMMIT = /^[0-9a-f]{40}$/;

export interface RunArgs {
  repoDir: string;
  commit: string;
  datasetId: string;
  version: string;
  toolCommit: string;
  out: string;
  readerIndex: string | null;
}

/** The arguments, or the word for what is wrong with them. */
export function parseArgs(argv: readonly string[]): RunArgs | { error: string } {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const args = {
    repoDir: value("--repo-dir"),
    commit: value("--commit"),
    datasetId: value("--dataset"),
    version: value("--version"),
    toolCommit: value("--tool-commit"),
    out: value("--out"),
    readerIndex: value("--reader-index") ?? null,
  };
  if (!args.repoDir || !args.out) return { error: "repo_dir_and_out_required" };
  if (!args.commit || !COMMIT.test(args.commit)) return { error: "commit_malformed" };
  if (!args.toolCommit || !COMMIT.test(args.toolCommit)) return { error: "tool_commit_malformed" };
  if (!args.datasetId || !DATASET_ID.test(args.datasetId)) return { error: "dataset_malformed" };
  if (!args.version || !VERSION.test(args.version)) return { error: "version_malformed" };
  return args as RunArgs;
}

/** Now, as the schema's `computed_at` wants it: RFC 3339 UTC to the second. */
export function nowUtc(): string {
  return `${new Date().toISOString().slice(0, 19)}Z`;
}

/**
 * Build the report for one run. Never throws: a checker that throws, or a report outside the contract,
 * is `checker_failed`; a report over the body cap is `report_too_large`.
 */
export async function buildReport(
  args: RunArgs,
  computedAt: string = nowUtc(),
): Promise<{ report: QualityReport; summary: string }> {
  const errorReport = (error: MetadataQualityReportError) => ({
    report: {
      dataset_id: args.datasetId,
      version: args.version,
      outcome: "error" as const,
      error,
    },
    summary: `error ${error}`,
  });
  try {
    const readerBytes =
      args.readerIndex === null ? null : new Uint8Array(readFileSync(args.readerIndex));
    const { input, readerWord } = await collectInput(args.repoDir, {
      datasetId: args.datasetId,
      version: args.version,
      commit: args.commit,
      readerIndex: readerBytes,
      computedAt,
    });
    const result = checkMetadata(input, await inputSha256(input));
    const report: QualityReport = {
      dataset_id: args.datasetId,
      version: args.version,
      outcome: "reported",
      source_commit: args.commit,
      tool_commit: args.toolCommit,
      documents: { metadataQuality: result.document as unknown as Record<string, unknown> },
      facts: {
        metadataQuality: {
          recordings: result.recordings,
          reader: result.reader,
          profiles: result.profiles,
        },
      },
    };
    if (!parseQualityReport(report).ok) return errorReport("checker_failed");
    if (new TextEncoder().encode(JSON.stringify(report)).length > QUALITY_REPORT_MAX_BYTES) {
      return errorReport("report_too_large");
    }
    const unread = [...input.texts.values()].filter((t) => t.kind !== "text").length;
    return {
      report,
      summary: `reported recordings=${result.recordings.total} items=${result.document.items.length} texts=${input.texts.size} unreadable=${unread} reader=${readerWord}`,
    };
  } catch {
    // The class of fault is not printed either: a git or parse error can quote a dataset path.
    return errorReport("checker_failed");
  }
}

/** Run the script: write the report and print one line of words and counts. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if ("error" in args) {
    console.error(`metadata-quality: ${args.error}`);
    return 2;
  }
  const { report, summary } = await buildReport(args);
  const text = JSON.stringify(report);
  writeFileSync(args.out, text);
  console.log(
    `metadata-quality: ${args.datasetId}@${args.version} ${summary} (${new TextEncoder().encode(text).length} bytes)`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
