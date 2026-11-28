/**
 * The BIDS inheritance principle over a git listing (BIDS specification, "The Inheritance
 * Principle"). The first TypeScript implementation in NEMAR: the Worker's other readers take a root
 * sidecar or the nearest one (`backend/src/services/github/bids-tree.ts`,
 * `backend/src/services/zarr-fidelity-sweep.ts`), and the full walk otherwise lives only in the
 * converter.
 *
 * A metadata file applies to a recording when it sits in the recording's folder or an ancestor up to
 * the dataset root, has the suffix and extension asked for, and every entity in its name is in the
 * recording's name with the same value. At most one file applies per folder; two at one folder is
 * `ambiguous_inheritance`. JSON sidecars merge from the root to the nearest, the nearest value winning
 * per key; a table (TSV) does not merge, the nearest one wins. Pure: no I/O.
 */

import { baseName, dirName, entitiesApply, parseBidsName } from "./entities";

/** One indexed metadata file: its path and its parsed name. */
interface IndexedFile {
  path: string;
  entities: Record<string, string>;
  suffix: string;
  extension: string;
}

/** The files of a listing by folder, parsed once. Build it once per listing. */
export type FolderIndex = ReadonlyMap<string, readonly IndexedFile[]>;

/** Index every path that parses as a BIDS name by its folder. */
export function indexFolders(paths: Iterable<string>): FolderIndex {
  const index = new Map<string, IndexedFile[]>();
  for (const path of paths) {
    const parsed = parseBidsName(baseName(path));
    if (parsed === null) continue;
    const folder = dirName(path);
    const list = index.get(folder) ?? [];
    list.push({ path, ...parsed });
    index.set(folder, list);
  }
  for (const list of index.values()) list.sort((a, b) => (a.path < b.path ? -1 : 1));
  return index;
}

/** The folders from the dataset root down to `folder`, root first. */
export function foldersDown(folder: string): string[] {
  if (folder === "") return [""];
  const parts = folder.split("/");
  return ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
}

export interface InheritanceQuery {
  /** The recording's folder (`sub-01/ses-1/eeg`). */
  folder: string;
  /** The recording's entities. */
  entities: Readonly<Record<string, string>>;
  suffix: string;
  extension: string;
  /** Entity keys a file may carry without the recording carrying them (`space` for electrodes). */
  ignore?: readonly string[];
}

export type InheritanceChain =
  | { ok: true; chain: string[] }
  | { ok: false; reason: "ambiguous_inheritance" };

/** The applicable files in one folder. */
function applicableIn(index: FolderIndex, folder: string, q: InheritanceQuery): string[] {
  return (index.get(folder) ?? [])
    .filter(
      (f) =>
        f.suffix === q.suffix &&
        f.extension === q.extension &&
        entitiesApply(f.entities, q.entities, q.ignore),
    )
    .map((f) => f.path);
}

/** Every applicable file, root first; `ambiguous_inheritance` when two apply in one folder. */
export function applicableFiles(index: FolderIndex, q: InheritanceQuery): InheritanceChain {
  const chain: string[] = [];
  for (const folder of foldersDown(q.folder)) {
    const found = applicableIn(index, folder, q);
    if (found.length > 1) return { ok: false, reason: "ambiguous_inheritance" };
    if (found.length === 1) chain.push(found[0]);
  }
  return { ok: true, chain };
}

export type NearestFiles =
  | { ok: true; paths: string[] }
  | { ok: false; reason: "ambiguous_inheritance" };

/**
 * The applicable files of the nearest folder that has any (a table: the nearest wins), or none.
 * With `several`, every applicable file of that folder is returned (electrodes in two spaces);
 * otherwise two in that folder is `ambiguous_inheritance`. Folders above the nearest are not read.
 */
export function nearestFiles(
  index: FolderIndex,
  q: InheritanceQuery,
  several = false,
): NearestFiles {
  const folders = foldersDown(q.folder).reverse();
  for (const folder of folders) {
    const found = applicableIn(index, folder, q);
    if (found.length === 0) continue;
    if (found.length > 1 && !several) return { ok: false, reason: "ambiguous_inheritance" };
    return { ok: true, paths: found };
  }
  return { ok: true, paths: [] };
}

/**
 * Merge parsed sidecars given root first: the nearest value wins per key. Keys are defined, not
 * assigned, so a sidecar key named `__proto__` is an ordinary key and changes no prototype.
 */
export function mergeSidecars(
  chain: readonly Readonly<Record<string, unknown>>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const sidecar of chain) {
    for (const [key, value] of Object.entries(sidecar)) {
      Object.defineProperty(merged, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return merged;
}
