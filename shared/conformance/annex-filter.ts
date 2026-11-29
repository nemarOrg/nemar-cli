/**
 * The annex classification of BIDS validator errors (ADR 0146, epic #2524 phase 1a.3), ported from the
 * jq program of the "Check validation result" step of `nemarDatasets/.github`'s
 * `.github/workflows/run-bids-validation.yml` (at commit 1c8c9c8f of that repository), so the conformance
 * record sets apart the same errors the pull request check sets apart.
 *
 * A dataset is validated without its annexed content. Where the validator cannot read an annexed file it
 * sees an EMPTY file, so rules that look inside it fire on nothing, and rules that INHERIT from an empty
 * `.json` sidecar report its keys missing on the data files too. Every error is classified, in this
 * order (the comment of the deployed step, kept here word for word in substance):
 *
 *   skipped     (d) a `SIDECAR_KEY_*` error, at ANY location, when an unreadable annexed `.json` could
 *                   be the sidecar (same or ancestor directory, same suffix): the keys it would supply
 *                   are unknown. First, because the data file itself may be git-tracked or readable.
 *   real        not located on an annex file (and not rule d): kept.
 *   skipped     (a) `FILE_READ` on an annex file: the content could not be read. The location is then
 *                   also treated as unreadable below (the validator carries on with empty content).
 *   annex_real  located on an annex file whose content WAS readable: kept.
 *   skipped     (b) unreadable, and the code is in {@link ANNEX_CONTENT_READ_CODES};
 *               (c) unreadable `.json`/`.tsv`/`.tsv.gz`/`.bval`/`.bvec` (rule INPUTS, so empty means
 *                   every column or key looks missing) and the code is not in
 *                   {@link ANNEX_PATH_ONLY_CODES}.
 *   annex_real  everything else on an annex file: kept, and counted apart.
 *
 * Warnings are not classified (the deployed step reads errors only). test/conformance-annex-filter
 * holds this port to the deployed step's synthetic fixtures, copied with their expected counts.
 *
 * Pure: no I/O.
 */

/**
 * Codes bids-validator raises only from reading a file's bytes or header (jsr:@bids/validator@3.0.2,
 * `src/`), copied verbatim from the deployed step:
 *   NIFTI_HEADER_UNREADABLE      files/nifti.ts loadHeader (readBytes 1024)
 *   AMBIGUOUS_AFFINE             schema/context.ts loadNiftiHeader (parsed header)
 *   INVALID_GZIP                 files/tsv.ts loadHeaderlessTSV (gunzip of .tsv.gz)
 *   INVALID_FILE_ENCODING        files/streams.ts (UTF-8 decode of content)
 *   INVALID_JSON_ENCODING        files/json.ts loadJSON (UTF-8 decode)
 *   JSON_INVALID                 files/json.ts loadJSON (JSON.parse of content)
 *   JSON_NOT_AN_OBJECT           files/json.ts loadJSON (parsed content)
 *   TSV_EMPTY_LINE               files/tsv.ts loadColumns (row scan of content)
 *   TSV_EQUAL_ROWS               files/tsv.ts loadColumns (row scan of content)
 *   TSV_COLUMN_HEADER_DUPLICATE  files/tsv.ts (header row of content)
 * (`FILE_READ`, files/access.ts, is rule a.) `EMPTY_FILE` is path-only: the validator takes an annexed
 * file's size from the annex key, not its bytes.
 */
export const ANNEX_CONTENT_READ_CODES: readonly string[] = Object.freeze([
  "NIFTI_HEADER_UNREADABLE",
  "AMBIGUOUS_AFFINE",
  "INVALID_GZIP",
  "INVALID_FILE_ENCODING",
  "INVALID_JSON_ENCODING",
  "JSON_INVALID",
  "JSON_NOT_AN_OBJECT",
  "TSV_EMPTY_LINE",
  "TSV_EQUAL_ROWS",
  "TSV_COLUMN_HEADER_DUPLICATE",
]);

/**
 * Codes judged from the file path alone, so missing content cannot cause them; they stay real even on
 * unreadable files. Copied verbatim from the deployed step.
 */
