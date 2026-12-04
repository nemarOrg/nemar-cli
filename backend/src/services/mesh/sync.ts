/**
 * The MeSH mirror's sync, as a resumable step machine: one call of {@link runMeshSyncStep} does
 * exactly one bounded unit of work and returns, so an administrator can drive a whole sync one
 * request at a time and the daily cron can loop the same steps within its own budget.
 *
 * In order of priority, a step
 *   1. loads the next chunk of a `loading` release, and activates it once the parser has read
 *      the document's end;
 *   2. else purges part of a retired or abandoned release;
 *   3. else checks NLM for a changed or newer yearly file, when a check is due, and opens a
 *      loading release for it;
 *   4. else does nothing (`idle`).
 *
 * Nothing is held between steps but the database: the release's cursor says how many records of
 * the file are written, and each chunk re-reads the file from its start and skips them.
 */

import {
  MESH_ACTIVATION_FLOORS,
  type MeshActivationFloors,
  NLM_MESH_DOWNLOAD_BASE,
  meshDescriptorFileUrl,
} from "./constants";
import { type MeshDescriptorRecord, MeshXmlError, parseMeshDescriptors } from "./descriptor-xml";
import {
  MESH_MAX_BATCH_RECORDS,
  type MeshFileFingerprint,
  type MeshMirrorState,
  MeshRecordWithoutLabelError,
  type MeshRelease,
  abandonMeshGeneration,
  activateMeshGeneration,
  beginMeshGeneration,
  meshMirrorFreshness,
  meshReleaseFingerprint,
  purgeMeshGenerationRows,
  readMeshMirrorState,
  recordMeshLoadError,
  sameMeshFile,
  writeMeshDescriptorBatch,
  writeMeshSyncState,
} from "./store";

/** Sent on every request to NLM, so NLM can tell who reads its files and reach us. */
export const MESH_SYNC_USER_AGENT = "NEMAR-MeSH/1.0 (+https://nemar.org)";
/** Records one chunk step writes, at most; a step must fit one Worker invocation's budget. */
export const MESH_SYNC_CHUNK_DESCRIPTORS = 4_000;
/** Rows of each kind one purge step deletes, at most. */
export const MESH_SYNC_PURGE_MAX_ROWS = 20_000;
/** A successful check this old, or older, is due again. */
export const MESH_SYNC_CHECK_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
/** How long one `HEAD` of a yearly file may take; past it the probe is unknown and the check fails. */
export const MESH_SYNC_PROBE_TIMEOUT_MS = 30_000;
/**
 * How long one chunk's `GET` may take, the whole read included; past it the step fails and the
 * release stays loading. NLM's file is about 17 MB, and a chunk reads only as far as it needs.
 */
export const MESH_SYNC_DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * Every step a sync can answer, declared once: the type is derived from it, and the CLI's test
 * reads it to prove `nemar admin mesh sync` knows how to treat each one.
 */
export const MESH_SYNC_STEPS = [
  "loaded_chunk",
  "activated",
  "activation_refused",
  "abandoned",
  "purged",
  "checked_unchanged",
  "skipped_refused",
  "load_started",
  "idle",
  "failed",
] as const;

export type MeshSyncStep = (typeof MESH_SYNC_STEPS)[number];

export interface MeshSyncStepResult {
  step: MeshSyncStep;
  detail: string;
  /** The release the step worked on, when it worked on one. */
  generation?: number;
  /** The mirror's state after the step. */
  state: MeshMirrorState;
}

export interface MeshSyncEnv {
  DB: D1Database;
  MESH_DOWNLOAD_BASE_URL?: string;
}

export interface MeshSyncOptions {
  /** Check now, and load the file found even when it is the one served or one refused before. */
  force?: boolean;
  now?: Date;
  chunkDescriptors?: number;
  floors?: MeshActivationFloors;
  /** Overrides of {@link MESH_SYNC_PROBE_TIMEOUT_MS} and {@link MESH_SYNC_DOWNLOAD_TIMEOUT_MS}. */
  timeouts?: { probeMs?: number; downloadMs?: number };
}

type StepOutcome = Omit<MeshSyncStepResult, "state">;

