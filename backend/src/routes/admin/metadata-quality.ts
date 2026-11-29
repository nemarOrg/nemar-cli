/**
 * Admin route: the metadata completeness check's catalog run (ADR 0146, epic #2524 phase 1a.2;
 * `nemar admin fleet sweep metadata-quality`, ADR 0135).
 *
 *   POST /admin/datasets/metadata-quality-sweep   { limit?: 1..25, dataset_id?: string, apply?: boolean }
 *
 * A dry run (the default) answers the next candidates and the daily cap left and writes nothing. With
 * `apply`, each candidate is dispatched in turn (`runMetadataQualitySweep`), and the answer lists what
 * each dispatch came to. `dataset_id` names one dataset: its latest version, the reserved fixture band
 * allowed (the first live run is `nm099999`, named here, never by a generic selection). Nothing is
 * dispatched unless the owner's `METADATA_QUALITY_DISPATCH` is "1"; the answer says whether it is.
 */

import { isValidDatasetId } from "../../services/datasetId";
import {
  METADATA_QUALITY_SLICE_MAX,
  runMetadataQualitySweep,
} from "../../services/metadata-quality-dispatch";
import type { AdminRouter } from "./shared";

export function registerMetadataQualityAdminRoutes(admin: AdminRouter): void {
  admin.post("/datasets/metadata-quality-sweep", async (c) => {
    let body: unknown = {};
    const text = await c.req.text();
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        return c.json({ error: "Invalid JSON in request body" }, 400);
      }
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Body must be a JSON object" }, 400);
    }
    const b = body as Record<string, unknown>;
    const unknownKeys = Object.keys(b).filter((k) => !["limit", "dataset_id", "apply"].includes(k));
    if (unknownKeys.length > 0) {
      return c.json({ error: `Unknown field: ${unknownKeys.sort().join(", ")}` }, 400);
    }
    if (
      b.limit !== undefined &&
      (typeof b.limit !== "number" ||
        !Number.isInteger(b.limit) ||
        b.limit < 1 ||
        b.limit > METADATA_QUALITY_SLICE_MAX)
    ) {
      return c.json(
        { error: `limit must be an integer from 1 to ${METADATA_QUALITY_SLICE_MAX}` },
        400,
      );
    }
    if (
      b.dataset_id !== undefined &&
      (typeof b.dataset_id !== "string" || !isValidDatasetId(b.dataset_id))
    ) {
      return c.json({ error: "dataset_id must be a dataset id" }, 400);
    }
    if (b.apply !== undefined && typeof b.apply !== "boolean") {
      return c.json({ error: "apply must be true or false" }, 400);
    }
    try {
      const result = await runMetadataQualitySweep(c.env, {
        limit: b.limit as number | undefined,
        datasetId: b.dataset_id as string | undefined,
        apply: b.apply === true,
      });
      return c.json(result);
    } catch (err) {
      console.error(
        `[metadata-quality-sweep] failed (${err instanceof Error ? err.name : typeof err})`,
      );
      return c.json({ error: "The metadata-quality sweep could not read its candidates" }, 500);
    }
  });
}
