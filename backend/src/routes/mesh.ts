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
 * give, errors included, before anything else can answer.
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
import {
  MESH_ACKNOWLEDGMENT,
  MESH_ATTRIBUTION_HEADER_NAMES,
  MESH_STALE_NOTICE,
  MESH_TERMS_URL,
  meshAttributionHeaders,
} from "../services/mesh/attribution";
import { meshResourceUri } from "../services/mesh/constants";
import { searchMeshDescriptors } from "../services/mesh/lookup";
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

/**
 * Read the mirror's state once, judge its freshness at this request's wall-clock time, and set
 * the attribution and open CORS headers on the context, so every answer built from it carries
 * them. They go on the context rather than on the returned response: Hono copies the context's
 * headers over a returned response's, so a header set only on the response would lose to the one
 * the global CORS middleware already put there.
 */
async function openMeshAnswer(
  c: MeshContext,
): Promise<{ state: MeshMirrorState; freshness: MeshFreshness }> {
  const state = await readMeshMirrorState(c.env.DB);
  const freshness = meshMirrorFreshness(state, new Date());
  for (const [name, value] of Object.entries(meshAttributionHeaders(state, freshness))) {
    c.header(name, value);
  }
  // Anyone may read MeSH from any page; nothing here depends on who asks.
  c.header("Access-Control-Allow-Origin", "*");
  // The global middleware's own exposed headers are kept, and the attribution's added to them.
  const exposed = c.res.headers.get("Access-Control-Expose-Headers");
  c.header(
    "Access-Control-Expose-Headers",
    [exposed, ...MESH_ATTRIBUTION_HEADER_NAMES].filter(Boolean).join(","),
  );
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

const unavailable = (c: MeshContext) =>
  refuse(
    c,
    503,
    { error: "mirror_unavailable", message: "The MeSH mirror holds no served release yet." },
    { "Retry-After": String(MESH_RETRY_AFTER_SECONDS) },
  );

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
  const { state } = await openMeshAnswer(c);
  const parsed = parseLookupQuery(c);
  if (!parsed.ok) return invalid(c, parsed.message);

  const active = state.active;
  if (!active) return unavailable(c);

  const { year } = parsed;
  if (year !== undefined && year !== MESH_LOOKUP_YEAR_CURRENT && year !== String(active.meshYear)) {
    return invalid(
      c,
      `year must be "${MESH_LOOKUP_YEAR_CURRENT}" or ${active.meshYear}, the MeSH year this mirror serves.`,
    );
  }

  const result = await searchMeshDescriptors(
    c.env.DB,
    active.generation,
    parsed.label,
    parsed.match,
    parsed.limit,
  );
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
  const { state, freshness } = await openMeshAnswer(c);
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
