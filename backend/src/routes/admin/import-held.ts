/**
 * Admin route: the held OpenNeuro mirror imports, each with its one cause (ADR 0153, #2715).
 *
 *   GET /admin/imports/held
 *
 * READ-ONLY, D1 only. Lists every mirror (`on` id, `source = 'openneuro'`) whose newest
 * publication request is held: `requested` (awaiting an acknowledgment, a verdict or a gate),
 * `blocked` (BIDS validation, a direct identifier), or `denied` by the importer's own hold in the
 * current attempt (ADR 0089). Each carries its cause (`heldCauseOf`: the release's stamp, or what a
 * block reason or the screen alone says), how long it has been held, and how long since the
 * earliest OpenNeuro snapshot NEMAR has seen for it (the 24-hour clock, `openneuro_snapshot_times`;
 * null when none was seen). Longest held first. `nemar admin import held` prints it.
 */

import type {
  HeldImport,
  HeldImportsResponse,
} from "../../../../shared/contract/publish-metrics.js";
import { parseSqliteUtc } from "../../services/auto-import";
import { type HeldRow, MIRROR_ID_RE, heldCauseOf } from "../../services/import-auto-ack";
import { IMPORTER_HOLD_PREFIX } from "../../services/import-release";
import type { AdminRouter } from "./shared";

const HOUR_MS = 3_600_000;

/**
 * Every held mirror request: the newest request of each mirror, when it is `requested` or
 * `blocked`, or `denied` with the importer's hold filed in the job's current attempt.
 */
export const HELD_IMPORTS_SQL = `SELECT pr.id AS request_id, pr.dataset_id, pr.status, pr.block_reason,
       pr.held_cause, pr.held_detail, pr.held_at, pr.held_since, pr.requested_at,
       pr.identifier_screen_status, pr.identifier_screen_report, pr.identifier_screen_at,
       pr.identifier_screen_ack_at, pr.identifier_screen_ack_automated,
       d.source_id, j.status AS job_status, j.data_verified_commit,
       (SELECT MIN(st.created_at) FROM openneuro_snapshot_times st
         WHERE st.source_id = d.source_id AND st.created_at IS NOT NULL) AS snapshot_created_at
  FROM publication_requests pr
  JOIN datasets d ON d.dataset_id = pr.dataset_id
  LEFT JOIN import_jobs j ON j.dataset_id = pr.dataset_id
 WHERE pr.dataset_id LIKE 'on%' AND d.source = 'openneuro'
   AND pr.id = (SELECT MAX(p2.id) FROM publication_requests p2 WHERE p2.dataset_id = pr.dataset_id)
   AND (pr.status IN ('requested', 'blocked')
        OR (pr.status = 'denied'
            AND substr(pr.denied_reason, 1, ${IMPORTER_HOLD_PREFIX.length}) = '${IMPORTER_HOLD_PREFIX}'
            AND j.attempt_started_at IS NOT NULL AND pr.requested_at >= j.attempt_started_at))`;

interface Row extends HeldRow {
  status: HeldImport["status"];
  request_id: number;
  held_detail: string | null;
  held_since: string | null;
  requested_at: string;
  identifier_screen_ack_automated: number;
  source_id: string | null;
  job_status: string | null;
  data_verified_commit: string | null;
  snapshot_created_at: string | null;
}

function hoursSince(nowMs: number, ms: number | null): number | null {
  return ms === null ? null : Math.round(((nowMs - ms) / HOUR_MS) * 100) / 100;
}

/** One row as the route lists it. */
export function heldImportOf(r: Row, nowMs: number): HeldImport {
  const since = r.held_since ?? r.requested_at;
  const sinceMs = parseSqliteUtc(since);
  const snapshotMs = parseSqliteUtc(r.snapshot_created_at);
  return {
    dataset_id: r.dataset_id,
    request_id: r.request_id,
    source_id: r.source_id,
    status: r.status,
    cause: heldCauseOf(r),
    held_detail: r.held_detail,
    held_since: sinceMs === null ? since : new Date(sinceMs).toISOString(),
    hours_held: hoursSince(nowMs, sinceMs) ?? 0,
    snapshot_created_at: snapshotMs === null ? null : new Date(snapshotMs).toISOString(),
    hours_since_snapshot: hoursSince(nowMs, snapshotMs),
    screen_state: r.identifier_screen_status,
    acknowledged: r.identifier_screen_ack_at !== null,
    acknowledged_automatically:
      r.identifier_screen_ack_at !== null && r.identifier_screen_ack_automated === 1,
    job_status: r.job_status,
    data_verified: r.data_verified_commit !== null,
  };
}

export function registerImportHeldRoutes(admin: AdminRouter): void {
  admin.get("/imports/held", async (c) => {
    const rows = (await c.env.DB.prepare(HELD_IMPORTS_SQL).all<Row>()).results ?? [];
    const nowMs = Date.now();
    const held = rows
      .filter((r) => MIRROR_ID_RE.test(r.dataset_id))
      .map((r) => heldImportOf(r, nowMs))
      .sort((a, b) => b.hours_held - a.hours_held || a.dataset_id.localeCompare(b.dataset_id));
    const body: HeldImportsResponse = { generated_at: new Date(nowMs).toISOString(), held };
    return c.json(body);
  });
}
