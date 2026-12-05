/**
 * The MeSH mirror's generation store on D1.
 *
 * A yearly descriptor file is written as one generation while its release is `loading`, made
 * `active` in one transaction only once it is complete and plausible, and its predecessor's rows
 * are purged afterwards in bounded steps. Every write is a `db.batch`, which D1 runs as one
 * transaction, and every insert is guarded on the release still being `loading`, so a step that
 * runs after its release was abandoned, activated or purged writes nothing. Re-running a step, or
 * two callers racing, leaves exactly one copy of every row.
 *
 * Rows are passed as one JSON string through `json_each(?)`, because D1 refuses a statement with
 * more than 100 bound parameters.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { MESH_ACTIVATION_FLOORS, type MeshActivationFloors } from "./constants";
import type { MeshDescriptorRecord } from "./descriptor-xml";
import { normalizeMeshTerm } from "./normalize";

export type MeshReleaseState = "loading" | "active" | "retired" | "abandoned";

export interface MeshRelease {
  generation: number;
  meshYear: number;
  sourceUrl: string;
  sourceLastModified: string | null;
  sourceEtag: string | null;
  state: MeshReleaseState;
  cursor: number;
  descriptorCount: number;
  termCount: number;
  startedAt: string;
  activatedAt: string | null;
  endedAt: string | null;
  purgedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

/** A file NLM publishes, identified by its year and HTTP validators. */
export interface MeshFileFingerprint {
  year: number;
  lastModified: string | null;
  etag: string | null;
}

export interface MeshSyncState {
  lastCheckAt: string | null;
  lastCheckOkAt: string | null;
  lastCheckError: string | null;
  /** The newest file the last check saw, whether or not it is loaded. */
  newestSeen: (MeshFileFingerprint & { at: string | null }) | null;
  /** A file whose load was refused; it is not reloaded until its fingerprint changes. */
  refused: (MeshFileFingerprint & { reason: string | null; at: string | null }) | null;
  updatedAt: string | null;
}

export interface MeshMirrorState {
  /** The release being served: active AND holding its descriptor rows. */
  active: MeshRelease | null;
  /**
   * A release marked active that holds no descriptor rows. The hourly backup restores no mirror
   * rows, so a restored database can carry the release row without its data; it is not served,
   * and the next activation retires it like any other.
   */
  orphanedActive: MeshRelease | null;
  loading: MeshRelease | null;
  /** Retired or abandoned releases whose rows have not been purged yet. */
  unpurged: MeshRelease[];
  sync: MeshSyncState;
}

/** At most this many records per {@link writeMeshDescriptorBatch} call. */
export const MESH_MAX_BATCH_RECORDS = 500;

/**
 * A record whose preferred label is not among its own terms; {@link writeMeshDescriptorBatch}
 * refuses its whole batch. A class of its own so the sync can tell wrong content (the file is
 * abandoned) from a database error (the step is retried).
 */
export class MeshRecordWithoutLabelError extends Error {
  readonly ui: string;

  constructor(ui: string, label: string) {
    super(`MeSH record ${ui} does not list its label "${label}" among its terms`);
    this.name = "MeshRecordWithoutLabelError";
    this.ui = ui;
  }
}

interface ReleaseRow {
  generation: number;
  mesh_year: number;
  source_url: string;
  source_last_modified: string | null;
  source_etag: string | null;
  state: MeshReleaseState;
  cursor: number;
  descriptor_count: number;
  term_count: number;
  started_at: string;
  activated_at: string | null;
  ended_at: string | null;
  purged_at: string | null;
  last_error: string | null;
  updated_at: string;
}

interface SyncRow {
  last_check_at: string | null;
  last_check_ok_at: string | null;
  last_check_error: string | null;
  newest_seen_year: number | null;
  newest_seen_last_modified: string | null;
  newest_seen_etag: string | null;
  newest_seen_at: string | null;
  refused_year: number | null;
  refused_last_modified: string | null;
  refused_etag: string | null;
  refused_reason: string | null;
  refused_at: string | null;
  updated_at: string | null;
}

