/**
 * The bounds of the direct pass: the storing of products that went direct (ADR 0175, amendment of 2026-12-26), on a
 * trigger and in an invocation of its own. `runComputeDirectStoringCron` and `syncDerivatives` with the scope `direct`
 * (`compute-derivatives.ts`) work within them, and `directPassWorstCase` counts what they come to.
 *
 * WHY ITS OWN TRIGGER. The 30-minute tick shares one invocation's CPU time and allowances with sixteen other jobs, so
 * it may verify 50 files. The archive is over a million. Here a pass verifies up to 4,000, 96 times a day.
 * MEMORY IS SHARED ALL THE SAME: the 128 MB are an isolate's, and Cloudflare may give the isolate that runs a pass other
 * invocations at the same time, requests to the API among them. So a pass is held well under it by the bounds of
 * `compute-direct-verify.ts`, and what is left for the others is to be measured beside real traffic.
 *
 * WHICH STAMPS A PASS LOOKS AT. Most passes look at the pipeline jobs that ended in the last `DIRECT_RECENT_HOURS`
 * hours, by the index of the jobs with results: four rows of D1 a job. A stamp that window has passed over (its dataset
 * came to qualify later, a stopped trigger, more work than the passes could take) is found by a scan of every stamp.
 * One starts every hour (`isFullDirectPass`), and while it has more than a page to look at, every pass goes on with it
 * from where the last one stopped (`DIRECT_SCAN_AUDIT_ACTION`): so with U undecided stamps each is looked at within
 * U / `DIRECT_PASS_STAMPS` passes of the scan's start, rounded up, whatever became of the others. A manual direct pass
 * takes the same turns. No scheduled direct pass counts the stamps that still wait for their addresses.
 */

/** Every 15 minutes, on minutes no other trigger has. Production's only. */
export const DIRECT_STORE_CRON = "12,27,42,57 * * * *";

/** The files a pass verifies at most. */
export const DIRECT_PASS_FILES = 4000;

/** The rows a pass works on at most, the one that has waited longest first. */
export const DIRECT_PASS_ROWS = 20;

/** The stamps a pass keys at most. */
export const DIRECT_PASS_STAMPS = 10;

/**
 * The requests a pass makes for files and listings at most, and those it may send again besides. ADR 0195 saw about one
 * unanswered request in 5,000.
 */
export const DIRECT_PASS_REQUESTS = 4200;
export const DIRECT_PASS_RETRIES = 300;

/** The groups of files a pass verifies at most: each is one write to D1. */
export const DIRECT_PASS_GROUPS = 40;

/**
 * When a pass starts no other stamp, row or group, in milliseconds from its start. The next one starts after 15 minutes,
 * and a scheduled invocation lives that long at most, so passes do not overlap; two that do are harmless.
 */
export const DIRECT_PASS_WORK_MS = 150_000;

/** How long after its job ended a stamp is looked for by the passes that scan the recent jobs only. */
export const DIRECT_RECENT_HOURS = 6;

/** Whether the pass that starts at `at` starts a scan of every stamp: the first of each hour. */
export function isFullDirectPass(at: Date): boolean {
  return at.getUTCMinutes() < 15;
}

/** What a pass does, in what it costs. */
export interface DirectPassUse {
  stamps: number;
  rows: number;
  groups: number;
  /** Requests for files and listings, and those sent again. */
  requests: number;
  retries: number;
  /** Stored checkpoints resolved. */
  resolved: number;
}

/** What a pass costs. */
export interface PassCost {
  subrequests: number;
  d1: number;
}

/**
 * The most a direct pass that does `use` costs in subrequests, and the D1 queries among them. A batch is one query, as
 * Cloudflare counts it (`lib/invocation-budget.ts`).
 *   the pass: the place of the scan read and kept, the stamps, the rows, the stored checkpoints, the history of the
 *     policy (read once for each of its versions) and, in a manual pass, the count of the stamps that wait: 7, all D1;
 *   a stamp: 6 in D1 (the policy's version twice, the insert, the key's holder, the dataset, the skip) and 11 besides
 *     (its declaration, specification, table, record, manifest of 2 and per-store file, the product list, the release's
 *     manifest twice, and one to spare as `derivativeTickWorstCase` counts it);
 *   a row: 4 in D1 (its turn, the policy's version, the dataset's version, its end) and 9 besides (its list, or for a
 *     row keyed with none its declaration and its manifest, 3; one request that asks whether the store answers; the
 *     release's manifest, the record, two descriptions and the list's delete);
 *   a group: the count of its files, D1;
 *   a stored checkpoint: 2 in D1, a read and a batch.
 */
export function directPassCost(use: DirectPassUse): PassCost {
  const d1 = 7 + 6 * use.stamps + 4 * use.rows + use.groups + 2 * use.resolved;
  return { subrequests: d1 + 11 * use.stamps + 9 * use.rows + use.requests + use.retries, d1 };
}

/** The cost of a pass at every one of its bounds: 5,037 subrequests, 247 of them D1 queries. */
export function directPassWorstCase(): PassCost {
  return directPassCost({
    stamps: DIRECT_PASS_STAMPS,
    rows: DIRECT_PASS_ROWS,
    groups: DIRECT_PASS_GROUPS,
    requests: DIRECT_PASS_REQUESTS,
    retries: DIRECT_PASS_RETRIES,
    resolved: DIRECT_PASS_STAMPS + DIRECT_PASS_ROWS,
  });
}
