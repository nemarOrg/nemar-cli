/**
 * The CLI's side of a mirror's content-recovery report (ADR 0164, #2868): the digest of a key
 * set, the body an applied recovery run posts, and the two API calls.
 * `shared/content-recovery-report.ts` holds the record's shape and the one rule that reads it
 * (`recoveryCovers`), and says why only an applied run is recorded.
 */

import { createHash } from "node:crypto";
import {
  type ContentRecoveryReport,
  type ContentRecoveryReportBody,
  type ContentRecoveryReportResponse,
  isOpenNeuroMirrorId,
} from "../../shared/content-recovery-report.js";
import { request } from "./api/client.js";
import { isRouteNotFound } from "./api/errors.js";
import type { DatasetRecoveryOutcome } from "./fleet-content-recovery.js";

/**
 * The digest of a set of annex keys: SHA-256 over the distinct keys, sorted by code unit, each
 * followed by a newline. An annex key holds no newline, so two different sets never share a text.
 */
export function keySetDigest(keys: Iterable<string>): string {
  const hash = createHash("sha256");
  for (const key of [...new Set(keys)].sort()) hash.update(`${key}\n`);
  return hash.digest("hex");
}

/**
 * The report an applied recovery run records for a dataset, or null when it records none:
 *  - a read-only run (no `--apply`), whose probe cannot tell a refusal from a failed read;
 *  - a dataset that could not be examined (`measured: false`): its zeros are not a measurement;
 *  - a dataset that is not an OpenNeuro mirror, which keeps the full gate.
 * The digest is of the keys the run reported `unrecoverable`, and of no other: a key whose copy
 * or probe `failed` is not a verdict about the source, so it is counted and left out of the set.
 */
export function recoveryReportBody(
  outcome: DatasetRecoveryOutcome,
  applied: boolean,
): ContentRecoveryReportBody | null {
  if (!applied || !outcome.measured || !isOpenNeuroMirrorId(outcome.datasetId)) return null;
  const unrecoverable = outcome.keys.filter((k) => k.action === "unrecoverable").map((k) => k.key);
  return {
    applied: true,
    missing: outcome.missing,
    recovered: outcome.recovered,
    unrecoverable: outcome.unrecoverable,
    failed: outcome.failed,
    unrecoverable_bytes: outcome.unrecoverableBytes,
    unrecoverable_digest: keySetDigest(unrecoverable),
  };
}

/** Record an applied run's report (admin). Throws on any refusal or failure. */
export async function postRecoveryReport(
  datasetId: string,
  body: ContentRecoveryReportBody,
): Promise<ContentRecoveryReport> {
  const res = await request<ContentRecoveryReportResponse>(
    `/admin/imports/${datasetId}/recovery-report`,
    { method: "POST", body: JSON.stringify(body) },
    true,
  );
  if (!res.report) throw new Error("the server answered without the recorded report");
  return res.report;
}

/**
 * Read a dataset's recorded report (admin), or null when there is none. A backend that predates
 * the route answers "route not found", which is also "no report": the gate then refuses as it
 * always did. Every other failure THROWS: a report that could not be read is not a missing one,
 * and it is not a present one either.
 */
export async function fetchRecoveryReport(
  datasetId: string,
): Promise<ContentRecoveryReport | null> {
  try {
    const res = await request<ContentRecoveryReportResponse>(
      `/admin/imports/${datasetId}/recovery-report`,
      {},
      true,
    );
    return res.report ?? null;
  } catch (err) {
    if (isRouteNotFound(err)) return null;
    throw err;
  }
}

/**
 * Record the report of every dataset an applied sweep measured (see {@link recoveryReportBody}
 * for which those are), and say what was recorded. A report that could not be recorded is said
 * and returned in `failed`: the copies it describes are in the bucket all the same, and running
 * the recovery again records it.
 */
export async function recordRecoveryReports(
  outcomes: readonly DatasetRecoveryOutcome[],
  applied: boolean,
  log: (line: string) => void,
  post: typeof postRecoveryReport = postRecoveryReport,
): Promise<{ recorded: string[]; failed: string[] }> {
  const recorded: string[] = [];
  const failed: string[] = [];
  for (const outcome of outcomes) {
    const body = recoveryReportBody(outcome, applied);
    if (body === null) continue;
    try {
      const report = await post(outcome.datasetId, body);
      recorded.push(outcome.datasetId);
      log(
        `Recorded the recovery report of ${outcome.datasetId} (${report.reported_at} UTC): ${body.unrecoverable} key(s) unrecoverable from the source, ${body.recovered} recovered, ${body.failed} failed. An import's finalize registers this mirror with exactly those ${body.unrecoverable} key(s) missing (ADR 0164).`,
      );
    } catch (err) {
      failed.push(outcome.datasetId);
      log(
        `The recovery report of ${outcome.datasetId} could not be recorded (${err instanceof Error ? err.message : String(err)}). Run the recovery again to record it.`,
      );
    }
  }
  return { recorded, failed };
}
