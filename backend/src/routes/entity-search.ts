/**
 * Public entity-level search & cohort endpoints (issue #1888):
 *   - GET /events/search
 *   - GET /channels/search
 *   - GET /subjects/search
 *   - POST /cohorts
 */

import { Hono } from "hono";
import { parseRange } from "../../../shared/range";
import type { Bindings, Variables } from "../types/bindings";

interface PublicDatasetRow {
  id: string;
  title: string | null;
  doi: string | null;
  license: string | null;
  current_version: string | null;
  modalities: string | null;
  has_hed: number | null;
  electrode_system: string | null;
  sampling_frequency_hz: number | null;
  age_min_years: number | null;
  age_max_years: number | null;
  enrichment_json: string | null;
}

function parseLimitOffset(query: Record<string, string | undefined>): {
  limit: number;
  offset: number;
} {
  const rawLimit = Number.parseInt(query.limit ?? "50", 10);
  const rawOffset = Number.parseInt(query.offset ?? "0", 10);
  return {
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 50,
    offset: Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0,
  };
}

async function fetchPublicDatasets(db: D1Database): Promise<PublicDatasetRow[]> {
  const res = await db
    .prepare(
      `SELECT id, title, doi, license, current_version, modalities, has_hed,
              electrode_system, sampling_frequency_hz, age_min_years, age_max_years,
              enrichment_json
         FROM datasets
        WHERE is_public = 1
        ORDER BY id ASC`,
    )
    .all<PublicDatasetRow>();
  return res.results ?? [];
}

export const eventSearchRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

eventSearchRoutes.get("/search", async (c) => {
  const q = c.req.query();
  const { limit, offset } = parseLimitOffset(q);
  const hed = q.hed?.trim().toLowerCase() || null;
  const task = q.task?.trim().toLowerCase() || null;
  const trialType = q.trial_type?.trim().toLowerCase() || null;
  const modality = q.modality?.trim().toLowerCase() || null;
  const dataset = q.dataset?.trim() || null;

  const rows = await fetchPublicDatasets(c.env.DB);
  const matched = rows.filter((r) => {
    if (dataset && r.id !== dataset) return false;
    if (modality && !(r.modalities ?? "").toLowerCase().includes(modality)) return false;
    if (hed && r.has_hed !== 1 && !(r.enrichment_json ?? "").toLowerCase().includes(hed)) {
      return false;
    }
    if (task && !(r.enrichment_json ?? "").toLowerCase().includes(task)) return false;
    if (trialType && !(r.enrichment_json ?? "").toLowerCase().includes(trialType)) return false;
    return true;
  });

  return c.json({
    results: matched.slice(offset, offset + limit).map((r) => ({
      dataset_id: r.id,
      title: r.title,
      has_hed: r.has_hed === 1,
      modalities: r.modalities,
    })),
    total: matched.length,
    limit,
    offset,
  });
});

export const channelSearchRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

channelSearchRoutes.get("/search", async (c) => {
  const q = c.req.query();
  const { limit, offset } = parseLimitOffset(q);
  const channelsInclude = (q.channels_include ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const electrodeSystem = q.electrode_system?.trim().toLowerCase() || null;
  const modality = q.modality?.trim().toLowerCase() || null;
  const rateRange = q.sampling_frequency ? parseRange(q.sampling_frequency.trim(), "number") : null;

  const rows = await fetchPublicDatasets(c.env.DB);
  const matched = rows.filter((r) => {
    if (electrodeSystem && (r.electrode_system ?? "").toLowerCase() !== electrodeSystem) {
      return false;
    }
    if (modality && !(r.modalities ?? "").toLowerCase().includes(modality)) return false;
    if (rateRange && rateRange.ok) {
      const hz = r.sampling_frequency_hz;
      if (typeof hz !== "number") return false;
      if (rateRange.value.min !== null && hz < rateRange.value.min) return false;
      if (rateRange.value.max !== null && hz > rateRange.value.max) return false;
    }
    if (channelsInclude.length > 0) {
      const text = (r.enrichment_json ?? "").toLowerCase();
      if (!channelsInclude.every((ch) => text.includes(ch))) return false;
    }
    return true;
  });

  return c.json({
    results: matched.slice(offset, offset + limit).map((r) => ({
      dataset_id: r.id,
      electrode_system: r.electrode_system,
      sampling_frequency_hz: r.sampling_frequency_hz,
      modalities: r.modalities,
    })),
    total: matched.length,
    limit,
    offset,
  });
});

export const subjectSearchRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

subjectSearchRoutes.get("/search", async (c) => {
  const q = c.req.query();
  const { limit, offset } = parseLimitOffset(q);
  const minAge = q.min_age ? Number.parseFloat(q.min_age) : null;
  const maxAge = q.max_age ? Number.parseFloat(q.max_age) : null;
  const diagnosis = q.diagnosis?.trim().toLowerCase() || null;
  const modality = q.modality?.trim().toLowerCase() || null;

  const rows = await fetchPublicDatasets(c.env.DB);
  const matched = rows.filter((r) => {
    if (modality && !(r.modalities ?? "").toLowerCase().includes(modality)) return false;
    if (minAge !== null && Number.isFinite(minAge)) {
      if (r.age_max_years === null || r.age_max_years < minAge) return false;
    }
    if (maxAge !== null && Number.isFinite(maxAge)) {
      if (r.age_min_years === null || r.age_min_years > maxAge) return false;
    }
    if (diagnosis && !(r.enrichment_json ?? "").toLowerCase().includes(diagnosis)) return false;
    return true;
  });

  return c.json({
    results: matched.slice(offset, offset + limit).map((r) => ({
      dataset_id: r.id,
      age_min_years: r.age_min_years,
      age_max_years: r.age_max_years,
      modalities: r.modalities,
    })),
    total: matched.length,
    limit,
    offset,
  });
});

export const cohortRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

cohortRoutes.post("/", async (c) => {
  let body: { name?: string; modality?: string; min_age?: number; max_age?: number } = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const rows = await fetchPublicDatasets(c.env.DB);
  const matched = rows.filter((r) => {
    if (body.modality && !(r.modalities ?? "").toLowerCase().includes(body.modality.toLowerCase())) {
      return false;
    }
    if (typeof body.min_age === "number") {
      if (r.age_max_years === null || r.age_max_years < body.min_age) return false;
    }
    if (typeof body.max_age === "number") {
      if (r.age_min_years === null || r.age_min_years > body.max_age) return false;
    }
    return true;
  });

  const licenses = Array.from(
    new Set(matched.map((r) => r.license).filter((l): l is string => Boolean(l))),
  );
  const citations = matched.filter((r) => Boolean(r.doi)).map((r) => ({ id: r.id, doi: r.doi }));

  return c.json(
    {
      cohort_id: `cohort_${crypto.randomUUID().slice(0, 8)}`,
      name: body.name ?? null,
      created_at: new Date().toISOString(),
      dataset_count: matched.length,
      datasets: matched.map((r) => ({
        id: r.id,
        version: r.current_version,
        doi: r.doi,
        license: r.license,
      })),
      license_summary: licenses,
      citations,
    },
    201,
  );
});
