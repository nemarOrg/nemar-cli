/**
 * Upload pipeline: finalize steps (metadata write, save, push, CI deploy,
 * success output). All gated by the persisted upload-progress steps.
 *
 * Moved verbatim from the upload action in commands/dataset.ts (#907,
 * epic #902); the only intentional changes are import paths, the
 * step-function wrappers (process.exit -> return FAIL; the command
 * sequencer owns exits), printStepFailure at the save/push failure sites,
 * and the `uploadProgress` -> `progress` parameter rename.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import chalk from "chalk";
import ora from "ora";
import {
  NEMAR_BIDSIGNORE_ENTRY,
  withBidsignoreEntry,
} from "../../../shared/standard-edits/bidsignore.js";
import { addCi } from "../api/admin.js";
import type { NemarMetadataPayload } from "../api/datasets.js";
import { ApiError, errorDetail } from "../api/errors.js";
import { printStepFailure } from "../cli-output.js";
import { updateLastUpload } from "../dataset-config.js";
import { displayNames } from "../display-name.js";
import { type SkipContentCheckEntry, pushToGitHub, saveDataset } from "../git-annex/clone-push.js";
import { shouldAnnex } from "../git-annex/policy.js";
import type { ExpectedRemotes } from "../git-annex/remote-verify.js";
import { runCommand } from "../git-annex/run-command.js";
import {
  type UploadProgress,
  clearStepCompleted,
  isStepCompleted,
  markStepCompleted,
  retainTrackingAfterSuccess,
  writeUploadProgress,
} from "../upload-progress.js";
import { describeInactivityDuration, persistSpinnerWarning } from "./inactivity.js";
import { listAnnexedPaths, listPendingAtRemote } from "./transfer.js";
import { type DatasetInfo, FAIL, type Step, ok } from "./types.js";

/** Step 10b: Write .nemar/metadata.json if missing and update .bidsignore (gated, warn-only). */
export function writeNemarMetadata(
  absolutePath: string,
  coAuthorEnrichment: NemarMetadataPayload | undefined,
  progress: UploadProgress,
): void {
  // (.nemar/metadata.json is already written at Step 4b; this just updates bidsignore)
  if (!isStepCompleted(progress, "metadata_write")) {
    if (coAuthorEnrichment) {
      try {
        // Write .nemar/metadata.json if not already on disk (e.g. old CLI resume)
        const nemarMetaDir = resolve(absolutePath, ".nemar");
        const nemarMetaPath = resolve(nemarMetaDir, "metadata.json");
        if (!existsSync(nemarMetaPath)) {
          if (!existsSync(nemarMetaDir)) {
            mkdirSync(nemarMetaDir, { recursive: true });
          }
          writeFileSync(nemarMetaPath, JSON.stringify(coAuthorEnrichment, null, 2));
        }

        // Ensure .bidsignore includes .nemar/ directory
        const bidsignorePath = resolve(absolutePath, ".bidsignore");
        let bidsignoreContent = "";
        if (existsSync(bidsignorePath)) {
          bidsignoreContent = readFileSync(bidsignorePath, "utf-8");
        }
        const bidsignore = withBidsignoreEntry(bidsignoreContent, NEMAR_BIDSIGNORE_ENTRY);
        if (bidsignore.changed) writeFileSync(bidsignorePath, bidsignore.content);
        console.log(chalk.dim("  Updated .bidsignore for NEMAR metadata"));
      } catch (writeErr) {
        console.log(
          chalk.yellow(`  Warning: Could not update .bidsignore: ${errorDetail(writeErr)}`),
        );
        console.log(chalk.dim("  Upload will continue without author enrichment."));
      }
    }

    markStepCompleted(progress, "metadata_write");
    writeUploadProgress(absolutePath, progress);
  } else {
    console.log(chalk.dim("  Metadata write already completed (skipping)"));
  }
}

