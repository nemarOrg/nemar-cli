/**
 * Shared CLI output helpers (#907, epic #902).
 *
 * requireAuth is the standard command-entry auth guard. It is a deliberate
 * exception to "lib code never calls process.exit" (import-openneuro.ts
 * predates that rule; new step modules must follow it): it exists
 * precisely to own the guard-and-exit so command actions don't repeat it
 * (it replaced 14 byte-identical inline copies in commands/dataset.ts).
 * Step functions and other lib code must NOT call process.exit — they
 * return discriminated results and the command action owns the exit.
 */

import chalk from "chalk";
import type { Ora } from "ora";
import { requireSignedIn } from "./admin-command.js";
import { errorDetail } from "./api/errors.js";
import { recordStep } from "./debug-log.js";
import type { GetDataResult } from "./git-annex/transfer.js";

/**
 * Exit 1 unless the active account has an API key. The words, and where they go under `--json`,
 * are `requireSignedIn`'s, the one place the CLI says nobody is signed in; this guard only adds
 * the immediate exit its callers rely on. A command with `--json` passes its flag.
 */
export function requireAuth(json?: boolean): void {
  if (!requireSignedIn(json)) process.exit(1);
}

/**
 * Standard step-failure print: fail the spinner with a short title, then the
 * indented red detail line. Byte-compatible with the inline
 * `spinner.fail(title); console.log(chalk.red(\`  \${...}\`))` pattern it
 * replaces (errorDetail yields .message for Errors, String() otherwise).
 * Callers keep any extra remediation lines after this call.
 */
export function printStepFailure(spinner: Ora, title: string, detail: unknown): void {
  spinner.fail(title);
  console.log(chalk.red(`  ${errorDetail(detail)}`));
  // Feeds the "failing step" line of the --debug diagnostic bundle (#1256).
  // No-op when --debug is off.
  recordStep(title);
}

/**
 * Report a push whose current branch reached GitHub while the git-annex branch was refused
 * (`pushToGitHub`'s `warning`) as the failure it is: without that branch no clone can find the
 * data. `rerun` says how the calling command recovers; the rest of the wording is shared by
 * `nemar dataset upload` and `nemar sandbox`, so it is said once, here.
 */
export function printAnnexBranchRefused(spinner: Ora, warning: string, rerun: string): void {
  printStepFailure(spinner, "Main branch pushed, but the git-annex branch was not", warning);
  console.log(
    chalk.yellow(
      `  The S3 copies are not recorded on GitHub yet, so a clone cannot get this data. ${rerun} Do not push the git-annex branch by hand.`,
    ),
  );
}

/**
 * Report the result of a partially-successful data retrieval (#1038).
 *
 * Some NEMAR datasets are imported from upstream archives that no longer hold
 * every file they declare, so a retrieval can legitimately deliver 99.998% of a
 * dataset. That is reported plainly -- what arrived, what did not, and where the
 * authoritative per-file breakdown lives -- rather than presented as a failure.
 * Call only when `result.outcome === "partial"`.
 */
export function printPartialRetrieval(result: GetDataResult): void {
  const { filesDownloaded, filesUnavailable, unavailablePaths } = result;
  console.log(
    chalk.yellow(
      `Downloaded ${filesDownloaded} file(s); ${filesUnavailable} file(s) are not available from the archive.`,
    ),
  );
  for (const path of unavailablePaths) {
    console.log(chalk.dim(`    ${path}`));
  }
  const shown = unavailablePaths.length;
  if (filesUnavailable > shown && shown > 0) {
    console.log(chalk.dim(`    ... and ${filesUnavailable - shown} more`));
  }
  // classifyGetOutcome only reaches "partial" when git-annex showed no
  // credential/permission/connectivity fault, so pointing away from the user's
  // own setup is right. It does not prove every miss is an upstream deletion
  // (a checksum-verification failure would land here too), so this says where
  // the gap is rather than asserting a single cause; the per-file report from
  // epic #999 is the authority on why.
  console.log(chalk.dim("  This is not a problem with your connection or credentials."));
  console.log(chalk.dim("  Per-file detail, including why each file is missing:"));
  console.log(chalk.dim("    .nemar/availability-report.json"));
}

/**
 * The one wording for "this run skipped git-annex checksum verification"
 * (#1523's `--no-verify`). On stderr, deliberately: it is a caveat about how
 * the files were obtained, not download output a script parsing stdout for
 * file lists or counts should have to filter out.
 *
 * `unsizedFiles` (from `GetDataResult`) names files whose key declares no
 * size (a `URL--` key from `addurl --relaxed`, a WORM key, ...), so the size
 * check that backs the "sizes were still checked" claim did not run on them
 * either -- said out loud rather than left for the blanket sentence to paper
 * over, the same way `import-openneuro.ts`'s tree gate counts and reports an
 * unsized key instead of folding it into a reassuring total.
 */
export function printNoVerifyNotice(unsizedFiles = 0): void {
  const sizeCaveat =
    unsizedFiles > 0
      ? ` ${unsizedFiles} of the fetched file(s) declare no size in their key and could be verified by neither hash nor size.`
      : "";
  console.error(
    chalk.yellow(
      `Note: --no-verify skipped checksum verification. Sizes were still checked; file contents were not.${sizeCaveat}`,
    ),
  );
}

/**
 * The per-file detail for every `--no-verify` size mismatch this run found,
 * each already ending in its manual recovery command (`GetDataResult
 * .noVerifyMismatches`). On stderr, same reasoning as `printNoVerifyNotice`.
 *
 * This exists because `printPartialRetrieval`'s generic text -- correct for
 * a file genuinely missing upstream -- points at
 * `.nemar/availability-report.json`, a SERVER-SIDE report this local check
 * never writes. `GetDataResult.error` (the `success: false` arm only) is the
 * other place a mismatch reason can surface, so without this call the common
 * "partial" outcome (most files fine, one corrupted) never shows the reason
 * or the recovery command at all. Call unconditionally after the normal
 * outcome print; it is a no-op when the array is empty.
 */
export function printNoVerifyMismatches(mismatches: string[]): void {
  for (const mismatch of mismatches) {
    console.error(chalk.red(`  ${mismatch}`));
  }
}
