/**
 * Live MeSH lookups against NLM's MeSH RDF API and EBI's OLS4.
 *
 * Each lookup answers one of three things: the term was found, the source says it does not exist,
 * or the source could not answer. The third is kept apart from the second on purpose: a caller that
 * reads "NLM was down" as "no such descriptor" strips a correct MeSH tag, and NLM resets
 * connections often enough that this happened in production.
 */

export type MeshLiveResult =
  | { status: "found"; label: string; uri: string; matched: "label" | "synonym" | "contains" }
  | { status: "not_found" }
  | { status: "unavailable"; reason: string; outage: boolean };

export interface MeshLiveOptions {
  /** Origin of the service; a trailing slash is tolerated. */
  baseUrl?: string;
  timeoutMs?: number;
}

export const MESH_NLM_DEFAULT_BASE = "https://id.nlm.nih.gov";
export const MESH_OLS_DEFAULT_BASE = "https://www.ebi.ac.uk/ols4";
export const MESH_LOOKUP_TIMEOUT_MS = 10_000;

const USER_AGENT = "NEMAR-MeSH/1.0 (+https://nemar.org)";
const MESH_DESCRIPTOR_IRI = /^http:\/\/id\.nlm\.nih\.gov\/mesh\/D\d+$/;

type Unavailable = Extract<MeshLiveResult, { status: "unavailable" }>;

/**
 * The base URL to call: the configured one without trailing slashes, or the default when it is
 * unset or empty. An empty binding is treated as unset because `MESH_NLM_BASE_URL = ""` would
 * otherwise send every lookup to a relative path, which fails as an outage on every run.
 */
export function resolveMeshBase(configured: string | undefined, fallback: string): string {
  const trimmed = (configured ?? "").trim().replace(/\/+$/, "");
  return trimmed === "" ? fallback : trimmed;
}

/**
 * GET a URL and parse its JSON body, or say why that could not be done.
 * A 4xx other than 429 is a refusal of this one request, not an outage of the source, so later
 * keywords may still be asked.
 */
async function fetchJson(
  url: string,
  timeoutMs: number,
): Promise<{ ok: true; body: unknown } | Unavailable> {
  try {
    const resp = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      // Drain the body so the connection is released.
      await resp.body?.cancel().catch(() => {});
      const outage = resp.status >= 500 || resp.status === 429;
      return { status: "unavailable", reason: `HTTP ${resp.status}`, outage };
    }
    const text = await resp.text();
    try {
      return { ok: true, body: JSON.parse(text) as unknown };
    } catch {
      return { status: "unavailable", reason: "response is not JSON", outage: true };
    }
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return { status: "unavailable", reason: "timeout", outage: true };
    }
    return {
      status: "unavailable",
      reason: `network error: ${err instanceof Error ? err.message : String(err)}`,
      outage: true,
    };
  }
}

async function queryNlm(
  term: string,
  match: "exact" | "contains",
  base: string,
  timeoutMs: number,
): Promise<MeshLiveResult> {
  const url = `${base}/mesh/lookup/descriptor?label=${encodeURIComponent(term)}&match=${match}&limit=1`;
  const got = await fetchJson(url, timeoutMs);
  if (!("ok" in got)) return got;
  const body = got.body;
  if (!Array.isArray(body)) {
    return { status: "unavailable", reason: "unexpected response shape", outage: true };
  }
  if (body.length === 0) return { status: "not_found" };
  const first = body[0] as { resource?: unknown; label?: unknown } | null;
  if (!first || typeof first.resource !== "string" || typeof first.label !== "string") {
    return { status: "unavailable", reason: "unexpected response shape", outage: true };
  }
  return {
    status: "found",
    label: first.label,
    uri: first.resource,
    matched: match === "exact" ? "label" : "contains",
  };
}

/**
 * Look a term up in NLM's MeSH descriptor index: an exact label match first, then a contains match.
 * The contains query is asked only after the exact one says "not found"; an exact query that could
 * not be answered is returned as is.
 */
export async function lookupNlm(term: string, opts: MeshLiveOptions = {}): Promise<MeshLiveResult> {
  const base = resolveMeshBase(opts.baseUrl, MESH_NLM_DEFAULT_BASE);
  const timeoutMs = opts.timeoutMs ?? MESH_LOOKUP_TIMEOUT_MS;
  const exact = await queryNlm(term, "exact", base, timeoutMs);
  if (exact.status !== "not_found") return exact;
  return queryNlm(term, "contains", base, timeoutMs);
}

/**
 * Look a term up in OLS4's copy of MeSH, which also matches synonyms (entry terms).
 * Only current descriptors count: an obsolete entry or a non-descriptor IRI (a qualifier, a
 * supplementary concept) is skipped.
 */
export async function lookupOls(term: string, opts: MeshLiveOptions = {}): Promise<MeshLiveResult> {
  const base = resolveMeshBase(opts.baseUrl, MESH_OLS_DEFAULT_BASE);
  const timeoutMs = opts.timeoutMs ?? MESH_LOOKUP_TIMEOUT_MS;
  const url = `${base}/api/search?q=${encodeURIComponent(term)}&ontology=mesh&exact=true&rows=10&fieldList=iri,label,is_obsolete`;
  const got = await fetchJson(url, timeoutMs);
  if (!("ok" in got)) return got;
  const docs = (got.body as { response?: { docs?: unknown } } | null)?.response?.docs;
  if (!Array.isArray(docs)) {
    return { status: "unavailable", reason: "unexpected response shape", outage: true };
  }
  for (const raw of docs) {
    const doc = raw as { iri?: unknown; label?: unknown; is_obsolete?: unknown } | null;
    if (!doc || typeof doc.iri !== "string" || typeof doc.label !== "string") continue;
    if (!MESH_DESCRIPTOR_IRI.test(doc.iri) || doc.is_obsolete === true) continue;
    return {
      status: "found",
      label: doc.label,
      uri: doc.iri,
      matched: doc.label.toLowerCase() === term.toLowerCase() ? "label" : "synonym",
    };
  }
  return { status: "not_found" };
}