export async function runMeshSyncStep(
  env: MeshSyncEnv,
  opts: MeshSyncOptions = {},
): Promise<MeshSyncStepResult> {
  const db = env.DB;
  const now = opts.now ?? new Date();
  const chunk = opts.chunkDescriptors ?? MESH_SYNC_CHUNK_DESCRIPTORS;
  if (!Number.isInteger(chunk) || chunk < 1) {
    throw new Error(`chunkDescriptors must be a positive integer, got ${chunk}`);
  }
  const state = await readMeshMirrorState(db);
  let outcome: StepOutcome;
  if (state.loading) {
    outcome = await loadChunk(db, state, state.loading, {
      now,
      chunk,
      floors: opts.floors ?? MESH_ACTIVATION_FLOORS,
      timeoutMs: opts.timeouts?.downloadMs ?? MESH_SYNC_DOWNLOAD_TIMEOUT_MS,
    });
  } else if (state.unpurged.length > 0) {
    outcome = await purgeStep(db, state.unpurged[0], now);
  } else if (checkDue(state, now, opts.force === true)) {
    outcome = await checkStep(db, state, {
      now,
      force: opts.force === true,
      base: env.MESH_DOWNLOAD_BASE_URL ?? NLM_MESH_DOWNLOAD_BASE,
      timeoutMs: opts.timeouts?.probeMs ?? MESH_SYNC_PROBE_TIMEOUT_MS,
    });
  } else {
    outcome = {
      step: "idle",
      detail: `nothing to do; the last successful check was at ${state.sync.lastCheckOkAt}`,
    };
  }
  return { ...outcome, state: await readMeshMirrorState(db) };
}

/**
 * A check is due when forced, when none has succeeded, when the last success is 30 days old, or
 * whenever the mirror is not current: an abandoned load or an empty or stale mirror is retried at
 * the next step, not a month later.
 */
