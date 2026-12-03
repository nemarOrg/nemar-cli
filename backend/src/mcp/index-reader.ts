/**
 * `index.json` reader for the recording-level MCP tools (epic #1065 phase 3,
 * issue #1295).
 *
 * Fetches `index.json` IN PROCESS through the real zarr sub-app
 * (`deps.zarrRoutes.fetch(request, env, ctx)`, `createZarrDataRoutes` in
 * `backend/src/routes/zarr-data.ts`) rather than re-implementing any of its
 * behavior: the D1 public-visibility gate, the `canonicalCacheUrl` edge
 * cache, and the `ZARR_DATASET_DOCUMENTS` purge list all apply exactly as
 * they do for a browser or `zarrita` client hitting `zarr.nemar.org`
 * directly. `zarrBase` is `zarrCacheBaseUrl(env)` (`services/cloudflare.ts`)
 * when set, else the production host, `DEFAULT_ZARR_BASE` below -- a NEW
 * fallback introduced by this file, not shared with `zarrPurgeTargets()`
 * (`services/cloudflare.ts`, which returns an empty target list when the
 * env var is unset -- it has nothing to fall back TO) or `s3PublicUrl`
 * (`routes/zarr-data.ts`, whose own fallback is the S3 bucket URL, a
 * different host entirely).
 *
 * ABOUT HALF THE CATALOG STILL PUBLISHES `format_version` 1 (as of
 * 2026-09-08) while the ADR 0033 engine bump re-converts the back catalog
 * (ADR 0033: a widening of discovery reaches the back catalog only
 * through the engine stamp). A v1 document has no `layout`, no
 * `events_parquet`, no `source_tree`/`derived` on its stores, no
 * `engine_version`, and a group may carry no `n_view_levels` at all --
 * none of `zarrIndexSchema`'s required fields hold, so this reader
 * inspects the document's own `format_version` BEFORE choosing a schema,
 * parsing a genuine v3 document with `zarrIndexSchema` and everything else
 * with the lower-bound `zarrIndexLegacySchema`
 * (`shared/contract/zarr-index.ts`). The three phase 3 tools serve v1
 * honestly (an inferred `source_tree`/`derived`, no pyramid, no
 * `events.parquet`) rather than failing outright on half the catalog.
 *
 * `sourceCommit` is the document's `source_commit` when it matches
 * `SOURCE_COMMIT_RE` (a full 40-hex SHA), else `null` -- v1 predates the
 * 40-hex guarantee (#1197: on008083 once published `""`), and a reader must
 * not crash on that, only report "no usable commit" so callers can bypass
 * the projection cache rather than key it on a guess (catalog-row.ts's
 * module doc).
 */

import {
  SOURCE_COMMIT_RE,
  type ZarrIndex,
  type ZarrIndexLegacy,
  zarrIndexLegacySchema,
  zarrIndexSchema,
} from "../../../shared/contract/zarr-index.js";
import { internalRequest } from "../lib/internal-request.js";
import { zarrCacheBaseUrl } from "../services/cloudflare.js";
import type { Bindings } from "../types/bindings.js";

/** Production zarr.nemar.org, used when `ZARR_CACHE_BASE_URL` is unset --
 *  see the module doc for why this fallback is NOT shared with
 *  `zarrPurgeTargets()` or `s3PublicUrl`, which each answer that question
 *  differently. */
export const DEFAULT_ZARR_BASE = "https://zarr.nemar.org";

/** The subset of `Hono<...>`'s instance surface this reader needs: a
 *  request/env/executionCtx-shaped `fetch`, matching `createZarrDataRoutes()`'s
 *  return type exactly (so the real sub-app satisfies this with no adapter)
 *  while keeping this file free of a direct `hono` import. */
export interface ZarrRoutesLike {
  fetch(
    request: Request,
    env?: unknown,
    executionCtx?: ExecutionContext,
  ): Response | Promise<Response>;
}

export interface IndexReaderDeps {
  zarrRoutes: ZarrRoutesLike;
}

