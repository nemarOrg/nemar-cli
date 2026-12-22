/**
 * What has to hold before a promoted dataset's staged copy may be deleted (ADR 0194, #3323): the questions,
 * and the one function that deletes. `staged-cleanup.ts` asks them every day, and
 * `scripts/prepublish-purge.ts` when the owner ends the grace period of one dataset early, so the two cannot
 * come to differ.
 *
 * OF THE DATASET ({@link whyNotDeletable}, {@link recordedPlace}): its row says `public`, its promotion
 * finished 14 days ago, the look for late files is done and kept nothing, and origin's git-annex branch
 * sends its clones to the public root.
 *
 * OF EACH FILE ({@link whyKept}): its public counterpart is there and answers for it. An `archives/` zip needs
 * none, because a promotion never copies one. A file that nothing answers for stays.
 *
 * Every question is asked anew when it is needed, and an answer that is missing or cannot be read is an error
 * or a "no", never a "yes". Messages carry no key.
 */

import {
  type StagedRoot,
  type StorageRoot,
  annexMarkerKey,
  archivesPrefix,
  assertUnderStagedRoot,
  objectsPrefix,
  parseStorageLocation,
} from "../../../shared/storage-location.js";
import { type AnnexedDataset, checkPublicPlace } from "./annex-repoint.js";
import { hasDataFiles, listRange, matchesKey, sameBytes, sameMd5 } from "./promotion-copy.js";
import {
  type ListedObject,
  type S3Io,
  headObject,
  hideObject,
  listObjectsAfter,
  readSmallObject,
} from "./s3-object-copy.js";
import { isArchivalLock } from "./s3.js";

/** How long a staged copy is kept after its promotion, as a modifier of D1's `datetime`. */
export const GRACE_PERIOD = "-14 days";

/** Both ends of the promotion that is over: `promotionRoots`. */
export interface PromotedRoots {
  source: StagedRoot;
  destination: StorageRoot;
}

// --- Of the dataset ---------------------------------------------------------------------------------

/** A dataset's row and its promotion's, as {@link standingSql} reads them. */
export interface Standing {
  storage_location: string;
  github_repo: string | null;
  finished_at: string | null;
  /** 1 when the grace period is over; null when the promotion has not finished. */
  grace_over: number | null;
  late_checked_at: string | null;
  late_kept: string | null;
}

/**
 * The query for {@link Standing}. `id` is what it compares the dataset's id with: a placeholder, or the id
 * itself, quoted, for a reader that takes no parameters (it is letters and digits by its shape).
 */
export const standingSql = (id: string): string =>
  `SELECT d.storage_location, d.github_repo, p.finished_at, p.finished_at <= datetime('now', '${GRACE_PERIOD}') AS grace_over, p.late_checked_at, p.late_kept FROM datasets d JOIN dataset_promotions p ON p.dataset_id = d.dataset_id WHERE d.dataset_id = ${id}`;

/**
 * Why nothing of the staged copy may be deleted now, or null. `early` leaves out the 14 days and nothing
 * else. A location this code does not know throws.
 */
export function whyNotDeletable(standing: Standing | null, early = false): string | null {
  if (standing === null) return "it has no record of a promotion";
  const location = parseStorageLocation(standing.storage_location);
  if (location !== "public") {
    return `its row says that it is stored at "${location}", so the staged copy is the dataset itself`;
  }
  if (standing.finished_at === null) return "its promotion is not recorded as finished";
  if (!early && standing.grace_over !== 1) return "its promotion finished less than 14 days ago";
  if (standing.late_checked_at === null) {
    return "the look for files that arrived late has not finished";
  }
  if (standing.late_kept !== null) return "staged files wait for an administrator's decision";
  return null;
}

/** The end of the promotion, in milliseconds. D1 records whole seconds, so it lies within the next one. */
export function finishedAtMs(standing: Standing): number {
  const at = Date.parse(`${(standing.finished_at ?? "").replace(" ", "T")}Z`);
  if (Number.isNaN(at)) throw new Error("the end of the promotion could not be read");
  return at;
}

/** The dataset as origin's git-annex branch has to know it, by the marker at the PUBLIC root. */
export async function promotedDataset(
  io: S3Io,
  roots: PromotedRoots,
  datasetId: string,
): Promise<AnnexedDataset> {
  return {
    datasetId,
    uuid: (await readSmallObject(io, annexMarkerKey(roots.destination)))?.trim() ?? null,
    hasObjects:
      (await hasDataFiles(io, roots.destination)) || (await hasDataFiles(io, roots.source)),
  };
}

/**
 * Whether origin's git-annex branch sends clones to the public root. An older CLI, or a push by hand, can
 * have written the staged place back, and then a clone would look for its files where they are about to be
 * deleted. Throws when the branch cannot be read, or records something nobody wrote for this dataset.
 */
