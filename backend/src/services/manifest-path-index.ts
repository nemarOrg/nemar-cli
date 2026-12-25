/**
 * ETag-keyed contiguous-shard path index for version manifests (ADR 0150, #1509).
 *
 * Stores a manifest's `files` entries in document order across Workers Cache API
 * shards of at most 512 entries or 256 KiB of UTF-8 JSON, with a header listing
 * each shard's first path stored LAST so partial builds are invisible (I4).
 *
 * Lookup binary-searches the header's first paths and the single target shard's
 * `[path, entry]` pair array using JavaScript string order (`<`, `<=`, `===`)
 * without property lookups (I7). The header (positive or refusal) is memoized in
 * `ManifestAnswerMemo` under the manifest's ETag; the most recently read shard
 * stays in a single per-isolate slot outside the memo (I8).
 *
 * Every key is scoped by dataset, resolved version tag, and manifest S3 ETag
 * under `/__nemar-internal/manifest-index/v1/`, each component escaped with
 * `encodeURIComponent` (I2, I13, I15).
 */

import { toVersionTag } from "../../../shared/contract/version.js";
import type { ManifestAnswerMemo } from "./manifest-answer-memo";
import {
  type FilesContainerKind,
  type FilesVisitor,
  type ManifestHeader,
  type ScanResult,
  scanManifestStream,
} from "./manifest-scan";

/** Format tag in the index URL prefix and stored headers. */
export const INDEX_FORMAT = "v1" as const;

/** Maximum entries in a single shard (ADR 0150, item 4). */
export const INDEX_SHARD_MAX_ENTRIES = 512;

/** Maximum UTF-8 JSON byte length of a single shard (ADR 0150, item 4). */
export const INDEX_SHARD_MAX_BYTES = 256 * 1024;

/** Maximum UTF-8 JSON byte length of the header's `firsts` array. */
export const INDEX_HEADER_MAX_BYTES = 256 * 1024;

/** Maximum shards per manifest, staying well inside Workers' 1,000 Cache API call cap. */
export const INDEX_MAX_SHARDS = 600;

/** Maximum concurrent shard `cache.put` calls during a build (I8). */
export const INDEX_PUT_CONCURRENCY = 2;

/** Maximum wall-clock time a background build may run before aborting inside `waitUntil`. */
export const INDEX_BUILD_DEADLINE_MS = 20_000;

/** TTL for `build-state.json` while a build is in progress. */
export const INDEX_BUILDING_TTL_SECONDS = 60;

/** TTL for `build-state.json` after a failed or completed build (10-minute backoff). */
export const INDEX_FAILED_TTL_SECONDS = 600;

/** Memo descriptor for positive and refusal index headers in `ManifestAnswerMemo`. */
export const INDEX_HEADER_MEMO_DESCRIPTOR = "path-index:header";

/** Seven-day lifetime for shards and headers, matching the edge copy (ADR 0150, item 4). */
export const INDEX_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

/** The two Cache API methods this module uses (`caches.default` in a Worker). */
export type PathIndexCache = Pick<Cache, "match" | "put">;

export interface StoredIndexHeaderOk {
  format: typeof INDEX_FORMAT;
  etag: string;
  entries: number;
  header: ManifestHeader;
  firsts: string[];
}

export interface StoredIndexHeaderRefused {
  format: typeof INDEX_FORMAT;
  etag: string;
  refused: true;
  reason: string;
}

export type StoredIndexHeader = StoredIndexHeaderOk | StoredIndexHeaderRefused;

export type PathIndexOutcome = "hit" | "absent" | "none" | "refused" | "broken";

export interface PathIndexTiming {
  durationMs: number;
  outcome: PathIndexOutcome;
  reads: number;
}

export type PathIndexLookupResult =
  | {
      outcome: "hit";
      header: ManifestHeader;
      entry: Record<string, unknown>;
      timing: PathIndexTiming;
    }
  | {
      outcome: "absent" | "none" | "refused" | "broken";
      timing: PathIndexTiming;
    };

export type BuildStateStatus = "building" | "failed" | "built";

export type ShardPair = readonly [string, Record<string, unknown>];

export interface EdgeCopySnapshot {
  etag: string;
  body: ReadableStream<Uint8Array>;
}

export interface BuildIndexOptions {
  cache: PathIndexCache;
  origin: string;
  datasetId: string;
  version: string;
  etag: string;
  /** Re-reads the edge copy; returning null means no copy is present. */
  readEdgeCopy: () => Promise<EdgeCopySnapshot | null>;
  /** Optional promise to await before starting puts (e.g. a 304 restamp's put). */
  afterEdgeCopyPut?: Promise<void>;
  /** Optional per-isolate memo to populate with the stored header (ok or refusal). */
  memo?: ManifestAnswerMemo;
  /** Override of {@link INDEX_BUILD_DEADLINE_MS}, for tests. */
  deadlineMs?: number;
  /** Override of {@link INDEX_SHARD_MAX_ENTRIES}, for tests. */
  maxEntriesPerShard?: number;
  /** Override of {@link INDEX_SHARD_MAX_BYTES}, for tests. */
  maxShardBytes?: number;
  /** Override of {@link INDEX_MAX_SHARDS}, for tests. */
  maxShards?: number;
  /** Override of {@link INDEX_PUT_CONCURRENCY}, for tests. */
  putConcurrency?: number;
  /** Clock used for deadline checks; defaults to `Date.now`. */
  now?: () => number;
}