function toRelease(r: ReleaseRow): MeshRelease {
  return {
    generation: r.generation,
    meshYear: r.mesh_year,
    sourceUrl: r.source_url,
    sourceLastModified: r.source_last_modified,
    sourceEtag: r.source_etag,
    state: r.state,
    cursor: r.cursor,
    descriptorCount: r.descriptor_count,
    termCount: r.term_count,
    startedAt: r.started_at,
    activatedAt: r.activated_at,
    endedAt: r.ended_at,
    purgedAt: r.purged_at,
    lastError: r.last_error,
    updatedAt: r.updated_at,
  };
}

function toSyncState(r: SyncRow | null): MeshSyncState {
  return {
    lastCheckAt: r?.last_check_at ?? null,
    lastCheckOkAt: r?.last_check_ok_at ?? null,
    lastCheckError: r?.last_check_error ?? null,
    newestSeen:
      r?.newest_seen_year == null
        ? null
        : {
            year: r.newest_seen_year,
            lastModified: r.newest_seen_last_modified,
            etag: r.newest_seen_etag,
            at: r.newest_seen_at,
          },
    refused:
      r?.refused_year == null
        ? null
        : {
            year: r.refused_year,
            lastModified: r.refused_last_modified,
            etag: r.refused_etag,
            reason: r.refused_reason,
            at: r.refused_at,
          },
    updatedAt: r?.updated_at ?? null,
  };
}

const LOADING_GUARD =
  "EXISTS (SELECT 1 FROM mesh_releases WHERE generation = ? AND state = 'loading')";

export async function readMeshMirrorState(db: D1Database): Promise<MeshMirrorState> {
  const [releases, sync] = await db.batch<ReleaseRow & { has_rows: number } & SyncRow>([
    db.prepare(
      `SELECT r.*, EXISTS (SELECT 1 FROM mesh_descriptors d WHERE d.generation = r.generation) AS has_rows
         FROM mesh_releases r
        WHERE r.state IN ('active', 'loading')
           OR (r.state IN ('retired', 'abandoned') AND r.purged_at IS NULL)
        ORDER BY r.generation`,
    ),
    db.prepare("SELECT * FROM mesh_sync_state WHERE id = 1"),
  ]);
  const state: MeshMirrorState = {
    active: null,
    orphanedActive: null,
    loading: null,
    unpurged: [],
    sync: toSyncState((sync.results[0] as SyncRow | undefined) ?? null),
  };
  for (const row of releases.results as (ReleaseRow & { has_rows: number })[]) {
    const release = toRelease(row);
    if (row.state === "active") {
      if (row.has_rows) state.active = release;
      else state.orphanedActive = release;
    } else if (row.state === "loading") {
      state.loading = release;
    } else {
      state.unpurged.push(release);
    }
  }
  return state;
}

export interface MeshFreshness {
  status: "empty" | "current" | "stale";
  reasons: ("behind_year" | "newer_release_unloaded")[];
}

/**
 * Whether two fingerprints name the same file: the same year, and the same Last-Modified and ETag
 * wherever both sides carry one. A validator missing on either side (NLM may stop sending one)
 * matches, so its absence alone never reads as a new file. An ETag's weak prefix says how the
 * server compares it, not which file it names, so it is ignored.
 */
