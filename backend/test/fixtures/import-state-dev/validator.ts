/**
 * The import-state callback's body validator EXACTLY as `dev` had it at 22bf51cb, before ADR 0152
 * added the data-check fields (`backend/src/routes/callbacks/import-state.ts`). Frozen on purpose:
 * the onboard workflow's org copy, and the CLI that runs in it, ship before the Worker that reads
 * the new fields, so their payload must pass THIS validator. Do not update it to match the route.
 */

import { IMPORT_STATUSES, type ImportStatus } from "../../../src/services/import-recovery";

export function validateImportStateBodyAtDev(body: unknown): string | null {
  if (!body || typeof body !== "object") return "Body must be a JSON object";
  const b = body as Record<string, unknown>;
  if (typeof b.dataset_id !== "string" || !b.dataset_id) {
    return "dataset_id must be a non-empty string";
  }
  if (typeof b.source !== "string" || !b.source) return "source must be a non-empty string";
  if (typeof b.source_id !== "string" || !b.source_id)
    return "source_id must be a non-empty string";
  if (typeof b.stage !== "string" || !b.stage) return "stage must be a non-empty string";
  if (typeof b.status !== "string" || !IMPORT_STATUSES.includes(b.status as ImportStatus)) {
    return `status must be one of: ${IMPORT_STATUSES.join(", ")}`;
  }
  if (b.error_message !== undefined && typeof b.error_message !== "string") {
    return "error_message must be a string";
  }
  if (b.workflow_run_url !== undefined && typeof b.workflow_run_url !== "string") {
    return "workflow_run_url must be a string";
  }
  if (
    b.shards_total !== undefined &&
    (typeof b.shards_total !== "number" || !Number.isInteger(b.shards_total))
  ) {
    return "shards_total must be an integer";
  }
  return null;
}
