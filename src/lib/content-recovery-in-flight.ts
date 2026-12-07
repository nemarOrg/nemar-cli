/**
 * May an import or an upstream re-pull of a dataset be writing to its objects now?
 *
 * An applied content recovery asks before it starts. A copy above the single-copy limit aborts
 * every multipart upload left open for its key (`abortStaleUploads` in `content-recovery.ts`),
 * and an upload open for that key may be a running import copy shard's or a re-pull's, not a dead
 * recovery's: the recovery lock stops only another recovery. So the run refuses while either may
 * be in flight, from two reads the backend already serves.
 *
 * `GET /admin/imports?dataset=<id>`, the dataset's import job. The run refuses when any holds:
 *  - its status is one a running import posts ({@link IMPORT_IN_FLIGHT_STATUSES});
 *  - it is under a dispatch lease (`dispatch_leased`): a run was dispatched and has not called
 *    back, so it is queued or starting;
 *  - it is `failed`, `quarantined` or `incomplete` and its attempt started less than six hours
 *    ago (`attempt_open`). The status alone does not say the run ended: a retry's claim leaves
 *    the job `failed` and the workflow posts no `preparing`, so a retried run reads `failed`
 *    through its prepare; and once one copy shard fails the job is `failed` or `quarantined`
 *    while the other shards still copy. Six hours is the stuck-import sweep's horizon, after
 *    which no run of that attempt is taken to be alive. The cost is a wait: a recovery of a job
 *    that failed for good is refused until six hours after its attempt started.
 * A `complete` or `rolled_back` job is not held by its attempt's age: `complete` is posted when
 * finalize ends, after the copy.
 *
 * `GET /admin/repulls?dataset=<id>&open=1`, for a re-pull whose copy is not recorded as done
 * ({@link REPULL_COPY_PENDING_STATUSES}): its scrub and its copy write objects before `copied`.
 *
 * What this does not see: an import or a re-pull that starts after the read; a dataset with no
 * import job yet; a run still copying more than six hours after its attempt started, when its
 * job is not in an in-flight status; and whatever a re-pull writes after `copied`. Such a copy can
 * still lose an upload to a recovery that began first; it reports the failed object, and its
 * retry copies it again.
 *
 * A read that fails, or a backend that does not answer the two fields, is a refusal, never
 * "nothing in flight".
 */

import type { RepullStatus } from "../../shared/repull-state.js";
import { getImportStatus } from "./api/admin.js";
import { listRepulls } from "./api/repull.js";

/** The import job statuses of a run in progress (`import_jobs.status`). */
export const IMPORT_IN_FLIGHT_STATUSES: readonly string[] = ["preparing", "copying", "finalizing"];

/** The statuses a job can hold while a run of its attempt still copies. */
export const IMPORT_FAILED_STATUSES: readonly string[] = ["failed", "quarantined", "incomplete"];

/** The re-pull statuses before its copy is recorded (`shared/repull-state.ts`). */
export const REPULL_COPY_PENDING_STATUSES: readonly RepullStatus[] = ["planned", "prepared"];

/** The dataset's import job, as `GET /admin/imports` lists it. */
export interface InFlightJob {
  dataset_id: string;
  status: string;
  dispatch_leased?: number;
  attempt_open?: number;
}

/** The two reads, as the API client makes them. */
export interface InFlightReaders {
  imports: (datasetId: string) => Promise<{ imports: InFlightJob[] }>;
  repulls: (q: {
    dataset: string;
    open: true;
  }) => Promise<{ repulls: Array<{ id: number; status: string }> }>;
}

const apiReaders: InFlightReaders = {
  imports: (datasetId) => getImportStatus(undefined, undefined, datasetId),
  repulls: (q) => listRepulls(q),
};

/**
 * Why an applied recovery of `datasetId` must not start now, or null when neither an import nor a
 * re-pull of it may be in flight.
 */
export async function datasetWorkInFlight(
  datasetId: string,
  readers: InFlightReaders = apiReaders,
): Promise<string | null> {
  const wait =
    "an applied recovery would abort the multipart uploads its copy has open. Wait until the import ends (nemar admin import status), then run the recovery again.";
  try {
    const { imports } = await readers.imports(datasetId);
    // Asked of each row as well: a backend that predates the `dataset` filter lists every job.
    const job = imports.find((j) => j.dataset_id === datasetId);
    if (job) {
      if (IMPORT_IN_FLIGHT_STATUSES.includes(job.status)) {
        return `an import of ${datasetId} is in flight (${job.status}): ${wait}`;
      }
      if (job.dispatch_leased === undefined || job.attempt_open === undefined) {
        return `the server did not say whether a run of ${datasetId}'s import is queued or started (it predates release 0.10.72), so nothing was copied. Run the recovery again once the server is updated.`;
      }
      if (job.dispatch_leased === 1) {
        return `an import of ${datasetId} was dispatched and has not called back (${job.status}, under a dispatch lease): ${wait}`;
      }
      if (job.attempt_open === 1 && IMPORT_FAILED_STATUSES.includes(job.status)) {
        return `an import of ${datasetId} is ${job.status}, but its attempt started less than six hours ago and its run may still be copying: ${wait}`;
      }
    }
    const { repulls } = await readers.repulls({ dataset: datasetId, open: true });
    const repull = repulls.find((r) =>
      (REPULL_COPY_PENDING_STATUSES as readonly string[]).includes(r.status),
    );
    if (repull) {
      return `re-pull #${repull.id} of ${datasetId} is in flight (${repull.status}): an applied recovery would abort the multipart uploads its copy has open. Wait until its copy is recorded (nemar admin repull status ${datasetId}), or abandon it, then run the recovery again.`;
    }
    return null;
  } catch (error) {
    return `could not read whether an import or a re-pull of ${datasetId} is in flight (${error instanceof Error ? error.message : String(error)}), so nothing was copied. Run the recovery again.`;
  }
}