export type BuildIndexOutcome = "built" | "refused" | "failed" | "skipped";

export interface LookupIndexedFileOptions {
  cache: PathIndexCache;
  origin: string;
  datasetId: string;
  version: string;
  etag: string;
  path: string;
  memo?: ManifestAnswerMemo;
}

export interface ManifestIndexBuilderOptions {
  maxEntriesPerShard?: number;
  maxShardBytes?: number;
  maxShards?: number;
  onShard?: (shardIndex: number, json: string, bytes: number) => void;
}

const TEXT_ENCODER = new TextEncoder();
const NON_ASCII = /[\u0080-\uffff]/;

function utf8ByteLength(text: string): number {
  return NON_ASCII.test(text) ? TEXT_ENCODER.encode(text).byteLength : text.length;
}

/**
 * Detach a string from any parent chunk slice (`text.slice` in `manifest-scan.ts`).
 * Both JSC and V8 represent slices of a 64 KiB decoded chunk as sliced strings
 * that retain the whole parent chunk; keeping hundreds of shard first-paths
 * would pin tens of megabytes of dead manifest chunks (breaking I8). Runs once
 * per shard and preserves every UTF-16 code unit, including lone surrogates.
 */
function detachString(s: string): string {
  return JSON.parse(JSON.stringify(s)) as string;
}

/** True for a non-null, non-array object. Shared with `manifest-source.ts`. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Whether `JSON.parse(JSON.stringify(value))` gives back a value equal to
 * `value`, for a value `JSON.parse` built (ADR 0150, I10). The only JSON
 * values that do not are numbers: an infinity (`1e999` parses to one, and is
 * written back as `null`) and negative zero (written back as `0`). A property
 * whose value is `undefined` is dropped and reads back as `undefined`, so it
 * is allowed; inside an array it would become `null`, so it is not.
 */
export function writesBackAsItself(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value === "string" || typeof value === "boolean" || value === null) return true;
  if (Array.isArray(value)) return value.every(writesBackAsItself);
  if (typeof value === "object") {
    return Object.values(value).every((v) => v === undefined || writesBackAsItself(v));
  }
  return false;
}

/** Base cache key prefix for one manifest version's ETag-keyed path index (I2, I13, I15). */
export function manifestIndexPrefix(
  origin: string,
  datasetId: string,
  version: string,
  etag: string,
): string {
  const parts = [datasetId, toVersionTag(version), etag].map(encodeURIComponent);
  return `${origin}/__nemar-internal/manifest-index/${INDEX_FORMAT}/${parts.join("/")}`;
}

export function manifestIndexHeaderKey(
  origin: string,
  datasetId: string,
  version: string,
  etag: string,
): string {
  return `${manifestIndexPrefix(origin, datasetId, version, etag)}/header.json`;
}

export function manifestIndexShardKey(
  origin: string,
  datasetId: string,
  version: string,
  etag: string,
  shardIndex: number,
): string {
  return `${manifestIndexPrefix(origin, datasetId, version, etag)}/shard-${shardIndex}.json`;
}

export function manifestIndexBuildStateKey(
  origin: string,
  datasetId: string,
  version: string,
  etag: string,
): string {
  return `${manifestIndexPrefix(origin, datasetId, version, etag)}/build-state.json`;
}

/** Memo key for the stored index header of `(datasetId, versionTag, etag)`. */
export function indexHeaderMemoKey(datasetId: string, version: string, etag: string): string {
  return [datasetId, toVersionTag(version), etag, INDEX_HEADER_MEMO_DESCRIPTOR]
    .map(encodeURIComponent)
    .join("\u0000");
}

/**
 * Streaming shard builder implementing {@link FilesVisitor}.
 *
 * Cuts entries in document order into contiguous shards of at most
 * `maxEntriesPerShard` entries or `maxShardBytes` bytes of UTF-8 JSON. Refuses
 * (dropping buffered state and skipping remaining entry values) on:
 * - a second `files` member
 * - a non-object `files` container (array or scalar)
 * - duplicate keys or keys not strictly ascending under JS `<` (UTF-16 order)
 * - a non-object entry
 * - a lossy number (`1e999`, `-Infinity`, `-0`)
 * - an entry whose single-entry shard exceeds `maxShardBytes`
 * - more than `maxShards` shards
 */
export class ManifestIndexBuilder implements FilesVisitor {
  readonly firsts: string[] = [];
  refused: string | null = null;
  entries = 0;
  shards = 0;
  largestShardBytes = 0;

  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxShards: number;
  private readonly onShard?: (shardIndex: number, json: string, bytes: number) => void;