/**
 * Recorded data bytes below which the save step reads every file, as a save without the
 * skip does. The first gate is the sum of every data file's recorded size (an upper bound
 * on the annexed bytes, free to compute); `planSaveSkip` then applies the same figure to
 * the annexed files' recorded sizes.
 *
 * Skipping the re-read (see `saveDataset`) costs a pass over the annexed files to
 * compare their stat and two index rewrites to mark and unmark them, plus, when the
 * S3 step did not hand the annexed set on, a walk of the tree to list them. What it
 * saves is the content of those files streamed through git-annex filter-process.
 * On a small tree the first can outweigh the second: one Ceph run (not reproduced on
 * local disk, where the skip is faster even at 600 files) saved 600 annexed 120 KB
 * files plus 600 JSON files in 33.5 s with the skip against 6.6 s without it. So the
 * skip is taken only when there is real content to avoid reading, and a small tree
 * saves exactly as it would without the skip.
 *
 * The skip DEFERS the re-read, it does not remove it: the entries stay zero-stat, so
 * the first `git status` afterwards re-reads the annexed content once (on local disk,
 * about 0.35 to 0.45 s against 0.01 s at 600 files of 120 KB, and 4 to 7 s against
 * 0.04 s at 10,000 annexed files plus 5,000 JSON files).
 *
 * 1 GiB is a deliberately conservative starting point, not a measured crossover:
 * nm000358 (1.6 TB) is three orders of magnitude above it and the Ceph run
 * (72 MB of annexed data) more than one order below. Re-measure on the target host
 * before moving it.
 */
export const SAVE_SKIP_MIN_BYTES = 1024 ** 3;

/**
 * The annexed files whose content the save may skip re-reading, with the size and
 * mtime recorded for each when it was tracked, or null when the tree is too small
 * to be worth it ({@link SAVE_SKIP_MIN_BYTES}). A path with no recorded mtime (a
 * progress file from before mtimes were kept) cannot be vouched for and is left
 * out, so it is read as before. Pure; exported for unit tests.
 */
export function planSaveSkip(
  progress: UploadProgress,
  annexedPaths: ReadonlySet<string>,
  minBytes: number = SAVE_SKIP_MIN_BYTES,
): SkipContentCheckEntry[] | null {
  const entries: SkipContentCheckEntry[] = [];
  let bytes = 0;
  for (const path of annexedPaths) {
    const recorded = progress.files[path];
    if (!recorded || recorded.mtimeMs === undefined) continue;
    entries.push({ path, size: recorded.size, mtimeMs: recorded.mtimeMs });
    bytes += recorded.size;
  }
  return bytes >= minBytes ? entries : null;
}

/**
 * Leave out of the skip a file that has stopped being data since it was tracked.
 *
 * A 150 KB annexed `.bin` that was then cut to 50 KB is no longer called data, so it
 * drops out of the upload's data list: nothing re-tracks it, and a skip that kept it
 * would fail every save with "changed since the upload plan recorded them" for a file
 * the re-run can never fix. Saved normally it is simply committed as what it now is.
 * A file that is gone, or cannot be read, stays in: the save deals with those itself.
 */
export function dropFilesNoLongerData(
  absolutePath: string,
  entries: SkipContentCheckEntry[],
): SkipContentCheckEntry[] {
  return entries.filter((entry) => {
    try {
      return shouldAnnex(entry.path, statSync(join(absolutePath, entry.path)).size);
    } catch {
      return true;
    }
  });
}

/** Every data file's recorded size: an upper bound on the annexed bytes, free to compute. */
function recordedDataBytes(progress: UploadProgress): number {
  let bytes = 0;
  for (const file of Object.values(progress.files)) bytes += file.size;
  return bytes;
}

function savingInactivityWarning(idleMs: number): string {
  return [
    "Warning: saving dataset changes has produced no stdout or stderr for",
    `${describeInactivityDuration(idleMs)}. git add -A is still running.`,
    "Wait, or interrupt and rerun the upload; the save step will run again.",
  ].join(" ");
}

/**
 * Step 11: Save dataset changes (gated).
 *
 * `annexedPaths` is the set the S3 step already listed (null when it did not run
 * its copy). It is used only to decide what the save may skip re-reading, and only
 * when the data is large enough for that to matter; below the threshold this step
 * does no listing, no stat pass and no index rewrite. `skipMinBytes` exists so a
 * test can reach the large-tree branch without a gigabyte of fixtures.
 *
 * `verifyRemote` names the remote the upload copied to. After the commit the step asks
 * the location log what that remote still lacks and FAILS if anything is annexed but
 * not recorded there: `git add -A` runs git-annex's clean filter, which annexes by
 * size any file the upload plan did not hand to `git annex add` (a name the CLI calls
 * metadata and git-annex's case-sensitive exclusions miss), after the copy has
 * finished. Left alone that is a pointer nothing can resolve. The `s3_upload` stamp is
 * cleared so the re-run copies it. Costs one walk of the location log.
 */
