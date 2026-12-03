/**
 * Time to publish and fleet availability for OpenNeuro mirrors (epic #2713, issue #2717).
 *
 * The goal these figures measure: every in-scope OpenNeuro dataset is public on NEMAR within 24
 * hours of its OpenNeuro snapshot. One service computes them, and every reader takes them from
 * here: `GET /admin/imports/publish-metrics` (and `nemar admin import metrics`), the public
 * `GET /stats/openneuro-mirror`, and the weekly import summary.
 *
 * ## Time to publish
 *
 * For a mirror's FIRST import: `approved_at` of its first published publication request, minus
 * the later of its snapshot's OpenNeuro `created` and the moment a discovery scan first saw that
 * snapshot (`openneuro_snapshot_times`, migration 0179). A dataset that came into scope late
 * starts its clock when NEMAR first saw it. The snapshot is the tag the mirror's first version
 * records (`dataset_versions.source_version`).
 *
 * - **Unknown is never zero** (ADR 0054). No snapshot row, no `created`, no tag on the first
 *   version, or a publication before the clock started: each is counted as `unknown`, and never
 *   enters the median or the 90th percentile.
 * - **The backlog is its own bucket.** A snapshot created before the first discovery scan that
 *   recorded snapshot times (the release of this measurement) belongs to the backlog. It is
 *   counted apart and never enters the median or the 90th percentile, because its wait says
 *   nothing about the pipeline as it now is.
 * - **Re-pulls are counted, not timed.** A new version of a mirror files no publication request,
 *   and is out of the 24-hour goal while the re-pull switches are off (ADR 0111).
 *
 * ## Misses
 *
 * A miss is a first import published more than 24 hours after its clock started, or a snapshot
 * NEMAR has seen that is still not public 24 hours after its clock started. An open miss carries a
 * cause ({@link missCause}).
 *
 * ## Availability
 *
 * From `dataset_availability`, which the availability report writes whenever it commits its JSON.
 * The age of those figures is stated (median and oldest), so a stale figure reads as stale. It
 * does not replace `datasets.data_complete`.
 *
 * ## Older mirrors
 *
 * A mirror imported before discovery recorded snapshot times has no row. {@link backfillSnapshotTimes}
 * reads at most {@link SNAPSHOT_BACKFILL_MAX} of them per run through the snapshot reader
 * (`openneuro-snapshots.ts`); an id OpenNeuro cannot answer is retried next run, and one whose tag
 * OpenNeuro does not list is recorded with no `created` and stays unknown. Discovery itself never
 * imports the snapshot reader: discovery stays id-only (ADR 0111).
 */

import { OPENNEURO_MIRROR_LAG_MARKER } from "../../../shared/import-markers.js";
import { SYSTEM_USER_ID } from "../lib/constants";
import type { Bindings } from "../types/bindings.js";
import { parseSqliteUtc } from "./auto-import.js";
import { OPENNEURO_UPSTREAM_MARKER } from "./import-recovery.js";
import { readUpstreamSnapshots } from "./openneuro-snapshots.js";

/** The goal: public within this many hours of the snapshot. */
export const PUBLISH_TARGET_HOURS = 24;
/** The fast bucket's upper bound. */
export const PUBLISH_FAST_HOURS = 6;
/** The window the buckets, the median and the 90th percentile cover. */
export const PUBLISH_WINDOW_DAYS = 30;
/** Older mirrors whose snapshot is read from OpenNeuro per run, at most. */
export const SNAPSHOT_BACKFILL_MAX = 50;
/** Below this, a dataset is "under 90 percent" available. */
export const AVAILABILITY_LOW_PCT = 0.9;

const HOUR_MS = 3_600_000;

/** Why a snapshot is still not public 24 hours after its clock started. */
export const MISS_CAUSES = [
  "held-for-screen",
  "upstream-inaccessible",
  "mirror-lag",
  "quarantined",
  "not-yet-dispatched",
  "unknown",
] as const;
export type MissCause = (typeof MISS_CAUSES)[number];