  private parts: string[] = [];
  private bytes = 2;
  private firstsBytes = 2;
  private previous: string | null = null;
  private resets = 0;

  constructor(options: ManifestIndexBuilderOptions = {}) {
    this.maxEntries = options.maxEntriesPerShard ?? INDEX_SHARD_MAX_ENTRIES;
    this.maxBytes = options.maxShardBytes ?? INDEX_SHARD_MAX_BYTES;
    this.maxShards = options.maxShards ?? INDEX_MAX_SHARDS;
    this.onShard = options.onShard;
  }

  reset(kind?: FilesContainerKind): void {
    this.resets++;
    if (this.resets > 1) {
      this.refuse("a second files member");
      return;
    }
    if (kind !== "object") {
      this.refuse(kind === "array" ? "files is an array" : "files is not an object");
    }
  }

  key(path: string): boolean {
    if (this.refused !== null) return false;
    if (this.previous !== null && !(this.previous < path)) {
      this.refuse(this.previous === path ? "duplicate key" : "keys not strictly ascending");
      return false;
    }
    this.previous = path;
    return true;
  }

  value(path: string, value: unknown): void {
    if (this.refused !== null) return;
    if (!isPlainObject(value)) {
      this.refuse("an entry that is not an object");
      return;
    }
    if (!writesBackAsItself(value)) {
      this.refuse("a number JSON cannot write back (an infinity or negative zero)");
      return;
    }
    let pair: string;
    try {
      pair = JSON.stringify([path, value]);
    } catch {
      this.refuse("an entry that could not be serialized");
      return;
    }
    const pairBytes = utf8ByteLength(pair);
    // NEMAR's own generator writes manifests (entries are a few hundred bytes), so entry capture is not capped in manifest-scan.ts.
    if (pairBytes + 2 > this.maxBytes) {
      this.refuse("an entry larger than a shard");
      return;
    }
    if (
      this.parts.length > 0 &&
      (this.parts.length >= this.maxEntries || this.bytes + 1 + pairBytes > this.maxBytes)
    ) {
      this.cut();
    }
    if (this.parts.length === 0) {
      if (this.firsts.length >= this.maxShards) {
        this.refuse(`more than ${this.maxShards} shards`);
        return;
      }
      const firstBytes = utf8ByteLength(JSON.stringify(path));
      const nextFirstsBytes = this.firstsBytes + (this.firsts.length > 0 ? 1 : 0) + firstBytes;
      if (nextFirstsBytes > INDEX_HEADER_MAX_BYTES) {
        this.refuse("header first paths larger than limit");
        return;
      }
      this.firsts.push(detachString(path));
      this.firstsBytes = nextFirstsBytes;
      this.bytes = 2 + pairBytes;
    } else {
      this.bytes += 1 + pairBytes;
    }
    this.parts.push(pair);
    this.entries++;
  }

  /** Flush the final partial shard, if the build was not refused. */
  finish(): void {
    if (this.refused === null && this.parts.length > 0) {
      this.cut();
    }
  }

  private refuse(reason: string): void {
    if (this.refused !== null) return;
    this.refused = reason;
    this.firsts.length = 0;
    this.firstsBytes = 2;
    this.parts = [];
    this.bytes = 2;
  }

  private cut(): void {
    const shardIndex = this.shards;
    const json = `[${this.parts.join(",")}]`;
    const byteLength = this.bytes;
    this.shards++;
    if (byteLength > this.largestShardBytes) this.largestShardBytes = byteLength;
    this.parts = [];
    this.bytes = 2;
    this.onShard?.(shardIndex, json, byteLength);
  }
}

/**
 * Greatest index `i` such that `firsts[i] <= path` in JS UTF-16 string order,
 * or `-1` when `firsts` is empty or `path < firsts[0]`.
 */
export function shardFor(firsts: readonly string[], path: string): number {
  let lo = 0;
  let hi = firsts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (firsts[mid] <= path) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Exact binary search over a sorted shard pair array. Compares strings only
 * and never performs property lookup on an object (I7).
 */
export function lookupInPairs(
  pairs: readonly ShardPair[],
  path: string,
): Record<string, unknown> | undefined {
  let lo = 0;
  let hi = pairs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const key = pairs[mid][0];
    if (key === path) return pairs[mid][1];
    if (key < path) lo = mid + 1;
    else hi = mid - 1;
  }
  return undefined;
}

