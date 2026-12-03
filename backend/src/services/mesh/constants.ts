/**
 * Fixed values of the local MeSH mirror: where NLM publishes the yearly descriptor file, the
 * resource form a descriptor is identified by, and the floors a loaded file must reach before it
 * is served.
 */

/**
 * NLM's resource form of a descriptor (`http://`, as NLM's own lookup answers it). It is the
 * `value_uri` written into a dataset's keywords and the `resource` the public lookup returns, so
 * it must match NLM byte for byte.
 */
export const MESH_RESOURCE_BASE = "http://id.nlm.nih.gov/mesh/";

/** The resource URI of descriptor `ui` (for example `D004569`). */
export function meshResourceUri(ui: string): string {
  return `${MESH_RESOURCE_BASE}${ui}`;
}

/** Directory of NLM's yearly MeSH XML files (`desc<year>.gz` and friends). */
export const NLM_MESH_DOWNLOAD_BASE =
  "https://nlmpubs.nlm.nih.gov/projects/mesh/MESH_FILES/xmlmesh";

/** URL of the gzip-compressed descriptor file for `year` under `base`. */
export function meshDescriptorFileUrl(base: string, year: number): string {
  return `${base.replace(/\/+$/, "")}/desc${year}.gz`;
}

/**
 * The least a loaded generation must hold before it may replace what is served. desc2026
 * (measured 2026-12-03) holds 31,110 descriptors and 267,023 terms, so the absolute floors sit
 * roughly 20% and 25% below a real file, low enough for a normal year-to-year change and high
 * enough to refuse a file cut short or a different file served under the same name. The share
 * floor refuses a load that lost more than a tenth of the descriptors the active release holds.
 */
export const MESH_ACTIVATION_FLOORS = {
  minDescriptors: 25_000,
  minTerms: 200_000,
  minShareOfActive: 0.9,
} as const;

export interface MeshActivationFloors {
  minDescriptors: number;
  minTerms: number;
  minShareOfActive: number;
}