export async function recordedPlace(
  repo: string,
  pat: string,
  dataset: AnnexedDataset,
): Promise<"public" | "staged"> {
  return (await checkPublicPlace(repo, pat, dataset)) === "staged" ? "staged" : "public";
}

// --- Of each file -----------------------------------------------------------------------------------

/** What is wrong with the public counterpart of a staged file that stays. */
export type KeptBecause =
  /** There is none. */
  | "missing"
  /** It has other content, and nothing shows that it was written later on purpose. */
  | "differs"
  /** It is a data file without the archival lock. */
  | "unlocked"
  /** It is a data file, and S3 states no checksum that shows it is the right one. */
  | "unverified";

/** A page of the staged copy with the public files of the same names. */
export interface StagedPage {
  objects: ListedObject[];
  /** The public files, by the staged ones' keys. */
  counterparts: Map<string, ListedObject>;
  more: boolean;
}

/** The staged files after `after`, in key order. A listing that fails throws: it is never an empty one. */
export async function stagedPage(
  io: S3Io,
  { source, destination }: PromotedRoots,
  after: string | null,
): Promise<StagedPage> {
  const page = await listObjectsAfter(io, source, after);
  const last = page.objects.at(-1);
  const name = (key: string) => key.slice(source.length);
  const there =
    last === undefined
      ? new Map<string, ListedObject>()
      : await listRange(io, destination, after === null ? null : name(after), name(last.key), "");
  const counterparts = new Map<string, ListedObject>();
  for (const { key } of page.objects) {
    const found = there.get(name(key));
    if (found) counterparts.set(key, found);
  }
  return { objects: page.objects, counterparts, more: page.more };
}

/**
 * Why a staged data file has to stay. Its public one has to carry the archival lock, and S3 has to state a
 * checksum that shows its bytes: the digest in its key, or the same checksum as the staged file's. A
 * promotion copies nothing it cannot compare, so a pair that cannot be compared is not one it left.
 */
async function whyDataFileKept(
  io: S3Io,
  { source, destination }: PromotedRoots,
  staged: ListedObject,
): Promise<KeptBecause | null> {
  const copy = await headObject(io, `${destination}${staged.key.slice(source.length)}`);
  if (copy === null) return "missing";
  if (copy.size !== staged.size) return "differs";
  if (!isArchivalLock(copy.lockMode, copy.lockUntil)) return "unlocked";
  let same = matchesKey(staged.key.slice(objectsPrefix(source).length), copy);
  if (same === null) {
    const original = await headObject(io, staged.key);
    same = original === null ? null : sameBytes(copy, original);
  }
  return same === null ? "unverified" : same ? null : "differs";
}

/**
 * Why a staged file has to stay, or null when it may be deleted. `counterpart` is its public file as just
 * listed; a deleted one is not listed, so it is no counterpart.
 *
 * Outside `objects/` the publication writes files anew, so a public one written after the promotion ended,
 * and after the staged one, counts whatever it holds. Any other has to have the same size and the same
 * bytes; when S3 states nothing to compare, it has to be newer than the staged one, as a copy of it is.
 */
export async function whyKept(
  io: S3Io,
  roots: PromotedRoots,
  finishedAt: number,
  staged: ListedObject,
  counterpart: ListedObject | undefined,
): Promise<KeptBecause | null> {
  const { source, destination } = roots;
  if (staged.key.startsWith(archivesPrefix(source))) return null;
  if (counterpart === undefined) return "missing";
  if (staged.key.startsWith(objectsPrefix(source))) return whyDataFileKept(io, roots, staged);

  const newer = counterpart.lastModified > staged.lastModified;
  // The whole second the row names may still have been before the end.
  if (newer && counterpart.lastModified >= finishedAt + 1000) return null;
  if (counterpart.size !== staged.size) return "differs";
  if (sameMd5(staged, counterpart)) return null;
  const copy = await headObject(io, `${destination}${staged.key.slice(source.length)}`);
  if (copy === null) return "missing";
  const original = await headObject(io, staged.key);
  if (original === null || copy.size !== original.size) return "differs";
  const same = sameBytes(copy, original);
  return same === true || (same === null && newer) ? null : "differs";
}

// --- The delete ---------------------------------------------------------------------------------------

/**
 * Take one staged file out of sight, if it is still the one that was listed; false when it is not. A plain
 * delete: the version stays until the lifecycle rule on `prepublish/` expires it. A key that is not under
 * the staged root throws before any request.
 */
export async function deleteStagedFile(
  io: S3Io,
  root: StagedRoot,
  file: Pick<ListedObject, "key" | "etag">,
): Promise<boolean> {
  assertUnderStagedRoot(root, file.key);
  return hideObject(io, file.key, file.etag);
}