/** Publication request statuses that are neither finished nor refused. */
const OPEN_REQUEST_STATUSES = ["requested", "approving", "blocked"] as const;

/** A managed OpenNeuro mirror: the predicate discovery's dedup uses, minus withdrawn and sandbox rows. */
const MIRROR_WHERE = `d.source = 'openneuro' AND d.source_id IS NOT NULL
     AND d.owner_user_id != ${SYSTEM_USER_ID}
     AND d.withdrawn_at IS NULL
     AND (d.is_sandbox = 0 OR d.is_sandbox IS NULL)`;

/** The id of a dataset's first version: the oldest row, the id breaking a tie. */
const FIRST_VERSION_ID = `(SELECT fv.id FROM dataset_versions fv
       WHERE fv.dataset_id = d.dataset_id
       ORDER BY fv.created_at ASC, fv.id ASC LIMIT 1)`;

/** One row per mirror: its first version's tag, its first publication, and its visibility. */
export const PUBLISH_METRICS_MIRRORS_SQL = `SELECT d.dataset_id, d.source_id, d.visibility,
       (SELECT v.source_version FROM dataset_versions v WHERE v.id = ${FIRST_VERSION_ID}) AS first_tag,
       (SELECT MIN(pr.approved_at) FROM publication_requests pr
         WHERE pr.dataset_id = d.dataset_id AND pr.status = 'published') AS approved_at
  FROM datasets d
 WHERE ${MIRROR_WHERE}`;

export const PUBLISH_METRICS_SNAPSHOTS_SQL =
  "SELECT source_id, tag, created_at, first_seen_at FROM openneuro_snapshot_times";

/** Every OpenNeuro import job (withdrawn mirrors are dropped in code, by the mirror set). */
export const PUBLISH_METRICS_JOBS_SQL =
  "SELECT source_id, dataset_id, status, last_error FROM import_jobs WHERE source = 'openneuro'";

/** Open publication requests of mirrors, newest first. */
export const PUBLISH_METRICS_OPEN_REQUESTS_SQL = `SELECT pr.dataset_id, pr.status, pr.identifier_screen_status
  FROM publication_requests pr
  JOIN datasets d ON d.dataset_id = pr.dataset_id
 WHERE ${MIRROR_WHERE}
   AND pr.status IN (${OPEN_REQUEST_STATUSES.map((s) => `'${s}'`).join(", ")})
 ORDER BY pr.id DESC`;

/** Versions of mirrors created in the window that are not the mirror's first: the re-pulls. */
export const PUBLISH_METRICS_REPULLS_SQL = `SELECT COUNT(*) AS n
  FROM dataset_versions v
  JOIN datasets d ON d.dataset_id = v.dataset_id
 WHERE ${MIRROR_WHERE}
   AND (?2 = 0 OR d.visibility = 'public')
   AND v.created_at >= ?1
   AND v.id != ${FIRST_VERSION_ID}`;

/** Every mirror with its availability summary, if the report has ever written one. */
export const PUBLISH_METRICS_AVAILABILITY_SQL = `SELECT d.dataset_id, d.visibility,
       a.complete, a.pct_bytes, a.generated_at
  FROM datasets d
  LEFT JOIN dataset_availability a ON a.dataset_id = d.dataset_id
 WHERE ${MIRROR_WHERE}`;

/** Mirrors whose first version names a tag that has no snapshot row yet, oldest id first. */
export const SNAPSHOT_BACKFILL_CANDIDATES_SQL = `SELECT m.source_id, m.tag
  FROM (SELECT d.dataset_id, d.source_id,
               (SELECT v.source_version FROM dataset_versions v WHERE v.id = ${FIRST_VERSION_ID}) AS tag
          FROM datasets d
         WHERE ${MIRROR_WHERE}) m
 WHERE m.tag IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM openneuro_snapshot_times s
                    WHERE s.source_id = m.source_id AND s.tag = m.tag)
 ORDER BY m.dataset_id
 LIMIT ?`;

