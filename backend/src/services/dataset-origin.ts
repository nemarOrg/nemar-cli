/** Writes `datasets.source` and `source_id` for a deposit (ADR 0199). */

import { type DatasetOrigin, originOfDeposit } from "../../../shared/dataset-origin.js";
import type { Bindings } from "../types/bindings";
import { getDatasetsToken } from "./github-auth";
import { getFileContent } from "./github/contents";
import { errorWords } from "./publication-review-log";

/**
 * A mirror's `openneuro` and an exemplar's source are records of how NEMAR made the row, which the
 * importer, the submission gate and the storage check rely on: no declaration replaces them.
 */
const DEPOSIT_SQL = "(source IS NULL OR source != 'openneuro') AND COALESCE(is_exemplar, 0) = 0";
/** A row whose origin the publication may still settle. */
const UNSETTLED_SQL = `source_id IS NULL AND (source IS NULL OR first_published_at IS NULL) AND ${DEPOSIT_SQL}`;

/** SET fragment that follows an attestation write; bind {@link originParams}. */
export const ORIGIN_SET_SQL = `source = CASE WHEN ${DEPOSIT_SQL} THEN ? ELSE source END,
  source_id = CASE WHEN ${DEPOSIT_SQL} THEN ? ELSE source_id END`;

export function originParams(origin: DatasetOrigin): [string, string | null] {
  return [origin.source, origin.source_id];
}

/**
 * Before a dataset turns public: settle an origin that has no address yet, from the attestation and
 * then from `SourceDatasets` on `main`. That covers a dataset uploaded before the column was written,
 * and an owner's deposit whose description names an earlier home. A row that already has an address is
 * left alone, and so is one that was already public with a source. It never throws: a publication does
 * not stop for it, and the log says what was missed.
 */
export async function settleDatasetOrigin(
  env: Bindings,
  { datasetId, repo }: { datasetId: string; repo: string },
): Promise<void> {
  try {
    const row = await env.DB.prepare(
      `SELECT attestation FROM datasets
        WHERE dataset_id = ? AND ${UNSETTLED_SQL}`,
    )
      .bind(datasetId)
      .first<{ attestation: string | null }>();
    if (row === null) return;

    let origin = originOfDeposit(row.attestation);
    if (origin.source_id === null) {
      try {
        const token = await getDatasetsToken(env);
        const description = await getFileContent(repo, "dataset_description.json", token, "main");
        origin = originOfDeposit(row.attestation, description);
      } catch (err) {
        console.warn(`[dataset-origin] ${datasetId}: description read failed (${errorWords(err)})`);
      }
    }
    await env.DB.prepare(
      `UPDATE datasets SET source = ?, source_id = ?
        WHERE dataset_id = ? AND ${UNSETTLED_SQL}`,
    )
      .bind(...originParams(origin), datasetId)
      .run();
  } catch (err) {
    console.error(`[dataset-origin] ${datasetId}: origin not recorded (${errorWords(err)})`);
  }
}