export type ZarrIndexDocument = ZarrIndex | ZarrIndexLegacy;

export type IndexReadResult =
  | {
      status: "ok";
      index: ZarrIndexDocument;
      formatVersion: number;
      etag: string | null;
      sourceCommit: string | null;
      /** `Content-Length` off the zarr sub-app's response, best-effort (0
       *  when the header is absent) -- the `upstream_bytes` metrics fact for
       *  a tool call that had to read `index.json` (never set on a
       *  projection-cache hit, which skips this read entirely). */
      bytes: number;
    }
  /** The zarr sub-app itself answered 404 -- an unknown/private/sandboxed
   *  dataset id, or a public dataset whose `index.json` object is missing
   *  despite the D1 row saying `zarr_status: 'ready'` (an inconsistency the
   *  caller should surface, not silently swallow). */
  | { status: "not_found" }
  /** index.json fetched but did not parse as JSON, or parsed but matched
   *  neither `zarrIndexSchema` nor `zarrIndexLegacySchema`. */
  | { status: "invalid"; detail: string }
  /** The document is larger than {@link MAX_INDEX_BYTES}. Distinct from
   *  `invalid`: the document is presumably fine, this server just declines to
   *  parse it inline. Carries the figures and the public URL so the refusal is
   *  actionable. */
  | { status: "too_large"; detail: string };

/**
 * The catalog's index.json sizes, as last measured: public S3 `Content-Length`
 * on 2026-10-07 (issue #1662), plus the real re-key merge of nm000229 measured
 * the same day for #1660. These are recorded figures, not live ones: re-measure
 * and update them (and this date) rather than trusting them for long.
 *
 * - nm000281: 21,718,823 bytes, the largest index under {@link MAX_INDEX_BYTES}
 *   (25,165,824 bytes), with about 3.4 MB of headroom left.
 * - nm000229 (MEG-MASC): 308,246,913 bytes before the #1660 re-key of long
 *   `trial_type` values, and 34,838,254 bytes after it. Both are over the cap,
 *   so {@link readZarrIndex} answers `too_large` for nm000229 and the recording
 *   tools point the caller at the public URL instead. The cap is deliberately
 *   not raised for it (see {@link MAX_INDEX_BYTES}).
 */
export const INDEX_SIZE_SURVEY = {
  measuredOn: "2026-10-07",
  largestUnderCap: { datasetId: "nm000281", bytes: 21_718_823 },
  largestOverall: {
    datasetId: "nm000229",
    bytes: 308_246_913,
    bytesAfterRekey: 34_838_254,
  },
} as const;

/**
 * Upper bound on an `index.json` this server will parse inline.
 *
 * The document's size is not bounded by anything this code controls: it grows
 * with a dataset's store count and with the length of its keys (the recorded
 * figures are {@link INDEX_SIZE_SURVEY}). Parsing costs a `JSON.parse` plus a
 * full zod validation, and up to four copies are alive at peak (raw text,
 * parsed document, validated clone, and the projection about to be
 * serialized). The warm path is not free either: the cached projection is
 * re-parsed and re-validated on every later call, so the cache removes the S3
 * fetch but not the parse.
 *
 * The survey's largest index under the cap still fits, and its largest index
 * overall is refused even after the #1660 re-key. That refusal is accepted
 * rather than fixed by raising the cap: the parse cost grows with the cap, and
 * the `too_large` answer names the public URL the caller can read directly.
 * `describe_dataset` never reads index.json at all for the same reason.
 */
export const MAX_INDEX_BYTES = 24 * 1024 * 1024;

/** The index.json limit as `describe_dataset`'s tool description states it to
 *  MCP clients, built from {@link MAX_INDEX_BYTES} so the advertised limit and
 *  the enforced one cannot drift apart. It matches what {@link readZarrIndex}
 *  answers: status `too_large` with the public URL to read directly. */
export function indexReadLimitNote(): string {
  const mib = MAX_INDEX_BYTES / (1024 * 1024);
  return `tools that read index.json refuse one over ${mib} MiB with status too_large and return its public URL to read directly`;
}