/** A backfilled row: no scan saw it, so `first_seen_at` stays NULL. Never overwrites a row. */
export const SNAPSHOT_BACKFILL_INSERT_SQL = `INSERT INTO openneuro_snapshot_times (source_id, tag, created_at, first_seen_at)
  VALUES (?, ?, ?, NULL)
  ON CONFLICT (source_id, tag) DO NOTHING`;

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
  /** When the clock started: the later of `created` and the first scan that saw the tag. */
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
  /** Not complete and under {@link AVAILABILITY_LOW_PCT} of bytes present. */
  under_90_pct: number;
  /** Not complete, at or over 90 percent of bytes present. */
  incomplete_90_pct_or_more: number;
  /** No summary yet, or a summary that could not measure bytes. Never zero bytes. */
  unknown: number;
  /** Counts of `pct_bytes` in deciles: [0, 10%), [10%, 20%) ... [90%, 100%]. Measured rows only. */
  pct_bytes_deciles: number[];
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

interface SnapshotRow {
  source_id: string;
  tag: string;
  created_at: string | null;
  first_seen_at: string | null;
}

interface MirrorRow {
  dataset_id: string;
  source_id: string;
  visibility: string;
  first_tag: string | null;
  approved_at: string | null;
}

/**
 * When a snapshot's clock started: the later of its `created` and the first scan that saw it.
 * Null when `created` is unknown. A backfilled row has no `first_seen_at` and starts at `created`.
 */
export function clockStartMs(row: SnapshotRow | undefined): number | null {
  if (!row) return null;
  const created = parseSqliteUtc(row.created_at);
  if (created === null) return null;
  const seen = parseSqliteUtc(row.first_seen_at);
  return seen === null ? created : Math.max(created, seen);
}

/**
 * Why a snapshot is still not public 24 hours after its clock started. The order is the order a
 * person would look: a request held by the identifier screen first, then what the import's last
 * error says, then whether anything was dispatched at all.
 */
export function missCause(args: {
  hasMirror: boolean;
  importStatus: string | null;
  lastError: string | null;
  openRequest: { status: string; identifierScreenStatus: string | null } | null;
}): MissCause {
  if (args.openRequest && args.openRequest.identifierScreenStatus !== null) {
    return "held-for-screen";
  }
  if (args.lastError?.includes(OPENNEURO_UPSTREAM_MARKER)) return "upstream-inaccessible";
  if (args.lastError?.includes(OPENNEURO_MIRROR_LAG_MARKER)) return "mirror-lag";
  if (args.importStatus === "quarantined") return "quarantined";
  if (args.importStatus === null && !args.hasMirror) return "not-yet-dispatched";
  return "unknown";
}

/** The q-quantile of ascending `sorted` by linear interpolation; null for an empty list. */
export function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

function round2(n: number | null): number | null {
  return n === null ? null : Math.round(n * 100) / 100;
}

function emptyCauses(): Record<MissCause, number> {
  return Object.fromEntries(MISS_CAUSES.map((c) => [c, 0])) as Record<MissCause, number>;
}

/** A JS instant in SQLite's `datetime()` shape, which `dataset_versions.created_at` is written in. */
function toSqliteUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * The figures. `publicOnly` is the public route's view: only mirrors that are public now, and no
 * open misses (they are about datasets that are not public). Reads D1 only; never asks OpenNeuro.
 */