/** Parse and validate a stored `header.json` payload, or return `null` if invalid. */
export function parseStoredIndexHeader(
  text: string,
  expectedEtag?: string,
): StoredIndexHeader | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (parsed.format !== INDEX_FORMAT) return null;
  if (typeof parsed.etag !== "string" || parsed.etag.length === 0) return null;
  if (expectedEtag !== undefined && parsed.etag !== expectedEtag) return null;

  if (parsed.refused === true) {
    if (typeof parsed.reason !== "string") return null;
    return {
      format: INDEX_FORMAT,
      etag: parsed.etag,
      refused: true,
      reason: parsed.reason,
    };
  }
  if (parsed.refused !== undefined) return null;

  const { entries, header, firsts } = parsed;
  if (typeof entries !== "number" || !Number.isInteger(entries) || entries < 0) return null;
  if (!isPlainObject(header)) return null;
  if (!Array.isArray(firsts) || firsts.length > INDEX_MAX_SHARDS) return null;
  if (entries === 0 && firsts.length !== 0) return null;
  if (entries > 0 && firsts.length === 0) return null;

  let prev: string | null = null;
  for (const first of firsts) {
    if (typeof first !== "string") return null;
    if (prev !== null && !(prev < first)) return null;
    prev = first;
  }

  return {
    format: INDEX_FORMAT,
    etag: parsed.etag,
    entries,
    header: header as unknown as ManifestHeader,
    firsts: firsts as string[],
  };
}

/** Parse and validate a stored `shard-<n>.json` payload, or return `null` if invalid. */
export function parseStoredShard(text: string): ShardPair[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;

  let prev: string | null = null;
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [key, entry] = item;
    if (typeof key !== "string" || !isPlainObject(entry)) return null;
    if (prev !== null && !(prev < key)) return null;
    prev = key;
  }
  return parsed as ShardPair[];
}

// ---- per-isolate state (outside ManifestAnswerMemo, I8) ---------------------

interface CachedShardSlot {
  key: string;
  pairs: ShardPair[];
}

/** Single-shard per-isolate cache slot outside `ManifestAnswerMemo` (I8). */
let lastShard: CachedShardSlot | null = null;

/** Prefixes currently being built by this isolate, preventing duplicate local builds. */
const inFlightBuilds = new Set<string>();

const LOCAL_FAILURE_COOLDOWN_MAX_ENTRIES = 256;
const localFailureCooldownUntil = new Map<string, number>();

function isInLocalFailureCooldown(prefix: string, nowMs: number): boolean {
  const until = localFailureCooldownUntil.get(prefix);
  if (until === undefined) return false;
  if (nowMs < until) return true;
  localFailureCooldownUntil.delete(prefix);
  return false;
}

function recordLocalFailureCooldown(prefix: string, nowMs: number): void {
  if (localFailureCooldownUntil.size >= LOCAL_FAILURE_COOLDOWN_MAX_ENTRIES) {
    for (const [k, until] of localFailureCooldownUntil) {
      if (nowMs >= until) localFailureCooldownUntil.delete(k);
    }
    while (localFailureCooldownUntil.size >= LOCAL_FAILURE_COOLDOWN_MAX_ENTRIES) {
      const oldest = localFailureCooldownUntil.keys().next().value;
      if (oldest === undefined) break;
      localFailureCooldownUntil.delete(oldest);
    }
  }
  localFailureCooldownUntil.delete(prefix);
  localFailureCooldownUntil.set(prefix, nowMs + INDEX_FAILED_TTL_SECONDS * 1_000);
}

/** Clear per-isolate shard slot and in-flight build tracking (for test resets). */
export function resetManifestPathIndexState(): void {
  lastShard = null;
  inFlightBuilds.clear();
  localFailureCooldownUntil.clear();
}

/** True if this isolate already has a build in flight for `(origin, datasetId, version, etag)`. */
export function isIndexBuildInFlight(
  origin: string,
  datasetId: string,
  version: string,
  etag: string,
): boolean {
  try {
    return inFlightBuilds.has(manifestIndexPrefix(origin, datasetId, version, etag));
  } catch {
    return false;
  }
}

// ---- lookup ----------------------------------------------------------------

/**
 * Look up a single normalized file path in the ETag-keyed path index.
 *
 * Memoizes both positive and refusal headers in `options.memo` (when given)
 * and keeps the most recently read parsed shard in the isolate's 1-shard slot.
 * Never throws; any missing, unreadable, or corrupt shard returns `"broken"`
 * so callers fall back to per-path cache or scan (never 404, I5 and I11).
 */
