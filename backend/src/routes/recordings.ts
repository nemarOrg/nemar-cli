/**
 * Public recording-level query endpoints (issue #1886), mounted at `/recordings`
 * on the `api` app. No authentication: reads only public datasets' `records.json`.
 *
 *   GET /recordings        paginated, filtered recording list
 *   GET /recordings/count  total matching recordings
 */

import { Hono } from "hono";
import { parseRange } from "../../../shared/range";
import type { Bindings, Variables } from "../types/bindings";

export interface RecordingRecord {
  dataset: string;
  bids_relpath: string;
  datatype?: string | null;
  modality?: string | null;
  file_extension?: string | null;
  entities?: Record<string, string | number | null | undefined>;
  signal_summary?: {
    sampling_frequency?: number | null;
    n_channels?: number | null;
    duration_seconds?: number | null;
    [key: string]: unknown;
  } | null;
  signal_properties?: Record<string, unknown> | null;
  [key: string]: unknown;
}

interface PublicDatasetVersionRow {
  id: string;
  current_version: string | null;
}

interface ParsedRecordingFilters {
  datasets: string[] | null;
  subjects: Set<string> | null;
  session: string | null;
  task: string | null;
  run: string | null;
  acquisition: string | null;
  datatype: string | null;
  modality: string | null;
  extension: string | null;
  samplingFrequency: { min?: number; max?: number } | null;
  nchans: { min?: number; max?: number } | null;
  duration: { min?: number; max?: number } | null;
  limit: number;
  offset: number;
}

function parseNumericRangeParam(raw: string | undefined): { min?: number; max?: number } | null {
  if (!raw || !raw.trim()) return null;
  const parsed = parseRange(raw.trim(), "number");
  if (!parsed.ok) return null;
  return {
    ...(parsed.value.min !== null ? { min: parsed.value.min } : {}),
    ...(parsed.value.max !== null ? { max: parsed.value.max } : {}),
  };
}

function matchesNumericRange(
  value: number | null | undefined,
  range: { min?: number; max?: number } | null,
): boolean {
  if (!range) return true;
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (range.min !== undefined && value < range.min) return false;
  if (range.max !== undefined && value > range.max) return false;
  return true;
}

function parseCsvSet(raw: string | undefined): Set<string> | null {
  if (!raw || !raw.trim()) return null;
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? new Set(items) : null;
}

export function parseRecordingFilters(query: Record<string, string | undefined>): ParsedRecordingFilters {
  const rawDatasets = query.dataset
    ? query.dataset
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const rawLimit = Number.parseInt(query.limit ?? "100", 10);
  const rawOffset = Number.parseInt(query.offset ?? "0", 10);
  return {
    datasets: rawDatasets.length > 0 ? rawDatasets : null,
    subjects: parseCsvSet(query.subject),
    session: query.session?.trim() || null,
    task: query.task?.trim() || null,
    run: query.run?.trim() || null,
    acquisition: query.acquisition?.trim() || null,
    datatype: query.datatype?.trim().toLowerCase() || null,
    modality: query.modality?.trim().toLowerCase() || null,
    extension: query.extension?.trim().toLowerCase() || null,
    samplingFrequency: parseNumericRangeParam(query.sampling_frequency),
    nchans: parseNumericRangeParam(query.nchans),
    duration: parseNumericRangeParam(query.duration),
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 100,
    offset: Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0,
  };
}

export function matchesRecordingFilter(
  rec: RecordingRecord,
  filters: ParsedRecordingFilters,
): boolean {
  const entities = rec.entities ?? {};
  if (filters.subjects && !filters.subjects.has(String(entities.subject ?? entities.sub ?? ""))) {
    return false;
  }
  if (filters.session && String(entities.session ?? entities.ses ?? "") !== filters.session) {
    return false;
  }
  if (filters.task && String(entities.task ?? "") !== filters.task) return false;
  if (filters.run && String(entities.run ?? "") !== filters.run) return false;
  if (filters.acquisition && String(entities.acquisition ?? entities.acq ?? "") !== filters.acquisition) {
    return false;
  }
  if (filters.datatype && (rec.datatype ?? "").toLowerCase() !== filters.datatype) return false;
  if (filters.modality && (rec.modality ?? rec.datatype ?? "").toLowerCase() !== filters.modality) {
    return false;
  }
  if (filters.extension && (rec.file_extension ?? "").toLowerCase() !== filters.extension) {
    return false;
  }
  const summary = rec.signal_summary;
  if (!matchesNumericRange(summary?.sampling_frequency, filters.samplingFrequency)) return false;
  if (!matchesNumericRange(summary?.n_channels, filters.nchans)) return false;
  if (!matchesNumericRange(summary?.duration_seconds, filters.duration)) return false;
  return true;
}

async function queryMatchingRecordings(
  env: Bindings,
  filters: ParsedRecordingFilters,
): Promise<RecordingRecord[]> {
  let sql = `SELECT id, current_version FROM datasets WHERE is_public = 1 AND current_version IS NOT NULL`;
  const params: string[] = [];
  if (filters.datasets && filters.datasets.length > 0) {
    const placeholders = filters.datasets.map((_, i) => `?${i + 1}`).join(", ");
    sql += ` AND id IN (${placeholders})`;
    params.push(...filters.datasets);
  } else {
    sql += ` ORDER BY id ASC LIMIT 50`;
  }

  const res = await env.DB.prepare(sql)
    .bind(...params)
    .all<PublicDatasetVersionRow>();
  const rows = res.results ?? [];

  const matched: RecordingRecord[] = [];
  for (const row of rows) {
    if (!row.current_version) continue;
    const obj = await env.DATA_BUCKET?.get(`${row.id}/version/v${row.current_version}-records.json`);
    if (!obj) continue;
    const raw = (await obj.json()) as unknown;
    if (!raw || typeof raw !== "object") continue;
    const records = Array.isArray((raw as { records?: unknown }).records)
      ? ((raw as { records: RecordingRecord[] }).records)
      : Array.isArray(raw)
        ? (raw as RecordingRecord[])
        : [];
    for (const rec of records) {
      const normalized: RecordingRecord = { ...rec, dataset: rec.dataset || row.id };
      if (matchesRecordingFilter(normalized, filters)) {
        matched.push(normalized);
      }
    }
  }
  return matched;
}

export const recordingRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

recordingRoutes.get("/", async (c) => {
  const filters = parseRecordingFilters(c.req.query());
  const matched = await queryMatchingRecordings(c.env, filters);
  const page = matched.slice(filters.offset, filters.offset + filters.limit);
  return c.json({
    recordings: page,
    total: matched.length,
    limit: filters.limit,
    offset: filters.offset,
  });
});

recordingRoutes.get("/count", async (c) => {
  const filters = parseRecordingFilters(c.req.query());
  const matched = await queryMatchingRecordings(c.env, filters);
  return c.json({ count: matched.length });
});