export function sameMeshFile(a: MeshFileFingerprint, b: MeshFileFingerprint): boolean {
  if (a.year !== b.year) return false;
  if (a.lastModified !== null && b.lastModified !== null && a.lastModified !== b.lastModified) {
    return false;
  }
  const strip = (etag: string) => etag.replace(/^W\//, "");
  if (a.etag !== null && b.etag !== null && strip(a.etag) !== strip(b.etag)) return false;
  return true;
}

/** The fingerprint of the file a release was loaded from. */
export function meshReleaseFingerprint(release: MeshRelease): MeshFileFingerprint {
  return {
    year: release.meshYear,
    lastModified: release.sourceLastModified,
    etag: release.sourceEtag,
  };
}

/**
 * The one freshness verdict: `empty` without a served release; `stale` when the served release's
 * year is behind `now`'s UTC year, or when the last check saw a file other than the one served;
 * otherwise `current`.
 */
export function meshMirrorFreshness(state: MeshMirrorState, now: Date): MeshFreshness {
  const active = state.active;
  if (!active) return { status: "empty", reasons: [] };
  const reasons: MeshFreshness["reasons"] = [];
  if (active.meshYear < now.getUTCFullYear()) reasons.push("behind_year");
  const seen = state.sync.newestSeen;
  if (seen && !sameMeshFile(seen, meshReleaseFingerprint(active))) {
    reasons.push("newer_release_unloaded");
  }
  return { status: reasons.length > 0 ? "stale" : "current", reasons };
}

export interface MeshSyncStatePatch {
  lastCheckAt?: string | null;
  lastCheckOkAt?: string | null;
  lastCheckError?: string | null;
  newestSeen?: (MeshFileFingerprint & { at: string }) | null;
  refused?: (MeshFileFingerprint & { reason: string; at: string }) | null;
}

/**
 * Write the named fields of the single `mesh_sync_state` row, creating it when a restored
 * database lacks it; fields left out keep their value.
 */
export async function writeMeshSyncState(
  db: D1Database,
  patch: MeshSyncStatePatch,
  now: Date,
): Promise<void> {
  const values = new Map<string, string | number | null>();
  if (patch.lastCheckAt !== undefined) values.set("last_check_at", patch.lastCheckAt);
  if (patch.lastCheckOkAt !== undefined) values.set("last_check_ok_at", patch.lastCheckOkAt);
  if (patch.lastCheckError !== undefined) values.set("last_check_error", patch.lastCheckError);
  if (patch.newestSeen !== undefined) {
    const s = patch.newestSeen;
    values.set("newest_seen_year", s?.year ?? null);
    values.set("newest_seen_last_modified", s?.lastModified ?? null);
    values.set("newest_seen_etag", s?.etag ?? null);
    values.set("newest_seen_at", s?.at ?? null);
  }
  if (patch.refused !== undefined) {
    const r = patch.refused;
    values.set("refused_year", r?.year ?? null);
    values.set("refused_last_modified", r?.lastModified ?? null);
    values.set("refused_etag", r?.etag ?? null);
    values.set("refused_reason", r?.reason ?? null);
    values.set("refused_at", r?.at ?? null);
  }
  values.set("updated_at", now.toISOString());
  // Column names come from the fixed keys above, never from the caller.
  const cols = [...values.keys()];
  await db
    .prepare(
      `INSERT INTO mesh_sync_state (id, ${cols.join(", ")}) VALUES (1, ${cols.map(() => "?").join(", ")})
       ON CONFLICT (id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}`,
    )
    .bind(...values.values())
    .run();
}

export interface MeshSource {
  meshYear: number;
  url: string;
  lastModified: string | null;
  etag: string | null;
}

/**
 * Open a `loading` release for `source`. When another release is already loading, answers its
 * generation as `alreadyLoading` instead: the partial unique index on `loading` decides, so two
 * callers racing cannot both open one. `raced` means that loading release was activated or
 * abandoned between the refused insert and the read that names it; the caller may simply retry.
 */
export async function beginMeshGeneration(
  db: D1Database,
  source: MeshSource,
  now: Date,
): Promise<{ generation: number } | { alreadyLoading: number } | { raced: true }> {
  const at = now.toISOString();
  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO mesh_releases
         (mesh_year, source_url, source_last_modified, source_etag, state, started_at, updated_at)
       VALUES (?, ?, ?, ?, 'loading', ?, ?)`,
    )
    .bind(source.meshYear, source.url, source.lastModified, source.etag, at, at)
    .run();
  if (inserted.meta.changes === 1) return { generation: Number(inserted.meta.last_row_id) };
  const loading = await db
    .prepare("SELECT generation FROM mesh_releases WHERE state = 'loading'")
    .first<{ generation: number }>();
  // No test forces this branch: it needs another writer to end the loading release exactly
  // between the two statements above, and D1 offers no hook to pause between them.
  if (!loading) return { raced: true };
  return { alreadyLoading: loading.generation };
}

/**
 * Write up to {@link MESH_MAX_BATCH_RECORDS} parsed records into a loading generation, with their
 * deduplicated normalized terms and their label index rows, and advance the release's cursor to
 * `cursorAfter` (the number of records of the file consumed so far). `written` is false when the
 * release is no longer loading, in which case nothing was written.
 */
export async function writeMeshDescriptorBatch(
  db: D1Database,
  generation: number,
  records: MeshDescriptorRecord[],
  cursorAfter: number,
  now: Date = new Date(),
): Promise<{ written: boolean; descriptorsInserted: number; termsInserted: number }> {
  if (records.length > MESH_MAX_BATCH_RECORDS) {
    throw new Error(
      `a MeSH batch takes at most ${MESH_MAX_BATCH_RECORDS} records, got ${records.length}`,
    );
  }
  const descriptors = records.map((r) => ({
    ui: r.ui,
    label: r.label,
    labelNorm: normalizeMeshTerm(r.label),
  }));
  const terms: [string, string, string][] = [];
  for (const [i, r] of records.entries()) {
    const seen = new Set<string>();
    for (const term of r.terms) {
      const norm = normalizeMeshTerm(term);
      if (norm === "" || seen.has(norm)) continue;
      seen.add(norm);
      terms.push([norm, r.ui, term]);
    }
    // In NLM's file the preferred label is always one of the record's terms; a record without it
    // lost its concept list, and exact-term matching would silently miss its own label.
    if (!seen.has(descriptors[i].labelNorm)) {
      throw new MeshRecordWithoutLabelError(r.ui, r.label);
    }
  }
  const descriptorJson = JSON.stringify(descriptors);
  const [descResult, termResult, , cursorResult] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO mesh_descriptors (generation, ui, label, label_norm)
         SELECT ?, json_extract(j.value, '$.ui'), json_extract(j.value, '$.label'), json_extract(j.value, '$.labelNorm')
           FROM json_each(?) j
          WHERE ${LOADING_GUARD}`,
      )
      .bind(generation, descriptorJson, generation),
    db
      .prepare(
        `INSERT OR IGNORE INTO mesh_terms (generation, term_norm, ui, term)
         SELECT ?, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]')
           FROM json_each(?) j
          WHERE ${LOADING_GUARD}`,
      )
      .bind(generation, JSON.stringify(terms), generation),
    // Index only this batch's descriptors that are not indexed yet: a repeated batch would
    // otherwise add a second index row for the same descriptor id.
    db
      .prepare(
        `INSERT INTO mesh_label_fts (rowid, label_norm)
         SELECT d.id, d.label_norm
           FROM mesh_descriptors d
          WHERE d.generation = ?
            AND d.ui IN (SELECT json_extract(j.value, '$.ui') FROM json_each(?) j)
            AND NOT EXISTS (SELECT 1 FROM mesh_label_fts f WHERE f.rowid = d.id)
            AND ${LOADING_GUARD}`,
      )
      .bind(generation, descriptorJson, generation),
    db
      .prepare(
        `UPDATE mesh_releases SET cursor = MAX(cursor, ?), updated_at = ?
          WHERE generation = ? AND state = 'loading'`,
      )
      .bind(cursorAfter, now.toISOString(), generation),
  ]);
  return {
    written: cursorResult.meta.changes > 0,
    descriptorsInserted: descResult.meta.changes,
    termsInserted: termResult.meta.changes,
  };
}