export async function lookupIndexedFile(
  options: LookupIndexedFileOptions,
): Promise<PathIndexLookupResult> {
  const started = performance.now();
  let reads = 0;
  const makeTiming = (outcome: PathIndexOutcome): PathIndexTiming => ({
    durationMs: performance.now() - started,
    outcome,
    reads,
  });

  try {
    const { cache, origin, datasetId, version, etag, path, memo } = options;
    const prefix = manifestIndexPrefix(origin, datasetId, version, etag);
    const headerMemo = indexHeaderMemoKey(datasetId, version, etag);

    let storedHeader = memo?.get<StoredIndexHeader>(headerMemo);
    if (storedHeader === undefined) {
      reads++;
      const headerKey = `${prefix}/header.json`;
      let hit: Response | undefined;
      try {
        hit = await cache.match(new Request(headerKey, { method: "GET" }));
      } catch (err) {
        console.error(
          `[manifest-index] header match failed key=${headerKey}:`,
          err instanceof Error ? err.message : String(err),
        );
        return { outcome: "broken", timing: makeTiming("broken") };
      }
      if (!hit) return { outcome: "none", timing: makeTiming("none") };
      if (!hit.ok) {
        await hit.body?.cancel().catch(() => {});
        return { outcome: "broken", timing: makeTiming("broken") };
      }
      const parsed = parseStoredIndexHeader(await hit.text(), etag);
      if (parsed === null) {
        console.warn(`[manifest-index] stored header invalid; falling back key=${headerKey}`);
        return { outcome: "broken", timing: makeTiming("broken") };
      }
      memo?.set(headerMemo, parsed);
      storedHeader = parsed;
    }

    if ("refused" in storedHeader) {
      return { outcome: "refused", timing: makeTiming("refused") };
    }

    const shardIndex = shardFor(storedHeader.firsts, path);
    if (shardIndex < 0) {
      return { outcome: "absent", timing: makeTiming("absent") };
    }

    const shardKey = `${prefix}/shard-${shardIndex}.json`;
    let pairs: ShardPair[];
    if (lastShard !== null && lastShard.key === shardKey) {
      pairs = lastShard.pairs;
    } else {
      reads++;
      let hit: Response | undefined;
      try {
        hit = await cache.match(new Request(shardKey, { method: "GET" }));
      } catch (err) {
        console.error(
          `[manifest-index] shard match failed key=${shardKey}:`,
          err instanceof Error ? err.message : String(err),
        );
        return { outcome: "broken", timing: makeTiming("broken") };
      }
      if (!hit) return { outcome: "broken", timing: makeTiming("broken") };
      if (!hit.ok) {
        await hit.body?.cancel().catch(() => {});
        return { outcome: "broken", timing: makeTiming("broken") };
      }
      const parsed = parseStoredShard(await hit.text());
      if (parsed === null) {
        console.warn(`[manifest-index] stored shard invalid; falling back key=${shardKey}`);
        return { outcome: "broken", timing: makeTiming("broken") };
      }
      lastShard = { key: shardKey, pairs: parsed };
      pairs = parsed;
    }

    const entry = lookupInPairs(pairs, path);
    if (entry === undefined) {
      return { outcome: "absent", timing: makeTiming("absent") };
    }
    return {
      outcome: "hit",
      header: storedHeader.header,
      entry,
      timing: makeTiming("hit"),
    };
  } catch (err) {
    console.warn(
      `[manifest-index] lookup failed; falling back dataset=${options.datasetId} version=${options.version}:`,
      err instanceof Error ? err.message : String(err),
    );
    return { outcome: "broken", timing: makeTiming("broken") };
  }
}

// ---- build state and background builder ------------------------------------

function isActiveBuildStateText(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return (
      isPlainObject(parsed) &&
      (parsed.status === "building" || parsed.status === "failed" || parsed.status === "built")
    );
  } catch {
    return false;
  }
}

async function checkBuildStateWithDeadline(
  cache: PathIndexCache,
  key: string,
  getRemainingMs: () => number,
): Promise<"active" | "inactive" | "timeout"> {
  const matchRes = await awaitResultWithinDeadline(
    cache.match(new Request(key, { method: "GET" })),
    getRemainingMs(),
    (late) => {
      late?.body?.cancel().catch(() => {});
    },
  );
  if (matchRes.kind === "timeout") return "timeout";
  if (matchRes.kind === "error") {
    console.error(
      `[manifest-index] build-state match failed key=${key}:`,
      matchRes.error instanceof Error ? matchRes.error.message : String(matchRes.error),
    );
    return "active";
  }
  const hit = matchRes.value;
  if (!hit) return "inactive";
  if (!hit.ok) {
    await hit.body?.cancel().catch(() => {});
    return "inactive";
  }
  const textRes = await awaitResultWithinDeadline(hit.text(), getRemainingMs());
  if (textRes.kind === "timeout") {
    await hit.body?.cancel().catch(() => {});
    return "timeout";
  }
  if (textRes.kind === "error") return "inactive";
  return isActiveBuildStateText(textRes.value) ? "active" : "inactive";
}

/**
 * True if an unexpired, valid `build-state.json` entry (`building`, `failed`,
 * or `built`) exists in the Cache API, or if `match` threw (fail-safe to avoid
 * starting a build during a cache outage).
 */
export async function hasActiveBuildState(cache: PathIndexCache, key: string): Promise<boolean> {
  let hit: Response | undefined;
  try {
    hit = await cache.match(new Request(key, { method: "GET" }));
  } catch (err) {
    console.error(
      `[manifest-index] build-state match failed key=${key}:`,
      err instanceof Error ? err.message : String(err),
    );
    return true;
  }
  if (!hit) return false;
  if (!hit.ok) {
    await hit.body?.cancel().catch(() => {});
    return false;
  }
  return isActiveBuildStateText(await hit.text());
}