export async function computePublishMetrics(
  db: D1Database,
  opts: { now?: Date; publicOnly?: boolean } = {},
): Promise<PublishMetrics> {
  const nowMs = (opts.now ?? new Date()).getTime();
  const publicOnly = opts.publicOnly === true;
  const windowStartMs = nowMs - PUBLISH_WINDOW_DAYS * 86_400_000;

  const [mirrorRes, snapRes, availRes, repullRow] = await Promise.all([
    db.prepare(PUBLISH_METRICS_MIRRORS_SQL).all<MirrorRow>(),
    db.prepare(PUBLISH_METRICS_SNAPSHOTS_SQL).all<SnapshotRow>(),
    db.prepare(PUBLISH_METRICS_AVAILABILITY_SQL).all<{
      dataset_id: string;
      visibility: string;
      complete: number | null;
      pct_bytes: number | null;
      generated_at: string | null;
    }>(),
    db
      .prepare(PUBLISH_METRICS_REPULLS_SQL)
      .bind(toSqliteUtc(windowStartMs), publicOnly ? 1 : 0)
      .first<{ n: number }>(),
  ]);
  // D1 can answer success with null results; reading that as an empty fleet would report zeros.
  if (!mirrorRes.results || !snapRes.results || !availRes.results || !repullRow) {
    throw new Error("publish metrics: D1 returned no results");
  }
  const allMirrors = mirrorRes.results;
  const mirrors = publicOnly ? allMirrors.filter((m) => m.visibility === "public") : allMirrors;

  const snapshots = new Map<string, SnapshotRow[]>();
  let epochMs: number | null = null;
  for (const row of snapRes.results) {
    const list = snapshots.get(row.source_id) ?? [];
    list.push(row);
    snapshots.set(row.source_id, list);
    const seen = parseSqliteUtc(row.first_seen_at);
    if (seen !== null && (epochMs === null || seen < epochMs)) epochMs = seen;
  }
  const isBacklog = (row: SnapshotRow): boolean => {
    const created = parseSqliteUtc(row.created_at);
    // Before any scan recorded a time, everything is backlog.
    return epochMs === null || (created !== null && created < epochMs);
  };

  // ---- First imports published in the window. ----
  const buckets: PublishBuckets = { under_6h: 0, "6h_to_24h": 0, over_24h: 0, unknown: 0 };
  const hours: number[] = [];
  let backlogPublished = 0;
  for (const m of mirrors) {
    const approved = parseSqliteUtc(m.approved_at);
    if (approved === null || approved < windowStartMs) continue;
    const row =
      m.first_tag === null
        ? undefined
        : snapshots.get(m.source_id)?.find((s) => s.tag === m.first_tag);
    const start = clockStartMs(row);
    if (row && start !== null && isBacklog(row)) {
      backlogPublished++;
      continue;
    }
    // A publication before its clock started cannot be a time to publish: unknown, not zero.
    if (start === null || approved < start) {
      buckets.unknown++;
      continue;
    }
    const h = (approved - start) / HOUR_MS;
    hours.push(h);
    if (h < PUBLISH_FAST_HOURS) buckets.under_6h++;
    else if (h <= PUBLISH_TARGET_HOURS) buckets["6h_to_24h"]++;
    else buckets.over_24h++;
  }
  hours.sort((a, b) => a - b);

  // ---- Open: seen, and still not public. Admin view only. ----
  let open: PublishMetrics["open"] = null;
  if (!publicOnly) {
    const [jobRes, reqRes] = await Promise.all([
      db.prepare(PUBLISH_METRICS_JOBS_SQL).all<{
        source_id: string;
        dataset_id: string;
        status: string;
        last_error: string | null;
      }>(),
      db.prepare(PUBLISH_METRICS_OPEN_REQUESTS_SQL).all<{
        dataset_id: string;
        status: string;
        identifier_screen_status: string | null;
      }>(),
    ]);
    if (!jobRes.results || !reqRes.results)
      throw new Error("publish metrics: D1 returned no results");
    const jobs = new Map(jobRes.results.map((j) => [j.source_id, j]));
    const openRequests = new Map<
      string,
      { status: string; identifierScreenStatus: string | null }
    >();
    for (const r of reqRes.results) {
      // Newest first, so the first seen is the one that counts.
      if (!openRequests.has(r.dataset_id)) {
        openRequests.set(r.dataset_id, {
          status: r.status,
          identifierScreenStatus: r.identifier_screen_status,
        });
      }
    }
    // Every source id NEMAR holds a row for, withdrawn and sandbox rows included, so a source
    // whose mirror was withdrawn is never reported as not dispatched.
    const mirrorBySource = new Map(allMirrors.map((m) => [m.source_id, m]));
    const doneOrGone = await sourcesNotOpen(db);

    const misses: OpenMiss[] = [];
    const byCause = emptyCauses();
    let withinTarget = 0;
    let unknownStart = 0;
    const sources = new Set<string>([...snapshots.keys(), ...allMirrors.map((m) => m.source_id)]);
    for (const sourceId of sources) {
      const mirror = mirrorBySource.get(sourceId) ?? null;
      if (doneOrGone.has(sourceId)) continue;
      // The earliest clock among the snapshots NEMAR has seen for this source: it has been
      // waiting since then, whichever tag is eventually imported.
      let earliest: { row: SnapshotRow; start: number } | null = null;
      for (const row of snapshots.get(sourceId) ?? []) {
        const start = clockStartMs(row);
        if (start !== null && (earliest === null || start < earliest.start)) {
          earliest = { row, start };
        }
      }
      if (earliest === null) {
        unknownStart++;
        continue;
      }
      const waited = (nowMs - earliest.start) / HOUR_MS;
      if (waited <= PUBLISH_TARGET_HOURS) {
        withinTarget++;
        continue;
      }
      const job = jobs.get(sourceId) ?? null;
      const cause = missCause({
        hasMirror: mirror !== null,
        importStatus: job?.status ?? null,
        lastError: job?.last_error ?? null,
        openRequest: mirror ? (openRequests.get(mirror.dataset_id) ?? null) : null,
      });
      byCause[cause]++;
      misses.push({
        source_id: sourceId,
        dataset_id: mirror?.dataset_id ?? job?.dataset_id ?? null,
        tag: earliest.row.tag,
        snapshot_created_at: earliest.row.created_at as string,
        clock_started_at: new Date(earliest.start).toISOString(),
        hours_waiting: round2(waited) as number,
        cause,
        backlog: isBacklog(earliest.row),
      });
    }
    misses.sort((a, b) => b.hours_waiting - a.hours_waiting);
    open = {
      misses,
      misses_by_cause: byCause,
      within_target: withinTarget,
      unknown_start: unknownStart,
    };
  }

  // ---- Availability. ----
  const availRows = publicOnly
    ? availRes.results.filter((r) => r.visibility === "public")
    : availRes.results;
  const availability: AvailabilityFigures = {
    mirrors: availRows.length,
    complete: 0,
    under_90_pct: 0,
    incomplete_90_pct_or_more: 0,
    unknown: 0,
    pct_bytes_deciles: Array.from({ length: 10 }, () => 0),
    generated_at_age_hours: { median: null, oldest: null },
  };
  const ages: number[] = [];
  for (const r of availRows) {
    const generated = parseSqliteUtc(r.generated_at);
    if (generated !== null) ages.push(Math.max(0, (nowMs - generated) / HOUR_MS));
    if (r.pct_bytes !== null) {
      const decile = Math.min(9, Math.max(0, Math.floor(r.pct_bytes * 10)));
      availability.pct_bytes_deciles[decile] = (availability.pct_bytes_deciles[decile] ?? 0) + 1;
    }
    if (r.complete === 1) availability.complete++;
    else if (r.complete === null || r.pct_bytes === null) availability.unknown++;
    else if (r.pct_bytes < AVAILABILITY_LOW_PCT) availability.under_90_pct++;
    else availability.incomplete_90_pct_or_more++;
  }
  ages.sort((a, b) => a - b);
  availability.generated_at_age_hours = {
    median: round2(quantile(ages, 0.5)),
    oldest: round2(ages.length === 0 ? null : (ages[ages.length - 1] as number)),
  };

  return {
    generated_at: new Date(nowMs).toISOString(),
    window_days: PUBLISH_WINDOW_DAYS,
    target_hours: PUBLISH_TARGET_HOURS,
    measured_since: epochMs === null ? null : new Date(epochMs).toISOString(),
    first_imports: {
      buckets,
      median_hours: round2(quantile(hours, 0.5)),
      p90_hours: round2(quantile(hours, 0.9)),
      backlog_published: backlogPublished,
    },
    repull_versions: repullRow.n,
    open,
    availability,
  };
}