export type MeshActivationResult =
  | { activated: true; alreadyActive: boolean; descriptorCount: number; termCount: number }
  | {
      activated: false;
      reason:
        | "not_found"
        | "not_loading"
        | "below_min_descriptors"
        | "below_min_terms"
        | "below_share_of_active";
      descriptorCount?: number;
      termCount?: number;
    };

/**
 * Serve a fully loaded generation: refuse it (leaving it `loading`) when it holds fewer
 * descriptors or terms than the floors, or less than the floor's share of the active release's
 * descriptors; otherwise retire the active release and activate this one in one transaction.
 */
export async function activateMeshGeneration(
  db: D1Database,
  generation: number,
  now: Date,
  floors: MeshActivationFloors = MESH_ACTIVATION_FLOORS,
): Promise<MeshActivationResult> {
  const target = await db
    .prepare("SELECT state, descriptor_count, term_count FROM mesh_releases WHERE generation = ?")
    .bind(generation)
    .first<{ state: MeshReleaseState; descriptor_count: number; term_count: number }>();
  if (!target) return { activated: false, reason: "not_found" };
  if (target.state === "active") {
    return {
      activated: true,
      alreadyActive: true,
      descriptorCount: target.descriptor_count,
      termCount: target.term_count,
    };
  }
  if (target.state !== "loading") return { activated: false, reason: "not_loading" };

  const counts = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM mesh_descriptors WHERE generation = ?) AS descriptors,
              (SELECT COUNT(*) FROM mesh_terms WHERE generation = ?) AS terms,
              (SELECT descriptor_count FROM mesh_releases WHERE state = 'active' AND generation <> ?) AS active_descriptors`,
    )
    .bind(generation, generation, generation)
    .first<{ descriptors: number; terms: number; active_descriptors: number | null }>();
  const descriptorCount = counts?.descriptors ?? 0;
  const termCount = counts?.terms ?? 0;
  const activeDescriptors = counts?.active_descriptors ?? null;
  const refuse = (
    reason: "below_min_descriptors" | "below_min_terms" | "below_share_of_active",
  ) => ({
    activated: false as const,
    reason,
    descriptorCount,
    termCount,
  });
  if (descriptorCount < floors.minDescriptors) return refuse("below_min_descriptors");
  if (termCount < floors.minTerms) return refuse("below_min_terms");
  if (activeDescriptors !== null && descriptorCount < floors.minShareOfActive * activeDescriptors) {
    return refuse("below_share_of_active");
  }

  const at = now.toISOString();
  // The floors above judged a count read before this transaction; the counts stored with the
  // release are taken inside it, so they describe exactly the rows that become served.
  const [, activated] = await db.batch<{ descriptor_count: number; term_count: number }>([
    db
      .prepare(
        `UPDATE mesh_releases SET state = 'retired', ended_at = ?, updated_at = ?
          WHERE state = 'active' AND generation <> ? AND ${LOADING_GUARD}`,
      )
      .bind(at, at, generation, generation),
    db
      .prepare(
        `UPDATE mesh_releases
            SET state = 'active',
                descriptor_count = (SELECT COUNT(*) FROM mesh_descriptors WHERE generation = ?),
                term_count = (SELECT COUNT(*) FROM mesh_terms WHERE generation = ?),
                activated_at = ?, updated_at = ?
          WHERE generation = ? AND state = 'loading'
         RETURNING descriptor_count, term_count`,
      )
      .bind(generation, generation, at, at, generation),
  ]);
  const stored = activated.results[0];
  if (!stored) return { activated: false, reason: "not_loading" };
  return {
    activated: true,
    alreadyActive: false,
    descriptorCount: stored.descriptor_count,
    termCount: stored.term_count,
  };
}

/**
 * Record why the last step of a loading generation failed, or clear it with `null`; the release
 * stays `loading` and the next step retries. Writes nothing once the release has left `loading`.
 */
export async function recordMeshLoadError(
  db: D1Database,
  generation: number,
  error: string | null,
  now: Date,
): Promise<void> {
  await db
    .prepare(
      `UPDATE mesh_releases SET last_error = ?, updated_at = ?
        WHERE generation = ? AND state = 'loading'`,
    )
    .bind(error, now.toISOString(), generation)
    .run();
}

/** Give up on a loading generation; its rows are left for {@link purgeMeshGenerationRows}. */
export async function abandonMeshGeneration(
  db: D1Database,
  generation: number,
  reason: string,
  now: Date,
): Promise<{ abandoned: boolean }> {
  const at = now.toISOString();
  const result = await db
    .prepare(
      `UPDATE mesh_releases SET state = 'abandoned', last_error = ?, ended_at = ?, updated_at = ?
        WHERE generation = ? AND state = 'loading'`,
    )
    .bind(reason, at, at, generation)
    .run();
  return { abandoned: result.meta.changes === 1 };
}

export type MeshPurgeResult =
  | { deleted: number; done: boolean }
  | { refused: "not_found" | "active" | "loading" };

const PURGEABLE_GUARD =
  "EXISTS (SELECT 1 FROM mesh_releases WHERE generation = ? AND state IN ('retired', 'abandoned'))";

/**
 * Delete up to `maxRows` descriptors (with their label index rows) and up to `maxRows` terms of a
 * retired or abandoned generation, and stamp `purged_at` once none remain. An active or loading
 * generation is refused.
 */
export async function purgeMeshGenerationRows(
  db: D1Database,
  generation: number,
  maxRows: number,
  now: Date = new Date(),
): Promise<MeshPurgeResult> {
  if (!Number.isInteger(maxRows) || maxRows < 1) {
    throw new Error(`maxRows must be a positive integer, got ${maxRows}`);
  }
  const release = await db
    .prepare("SELECT state, purged_at FROM mesh_releases WHERE generation = ?")
    .bind(generation)
    .first<{ state: MeshReleaseState; purged_at: string | null }>();
  if (!release) return { refused: "not_found" };
  if (release.state === "active" || release.state === "loading") return { refused: release.state };
  if (release.purged_at !== null) return { deleted: 0, done: true };

  const ids = await db
    .prepare("SELECT id FROM mesh_descriptors WHERE generation = ? ORDER BY id LIMIT ?")
    .bind(generation, maxRows)
    .all<{ id: number }>();
  const idJson = JSON.stringify(ids.results.map((r) => r.id));
  const at = now.toISOString();
  // The index rows and the descriptors go by the same explicit id list in one transaction, so no
  // index row outlives its descriptor.
  const [, descResult, termResult, purged] = await db.batch([
    db
      .prepare(
        `DELETE FROM mesh_label_fts WHERE rowid IN (SELECT value FROM json_each(?)) AND ${PURGEABLE_GUARD}`,
      )
      .bind(idJson, generation),
    db
      .prepare(
        `DELETE FROM mesh_descriptors
          WHERE id IN (SELECT value FROM json_each(?)) AND generation = ? AND ${PURGEABLE_GUARD}`,
      )
      .bind(idJson, generation, generation),
    db
      .prepare(
        `DELETE FROM mesh_terms
          WHERE (generation, term_norm, ui) IN
                (SELECT generation, term_norm, ui FROM mesh_terms WHERE generation = ? LIMIT ?)
            AND ${PURGEABLE_GUARD}`,
      )
      .bind(generation, maxRows, generation),
    db
      .prepare(
        `UPDATE mesh_releases SET purged_at = ?, updated_at = ?
          WHERE generation = ? AND purged_at IS NULL AND state IN ('retired', 'abandoned')
            AND NOT EXISTS (SELECT 1 FROM mesh_descriptors WHERE generation = ?)
            AND NOT EXISTS (SELECT 1 FROM mesh_terms WHERE generation = ?)`,
      )
      .bind(at, at, generation, generation, generation),
  ]);
  return {
    deleted: descResult.meta.changes + termResult.meta.changes,
    done: purged.meta.changes === 1,
  };
}