/** Write `build-state.json` with `max-age=60` (`building`) or `max-age=600` (`failed`/`built`). */
export async function writeBuildState(
  cache: PathIndexCache,
  key: string,
  status: BuildStateStatus,
  reason?: string,
): Promise<void> {
  const ttl = status === "building" ? INDEX_BUILDING_TTL_SECONDS : INDEX_FAILED_TTL_SECONDS;
  const body = JSON.stringify(reason !== undefined ? { status, reason } : { status });
  try {
    await cache.put(
      new Request(key, { method: "GET" }),
      new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `max-age=${ttl}`,
        },
      }),
    );
  } catch (err) {
    console.error(
      `[manifest-index] build-state put failed key=${key}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

class BuildAbortError extends Error {
  constructor(readonly causeKind: "deadline" | "put_failed") {
    super(`manifest path index build aborted: ${causeKind}`);
    this.name = "BuildAbortError";
  }
}

const INDEX_SCAN_SLICE_BYTES = 64 * 1024;

type TimedResult<T> =
  | { kind: "ok"; value: T }
  | { kind: "error"; error: unknown }
  | { kind: "timeout" };

function awaitResultWithinDeadline<T>(
  work: Promise<T>,
  ms: number,
  onLate?: (value: T) => void,
): Promise<TimedResult<T>> {
  if (ms <= 0) {
    work.then(
      (value) => onLate?.(value),
      () => {},
    );
    return Promise.resolve({ kind: "timeout" });
  }
  return new Promise<TimedResult<T>>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ kind: "timeout" });
    }, ms);
    work.then(
      (value) => {
        if (done) {
          onLate?.(value);
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve({ kind: "ok", value });
      },
      (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ kind: "error", error });
      },
    );
  });
}

async function awaitWithinDeadline(
  work: Promise<unknown>,
  ms: number,
): Promise<"settled" | "timeout"> {
  const res = await awaitResultWithinDeadline(work, ms);
  return res.kind === "timeout" ? "timeout" : "settled";
}

function startAbortableBuildingPut(
  cache: PathIndexCache,
  key: string,
  isAborted: () => boolean,
): Promise<void> {
  const bytes = TEXT_ENCODER.encode(JSON.stringify({ status: "building" }));
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (isAborted()) {
          controller.error(new Error("building state write aborted"));
          return;
        }
        controller.enqueue(bytes);
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return cache
    .put(
      new Request(key, { method: "GET" }),
      new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": `max-age=${INDEX_BUILDING_TTL_SECONDS}`,
        },
      }),
    )
    .catch((err) => {
      if (!isAborted()) {
        console.error(
          `[manifest-index] build-state put failed key=${key}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    });
}

