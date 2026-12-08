/**
 * The CLI's side of a mirror's content-recovery report (ADR 0164, #2868): the digest of a key
 * set, the body an applied recovery run posts, and the two API calls.
 * `shared/content-recovery-report.ts` holds the record's shape and the one rule that reads it
 * (`recoveryCovers`), and says why only an applied run is recorded.
 */

import {
  type ContentRecoveryReport,
  type ContentRecoveryReportBody,
  type ContentRecoveryReportResponse,
  isOpenNeuroMirrorId,
} from "../../shared/content-recovery-report.js";
import { request } from "./api/client.js";
import { isRouteNotFound } from "./api/errors.js";
import { type KeyRecoveryOutcome, isSizeOnlyRecovery } from "./content-recovery.js";
import type { DatasetRecoveryOutcome } from "./fleet-content-recovery.js";
import { keySetDigest } from "./key-set-digest.js";

export { keySetDigest };

/**
 * Is this key one the SOURCE cannot give: reported `unrecoverable`, and not for a limit of ours?
 * Since #2900 a key above 5 GB is copied by parts and proven like any other, so the one key still
 * marked `sourceHoldsUnproven` is an unpinned object above 5 GB whose key carries no SHA-256 or MD5
 * to hash the copy against: `unrecoverable` to the recovery although the source holds it. ADR 0164
 * lists a mirror for what is "incomplete upstream, not on our side", so such a key is left out and
 * can never be part of a gap a report covers.
 */
function isAbsentAtSource(k: KeyRecoveryOutcome): boolean {
  return k.action === "unrecoverable" && k.sourceHoldsUnproven !== true;
}

/**
 * The report an applied recovery run records for a dataset, or null when it records none:
 *  - a read-only run (no `--apply`), whose probe cannot tell a refusal from a failed read;
 *  - a dataset that could not be examined (`measured: false`): its zeros are not a measurement;
 *  - a dataset that is not an OpenNeuro mirror, which keeps the full gate.
 * The digest is of the keys the run reported `unrecoverable` from the source, and of no other: a
 * key whose copy or probe `failed` is not a verdict about the source, so it is counted and left
 * out of the set, and so is a key the source holds that the recovery could not prove.
 */
export function recoveryReportBody(
  outcome: DatasetRecoveryOutcome,
  applied: boolean,
): ContentRecoveryReportBody | null {
  if (!applied || !outcome.measured || !isOpenNeuroMirrorId(outcome.datasetId)) return null;
  // Without the tree it measured, a report is bound to nothing and is not recorded.
  if (!outcome.tree) return null;
  const absent = outcome.keys.filter(isAbsentAtSource);
  return {
    applied: true,
    missing: outcome.missing,
    recovered: outcome.recovered,
    recovered_size_only: outcome.keys.filter(isSizeOnlyRecovery).length,
    unrecoverable: absent.length,
    failed: outcome.failed,
    unrecoverable_bytes: absent.reduce((total, k) => total + k.size, 0),
    unrecoverable_digest: keySetDigest(absent.map((k) => k.key)),
    tree_keys: outcome.tree.count,
    tree_digest: outcome.tree.digest,
    ...(outcome.version ? { version: outcome.version } : {}),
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
        `Recorded the recovery report of ${outcome.datasetId} (${report.reported_at} UTC): ${body.unrecoverable} key(s) unrecoverable from the source, ${body.recovered} recovered, ${body.failed} failed${outcome.unrecoverable > body.unrecoverable ? `, ${outcome.unrecoverable - body.unrecoverable} held by the source and not provable here (not counted as missing at the source)` : ""}. An import's finalize registers this mirror with exactly those ${body.unrecoverable} key(s) missing (ADR 0164).`,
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
