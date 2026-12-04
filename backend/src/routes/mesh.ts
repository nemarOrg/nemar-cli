/**
 * The public MeSH lookup, mounted at `/mesh` on the `api` app (so also at `/nemar/mesh`):
 *
 *   GET /mesh/lookup/descriptor?label=&match=&limit=&year=
 *       NLM's descriptor lookup answer from the local mirror, so an NLM client switches by its base
 *       URL: a bare array of `{ resource, label }`, preferred labels only.
 *   GET /mesh
 *       What the mirror serves, its freshness and the attribution.
 *
 * No key and no cookie: anyone may call it, counted by the global limiter's anonymous bucket like
 * any other public read. It reads only D1 and never calls NLM. NLM's terms require every answer to
 * name NLM as the source without implying its endorsement and to say which MeSH version it is and
 * whether it may not be current, so both routes set the attribution headers on every answer they
 * give, errors included. A database error is answered as an unavailable mirror, with the headers
 * of an empty one. Answers the global middleware gives before a route runs (a rate-limit refusal,
 * a preflight) carry none of this.
 */

import type { Context } from "hono";
import { Hono } from "hono";
import {
  MESH_LOOKUP_LABEL_MAX_CHARS,
  MESH_LOOKUP_LIMIT_DEFAULT,
  MESH_LOOKUP_LIMIT_MAX,
  MESH_LOOKUP_MATCHES,
  MESH_LOOKUP_YEAR_CURRENT,
  MESH_RETRY_AFTER_SECONDS,
  type MeshDescriptorHitWire,
  type MeshErrorWire,
  type MeshLookupMatch,
  type MeshServiceWire,
} from "../../../shared/contract/mesh";
import { classifyD1Error, d1RetryAfterSeconds } from "../lib/d1-guard";
import { exceptionReason, withErrorReason } from "../middleware/server-errors";
import {
  MESH_ACKNOWLEDGMENT,
  MESH_ATTRIBUTION_HEADER_NAMES,
  MESH_STALE_NOTICE,
  MESH_TERMS_URL,
  meshAttributionHeaders,
} from "../services/mesh/attribution";
import { meshResourceUri } from "../services/mesh/constants";
import { type MeshSearchResult, searchMeshDescriptors } from "../services/mesh/lookup";
import {
  type MeshFreshness,
  type MeshMirrorState,
  meshMirrorFreshness,
  readMeshMirrorState,
} from "../services/mesh/store";
import type { Bindings, Variables } from "../types/bindings";

type MeshContext = Context<{ Bindings: Bindings; Variables: Variables }>;

export const meshRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const LOOKUP_PATH = "/mesh/lookup/descriptor";
const SUCCESS_CACHE_CONTROL = "public, max-age=3600";

/** What the headers say when the mirror cannot be read: nothing is served. */
const UNREADABLE_STATE: MeshMirrorState = {
  active: null,
  orphanedActive: null,
  loading: null,
  unpurged: [],
  sync: {
    lastCheckAt: null,
    lastCheckOkAt: null,
    lastCheckError: null,
    newestSeen: null,
    refused: null,
    updatedAt: null,
  },
};

/**
 * Set the attribution headers for `state` on the context, clearing any it no longer carries, so
 * every answer built afterwards carries them. They go on the context rather than on the returned
 * response: Hono copies the context's headers over a returned response's, so a header set only on
 * the response would lose to the one the global CORS middleware already put there.
 */
function setAttribution(c: MeshContext, state: MeshMirrorState, freshness: MeshFreshness): void {
  const headers = meshAttributionHeaders(state, freshness);
  for (const name of MESH_ATTRIBUTION_HEADER_NAMES) c.header(name, headers[name]);
}

/**
 * Open CORS for these routes and read the mirror's state once, judging its freshness at this
 * request's wall-clock time, with the attribution headers set from it. When the state cannot be
 * read, answers the error instead, with the headers of an empty mirror set.
 */
async function openMeshAnswer(
  c: MeshContext,
): Promise<{ state: MeshMirrorState; freshness: MeshFreshness } | { failed: unknown }> {
  // Anyone may read MeSH from any page. An origin the global middleware already reflected keeps
  // its reflection, since it also sends `Access-Control-Allow-Credentials: true`, which a browser
  // refuses beside `*` for a request made with credentials.
  if (!c.res.headers.get("Access-Control-Allow-Origin")) {
    c.header("Access-Control-Allow-Origin", "*");
  }
  // The global middleware's own exposed headers are kept, and the attribution's added to them.
  const exposed = c.res.headers.get("Access-Control-Expose-Headers");
  c.header(
    "Access-Control-Expose-Headers",
    [exposed, ...MESH_ATTRIBUTION_HEADER_NAMES].filter(Boolean).join(","),
  );
  let state: MeshMirrorState;
  try {
    state = await readMeshMirrorState(c.env.DB);
  } catch (err) {
    console.error("[mesh] reading the mirror state failed:", err);
    setAttribution(c, UNREADABLE_STATE, meshMirrorFreshness(UNREADABLE_STATE, new Date()));
    return { failed: err };
  }
  const freshness = meshMirrorFreshness(state, new Date());
  setAttribution(c, state, freshness);
  return { state, freshness };
}