export async function saveDatasetStep(
  absolutePath: string,
  author: { name: string; email: string } | undefined,
  progress: UploadProgress,
  options: {
    annexedPaths?: ReadonlySet<string> | null;
    skipMinBytes?: number;
    verifyRemote?: string;
    /** Internal test threshold; production callers use the 120-second default. */
    inactivityWarningAfterMs?: number;
    /** Test output capture; production uses Ora's default stderr stream. */
    spinnerStream?: NodeJS.WritableStream;
  } = {},
): Promise<Step> {
  if (!isStepCompleted(progress, "dataset_save")) {
    let spinner = ora({
      text: "Saving dataset changes...",
      ...(options.spinnerStream ? { stream: options.spinnerStream } : {}),
    }).start();

    // Annexed files are already staged (by the tracking step) and recorded at the
    // S3 remote; on a large tree `git add -A` must not stream their content through
    // git-annex filter-process again. A failure to list them only costs speed, so it
    // falls back to the plain add.
    const minBytes = options.skipMinBytes ?? SAVE_SKIP_MIN_BYTES;
    let skipContentCheck: SkipContentCheckEntry[] = [];
    if (recordedDataBytes(progress) >= minBytes) {
      let annexed: ReadonlySet<string> | null = options.annexedPaths ?? null;
      if (annexed === null) {
        try {
          annexed = await listAnnexedPaths(absolutePath);
        } catch (listError) {
          console.log(
            chalk.dim(
              `  Could not list annexed files (${errorDetail(listError)}); staging will re-read them`,
            ),
          );
        }
      }
      if (annexed !== null) {
        skipContentCheck = dropFilesNoLongerData(
          absolutePath,
          planSaveSkip(progress, annexed, minBytes) ?? [],
        );
      }
    }
    const saveResult = await saveDataset(absolutePath, "Initial NEMAR dataset upload", author, {
      skipContentCheck,
      onInactivityWarning: (idleMs) => {
        spinner = persistSpinnerWarning(spinner, savingInactivityWarning(idleMs));
      },
      ...(options.inactivityWarningAfterMs === undefined
        ? {}
        : { inactivityWarningAfterMs: options.inactivityWarningAfterMs }),
    });
    if (!saveResult.success) {
      writeUploadProgress(absolutePath, progress);
      printStepFailure(spinner, "Failed to save dataset", saveResult.error);
      console.log();
      console.log(chalk.yellow("Re-run the same command to resume from this step."));
      return FAIL;
    }

    if (options.verifyRemote) {
      let stranded: string[];
      try {
        stranded = await listPendingAtRemote(absolutePath, options.verifyRemote);
      } catch (listError) {
        writeUploadProgress(absolutePath, progress);
        printStepFailure(
          spinner,
          "Could not confirm the saved files are at the S3 remote",
          listError,
        );
        console.log();
        console.log(chalk.yellow("Re-run the same command to resume from this step."));
        return FAIL;
      }
      if (stranded.length > 0) {
        clearStepCompleted(progress, "s3_upload");
        writeUploadProgress(absolutePath, progress);
        const shown = displayNames(stranded.slice(0, 5));
        const more = stranded.length > 5 ? ` (and ${stranded.length - 5} more)` : "";
        printStepFailure(
          spinner,
          "Saved files are not at the S3 remote",
          `${stranded.length} annexed file(s) in the commit are not recorded at the remote: ${shown}${more}. The save itself annexed them, after the upload step had run.`,
        );
        console.log();
        console.log(chalk.yellow("Re-run the same command: it uploads them and saves again."));
        return FAIL;
      }
    }

    spinner.succeed("Dataset changes saved");
    markStepCompleted(progress, "dataset_save");
    writeUploadProgress(absolutePath, progress);
  } else {
    console.log(chalk.dim("  Dataset save already completed (skipping)"));
  }
  return ok();
}

/**
 * Whether the git-annex branch this repository holds is on `origin`, read from the local
 * remote-tracking ref with no network: `pushed` only when `refs/remotes/origin/git-annex` exists
 * and contains the local `git-annex` branch. A push that succeeds leaves the tracking ref there
 * (`pushToGitHub` advances it itself), so a clean upload reads `pushed` afterwards.
 *
 * A git command that fails for any other reason is `error`, never `pushed`: the caller fails
 * the step on it.
 */
