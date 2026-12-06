/**
 * Is an import or an upstream re-pull of a dataset writing to its objects now?
 *
 * An applied content recovery asks before it starts. A copy above the single-copy limit aborts
 * every multipart upload left open for its key (`abortStaleUploads` in `content-recovery.ts`),
 * and an upload open for that key may be a running import copy shard's or a re-pull's, not a dead
 * recovery's: the recovery lock stops only another recovery. So the run refuses while either is
 * in flight, from two reads the backend already serves:
 *
 *  - `GET /admin/imports?status=<s>` for the statuses a running import holds
 *    ({@link IMPORT_IN_FLIGHT_STATUSES}). A run that died keeps its status until the stuck-import
 *    sweep fails it, six hours on, and the recovery waits for that too.
 *  - `GET /admin/repulls?dataset=<id>&open=1` for a re-pull whose copy is not recorded as done
 *    ({@link REPULL_COPY_PENDING_STATUSES}): its scrub and its copy write objects before `copied`.
 *
 * What this does not see: a dispatch that is still queued (its job has posted no state yet), and
 * an import that starts after the read. Such a run's copy can still lose an upload to a recovery
 * that began first; it reports the failed object, and its retry copies it again.
 *
 * A read that fails is a refusal, never "nothing in flight".
 */

import type { RepullStatus } from "../../shared/repull-state.js";
import { getImportStatus } from "./api/admin.js";
import { listRepulls } from "./api/repull.js";

/** The import job statuses of a run in progress (`import_jobs.status`). */
export const IMPORT_IN_FLIGHT_STATUSES = ["preparing", "copying", "finalizing"] as const;

/** The re-pull statuses before its copy is recorded (`shared/repull-state.ts`). */
export const REPULL_COPY_PENDING_STATUSES: readonly RepullStatus[] = ["planned", "prepared"];

/** The two reads, as the API client makes them. */
export interface InFlightReaders {
  imports: (status: string) => Promise<{ imports: Array<{ dataset_id: string; status: string }> }>;
  repulls: (q: {
    dataset: string;
    open: true;
  }) => Promise<{ repulls: Array<{ id: number; status: string }> }>;
}

const apiReaders: InFlightReaders = {
  imports: (status) => getImportStatus(status),
  repulls: (q) => listRepulls(q),
};

/**
 * Why an applied recovery of `datasetId` must not start now, or null when neither an import nor a
 * re-pull of it is in flight.
 */
export async function datasetWorkInFlight(
  datasetId: string,
  readers: InFlightReaders = apiReaders,
): Promise<string | null> {
  try {
    for (const status of IMPORT_IN_FLIGHT_STATUSES) {
      const { imports } = await readers.imports(status);
      // The status is asked of each row as well: the filter is the server's, the refusal is ours.
      const job = imports.find((j) => j.dataset_id === datasetId && j.status === status);
      if (job) {
        return `an import of ${datasetId} is in flight (${job.status}): an applied recovery would abort the multipart uploads its copy has open. Wait until the import ends (nemar admin import status), then run the recovery again.`;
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
