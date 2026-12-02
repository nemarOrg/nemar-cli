/**
 * The README of a dataset, as BIDS allows it to be named: one list, for every place that has to
 * pick which file is the README (ADR 0102, section 3).
 *
 * The submission gate reads the first present one for its ethics rule, the anonymity sweep puts
 * all four among the files it reads first, the publication review shows the first present one to
 * its model, and the enrichment pipeline reads the first present one for its model and its
 * catalog `readme` field. They used different orders and lists before this list existed, so a
 * dataset with two README forms could have one README for the gate and another for the review, and
 * a dataset whose only README is `.rst` or `.txt` was never enriched.
 *
 * The format makes no difference to any of them: a `.rst` or `.txt` README is read as text like
 * the others. The reindex and the webhook's trigger list use it too (#1754), and the
 * orchestrator's `update_readme` step picks a badge source by its own rule
 * (`PUBLISH_README_ORDER` in `shared/standard-edits/readme.ts`).
 *
 * Two lookups, for two kinds of caller. Those that READ a file by a name they choose (the gate,
 * the sweep, the review and license inputs, the CLI) loop over {@link README_CANDIDATES} and ask
 * for each exact path, so they only ever find the exact case; {@link firstReadme} is that rule
 * over a listing. Those that are handed a LISTING or a pushed path (enrichment, the reindex, the
 * webhook) use {@link findReadmePath} and {@link isReadmePath}, which also accept a differently
 * cased name such as `readme.md`, as enrichment always did.
 */

/** The README forms BIDS allows, in the order the first present one is chosen. */
export const README_CANDIDATES = ["README.md", "README", "README.rst", "README.txt"] as const;
export type ReadmeName = (typeof README_CANDIDATES)[number];

/**
 * The first of {@link README_CANDIDATES} present in `paths`, or null. `paths` are root paths
 * compared with their exact case, as git stores them: `readme.md` is not a README here.
 */
export function firstReadme(paths: Iterable<string>): ReadmeName | null {
  const present = new Set(paths);
  for (const name of README_CANDIDATES) if (present.has(name)) return name;
  return null;
}

/**
 * The README among `paths` (root paths, as git stores them), with its path as stored: the first of
 * {@link README_CANDIDATES} present with its exact case, otherwise the first path that equals one
 * of them ignoring case (`readme.md`, `Readme.RST`), candidates in list order. Null when there
 * is none. For callers that hold a listing; a caller that reads by name needs the exact case, and
 * uses {@link firstReadme}.
 */
export function findReadmePath(paths: Iterable<string>): string | null {
  const all = [...paths];
  const exact = firstReadme(all);
  if (exact) return exact;
  for (const name of README_CANDIDATES) {
    const lower = name.toLowerCase();
    const hit = all.find((p) => p.toLowerCase() === lower);
    if (hit !== undefined) return hit;
  }
  return null;
}

/** Whether `path` names a README at the repository root, ignoring case. */
export function isReadmePath(path: string): boolean {
  const lower = path.toLowerCase();
  return README_CANDIDATES.some((name) => name.toLowerCase() === lower);
}