async function putJsonWithDeadline(
  cache: PathIndexCache,
  key: string,
  body: string,
  ttlSeconds: number,
  remainingMs: number,
): Promise<"ok" | "timeout" | "error"> {
  if (remainingMs <= 0) return "timeout";
  let failed = false;
  const work = (async () => {
    try {
      await cache.put(
        new Request(key, { method: "GET" }),
        new Response(body, {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `max-age=${ttlSeconds}`,
          },
        }),
      );
    } catch (err) {
      failed = true;
      console.error(
        `[manifest-index] put failed key=${key}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  })();
  const outcome = await awaitWithinDeadline(work, remainingMs);
  if (outcome === "timeout") return "timeout";
  return failed ? "error" : "ok";
}

/**
 * Synchronously reserve the per-isolate in-flight key (skipping if already in
 * flight or in isolate-local failure cooldown) and return one deferred task
 * that reads `build-state.json` and runs the build inside the build deadline.
 * Returns `null` synchronously when skipped so callers with `waitUntil` never
 * wait on a cache read before returning an already-computed answer.
 */
export function startManifestPathIndexBuild(
  options: BuildIndexOptions,
): Promise<BuildIndexOutcome> | null {
  const { origin, datasetId, version, etag } = options;
  const versionTag = toVersionTag(version);
  let prefix: string;
  let headerMemo: string;
  try {
    prefix = manifestIndexPrefix(origin, datasetId, version, etag);
    headerMemo = indexHeaderMemoKey(datasetId, version, etag);
  } catch (err) {
    console.warn(
      `[manifest-index] build failed dataset=${datasetId} version=${versionTag} etag=${etag} reason=invalid key: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }

  const now = options.now ?? Date.now;
  if (inFlightBuilds.has(prefix) || isInLocalFailureCooldown(prefix, now())) return null;
  inFlightBuilds.add(prefix);
  return runReservedBuild(prefix, headerMemo, versionTag, options);
}

/**
 * Build and store the ETag-keyed path index from the edge copy in `waitUntil`.
 *
 * Awaits any in-flight `afterEdgeCopyPut` first, checks `build-state.json`,
 * writes `build-state.json` (`building`, 60 s), re-reads the edge copy
 * verifying exact ETag match, streams `scanManifestStream` with at most
 * `INDEX_PUT_CONCURRENCY` shard puts in flight under `deadlineMs`, writes
 * `header.json` LAST (I4), and records `build-state.json` (`built`, 600 s). On
 * any transient error, stores no header and writes `build-state.json`
 * (`failed`, 600 s).
 */
export async function buildManifestPathIndex(
  options: BuildIndexOptions,
): Promise<BuildIndexOutcome> {
  const work = startManifestPathIndexBuild(options);
  return work === null ? "skipped" : await work;
}

async function runReservedBuild(
  prefix: string,
  headerMemo: string,
  versionTag: string,
  options: BuildIndexOptions,
): Promise<BuildIndexOutcome> {
  const { cache, datasetId, etag } = options;
  const now = options.now ?? Date.now;
  const headerKey = `${prefix}/header.json`;
  const buildStateKey = `${prefix}/build-state.json`;
  const deadlineMs = options.deadlineMs ?? INDEX_BUILD_DEADLINE_MS;
  const deadlineAt = now() + deadlineMs;
  const remainingMs = () => Math.max(0, deadlineAt - now());
  const pastDeadline = () => now() >= deadlineAt;
  const failStateCapMs = Math.min(1_000, Math.max(20, deadlineMs));

  let buildingAborted = false;
  let buildingSettled = true;
  let buildingPut: Promise<void> | null = null;

  const recordFailure = async (reason: string): Promise<"failed"> => {
    const buildingWasPending = !buildingSettled;
    buildingAborted = true;
    console.warn(
      `[manifest-index] build failed dataset=${datasetId} version=${versionTag} etag=${etag} reason=${reason}`,
    );
    recordLocalFailureCooldown(prefix, now());
    await awaitWithinDeadline(
      writeBuildState(cache, buildStateKey, "failed", reason),
      failStateCapMs,
    );
    if (buildingWasPending && buildingPut !== null) {
      if (buildingSettled) {
        await awaitWithinDeadline(
          writeBuildState(cache, buildStateKey, "failed", reason),
          failStateCapMs,
        );
      } else {
        void buildingPut.finally(() => {
          void writeBuildState(cache, buildStateKey, "failed", reason);
        });
      }
    }
    return "failed";
  };

  try {
    if (options.afterEdgeCopyPut) {
      const waited = await awaitWithinDeadline(options.afterEdgeCopyPut, remainingMs());
      if (waited === "timeout" || pastDeadline()) {
        return await recordFailure("deadline waiting for edge copy put");
      }
    }

    const markerState = await checkBuildStateWithDeadline(cache, buildStateKey, remainingMs);
    if (markerState === "active") return "skipped";
    if (markerState === "timeout" || pastDeadline()) {
      return await recordFailure("deadline reading build state");
    }

    buildingSettled = false;
    buildingPut = startAbortableBuildingPut(cache, buildStateKey, () => buildingAborted).finally(
      () => {
        buildingSettled = true;
      },
    );
    const buildingStatus = await awaitWithinDeadline(buildingPut, remainingMs());
    if (buildingStatus === "timeout" || pastDeadline()) {
      return await recordFailure("deadline writing building state");
    }

    const copyResult = await awaitResultWithinDeadline(
      options.readEdgeCopy(),
      remainingMs(),
      (late) => {
        late?.body.cancel().catch(() => {});
      },
    );
    if (copyResult.kind === "timeout") {
      return await recordFailure("deadline reading edge copy");
    }
    if (copyResult.kind === "error") {
      return await recordFailure(
        `edge copy read failed: ${copyResult.error instanceof Error ? copyResult.error.message : String(copyResult.error)}`,
      );
    }
    const copy = copyResult.value;
    if (copy === null) {
      return await recordFailure("edge copy missing");
    }
    if (copy.etag !== etag) {
      await copy.body.cancel().catch(() => {});
      return await recordFailure("edge copy etag changed");
    }
    if (pastDeadline()) {
      await copy.body.cancel().catch(() => {});
      return await recordFailure("build deadline exceeded");
    }

    const concurrency = Math.max(1, options.putConcurrency ?? INDEX_PUT_CONCURRENCY);
    const pendingShards: Array<{ index: number; json: string }> = [];
    const inFlightPuts = new Set<Promise<void>>();
    let putError: string | null = null;
    let timedOut = false;

    const startShardPut = (shardIndex: number, json: string): void => {
      const shardKey = `${prefix}/shard-${shardIndex}.json`;
      const work = (async () => {
        try {
          await cache.put(
            new Request(shardKey, { method: "GET" }),
            new Response(json, {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": `max-age=${INDEX_CACHE_TTL_SECONDS}`,
              },
            }),
          );
        } catch (err) {
          putError ??= err instanceof Error ? err.message : String(err);
        }
      })();
      const tracked = work.finally(() => {
        inFlightPuts.delete(tracked);
      });
      inFlightPuts.add(tracked);
    };

    const drainQueue = async (): Promise<void> => {
      while (pendingShards.length > 0 && putError === null && !timedOut) {
        if (pastDeadline()) {
          timedOut = true;
          pendingShards.length = 0;
          return;
        }
        if (inFlightPuts.size >= concurrency) {
          const raced = await awaitWithinDeadline(Promise.race(inFlightPuts), remainingMs());
          if (raced === "timeout" || pastDeadline()) {
            timedOut = true;
            pendingShards.length = 0;
            return;
          }
          continue;
        }
        const next = pendingShards.shift();
        if (next) startShardPut(next.index, next.json);
      }
    };

    const builder = new ManifestIndexBuilder({
      maxEntriesPerShard: options.maxEntriesPerShard,
      maxShardBytes: options.maxShardBytes,
      maxShards: options.maxShards,
      onShard: (shardIndex, json) => {
        if (putError !== null || timedOut) return;
        if (inFlightPuts.size < concurrency && pendingShards.length === 0) {
          startShardPut(shardIndex, json);
        } else {
          pendingShards.push({ index: shardIndex, json });
        }
      },
    });

    let scanResult: ScanResult;
    try {
      scanResult = await scanManifestStream(copy.body, builder, undefined, {
        deadlineAtMs: deadlineAt,
        onDeadline: () => new BuildAbortError("deadline"),
        sliceBytes: INDEX_SCAN_SLICE_BYTES,
        afterSlice: async () => {
          if (pastDeadline()) {
            timedOut = true;
            throw new BuildAbortError("deadline");
          }
          if (putError !== null) {
            throw new BuildAbortError("put_failed");
          }
          await drainQueue();
          if (timedOut) {
            throw new BuildAbortError("deadline");
          }
          if (putError !== null) {
            throw new BuildAbortError("put_failed");
          }
        },
      });
    } catch (err) {
      pendingShards.length = 0;
      if (inFlightPuts.size > 0) {
        await awaitWithinDeadline(Promise.all(inFlightPuts), failStateCapMs);
      }
      if (err instanceof BuildAbortError) {
        return await recordFailure(
          err.causeKind === "deadline"
            ? "build deadline exceeded"
            : `shard put failed: ${putError ?? "unknown"}`,
        );
      }
      return await recordFailure(
        `edge copy stream failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (scanResult.kind !== "ok") {
      pendingShards.length = 0;
      if (inFlightPuts.size > 0) {
        await awaitWithinDeadline(Promise.all(inFlightPuts), remainingMs());
      }
      return await recordFailure(`edge copy scan returned ${scanResult.kind}`);
    }

    const refusalReason =
      builder.refused ??
      (!writesBackAsItself(scanResult.header)
        ? "manifest header contains a number JSON cannot write back"
        : null);

    if (refusalReason !== null) {
      pendingShards.length = 0;
      if (inFlightPuts.size > 0) {
        const drained = await awaitWithinDeadline(Promise.all(inFlightPuts), remainingMs());
        if (drained === "timeout" || pastDeadline()) {
          return await recordFailure("build deadline exceeded");
        }
      }
      const refusalHeader: StoredIndexHeaderRefused = {
        format: INDEX_FORMAT,
        etag,
        refused: true,
        reason: refusalReason,
      };
      const putHeader = await putJsonWithDeadline(
        cache,
        headerKey,
        JSON.stringify(refusalHeader),
        INDEX_CACHE_TTL_SECONDS,
        remainingMs(),
      );
      if (putHeader !== "ok") {
        return await recordFailure(`refusal header put ${putHeader}`);
      }
      options.memo?.set(headerMemo, refusalHeader);
      await awaitWithinDeadline(
        writeBuildState(cache, buildStateKey, "built", refusalReason),
        failStateCapMs,
      );
      return "refused";
    }

    // Normal completion: flush final shard, drain all shard puts, then write header LAST (I4).
    builder.finish();
    await drainQueue();
    if (inFlightPuts.size > 0 && !timedOut && putError === null) {
      const drained = await awaitWithinDeadline(Promise.all(inFlightPuts), remainingMs());
      if (drained === "timeout" || pastDeadline()) timedOut = true;
    }
    if (timedOut || pastDeadline()) {
      return await recordFailure("build deadline exceeded");
    }
    if (putError !== null) {
      return await recordFailure(`shard put failed: ${putError}`);
    }

    const storedHeader: StoredIndexHeaderOk = {
      format: INDEX_FORMAT,
      etag,
      entries: builder.entries,
      header: scanResult.header,
      firsts: builder.firsts,
    };
    let headerJson: string;
    try {
      headerJson = JSON.stringify(storedHeader);
    } catch (err) {
      return await recordFailure(
        `header serialize failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const putHeader = await putJsonWithDeadline(
      cache,
      headerKey,
      headerJson,
      INDEX_CACHE_TTL_SECONDS,
      remainingMs(),
    );
    if (putHeader !== "ok") {
      return await recordFailure(`header put ${putHeader}`);
    }
    options.memo?.set(headerMemo, JSON.parse(headerJson) as StoredIndexHeaderOk);
    await awaitWithinDeadline(writeBuildState(cache, buildStateKey, "built"), failStateCapMs);
    return "built";
  } finally {
    inFlightBuilds.delete(prefix);
  }
}
