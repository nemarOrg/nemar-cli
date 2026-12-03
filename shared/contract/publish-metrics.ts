/**
 * Time to publish and availability of the OpenNeuro mirrors (epic #2713, #2717): the shapes of
 * `GET /admin/imports/publish-metrics` and of the public `GET /stats/openneuro-mirror`, declared
 * once for the Worker (`backend/src/services/publish-metrics.ts`, `backend/src/routes/stats.ts`),
 * the CLI (`nemar admin import metrics`) and the website's status card.
 *
 * Pure, with no imports. Every figure that can be unknown is `null`, never 0 (ADR 0054).
 */

/** Why a snapshot is still not public 24 hours after its clock started, in the order a person looks. */
export const MISS_CAUSES = [
  "held-for-screen",
  "upstream-inaccessible",
  "mirror-lag",
  "quarantined",
  "not-yet-dispatched",
  "unknown",
] as const;
export type MissCause = (typeof MISS_CAUSES)[number];

/** Ten counts: [0, 10%), [10%, 20%) ... [80%, 90%), [90%, 100%]. */
export type Deciles = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface PublishBuckets {
  under_6h: number;
  "6h_to_24h": number;
  over_24h: number;
  /** Published in the window, but when its clock started is not known. Never zero hours. */
  unknown: number;
}

export interface OpenMiss {
  source_id: string;
  /** The mirror's id, or null when NEMAR has no mirror yet. */
  dataset_id: string | null;
  tag: string;
  snapshot_created_at: string;
  /** When the clock started (see `services/publish-metrics.ts`, `clockStartMs`). */
  clock_started_at: string;
  hours_waiting: number;
  cause: MissCause;
  /** True when the snapshot predates the first scan that recorded snapshot times. */
  backlog: boolean;
}

export interface AvailabilityFigures {
  /** Mirrors the figures are over. */
  mirrors: number;
  complete: number;
  /** Not complete and under 90 percent of bytes present. */
  under_90_pct: number;
  /** Not complete, at or over 90 percent of bytes present. */
  incomplete_90_pct_or_more: number;
  /** No summary yet, or a summary that could not measure bytes. Never zero bytes. */
  unknown: number;
  /** Counts of `pct_bytes` by decile, measured summaries only. */
  pct_bytes_deciles: Deciles;
  /** How old the summaries are, in hours; null when there are none. */
  generated_at_age_hours: { median: number | null; oldest: number | null };
}

export interface PublishMetrics {
  generated_at: string;
  window_days: number;
  target_hours: number;
  /** The first discovery scan that recorded snapshot times; null before any. */
  measured_since: string | null;
  first_imports: {
    buckets: PublishBuckets;
    /** Over the known, non-backlog first imports in the window; null when there are none. */
    median_hours: number | null;
    p90_hours: number | null;
    /** Backlog first imports published in the window: counted, never timed. */
    backlog_published: number;
  };
  /** Mirror versions in the window that are re-pulls: counted, not timed. */
  repull_versions: number;
  /** Admin view only (null in the public view). */
  open: {
    misses: OpenMiss[];
    misses_by_cause: Record<MissCause, number>;
    /** Not public yet, inside the 24 hours. */
    within_target: number;
    /** Not public, and when the clock started is not known. */
    unknown_start: number;
  } | null;
  availability: AvailabilityFigures;
}

export interface SnapshotBackfillResult {
  /** Mirrors asked about this run. */
  examined: number;
  /** Rows written with OpenNeuro's `created`. */
  recorded: number;
  /** Rows written with no `created`: the dataset or its tag is gone upstream. Unknown, final. */
  unknown: number;
  /** Mirrors with no answer (OpenNeuro unreachable, or the write failed); asked again later. */
  errors: number;
}

/** `GET /admin/imports/publish-metrics[?backfill=1]`. */
export interface PublishMetricsResponse extends PublishMetrics {
  /** Null unless `?backfill=1` was asked and the backfill ran. */
  backfill: SnapshotBackfillResult | null;
  backfill_error: string | null;
}

/** `GET /stats/openneuro-mirror`: aggregates only, over the mirrors that are public now. */
export interface OpenNeuroMirrorStats {
  generated_at: string;
  window_days: number;
  target_hours: number;
  measured_since: string | null;
  time_to_publish: {
    buckets: PublishBuckets;
    median_hours: number | null;
    p90_hours: number | null;
  };
  availability: {
    mirrors: number;
    complete: number;
    under_90_pct: number;
    incomplete_90_pct_or_more: number;
    unknown: number;
    pct_bytes_deciles: Deciles;
    generated_at_age_hours: { median: number | null; oldest: number | null };
  };
}