/** True when a raw parsed JSON value's own `format_version` field is
 *  exactly the number `3` -- checked BEFORE schema selection so a broken
 *  v3 document is reported as an invalid v3 document (against the schema it
 *  actually claims to satisfy) rather than silently re-tried against the
 *  legacy lower bound, which could parse a differently-broken document by
 *  accident. */
function claimsFormatVersion3(doc: unknown): boolean {
  return (
    typeof doc === "object" &&
    doc !== null &&
    "format_version" in doc &&
    (doc as { format_version: unknown }).format_version === 3
  );
}

function usableSourceCommit(raw: string): string | null {
  return SOURCE_COMMIT_RE.test(raw) ? raw : null;
}

/**
 * Read and parse `index.json` for one dataset. Never throws on a malformed
 * or legacy document -- every failure mode is a typed `IndexReadResult`
 * variant a tool turns into its own tool error text.
 */
export async function readZarrIndex(
  deps: IndexReaderDeps,
  env: Bindings,
  executionCtx: ExecutionContext,
  datasetId: string,
): Promise<IndexReadResult> {
  const zarrBase = zarrCacheBaseUrl(env) ?? DEFAULT_ZARR_BASE;
  const request = internalRequest(new Request(`${zarrBase}/${datasetId}/zarr/index.json`));
  const response = await deps.zarrRoutes.fetch(request, env, executionCtx);

  if (response.status === 404) {
    return { status: "not_found" };
  }
  if (!response.ok) {
    return {
      status: "invalid",
      detail: `index.json fetch answered HTTP ${response.status}`,
    };
  }

  const etag = response.headers.get("etag");
  const declaredBytes = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredBytes) && declaredBytes > MAX_INDEX_BYTES) {
    return {
      status: "too_large",
      detail: `dataset "${datasetId}"'s index.json is ${declaredBytes} bytes, over this server's ${MAX_INDEX_BYTES}-byte inline-parse limit. It is public at ${zarrBase}/${datasetId}/zarr/index.json -- read it directly.`,
    };
  }

  // Read the body as TEXT first, so the size is known even when the header was
  // absent or unparseable, and so a document that lies about its length cannot
  // get past the bound above by omitting the header.
  let raw: string;
  try {
    raw = await response.text();
  } catch (err) {
    return {
      status: "invalid",
      detail: `index.json body could not be read: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const bytes = Number.isFinite(declaredBytes) && declaredBytes > 0 ? declaredBytes : raw.length;
  if (raw.length > MAX_INDEX_BYTES) {
    return {
      status: "too_large",
      detail: `dataset "${datasetId}"'s index.json is ${raw.length} bytes, over this server's ${MAX_INDEX_BYTES}-byte inline-parse limit. It is public at ${zarrBase}/${datasetId}/zarr/index.json -- read it directly.`,
    };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return {
      status: "invalid",
      detail: `index.json did not parse as JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (claimsFormatVersion3(doc)) {
    const parsed = zarrIndexSchema.safeParse(doc);
    if (!parsed.success) {
      return {
        status: "invalid",
        detail: `index.json claims format_version 3 but failed zarrIndexSchema: ${parsed.error.issues[0]?.message ?? "unknown"}`,
      };
    }
    return {
      status: "ok",
      index: parsed.data,
      formatVersion: 3,
      etag,
      sourceCommit: usableSourceCommit(parsed.data.source_commit),
      bytes,
    };
  }

  const legacy = zarrIndexLegacySchema.safeParse(doc);
  if (!legacy.success) {
    return {
      status: "invalid",
      detail: `index.json matched neither zarrIndexSchema nor zarrIndexLegacySchema: ${legacy.error.issues[0]?.message ?? "unknown"}`,
    };
  }
  return {
    status: "ok",
    index: legacy.data,
    formatVersion: legacy.data.format_version,
    etag,
    sourceCommit: usableSourceCommit(legacy.data.source_commit),
    bytes,
  };
}
