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
import type { OpenNeuroMirrorStats } from "../../../shared/contract/publish-metrics";
import { type PublishMetrics, computePublishMetrics } from "../services/publish-metrics";
import type { Bindings, Variables } from "../types/bindings";

export const STATS_MAX_AGE = 300;
const STATS_CACHE_CONTROL = `public, max-age=${STATS_MAX_AGE}, s-maxage=${STATS_MAX_AGE}`;

export type { OpenNeuroMirrorStats };

/**
 * The public answer, every field named: nothing internal is spread into it, so a field added to the
 * admin figures (a dataset id, a miss) can never reach the public route by accident.
 */
export function publicMirrorStats(m: PublishMetrics): OpenNeuroMirrorStats {
  const b = m.first_imports.buckets;
  const a = m.availability;
  const d = a.pct_bytes_deciles;
  return {
    generated_at: m.generated_at,
    window_days: m.window_days,
    target_hours: m.target_hours,
    measured_since: m.measured_since,
    time_to_publish: {
      buckets: {
        under_6h: b.under_6h,
        "6h_to_24h": b["6h_to_24h"],
        over_24h: b.over_24h,
        unknown: b.unknown,
      },
      median_hours: m.first_imports.median_hours,
      p90_hours: m.first_imports.p90_hours,
    },
    availability: {
      mirrors: a.mirrors,
      complete: a.complete,
      under_90_pct: a.under_90_pct,
      incomplete_90_pct_or_more: a.incomplete_90_pct_or_more,
      unknown: a.unknown,
      pct_bytes_deciles: [d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8], d[9]],
      generated_at_age_hours: {
        median: a.generated_at_age_hours.median,
        oldest: a.generated_at_age_hours.oldest,
      },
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
  // A fresh Response around the stored one: a cached response's headers are immutable, and the
  // middleware after this handler adds this caller's own headers to whatever is returned.
  if (hit) return new Response(hit.body, hit);

  let stats: OpenNeuroMirrorStats;
  try {
    stats = publicMirrorStats(await computePublishMetrics(c.env.DB, { publicOnly: true }));
  } catch (err) {
    console.error("[stats] openneuro-mirror failed:", err);
    return c.json({ error: "Statistics are unavailable right now" }, 503, {
      "Cache-Control": "no-store",
    });
  }
  // Built by hand rather than with `c.json`, so the stored copy carries only these two headers and
  // never a CORS, rate-limit or request-id header of the caller that happened to fill the cache.
  const response = new Response(JSON.stringify(stats), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": STATS_CACHE_CONTROL },
  });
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
