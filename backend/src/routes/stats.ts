/**
 * Public statistics (epic #2713, #2717), mounted at `/stats` on the `api` app (so also at
 * `/nemar/stats`). No authentication.
 *
 *   GET /stats/openneuro-mirror   time to publish and availability of the OpenNeuro mirrors
 *
 * Aggregates only: bucket counts, median and 90th-percentile hours, availability counts and when
 * the figures were computed. It names no dataset, and it is computed over the mirrors that are
 * public now, so a private dataset's figures never reach it (`computePublishMetrics` with
 * `publicOnly`). It reads D1 only and never asks OpenNeuro, so an anonymous caller cannot make the
 * Worker send upstream requests. The website's status card reads it.
 *
 * Cached for 300 seconds at the edge (the Workers Cache API) and in the browser, so a burst of
 * visitors costs one computation.
 */

import { Hono } from "hono";
import { type PublishMetrics, computePublishMetrics } from "../services/publish-metrics";
import type { Bindings, Variables } from "../types/bindings";

export const STATS_MAX_AGE = 300;
const STATS_CACHE_CONTROL = `public, max-age=${STATS_MAX_AGE}, s-maxage=${STATS_MAX_AGE}`;

/** The public answer: every field an aggregate. Built field by field, so nothing else can leak. */
export interface OpenNeuroMirrorStats {
  generated_at: string;
  window_days: number;
  target_hours: number;
  measured_since: string | null;
  time_to_publish: {
    buckets: PublishMetrics["first_imports"]["buckets"];
    median_hours: number | null;
    p90_hours: number | null;
  };
  availability: {
    mirrors: number;
    complete: number;
    under_90_pct: number;
    incomplete_90_pct_or_more: number;
    unknown: number;
    pct_bytes_deciles: number[];
    generated_at_age_hours: { median: number | null; oldest: number | null };
  };
}

export function publicMirrorStats(m: PublishMetrics): OpenNeuroMirrorStats {
  return {
    generated_at: m.generated_at,
    window_days: m.window_days,
    target_hours: m.target_hours,
    measured_since: m.measured_since,
    time_to_publish: {
      buckets: { ...m.first_imports.buckets },
      median_hours: m.first_imports.median_hours,
      p90_hours: m.first_imports.p90_hours,
    },
    availability: {
      mirrors: m.availability.mirrors,
      complete: m.availability.complete,
      under_90_pct: m.availability.under_90_pct,
      incomplete_90_pct_or_more: m.availability.incomplete_90_pct_or_more,
      unknown: m.availability.unknown,
      pct_bytes_deciles: [...m.availability.pct_bytes_deciles],
      generated_at_age_hours: { ...m.availability.generated_at_age_hours },
    },
  };
}

interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

/** The Workers Cache API where there is one; `bun test` has none unless a suite installs it. */
function edgeCache(): EdgeCache | null {
  const storage = (globalThis as { caches?: { default?: EdgeCache } }).caches;
  return storage?.default ?? null;
}

export const statsRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

statsRoutes.get("/openneuro-mirror", async (c) => {
  const cache = edgeCache();
  // The query string is not part of the key: the route takes no parameters, so a cache-busting
  // query cannot make every request a computation.
  const key = new Request(new URL(c.req.path, c.req.url).toString(), { method: "GET" });
  const hit = await cache?.match(key);
  if (hit) return hit;

  let stats: OpenNeuroMirrorStats;
  try {
    stats = publicMirrorStats(await computePublishMetrics(c.env.DB, { publicOnly: true }));
  } catch (err) {
    console.error("[stats] openneuro-mirror failed:", err);
    return c.json({ error: "Statistics are unavailable right now" }, 503, {
      "Cache-Control": "no-store",
    });
  }
  const response = c.json(stats, 200, { "Cache-Control": STATS_CACHE_CONTROL });
  if (cache) {
    try {
      await cache.put(key, response.clone());
    } catch (err) {
      // A cache that refuses a write costs a recomputation, not the answer.
      console.warn("[stats] edge cache write failed:", err);
    }
  }
  return response;
});
