/**
 * Which files the checker reads (`requiredTexts`): the root `dataset_description.json`, the first
 * README by `README_CANDIDATES`, `participants.tsv`, every `*_<datatype>.json`, `*_channels.tsv`,
 * `*_electrodes.tsv` and `*_coordsystem.json` that applies to a recording, and every `*_events.json`
 * (the legacy HED line). Events tables are not read; data files never are. A symlink (an annexed
 * file) or gitlink is never asked for: the checker reads it as unreadable. Pure: no I/O.
 */

import type { TreeEntry } from "../bids/recordings";
import { type ListingIndex, chainsOf, eventsSidecarPaths, indexListing, readmePath } from "./facts";

export { indexListing } from "./facts";

/** Every metadata path the checker consults, whatever its mode, sorted and without repeats. */
export function consultedPaths(listing: ListingIndex): string[] {
  const paths = new Set<string>();
  for (const root of ["dataset_description.json", "participants.tsv", readmePath(listing)]) {
    if (root !== null && listing.byPath.has(root)) paths.add(root);
  }
  for (const recording of listing.recordings) {
    const chains = chainsOf(listing, recording);
    if (chains.sidecar.ok) for (const p of chains.sidecar.chain) paths.add(p);
    for (const nearest of [chains.channels, chains.electrodes, chains.coordsystem]) {
      if (nearest.ok) for (const p of nearest.paths) paths.add(p);
    }
  }
  for (const p of eventsSidecarPaths(listing)) paths.add(p);
  return [...paths].sort();
}

/** The consulted paths the runner fetches: regular files only. */
export function requiredTextsOf(listing: ListingIndex): string[] {
  return consultedPaths(listing).filter((p) => {
    const mode = listing.byPath.get(p)?.mode;
    return mode === "100644" || mode === "100755";
  });
}

/** The paths whose texts the runner fetches for a listing, sorted; it passes exactly these to the checker. */
export function requiredTexts(tree: readonly TreeEntry[]): string[] {
  return requiredTextsOf(indexListing(tree));
}
