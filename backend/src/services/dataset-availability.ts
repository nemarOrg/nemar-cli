import { isOpenNeuroMirrorId } from "../../../shared/content-recovery-report.js";
import type { DatasetAvailability } from "../../../shared/contract/dataset.js";

/**
 * "An OpenNeuro mirror stays listed and shows what is missing" uses distinct
 * annexed keys verified at their declared size. Import finalize records those
 * counts. The fleet summary stores counts of manifest paths and bytes.
 */
export async function readDatasetAvailability(
  db: D1Database,
  datasetIds: readonly string[],
): Promise<Map<string, DatasetAvailability>> {
  const availability = new Map<string, DatasetAvailability>();
  if (datasetIds.length === 0) return availability;

  try {
    // One bound parameter fits even the maximum catalog page in D1.
    const { results } = await db
      .prepare(
        `SELECT d.dataset_id, d.source, j.data_verified_keys AS keys_present,
                COALESCE(j.data_keys_missing, 0) AS keys_missing,
                strftime('%Y-%m-%dT%H:%M:%SZ', j.data_verified_at) AS measured_at
         FROM datasets d JOIN import_jobs j ON j.dataset_id = d.dataset_id
         WHERE d.dataset_id IN (SELECT value FROM json_each(?))
           AND j.data_verified_commit IS NOT NULL AND j.data_verified_keys IS NOT NULL
           AND j.status != 'rolled_back'`,
      )
      .bind(JSON.stringify(datasetIds))
      .all<{
        dataset_id: string;
        source: string | null;
        keys_present: number;
        keys_missing: number;
        measured_at: string | null;
      }>();

    for (const row of results) {
      const total = row.keys_present + row.keys_missing;
      if (!row.measured_at || total === 0) continue;
      const mirror = row.source === "openneuro" && isOpenNeuroMirrorId(row.dataset_id);
      if (row.keys_missing === 0 && !mirror) continue;
      availability.set(row.dataset_id, {
        keys_present_share: row.keys_present / total,
        keys_missing: row.keys_missing,
        measured_at: row.measured_at,
        source: "import_finalize",
      });
    }
  } catch (err) {
    // Availability is optional. A failed measurement lookup leaves the catalog readable.
    console.warn("[datasets] availability lookup failed:", err);
  }
  return availability;
}