async function readBackAnnexBranchPush(
  path: string,
): Promise<{ state: "pushed" | "not-pushed" } | { state: "error"; error: string }> {
  const local = "refs/heads/git-annex";
  const tracking = "refs/remotes/origin/git-annex";
  const failure = (what: string, res: { exitCode: number; stderr: string }) => ({
    state: "error" as const,
    error: `${what} failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`,
  });
  for (const ref of [local, tracking]) {
    // Exit 1 is "no such ref, or one whose file git cannot parse"; either way nothing confirms
    // the push. Any other exit that is not 0 (a ref naming a missing object, say) is an error.
    const exists = await runCommand(["git", "show-ref", "--verify", "--quiet", ref], {
      cwd: path,
    });
    if (exists.exitCode === 1) return { state: "not-pushed" };
    if (exists.exitCode !== 0) return failure(`git show-ref ${ref}`, exists);
  }
  const contained = await runCommand(["git", "merge-base", "--is-ancestor", local, tracking], {
    cwd: path,
  });
  if (contained.exitCode === 0) return { state: "pushed" };
  if (contained.exitCode === 1) return { state: "not-pushed" };
  return failure("git merge-base --is-ancestor", contained);
}

/**
 * Step 12: Push metadata to GitHub (gated). The step is done only when `main` AND the git-annex
 * branch are on GitHub: the objects are in S3 and `main` holds the pointers, but only the
 * git-annex branch says where the objects are, so without it no clone can get the data.
 *
 * `pushToGitHub` reports "main pushed, git-annex branch refused" as `success` with a `warning`.
 * Here that is a failure of the step: nothing is stamped, and a re-run pushes the branch. A
 * recorded `github_push` stamp is trusted only after {@link readBackAnnexBranchPush} confirms it,
 * which also repairs a progress file an older CLI stamped after that warning.
 *
 * The push vouches for an unverified special remote (git-annex 10.20261113 and later, #2675) only
 * when it is in `expectedRemotes`, the `nemar-s3` the S3 step configured in this invocation from
 * the backend's credentials response (`DataStepsResult.expectedRemotes`), or one of NEMAR's
 * pinned defaults. It never takes a bucket from `.nemar/config.json`, which a resumed upload reads
 * and its user can edit.
 */
export async function pushMetadata(
  absolutePath: string,
  progress: UploadProgress,
  expectedRemotes: ExpectedRemotes = {},
): Promise<Step> {
  if (isStepCompleted(progress, "github_push")) {
    const readBack = await readBackAnnexBranchPush(absolutePath);
    if (readBack.state === "error") {
      const spinner = ora("Checking the earlier push to GitHub...").start();
      printStepFailure(
        spinner,
        "Could not confirm that the git-annex branch was pushed",
        readBack.error,
      );
      console.log();
      console.log(chalk.yellow("Re-run the same command to resume from this step."));
      console.log(
        chalk.yellow(
          "If this repeats, run `git update-ref -d refs/remotes/origin/git-annex` in the dataset directory and re-run.",
        ),
      );
      return FAIL;
    }
    if (readBack.state === "not-pushed") {
      console.log(
        chalk.yellow(
          "  The git-annex branch here has changes that are not on GitHub; pushing it now.",
        ),
      );
      clearStepCompleted(progress, "github_push");
    }
  }

  if (!isStepCompleted(progress, "github_push")) {
    const spinner = ora("Pushing metadata to GitHub...").start();

    const githubPushResult = await pushToGitHub(absolutePath, "origin", undefined, {
      expectedRemotes,
    });
    if (!githubPushResult.success) {
      writeUploadProgress(absolutePath, progress);
      printStepFailure(spinner, "Failed to push to GitHub", githubPushResult.error);
      console.log();
      console.log(chalk.yellow("Re-run the same command to resume from this step."));
      return FAIL;
    }

    // Main moved but the git-annex branch did not: the step is not done, so it is not stamped.
    if (githubPushResult.warning) {
      writeUploadProgress(absolutePath, progress);
      printStepFailure(
        spinner,
        "Main branch pushed, but the git-annex branch was not",
        githubPushResult.warning,
      );
      console.log(
        chalk.yellow(
          "  The S3 copies are not recorded on GitHub yet, so a clone cannot get this data. Re-run the same command (nothing is copied again; it pushes the git-annex branch). Do not push the git-annex branch by hand.",
        ),
      );
      return FAIL;
    }

    spinner.succeed("Metadata pushed to GitHub");
    markStepCompleted(progress, "github_push");
    writeUploadProgress(absolutePath, progress);
  } else {
    console.log(chalk.dim("  GitHub push already completed (skipping)"));
  }
  return ok();
}

