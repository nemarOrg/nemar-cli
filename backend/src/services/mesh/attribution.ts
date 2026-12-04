/**
 * What every public MeSH answer says about its source, declared once. NLM's terms for MeSH ask
 * that NLM be acknowledged as the source clearly and conspicuously, that nothing implies NLM's
 * endorsement, and that a copy which may not be current says so and names the MeSH version used:
 * https://www.nlm.nih.gov/databases/download/terms_and_conditions_mesh.html
 */

import type { MeshFreshness, MeshMirrorState } from "./store";

export const MESH_ACKNOWLEDGMENT =
  "MeSH data from the U.S. National Library of Medicine (NLM). NLM is the source of these data and has not endorsed NEMAR or this service.";

export const MESH_TERMS_URL =
  "https://www.nlm.nih.gov/databases/download/terms_and_conditions_mesh.html";

export const MESH_STALE_NOTICE =
  "This mirror may not reflect the most current MeSH data available from NLM.";

/** The headers {@link meshAttributionHeaders} may set; a browser may read every one of them. */
export const MESH_ATTRIBUTION_HEADER_NAMES = [
  "X-MeSH-Attribution",
  "X-MeSH-Version",
  "X-MeSH-Source-Last-Modified",
  "X-MeSH-Freshness",
  "X-MeSH-Notice",
  "Link",
] as const;

/**
 * The attribution headers for an answer served from `state` with `freshness`: the
 * acknowledgment, the served release's MeSH year (`none` without one), NLM's Last-Modified for
 * that file when it is known, the freshness verdict, the stale notice only when stale, and the
 * terms as the `license` link.
 */
export function meshAttributionHeaders(
  state: MeshMirrorState,
  freshness: MeshFreshness,
): Record<string, string> {
  const active = state.active;
  const headers: Record<string, string> = {
    "X-MeSH-Attribution": MESH_ACKNOWLEDGMENT,
    "X-MeSH-Version": active ? String(active.meshYear) : "none",
    "X-MeSH-Freshness": freshness.status,
    Link: `<${MESH_TERMS_URL}>; rel="license"`,
  };
  if (active?.sourceLastModified) {
    headers["X-MeSH-Source-Last-Modified"] = active.sourceLastModified;
  }
  if (freshness.status === "stale") headers["X-MeSH-Notice"] = MESH_STALE_NOTICE;
  return headers;
}
