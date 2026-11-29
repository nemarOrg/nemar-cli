/**
 * GET /datasets/quality/metadata: the archive-wide metadata tally (ADR 0146, epic #2524 phase 1a.3),
 * for the website's archive page. Public, no auth, no query parameters (one is refused 400, so the edge
 * cache holds one key). The answer is identical for every caller: counts over the public datasets
 * (`services/quality-archive.ts`), with no percentage, ranking or score.
 *
 * Success: `Cache-Control: public, max-age=300, s-maxage=300` and `Cache-Tag: nemar-quality-archive`.
 * Degraded (a database fault, or a read past its bound): 503 `{ error: "quality_archive_unavailable" }`,
 * `Retry-After: 30`, `Cache-Control: no-store`, so a transient failure is never pinned at the edge.
 *
 * Registered by catalog.ts BEFORE `GET /:id` (the literal-before-param rule that file states twice),
 * although the two paths differ in segment count.
 */

import {
  METADATA_ARCHIVE_CACHE_TAG,
  METADATA_ARCHIVE_PATH,
} from "../../../../shared/contract/quality-archive.js";
import { readMetadataArchive } from "../../services/quality-archive.js";
import type { DatasetsRouter } from "./shared";

/** The route under the datasets router's own prefix. */
const LOCAL_PATH = METADATA_ARCHIVE_PATH.replace(/^\/datasets/, "");

export function registerQualityArchiveRoutes(datasetRoutes: DatasetsRouter): void {
  datasetRoutes.get(LOCAL_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.url.includes("?")) {
      return c.json({ error: "This route takes no query parameters" }, 400);
    }
    try {
      const answer = await readMetadataArchive(c.env.DB);
      c.header("Cache-Control", "public, max-age=300, s-maxage=300");
      c.header("Cache-Tag", METADATA_ARCHIVE_CACHE_TAG);
      return c.json(answer);
    } catch (err) {
      console.error(
        `[quality-archive] unavailable class=${err instanceof Error ? err.name : typeof err}`,
      );
      c.header("Retry-After", "30");
      return c.json({ error: "quality_archive_unavailable" }, 503);
    }
  });
}
