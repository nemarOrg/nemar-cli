/**
 * The reader's facts the metadata checker uses, kept from a Zarr serving index: store paths, group
 * names and channel counts, failure paths and codes, pending paths and reasons. Nothing else of the
 * index (events, units, rates) reaches the checker. Pure: no I/O.
 */

import type { ZarrIndex } from "../contract/zarr-index";
import type { ReaderFacts } from "./types";

/** The checker's view of a parsed index whose bytes hash to `indexSha256`. */
export function readerFactsFromZarrIndex(index: ZarrIndex, indexSha256: string): ReaderFacts {
  return {
    engine: "biosigio",
    engineVersion: index.biosigio_version ?? index.engine_version,
    sourceCommit: index.source_commit,
    indexSha256,
    discovered: index.discovered_count,
    stores: index.stores.map((s) => ({
      path: s.path,
      groups: (s.groups ?? []).map((g) => ({ name: g.name, nChannels: g.n_channels ?? null })),
    })),
    failures: index.failures.map((f) => ({ path: f.path, code: f.code })),
    pending: index.pending.map((p) => ({ path: p.path, reason: p.reason })),
  };
}