export const ANNEX_PATH_ONLY_CODES: readonly string[] = Object.freeze([
  "NOT_INCLUDED",
  "INVALID_LOCATION",
  "FILENAME_MISMATCH",
  "ENTITY_NOT_IN_RULE",
  "ENTITY_WITH_NO_LABEL",
  "MISSING_REQUIRED_ENTITY",
  "DATATYPE_MISMATCH",
  "EXTENSION_MISMATCH",
  "ALL_FILENAME_RULES_HAVE_ISSUES",
  "INVALID_ENTITY_LABEL",
  "CASE_COLLISION",
  "SIDECAR_WITHOUT_DATAFILE",
  "SYMLINK_BROKEN",
  "SYMLINK_CYCLE",
  "SYMLINK_OUT_OF_TREE",
  "SYMLINK_IN_SUBMODULE",
  "EMPTY_FILE",
]);

/** One validator issue as the classifier reads it (the validator's `--json` entry; other keys ignored). */
export interface ValidatorIssue {
  code: string;
  severity: string;
  location?: string | null;
}

export type AnnexClass = "real" | "annex_real" | "skipped";

export type ClassifiedIssue = ValidatorIssue & { annexClass: AnnexClass };

/** The validator output's issue list (`.issues.issues`), or [] when there is none. */
export function validatorIssues(validation: unknown): ValidatorIssue[] {
  const outer = (validation as { issues?: { issues?: unknown } } | null)?.issues;
  const list = outer?.issues;
  return Array.isArray(list) ? (list as ValidatorIssue[]) : [];
}

/** jq `sub("/[^/]*$"; "")`: drop the last `/segment`; a string without `/` is unchanged. */
const dirname = (p: string): string => p.replace(/\/[^/]*$/, "");

/** jq `split("/") | last | split(".")[0] | split("_") | last`: the BIDS suffix of a path. */
function suffix(p: string): string {
  const base = p.split("/").at(-1) ?? "";
  const stem = base.split(".")[0] ?? "";
  return stem.split("_").at(-1) ?? "";
}

const INPUT_FILE = /\.(json|tsv|tsv\.gz|bval|bvec)$/;

/**
 * The error-severity issues of a validator output (its parsed `--json`), each with its class, in the
 * output's order (the jq program's last line). `annexFiles` lists every annex pointer of the tree and `annexUnresolved` the
 * pointers whose content the validator could not read, both as `/`-rooted paths (the collect step's
 * `annex-files.txt` and `annex-unresolved.txt`).
 */
export function classifyIssues(
  validation: unknown,
  annexFiles: readonly string[],
  annexUnresolved: readonly string[],
): ClassifiedIssue[] {
  const issues = validatorIssues(validation);
  const annexed = new Set(annexFiles);
  const contentCodes = new Set(ANNEX_CONTENT_READ_CODES);
  const pathOnly = new Set(ANNEX_PATH_ONLY_CODES);
  // FILE_READ on an annex file: the validator went on with empty content.
  const failed = issues
    .filter((i) => i.severity === "error" && i.code === "FILE_READ")
    .map((i) => i.location)
    .filter((l): l is string => typeof l === "string" && annexed.has(l));
  const unreadable = new Set([...annexUnresolved, ...failed]);
  const inputs = new Set([...unreadable].filter((p) => INPUT_FILE.test(p)));
  const sidecars = [...inputs].filter((p) => p.endsWith(".json"));

  const hasSidecar = (l: string): boolean => {
    const s = suffix(l);
    const d = `${dirname(l)}/`;
    return sidecars.some((j) => j.endsWith(`_${s}.json`) && d.startsWith(`${dirname(j)}/`));
  };

  const classify = (issue: ValidatorIssue): AnnexClass => {
    const l = typeof issue.location === "string" ? issue.location : "";
    const c = issue.code;
    if (c.startsWith("SIDECAR_KEY_") && hasSidecar(l)) return "skipped";
    if (!annexed.has(l)) return "real";
    if (c === "FILE_READ") return "skipped";
    if (!unreadable.has(l)) return "annex_real";
    if (contentCodes.has(c)) return "skipped";
    if (inputs.has(l) && !pathOnly.has(c)) return "skipped";
    return "annex_real";
  };

  return issues
    .filter((i) => i.severity === "error")
    .map((i) => ({ ...i, annexClass: classify(i) }));
}

/** The deployed step's three counts over classified errors (its `expected.env` keys). */
export function annexCounts(classified: readonly { annexClass: AnnexClass }[]): {
  real_errors: number;
  annex_errors: number;
  annex_located_errors: number;
} {
  return {
    real_errors: classified.filter((c) => c.annexClass !== "skipped").length,
    annex_errors: classified.filter((c) => c.annexClass === "skipped").length,
    annex_located_errors: classified.filter((c) => c.annexClass === "annex_real").length,
  };
}
