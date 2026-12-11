/**
 * Public import status route, mounted at `/imports` on the `api` app.
 * No authentication: exposes only non-sensitive import job status so external
 * catalogs (e.g. EEGDash) can distinguish "not yet imported" from "refused/quarantined".
 */

import { Hono } from "hono";
import type { Bindings, Variables } from "../types/bindings";

export interface PublicImportStatus {
  dataset_id: string;
  source_id: string | null;
  status: string;
  quarantine_reason: string | null;
  blocklisted: boolean;
  updated_at: string | null;
}

interface ImportJobStatusRow {
  dataset_id: string;
  source_id: string | null;
  status: string;
  quarantine_reason: string | null;
  blocklisted: number | null;
  updated_at: string | null;
}

export const publicImportRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

publicImportRoutes.get("/:id", async (c) => {
  const id = c.req.param("id").trim();
  if (!/^(ds|on|nm|xx)\d{6}$/.test(id)) {
    return c.json({ error: "Invalid dataset or OpenNeuro ID" }, 400);
  }

  const row = await c.env.DB.prepare(
    `SELECT dataset_id, source_id, status, quarantine_reason, blocklisted, updated_at
       FROM import_jobs
      WHERE dataset_id = ?1 OR source_id = ?1
      ORDER BY updated_at DESC
      LIMIT 1`,
  )
    .bind(id)
    .first<ImportJobStatusRow>();

  if (!row) {
    return c.json({ error: "Import job not found" }, 404);
  }

  const payload: PublicImportStatus = {
    dataset_id: row.dataset_id,
    source_id: row.source_id,
    status: row.status,
    quarantine_reason: row.quarantine_reason,
    blocklisted: row.blocklisted === 1,
    updated_at: row.updated_at,
  };
  return c.json(payload);
});