/**
 * Source ids that are not open: a mirror whose first import was published, a mirror that is
 * public without a request on record (older publications), and any withdrawn or sandbox row.
 */
export const PUBLISH_METRICS_NOT_OPEN_SQL = `SELECT d.source_id FROM datasets d
 WHERE d.source = 'openneuro' AND d.source_id IS NOT NULL
   AND d.owner_user_id != ${SYSTEM_USER_ID}
   AND (d.withdrawn_at IS NOT NULL
        OR (d.is_sandbox IS NOT NULL AND d.is_sandbox != 0)
        OR d.visibility = 'public'
        OR EXISTS (SELECT 1 FROM publication_requests pr
                    WHERE pr.dataset_id = d.dataset_id AND pr.status = 'published'))`;

async function sourcesNotOpen(db: D1Database): Promise<Set<string>> {
  const res = await db.prepare(PUBLISH_METRICS_NOT_OPEN_SQL).all<{ source_id: string }>();
  if (!res.results) throw new Error("publish metrics: D1 returned no results");
  return new Set(res.results.map((r) => r.source_id));
}

export interface SnapshotBackfillResult {
  /** Mirrors asked about this run. */
  examined: number;
  /** Rows written with OpenNeuro's `created`. */
  recorded: number;
  /** Rows written with no `created`: the dataset or its tag is gone upstream. Unknown, final. */
  unknown: number;
  /** Mirrors OpenNeuro could not be asked about; retried next run. */
  errors: number;
}