function refuse(
  c: MeshContext,
  status: 400 | 503,
  body: MeshErrorWire,
  extra: Record<string, string> = {},
): Response {
  c.header("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(extra)) c.header(name, value);
  return c.json(body, status);
}

const invalid = (c: MeshContext, message: string) =>
  refuse(c, 400, { error: "invalid_request", message });

const unavailable = (
  c: MeshContext,
  message = "The MeSH mirror holds no served release yet.",
  retryAfterSeconds = MESH_RETRY_AFTER_SECONDS,
) =>
  refuse(
    c,
    503,
    { error: "mirror_unavailable", message },
    { "Retry-After": String(retryAfterSeconds) },
  );

/**
 * A database error. A transient D1 condition (an export, a reset, an overload) carries the D1
 * guard's `Retry-After` for its cause and no reason of its own, so the guard records it as `d1-*`;
 * any other error asks for the empty mirror's wait and is recorded by its exception class.
 */
function unreadable(c: MeshContext, err: unknown): Response {
  const message = "The MeSH mirror cannot be read right now.";
  const cause = classifyD1Error(err);
  if (cause !== null) return unavailable(c, message, d1RetryAfterSeconds(cause));
  return withErrorReason(unavailable(c, message), exceptionReason(err));
}

/** Characters, not UTF-16 units. */
const charLength = (s: string) => Array.from(s).length;

type ParsedLookup =
  | { ok: true; label: string; match: MeshLookupMatch; limit: number; year: string | undefined }
  | { ok: false; message: string };

function parseLookupQuery(c: MeshContext): ParsedLookup {
  const rawLabel = c.req.query("label");
  if (rawLabel === undefined) return { ok: false, message: "label is required." };
  const label = rawLabel.trim();
  if (label === "") return { ok: false, message: "label is empty." };
  if (charLength(label) > MESH_LOOKUP_LABEL_MAX_CHARS) {
    return {
      ok: false,
      message: `label is longer than ${MESH_LOOKUP_LABEL_MAX_CHARS} characters.`,
    };
  }

  const rawMatch = c.req.query("match") ?? "exact";
  const match = MESH_LOOKUP_MATCHES.find((m) => m === rawMatch);
  if (!match) {
    return { ok: false, message: `match must be one of ${MESH_LOOKUP_MATCHES.join(", ")}.` };
  }

  const rawLimit = c.req.query("limit");
  let limit = MESH_LOOKUP_LIMIT_DEFAULT;
  if (rawLimit !== undefined) {
    limit = /^\d+$/.test(rawLimit) ? Number(rawLimit) : Number.NaN;
    if (!(limit >= 1 && limit <= MESH_LOOKUP_LIMIT_MAX)) {
      return {
        ok: false,
        message: `limit must be an integer from 1 to ${MESH_LOOKUP_LIMIT_MAX}.`,
      };
    }
  }

  return { ok: true, label, match, limit, year: c.req.query("year") };
}

meshRoutes.get("/lookup/descriptor", async (c) => {
  const opened = await openMeshAnswer(c);
  const parsed = parseLookupQuery(c);
  if (!parsed.ok) return invalid(c, parsed.message);
  if ("failed" in opened) return unreadable(c, opened.failed);

  const active = opened.state.active;
  if (!active) return unavailable(c);

  const { year } = parsed;
  if (year !== undefined && year !== MESH_LOOKUP_YEAR_CURRENT && year !== String(active.meshYear)) {
    return invalid(
      c,
      `year must be "${MESH_LOOKUP_YEAR_CURRENT}" or ${active.meshYear}, the MeSH year this mirror serves.`,
    );
  }

  let result: MeshSearchResult;
  try {
    result = await searchMeshDescriptors(
      c.env.DB,
      active.generation,
      parsed.label,
      parsed.match,
      parsed.limit,
    );
  } catch (err) {
    // A database error says nothing about MeSH, so it is an unavailable mirror, never a miss.
    console.error("[mesh] the descriptor lookup failed:", err);
    setAttribution(c, UNREADABLE_STATE, meshMirrorFreshness(UNREADABLE_STATE, new Date()));
    return unreadable(c, err);
  }
  if (result.status === "refused") {
    return invalid(
      c,
      `label must be at least ${result.minLength} characters for match=${parsed.match}.`,
    );
  }

  const body: MeshDescriptorHitWire[] = result.descriptors.map((d) => ({
    resource: meshResourceUri(d.ui),
    label: d.label,
  }));
  c.header("Cache-Control", SUCCESS_CACHE_CONTROL);
  return c.json(body, 200);
});

meshRoutes.get("/", async (c) => {
  const opened = await openMeshAnswer(c);
  if ("failed" in opened) return unreadable(c, opened.failed);
  const { state, freshness } = opened;
  const active = state.active;
  const body: MeshServiceWire = {
    service: "NEMAR MeSH mirror",
    acknowledgment: MESH_ACKNOWLEDGMENT,
    terms_url: MESH_TERMS_URL,
    mesh_version: active?.meshYear ?? null,
    source_url: active?.sourceUrl ?? null,
    source_last_modified: active?.sourceLastModified ?? null,
    loaded_at: active?.activatedAt ?? null,
    descriptor_count: active?.descriptorCount ?? null,
    term_count: active?.termCount ?? null,
    freshness: freshness.status,
    ...(freshness.status === "stale" ? { notice: MESH_STALE_NOTICE } : {}),
    endpoints: { lookup_descriptor: LOOKUP_PATH },
  };
  c.header("Cache-Control", SUCCESS_CACHE_CONTROL);
  return c.json(body, 200);
});
