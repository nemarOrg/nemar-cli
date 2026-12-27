/**
 * The bounds of the direct pass: the storing of products that went direct (ADR 0175, amendment of 2026-12-26), on a
 * trigger and in an invocation of its own. `runComputeDirectStoringCron` and `syncDerivatives` with the scope `direct`
 * (`compute-derivatives.ts`) work within them, and `directPassWorstCase` counts what they come to.
 *
 * WHY ITS OWN TRIGGER. The 30-minute tick shares one invocation's memory, CPU and allowances with sixteen other jobs, so
 * it may verify 50 files. The archive is over a million. Here a pass verifies up to 4,000, 96 times a day.
 *
 * WHAT A PASS READS IN D1 WHEN THERE IS NOTHING TO DO. Two statements. One reads the rows that are still copying, by
 * their own index: none. The other reads the pipeline jobs that ended in the last `DIRECT_RECENT_HOURS` hours, by the
 * index of the jobs with results, and for each its stamp and whether that has a derivative: four rows a job. A stamp
 * that window has passed over (its dataset came to qualify later, a stopped trigger) is found by the scan of every
 * stamp, which `isFullDirectPass` gives six passes a day, by the daily pass and by a manual sync. No pass counts the
 * stamps that still wait for their addresses.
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

/** The hours between two passes that look at every stamp. */
const FULL_PASS_EVERY_HOURS = 4;

/** Whether the pass that starts at `at` looks at every stamp: the first of every fourth hour (UTC). */
export function isFullDirectPass(at: Date): boolean {
  return at.getUTCHours() % FULL_PASS_EVERY_HOURS === 0 && at.getUTCMinutes() < 15;
}

/** What a pass costs at its worst, from its bounds. */
interface PassCost {
  subrequests: number;
  d1: number;
}

/**
 * The subrequests of one direct pass at its worst, and the D1 queries among them (a batch is one). At the bounds above:
 * 5,044, and 294 in D1, each about half of SUBREQUESTS_PER_INVOCATION and a third of D1_QUERIES_PER_INVOCATION.
 *   the scans: the stamps, the rows, the stored checkpoints, and in a manual pass the count of stamps that wait: 4;
 *   a stamp: 13, and 4 in D1, as `derivativeTickWorstCase` counts them, with its product list;
 *   a row: 11, and 3 in D1: its turn, its list (or, for a row keyed with none, its declaration and its manifest, 3),
 *     one request that asks whether the store answers, the record, the version, two descriptions, the store and the
 *     list's delete; a row that ends for a runner fact takes less, and one that reads nothing gives its turn back (2);
 *   the files and the listings, by the requests each takes (`directRequestsOf`), and the retries;
 *   a group: the count of its files;
 *   a stored checkpoint resolved, up to the stamps and rows of the pass: 5, all in D1.
 */
export function directPassWorstCase(): PassCost {
  const decided = DIRECT_PASS_STAMPS + DIRECT_PASS_ROWS;
  const shared = 4 + DIRECT_PASS_GROUPS + 5 * decided;
  return {
    subrequests:
      shared +
      13 * DIRECT_PASS_STAMPS +
      11 * DIRECT_PASS_ROWS +
      DIRECT_PASS_REQUESTS +
      DIRECT_PASS_RETRIES,
    d1: shared + 4 * DIRECT_PASS_STAMPS + 3 * DIRECT_PASS_ROWS,
  };
}