function checkDue(state: MeshMirrorState, now: Date, force: boolean): boolean {
  if (force) return true;
  const ok = state.sync.lastCheckOkAt;
  if (ok === null) return true;
  const okAt = Date.parse(ok);
  if (Number.isNaN(okAt) || now.getTime() - okAt >= MESH_SYNC_CHECK_INTERVAL_MS) return true;
  return meshMirrorFreshness(state, now).status !== "current";
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The fingerprint as it is recorded: the ETag without its weak prefix. */
function normalizedFingerprint(f: MeshFileFingerprint): MeshFileFingerprint {
  return { year: f.year, lastModified: f.lastModified, etag: f.etag?.replace(/^W\//, "") ?? null };
}

// ---------------------------------------------------------------------------------------------
// Load

async function loadChunk(
  db: D1Database,
  state: MeshMirrorState,
  release: MeshRelease,
  opts: { now: Date; chunk: number; floors: MeshActivationFloors; timeoutMs: number },
): Promise<StepOutcome> {
  const { now } = opts;
  // One signal for the request and the whole read of its body: a server that stalls mid-file
  // fails the step as surely as one that never answers.
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const timedOut = () =>
    `timeout: no complete read of ${release.sourceUrl} within ${opts.timeoutMs} ms`;
  const generation = release.generation;
  const fail = async (detail: string): Promise<StepOutcome> => {
    await recordMeshLoadError(db, generation, detail, now);
    return { step: "failed", detail, generation };
  };
  const abandon = async (reason: string, detail: string): Promise<StepOutcome> => {
    const { abandoned } = await abandonMeshGeneration(db, generation, reason, now);
    if (!abandoned) {
      return { step: "failed", detail: `release ${generation} was no longer loading`, generation };
    }
    return { step: "abandoned", detail: `${reason}: ${detail}`, generation };
  };

  let res: Response;
  try {
    res = await fetch(release.sourceUrl, {
      headers: { "User-Agent": MESH_SYNC_USER_AGENT },
      signal,
    });
  } catch (err) {
    if (signal.aborted) return fail(timedOut());
    return fail(`network error reading ${release.sourceUrl}: ${describeError(err)}`);
  }
  if (res.status === 404 || res.status === 410) {
    // The file the release was opened for is gone; a later check finds what NLM serves now.
    await res.body?.cancel().catch(() => {});
    return abandon("source_gone", `HTTP ${res.status} reading ${release.sourceUrl}`);
  }
  if (res.status !== 200 || !res.body) {
    await res.body?.cancel().catch(() => {});
    return fail(`HTTP ${res.status} reading ${release.sourceUrl}`);
  }
  const served: MeshFileFingerprint = {
    year: release.meshYear,
    lastModified: res.headers.get("Last-Modified"),
    etag: res.headers.get("ETag"),
  };
  if (!sameMeshFile(served, meshReleaseFingerprint(release))) {
    await res.body.cancel().catch(() => {});
    return abandon(
      "changed_mid_load",
      `the file now answers Last-Modified ${served.lastModified}, ETag ${served.etag}`,
    );
  }

  const records = parseMeshDescriptors(res.body, { skip: release.cursor });
  let cursor = release.cursor;
  let batch: MeshDescriptorRecord[] = [];
  let read = 0;
  let reachedEnd = false;
  let stillLoading = true;
  const flush = async () => {
    if (batch.length === 0 || !stillLoading) return;
    const after = cursor + batch.length;
    const { written } = await writeMeshDescriptorBatch(db, generation, batch, after, now);
    batch = [];
    if (written) cursor = after;
    else stillLoading = false;
  };
  try {
    try {
      while (read < opts.chunk && stillLoading) {
        const next = await records.next();
        if (next.done) {
          reachedEnd = true;
          break;
        }
        batch.push(next.value);
        read += 1;
        if (batch.length === MESH_MAX_BATCH_RECORDS) await flush();
      }
      await flush();
    } finally {
      // Stops reading the body once the chunk is full; the file is re-read at the next step.
      await records.return(undefined);
    }
  } catch (err) {
    if (
      err instanceof MeshRecordWithoutLabelError ||
      (err instanceof MeshXmlError &&
        (err.code === "not_descriptor_xml" || err.code === "malformed_record"))
    ) {
      const reason = err instanceof MeshXmlError ? err.code : "malformed_record";
      const outcome = await abandon(reason, err.message);
      if (outcome.step === "abandoned") await recordRefusal(db, release, reason, now);
      return outcome;
    }
    // A short read, a broken gzip stream, a timeout or a database error may be transient: the
    // release stays loading, its cursor where the last written batch left it, and the next step
    // retries.
    if (signal.aborted) return fail(timedOut());
    const code = err instanceof MeshXmlError ? `${err.code}: ` : "";
    return fail(`${code}${describeError(err)}`);
  }
  if (!stillLoading) {
    return { step: "failed", detail: `release ${generation} was no longer loading`, generation };
  }
  if (release.lastError !== null) await recordMeshLoadError(db, generation, null, now);

  // Only a parser that read `</DescriptorRecordSet>` ends the load: a chunk that filled up, or a
  // body that stopped early, never activates.
  if (!reachedEnd) {
    return {
      step: "loaded_chunk",
      detail: `wrote ${read} records; cursor ${cursor}`,
      generation,
    };
  }
  const activation = await activateMeshGeneration(db, generation, now, opts.floors);
  if (activation.activated) {
    if (state.sync.refused !== null) await writeMeshSyncState(db, { refused: null }, now);
    return {
      step: "activated",
      detail: `wrote ${read} records; serving ${activation.descriptorCount} descriptors and ${activation.termCount} terms`,
      generation,
    };
  }
  if (activation.reason === "not_found" || activation.reason === "not_loading") {
    return { step: "failed", detail: `release ${generation} was no longer loading`, generation };
  }
  const counts = `${activation.descriptorCount} descriptors, ${activation.termCount} terms`;
  await abandonMeshGeneration(db, generation, activation.reason, now);
  await recordRefusal(db, release, activation.reason, now);
  return { step: "activation_refused", detail: `${activation.reason} (${counts})`, generation };
}

/** Remember a file whose load was refused, so a later check does not load it again unforced. */
async function recordRefusal(
  db: D1Database,
  release: MeshRelease,
  reason: string,
  now: Date,
): Promise<void> {
  const at = now.toISOString();
  await writeMeshSyncState(
    db,
    { refused: { ...normalizedFingerprint(meshReleaseFingerprint(release)), reason, at } },
    now,
  );
}

// ---------------------------------------------------------------------------------------------
// Purge

async function purgeStep(db: D1Database, release: MeshRelease, now: Date): Promise<StepOutcome> {
  const generation = release.generation;
  const result = await purgeMeshGenerationRows(db, generation, MESH_SYNC_PURGE_MAX_ROWS, now);
  if ("refused" in result) {
    return {
      step: "failed",
      detail: `release ${generation} cannot be purged: ${result.refused}`,
      generation,
    };
  }
  return {
    step: "purged",
    detail: `deleted ${result.deleted} rows of ${release.state} release ${generation}${result.done ? "; none remain" : ""}`,
    generation,
  };
}

// ---------------------------------------------------------------------------------------------
// Check

type Probe =
  | { kind: "present"; lastModified: string | null; etag: string | null }
  | { kind: "absent" }
  | { kind: "unknown"; detail: string };

/**
 * Whether NLM publishes a file. NLM answers an unpublished year with a redirect, so a redirect or
 * a 404 is absent; anything else NLM answers, or no answer, is unknown, and never read as absent:
 * an outage must not look like a year that does not exist.
 */
async function probe(url: string, timeoutMs: number): Promise<Probe> {
  let res: Response;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    res = await fetch(url, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": MESH_SYNC_USER_AGENT },
      signal,
    });
  } catch (err) {
    if (signal.aborted) return { kind: "unknown", detail: `timeout after ${timeoutMs} ms` };
    return { kind: "unknown", detail: `network error: ${describeError(err)}` };
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 200) {
    return {
      kind: "present",
      lastModified: res.headers.get("Last-Modified"),
      etag: res.headers.get("ETag"),
    };
  }
  if ((res.status >= 300 && res.status < 400) || res.status === 404) return { kind: "absent" };
  return { kind: "unknown", detail: `HTTP ${res.status}` };
}

async function checkStep(
  db: D1Database,
  state: MeshMirrorState,
  opts: { now: Date; force: boolean; base: string; timeoutMs: number },
): Promise<StepOutcome> {
  const { now, force, base } = opts;
  const at = now.toISOString();
  const active = state.active;
  const year = now.getUTCFullYear();
  // The served year is probed too: in January, before NLM publishes the new year, the served
  // file is still found (and the mirror reads behind_year) instead of the check failing.
  // A year below the served one is never probed: if the served year's file vanished, an older
  // file must not become the target and roll the mirror back.
  const years = [...new Set([...(active ? [active.meshYear] : []), year, year + 1])]
    .filter((y) => !active || y >= active.meshYear)
    .sort((a, b) => a - b);
  const probes = await Promise.all(
    years.map((y) => probe(meshDescriptorFileUrl(base, y), opts.timeoutMs)),
  );

  const unknown = probes.flatMap((p, i) =>
    p.kind === "unknown" ? [`desc${years[i]}.gz: ${p.detail}`] : [],
  );
  if (unknown.length > 0) {
    const detail = `NLM could not be read: ${unknown.join("; ")}`;
    await writeMeshSyncState(db, { lastCheckAt: at, lastCheckError: detail }, now);
    return { step: "failed", detail };
  }
  // The highest year present: `years` is in ascending order.
  let target: MeshFileFingerprint | null = null;
  for (const [i, p] of probes.entries()) {
    if (p.kind === "present") {
      target = { year: years[i], lastModified: p.lastModified, etag: p.etag };
    }
  }
  if (target === null) {
    const names = years.map((y) => `desc${y}.gz`).join(", ");
    const detail = `no_descriptor_file: NLM publishes none of ${names}`;
    await writeMeshSyncState(db, { lastCheckAt: at, lastCheckError: detail }, now);
    return { step: "failed", detail };
  }

  const seen = state.sync.newestSeen;
  const sameAsSeen = seen !== null && sameMeshFile(seen, target);
  await writeMeshSyncState(
    db,
    {
      lastCheckAt: at,
      lastCheckOkAt: at,
      lastCheckError: null,
      newestSeen: { ...normalizedFingerprint(target), at: sameAsSeen ? (seen.at ?? at) : at },
    },
    now,
  );
  const named = `desc${target.year}.gz (Last-Modified ${target.lastModified}, ETag ${target.etag})`;
  if (!force && active && sameMeshFile(target, meshReleaseFingerprint(active))) {
    return { step: "checked_unchanged", detail: `${named} is the release served` };
  }
  const refused = state.sync.refused;
  if (!force && refused !== null && sameMeshFile(target, refused)) {
    return {
      step: "skipped_refused",
      detail: `${named} was refused (${refused.reason}) at ${refused.at}; force a sync to load it again`,
    };
  }
  const begun = await beginMeshGeneration(
    db,
    {
      meshYear: target.year,
      url: meshDescriptorFileUrl(base, target.year),
      lastModified: target.lastModified,
      etag: target.etag,
    },
    now,
  );
  if ("generation" in begun) {
    return { step: "load_started", detail: `loading ${named}`, generation: begun.generation };
  }
  if ("alreadyLoading" in begun) {
    return {
      step: "load_started",
      detail: `release ${begun.alreadyLoading} is already loading`,
      generation: begun.alreadyLoading,
    };
  }
  return {
    step: "failed",
    detail: "another loading release ended while this one was opened; the next step retries",
  };
}