/**
 * Backfill the snapshot time of up to `limit` mirrors that predate discovery's recording, through
 * the snapshot reader. An error read writes nothing (an error is never a verdict, ADR 0054), so
 * the mirror is asked again next run.
 */
export async function backfillSnapshotTimes(
  env: Pick<Bindings, "DB" | "ENVIRONMENT" | "OPENNEURO_GRAPHQL_URL">,
  opts: { limit?: number } = {},
): Promise<SnapshotBackfillResult> {
  const limit = Math.min(Math.max(opts.limit ?? SNAPSHOT_BACKFILL_MAX, 1), SNAPSHOT_BACKFILL_MAX);
  const res = await env.DB.prepare(SNAPSHOT_BACKFILL_CANDIDATES_SQL)
    .bind(limit)
    .all<{ source_id: string; tag: string }>();
  if (!res.results) throw new Error("snapshot backfill: D1 returned no results");
  const candidates = res.results;
  const result: SnapshotBackfillResult = {
    examined: candidates.length,
    recorded: 0,
    unknown: 0,
    errors: 0,
  };
  if (candidates.length === 0) return result;

  const { reads } = await readUpstreamSnapshots(
    env,
    candidates.map((c) => c.source_id),
  );
  for (const { source_id, tag } of candidates) {
    const read = reads.get(source_id);
    if (!read || read.kind === "error") {
      result.errors++;
      continue;
    }
    const created =
      read.kind === "snapshot"
        ? (read.snapshots.find((s) => s.tag === tag)?.created ??
          (read.latest?.tag === tag ? read.latest.created : null))
        : null;
    await env.DB.prepare(SNAPSHOT_BACKFILL_INSERT_SQL).bind(source_id, tag, created).run();
    if (created === null) result.unknown++;
    else result.recorded++;
  }
  return result;
}
