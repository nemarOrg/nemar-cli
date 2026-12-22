/**
 * Tell every clone where a promoted dataset's files are: the new `fileprefix` of `nemar-s3` on origin's
 * git-annex branch (ADR 0194, decision 4). The location log names a remote and not a path, so this one line
 * moves the whole dataset; `shared/annex-remote-log.ts` says how it is written.
 */

import { type RemoteMove, moveRecordedRemote } from "../../../shared/annex-remote-log.js";
import { publicStorageRoot } from "../../../shared/storage-location.js";
import { branchExists, commitFilesAsTreeWithOutcome, getFileContent } from "./github/contents.js";

const REMOTE_NAME = "nemar-s3";
const BRANCH = "git-annex";

/** The branch records something that a promotion must not change. A person has to look. */
export class AnnexRepointRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "AnnexRepointRefused";
  }
}

/**
 * Record the public root for `nemar-s3` on origin's git-annex branch, unless it is there already. `uuid` is
 * what the bucket's marker holds, null when there is none. A dataset without data files may have no branch,
 * or one that names no such remote; for any other, both have to agree with the marker.
 *
 * The line is computed from the commit each attempt builds on, so a push that lands meanwhile is kept.
 */
export async function recordPublicPlace(
  repo: string,
  pat: string,
  dataset: { datasetId: string; uuid: string | null; hasObjects: boolean },
): Promise<"moved" | "current" | "nothing"> {
  if (!(await branchExists(repo, BRANCH, pat))) {
    if (!dataset.hasObjects) return "nothing";
    throw new AnnexRepointRefused("the repository has data files and no git-annex branch");
  }
  let outcome: Exclude<RemoteMove["kind"], "refused"> = "none";
  await commitFilesAsTreeWithOutcome(
    repo,
    BRANCH,
    async (base) => {
      const log = (await getFileContent(repo, "remote.log", pat, base)) ?? "";
      const move = moveRecordedRemote(
        log,
        REMOTE_NAME,
        dataset.uuid ?? "",
        publicStorageRoot(dataset.datasetId),
        Math.floor(Date.now() / 1000),
      );
      if (move.kind === "refused") {
        throw new AnnexRepointRefused(`the git-annex branch ${move.reason}`);
      }
      if (move.kind === "none" && dataset.hasObjects) {
        throw new AnnexRepointRefused(`the git-annex branch names no remote ${REMOTE_NAME}`);
      }
      outcome = move.kind;
      return move.kind === "moved" ? [{ path: "remote.log", content: move.log }] : [];
    },
    "Record where the data files are stored now",
    pat,
  );
  return outcome === "none" ? "nothing" : outcome;
}
