/**
 * The public MeSH lookup's wire shapes and bounds, declared once for the backend route and the
 * OpenAPI document.
 *
 *   GET /mesh/lookup/descriptor?label=&match=&limit=&year=
 *       NLM's own descriptor lookup answer (`https://id.nlm.nih.gov/mesh/lookup/descriptor`), a bare
 *       array of `{ resource, label }` matched over preferred labels only, served from NEMAR's
 *       local mirror of NLM's yearly descriptor file. An NLM client switches by its base URL.
 *   GET /mesh
 *       What the mirror serves: the MeSH version, NLM's file, its freshness and the attribution.
 *
 * Every answer of both routes carries the attribution in `X-MeSH-*` headers and a `Link` to NLM's
 * terms. Pure: zod only.
 */

import { z } from "zod";

/** `match` values, NLM's names; `exact` is the default. */
export const MESH_LOOKUP_MATCHES = ["exact", "contains", "startswith"] as const;
export type MeshLookupMatch = (typeof MESH_LOOKUP_MATCHES)[number];

/** `label` bounds, in characters after trimming. */
export const MESH_LOOKUP_LABEL_MAX_CHARS = 500;

/** `limit` bounds and default. */
export const MESH_LOOKUP_LIMIT_MAX = 50;
export const MESH_LOOKUP_LIMIT_DEFAULT = 10;

/** `year` takes this word, the served release's year, or nothing. */
export const MESH_LOOKUP_YEAR_CURRENT = "current";

/** Seconds a client is asked to wait before retrying an empty mirror. */
export const MESH_RETRY_AFTER_SECONDS = 3600;

export const meshDescriptorHitSchema = z.object({
  resource: z.string().describe('NLM\'s resource URI, e.g. "http://id.nlm.nih.gov/mesh/D004569".'),
  label: z.string().describe("The descriptor's preferred label, as NLM writes it."),
});

export const meshLookupResponseSchema = z.array(meshDescriptorHitSchema);

export const MESH_ERROR_WORDS = ["invalid_request", "mirror_unavailable"] as const;

export const meshErrorSchema = z.object({
  error: z.enum(MESH_ERROR_WORDS),
  message: z.string().describe("Which parameter was refused and why, or why nothing is served."),
});

export const meshServiceSchema = z.object({
  service: z.literal("NEMAR MeSH mirror"),
  acknowledgment: z.string(),
  terms_url: z.string(),
  mesh_version: z.number().int().nullable().describe("The served release's MeSH year."),
  source_url: z.string().nullable().describe("NLM's descriptor file the release was loaded from."),
  source_last_modified: z.string().nullable().describe("NLM's Last-Modified for that file."),
  loaded_at: z.string().nullable().describe("When the release began to be served (ISO 8601)."),
  descriptor_count: z.number().int().nullable(),
  term_count: z.number().int().nullable(),
  freshness: z.enum(["current", "stale", "empty"]),
  notice: z.string().optional().describe("Present only when `freshness` is `stale`."),
  endpoints: z.object({ lookup_descriptor: z.literal("/mesh/lookup/descriptor") }),
});

export type MeshDescriptorHitWire = z.infer<typeof meshDescriptorHitSchema>;
export type MeshErrorWire = z.infer<typeof meshErrorSchema>;
export type MeshServiceWire = z.infer<typeof meshServiceSchema>;