/**
 * Whether the upload set up BIDS validation CI. `unknown` is a resumed upload
 * whose CI step an earlier run already completed: the progress file records that
 * the step ran, not how it ended.
 */
export type CiOutcome = "configured" | "not-configured" | "unknown";

/** Step 12b: Deploy BIDS validation CI (gated; 403 means an admin will configure it). */
export async function deployCiStep(
  absolutePath: string,
  datasetId: string,
  progress: UploadProgress,
): Promise<CiOutcome> {
  if (!isStepCompleted(progress, "ci_deploy")) {
    const spinner = ora("Setting up BIDS validation CI...").start();
    let outcome: CiOutcome = "configured";
    try {
      await addCi(datasetId);
      spinner.succeed("BIDS validation CI configured");
    } catch (error) {
      outcome = "not-configured";
      if (error instanceof ApiError && error.statusCode === 403) {
        spinner.info("CI workflow will be configured by an admin");
      } else {
        const msg = error instanceof Error ? error.message : String(error);
        spinner.warn(`Could not configure CI: ${msg}`);
        console.log(
          chalk.dim(`  An admin can add it later with: nemar admin dataset ci add ${datasetId}`),
        );
      }
    }

    markStepCompleted(progress, "ci_deploy");
    writeUploadProgress(absolutePath, progress);
    return outcome;
  }
  console.log(chalk.dim("  CI deploy already completed (skipping)"));
  return "unknown";
}

/**
 * What happens after an upload, in the order it has to be done: validation runs
 * on GitHub, then publication is requested. A request made before validation has
 * finished is only recorded, so the order is worth saying. A sandbox (`xx`)
 * dataset cannot be published and is not told to request publication. When the
 * upload could not set up CI, `nemar dataset ci` has nothing to show; the
 * publication request is what sets it up, so that is what the output names.
 */
function printNextSteps(datasetId: string, ci: CiOutcome): void {
  const sandbox = datasetId.startsWith("xx");
  if (ci === "not-configured") {
    if (sandbox) return;
    console.log("BIDS validation is not set up yet.");
    console.log(
      `  CI is set up when you request publication: ${chalk.cyan(`nemar dataset publish request ${datasetId}`)}`,
    );
    console.log();
    return;
  }
  console.log("BIDS validation runs on GitHub after the upload.");
  console.log(`  Check it with: ${chalk.cyan(`nemar dataset ci ${datasetId}`)}`);
  if (!sandbox) {
    console.log(
      `  Once it has passed, request publication: ${chalk.cyan(`nemar dataset publish request ${datasetId}`)}`,
    );
  }
  console.log();
}

/** Step 13: Clear progress, stamp last upload, and print the success summary. */
export function printUploadSuccess(
  absolutePath: string,
  datasetInfo: DatasetInfo,
  ci: CiOutcome = "unknown",
): void {
  // Note: Branch protection is NOT applied here for private datasets.
  // Protection is applied when creating a DOI (admin dataset doi create) or making public.

  // Step 13: Success!
  // #2141: keep the per-file records and the tracking stamp (every other
  // step stamp is dropped), so a re-run with an unchanged file list does not re-track every
  // data file; then update the last upload timestamp.
  retainTrackingAfterSuccess(absolutePath);
  updateLastUpload(absolutePath);

  console.log();
  console.log(chalk.green.bold("Upload complete!"));
  console.log();
  console.log(`  Dataset ID: ${chalk.cyan(datasetInfo.dataset_id)}`);
  console.log(`  GitHub: ${chalk.cyan(datasetInfo.github_url)}`);
  console.log();
  console.log(chalk.dim("To download this dataset:"));
  console.log(chalk.dim(`  nemar dataset download ${datasetInfo.dataset_id}`));
  console.log();
  printNextSteps(datasetInfo.dataset_id, ci);
  console.log(
    chalk.yellow("Note: This dataset is private. Only the owner and designated collaborators can"),
  );
  console.log(
    chalk.yellow("download it, and only through the NEMAR CLI (not direct git-annex commands)."),
  );
  console.log(chalk.yellow("After publishing, the data will be publicly available for everyone."));
}
