/**
 * Admin routes: a mirror's content-recovery report (ADR 0164, #2868).
 *
 *   POST /admin/imports/:id/recovery-report   record an applied recovery run's report
 *   GET  /admin/imports/:id/recovery-report   read it (`{ report: null }` when there is none)
 *
 * D1 only. The report is the recorded fact that content recovery was attempted for an OpenNeuro
 * mirror and reported what it cannot get: `nemar admin rework annex content-recovery <id> --apply`
 * posts it, and the import tree gate, the import-state callback and the approval read it
 * (`recoveryCovers`, shared/content-recovery-report.ts). One row per dataset; each applied run
 * replaces the last, and writes an audit row.
 *
 * A report is an administrator's recorded statement of what a recovery run found, audited under
 * their account, and NOT proof that the run happened: the server cannot re-run a recovery, and it
 * checks only the shape, that the dataset is a mirror, and (at the gate) that the reported set and
 * tree are the ones finalize finds. What keeps a wrong statement from publishing whole content as
 * missing is that the rule is equality with the bucket's own gap, not the report alone.
 *
 * Only a mirror has one: a dataset whose id is in the `on` band AND whose `source` is
 * `openneuro` (ADR 0164). Every other dataset keeps the full gate, so a report for one is
 * refused (`not_mirror`) and never stored.
 */

import {
  type ContentRecoveryReport,
  type ContentRecoveryReportBody,
  type ContentRecoveryReportResponse,
  validateRecoveryReportBody,
} from "../../../../shared/content-recovery-report.js";
import { auditLogStatement } from "../../db/audit-log";
import { publishRecoveryAvailability } from "../../services/dataset-availability";
import { isValidDatasetId } from "../../services/datasetId";
import { isMirrorDataset, readRecoveryReport } from "../../services/import-release";
import type { AdminRouter } from "./shared";

export const RECOVERY_REPORT_AUDIT_ACTION = "content_recovery_reported";

export function registerImportRecoveryReportRoutes(admin: AdminRouter): void {
  admin.get("/imports/:id/recovery-report", async (c) => {
    const datasetId = c.req.param("id");
    if (!isValidDatasetId(datasetId)) {
      return c.json({ error: `Invalid dataset_id: ${datasetId}` }, 400);
    }
    const body: ContentRecoveryReportResponse = {
      report: await readRecoveryReport(c.env.DB, datasetId),
    };
    return c.json(body);
  });

  admin.post("/imports/:id/recovery-report", async (c) => {
    const datasetId = c.req.param("id");
    if (!isValidDatasetId(datasetId)) {
      return c.json({ error: `Invalid dataset_id: ${datasetId}` }, 400);
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON in request body" }, 400);
    }
    const invalid = validateRecoveryReportBody(raw);
    if (invalid) return c.json({ error: invalid }, 400);
    const body = raw as ContentRecoveryReportBody;

    if (!(await isMirrorDataset(c.env.DB, datasetId))) {
      return c.json(
        {
          error: `${datasetId} is not an OpenNeuro mirror. Only a mirror passes the import tree gate after content recovery (ADR 0164); every other dataset needs every annexed key in the bucket, so no report is recorded for it.`,
          code: "not_mirror",
        },
        409,
      );
    }

    const admin = c.get("user");
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO content_recovery_reports
           (dataset_id, reported_at, reported_by, missing, recovered, unrecoverable, failed,
            unrecoverable_bytes, unrecoverable_digest, tree_keys, tree_digest)
         VALUES (?, datetime('now'), ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(dataset_id) DO UPDATE SET
           reported_at = excluded.reported_at, reported_by = excluded.reported_by,
           missing = excluded.missing, recovered = excluded.recovered,
           unrecoverable = excluded.unrecoverable, failed = excluded.failed,
           unrecoverable_bytes = excluded.unrecoverable_bytes,
           unrecoverable_digest = excluded.unrecoverable_digest,
           tree_keys = excluded.tree_keys, tree_digest = excluded.tree_digest`,
      ).bind(
        datasetId,
        admin.id,
        body.missing,
        body.recovered,
        body.unrecoverable,
        body.failed,
        body.unrecoverable_bytes,
        body.unrecoverable_digest,
        body.tree_keys,
        body.tree_digest,
      ),
      ...(body.version ? [publishRecoveryAvailability(c.env.DB, datasetId, body.version)] : []),
      auditLogStatement(c.env.DB, {
        userId: admin.id,
        action: RECOVERY_REPORT_AUDIT_ACTION,
        resourceType: "dataset",
        resourceId: datasetId,
        details: JSON.stringify({
          missing: body.missing,
          recovered: body.recovered,
          ...(body.recovered_size_only !== undefined
            ? { recovered_size_only: body.recovered_size_only }
            : {}),
          unrecoverable: body.unrecoverable,
          failed: body.failed,
          unrecoverable_bytes: body.unrecoverable_bytes,
          unrecoverable_digest: body.unrecoverable_digest,
          tree_keys: body.tree_keys,
          tree_digest: body.tree_digest,
          ...(body.version ? { version: body.version } : {}),
        }),
      }),
    ]);
    const report = (await readRecoveryReport(c.env.DB, datasetId)) as ContentRecoveryReport;
    const answer: ContentRecoveryReportResponse = { report };
    return c.json(answer);
  });
}
