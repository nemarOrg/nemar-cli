/**
 * The reduction of a BIDS validator run to the neuroschema 0.7.0 `conformance` document (ADR 0146,
 * epic #2524 phase 1a.3): issue codes with their sub-code, severity and count, the counts by severity,
 * whether it passed, and the validator and BIDS schema versions. Nothing else survives: no location, no
 * message, no file name. Errors the annex filter classifies `skipped` (unreadable annexed content, see
 * `annex-filter.ts`) are left out of the document and counted apart, beside it.
 *
 * The vendored 0.7.0 schema is closed and has no failed state, so a run that cannot be reduced yields
 * no document but a word: `validator_failed` when the validator left no parseable output,
 * `validator_output_unexpected` when the output parsed but holds something outside the shapes kept here
 * (a code, severity or schema version of another form), so nothing unexpected is ever stored.
 *
 * Pure: no I/O. `conformanceInputSha256` uses WebCrypto.
 */

import { checkConformance } from "../contract/quality-checks";
import { type ClassifiedIssue, classifyIssues } from "./annex-filter";

/** The checker that writes the document (its `provenance.checker`). Bump with every rule change here. */
export const CONFORMANCE_CHECKER = { name: "nemar-conformance", version: "1.0.0" } as const;

/** The validator's package name, as the inventory's producer and the document's `provenance.validator`. */
export const CONFORMANCE_VALIDATOR_NAME = "@bids/validator";

/** The most issue entries a document lists (the schema's `maxItems`); the rest are counted as truncated. */
export const CONFORMANCE_MAX_ISSUES = 512;

/** Why a run produced no conformance document. */
export const CONFORMANCE_FAILURES = ["validator_failed", "validator_output_unexpected"] as const;
export type ConformanceFailure = (typeof CONFORMANCE_FAILURES)[number];

/** The vendored schema's code, sub-code and version shapes. */
export const CONFORMANCE_CODE = /^[A-Z][A-Z0-9_]{0,95}$/;
const SUB_CODE = /^[A-Za-z][A-Za-z0-9_-]{0,95}$/;
const SCHEMA_VERSION = /^[0-9A-Za-z._+-]{1,64}$/;
/** The validator version the tool pins: `X.Y.Z` only. */
export const VALIDATOR_VERSION_SHAPE = /^\d+\.\d+\.\d+$/;

export interface ConformanceIssue {
  code: string;
  sub_code: string | null;
  severity: "error" | "warning";
  count: number;
}

/** The neuroschema 0.7.0 `conformance` document, member for member. */
export interface ConformanceDocument {
  level: "dataset";
  provenance: {
    checker: { name: string; version: string };
    item_set_version: null;
    dataset_version: string;
    source_commit: string;
    input_sha256: string;
    validator: { name: string; version: string };
    bids_schema_version: string;
    computed_at: string;
  };
  passed: boolean;
  counts: { error: number; warning: number };
  issues: ConformanceIssue[];
  issues_truncated: number;
}

/** What the closed schema has no member for: the errors set apart as unreadable annexed content. */
export interface ConformanceFacts {
  skipped: { annex_unreadable: number };
}

export interface ReduceInput {
  /** The validator's `--json` output as written, or null when it wrote no file. */
  validationText: string | null;
  /** Every annex pointer of the tree, `/`-rooted (the collect step's `annex-files.txt`). */
  annexFiles: readonly string[];
  /** The pointers whose content the validator could not read (`annex-unresolved.txt`). */
  annexUnresolved: readonly string[];
  validatorVersion: string;
  datasetVersion: string;
  sourceCommit: string;
  computedAt: string;
  inputSha256: string;
}

export type ReduceResult =
  | { ok: true; document: ConformanceDocument; facts: ConformanceFacts }
  | { ok: false; reason: ConformanceFailure };

/** The lines of a newline-delimited annex list (the deployed check's fixtures; empty lines dropped). */
export function listLines(text: string | null): string[] {
  return (text ?? "").split("\n").filter((l) => l.length > 0);
}

/** The entries of a NUL-delimited annex list (what the workflow's collect step writes). */
export function listNul(text: string | null): string[] {
  return (text ?? "").split("\0").filter((l) => l.length > 0);
}

/**
 * The largest document the reduction returns, in UTF-8 bytes of its `JSON.stringify`: the stored
 * record's cap (`QUALITY_DOCUMENT_MAX_BYTES` of shared/contract/quality-records.ts, which imports this
 * module; a test holds the two equal). Past it, more issue entries are left out and counted as truncated.
 */
export const CONFORMANCE_DOCUMENT_MAX_BYTES = 65_536;

/**
 * The digest of what the reduction read: the validator version, its output and the two annex lists. A
 * new validator version, or a changed tree, is a new input and so a new record; the same run posted
 * twice is a duplicate.
 */
export async function conformanceInputSha256(
  input: Pick<
    ReduceInput,
    "validationText" | "annexFiles" | "annexUnresolved" | "validatorVersion"
  >,
): Promise<string> {
  const text = JSON.stringify([
    CONFORMANCE_CHECKER.name,
    input.validatorVersion,
    input.validationText,
    input.annexFiles,
    input.annexUnresolved,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const SEVERITY_ORDER = { error: 0, warning: 1 } as const;

const encoder = new TextEncoder();

/** Code-unit order, the same on every runtime (no locale). */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Reduce one validator run. Never throws. */
export function reduceValidatorOutput(input: ReduceInput): ReduceResult {
  if (input.validationText === null || input.validationText.trim() === "") {
    return { ok: false, reason: "validator_failed" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.validationText);
  } catch {
    return { ok: false, reason: "validator_failed" };
  }
  const issuesOuter = isObject(parsed) ? parsed.issues : undefined;
  const list = isObject(issuesOuter) ? issuesOuter.issues : undefined;
  if (!Array.isArray(list)) return { ok: false, reason: "validator_failed" };

  const unexpected = { ok: false, reason: "validator_output_unexpected" } as const;
  const summary = isObject(parsed) ? parsed.summary : undefined;
  const schemaVersion = isObject(summary) ? summary.schemaVersion : undefined;
  if (typeof schemaVersion !== "string" || !SCHEMA_VERSION.test(schemaVersion)) return unexpected;
  if (!VALIDATOR_VERSION_SHAPE.test(input.validatorVersion)) return unexpected;

  // Each entry: an object with a code of the kept shape and a severity of error or warning (ignored
  // entries, which the validator may list, are dropped). Anything else refuses the whole output.
  const kept: {
    code: string;
    severity: "error" | "warning";
    subCode: unknown;
    location: unknown;
  }[] = [];
  for (const entry of list) {
    if (!isObject(entry)) return unexpected;
    const { code, severity } = entry;
    if (typeof code !== "string" || !CONFORMANCE_CODE.test(code)) return unexpected;
    if (severity === "ignore") continue;
    if (severity !== "error" && severity !== "warning") return unexpected;
    kept.push({ code, severity, subCode: entry.subCode, location: entry.location });
  }

  const classified: ClassifiedIssue[] = classifyIssues(
    {
      issues: {
        issues: kept.map((k) => ({
          code: k.code,
          severity: k.severity,
          location: typeof k.location === "string" ? k.location : null,
        })),
      },
    },
    input.annexFiles,
    input.annexUnresolved,
  );
  // classifyIssues keeps the errors in order, so the n-th error of `kept` is the n-th classified one.
  let errorIndex = 0;
  let skipped = 0;
  const groups = new Map<string, ConformanceIssue>();
  for (const k of kept) {
    if (k.severity === "error") {
      const cls = classified[errorIndex++]?.annexClass;
      if (cls === "skipped") {
        skipped++;
        continue;
      }
    }
    // A sub-code outside the kept shape is dropped (the code still counts), so no text is stored.
    const subCode = typeof k.subCode === "string" && SUB_CODE.test(k.subCode) ? k.subCode : null;
    const key = `${k.severity}\u0000${k.code}\u0000${subCode ?? ""}`;
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { code: k.code, sub_code: subCode, severity: k.severity, count: 1 });
  }

  const all = [...groups.values()].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      cmp(a.code, b.code) ||
      cmp(a.sub_code ?? "", b.sub_code ?? ""),
  );
  const counts = { error: 0, warning: 0 };
  for (const g of all) counts[g.severity] += g.count;
  const document: ConformanceDocument = {
    level: "dataset",
    provenance: {
      checker: { name: CONFORMANCE_CHECKER.name, version: CONFORMANCE_CHECKER.version },
      item_set_version: null,
      dataset_version: input.datasetVersion,
      source_commit: input.sourceCommit,
      input_sha256: input.inputSha256,
      validator: { name: CONFORMANCE_VALIDATOR_NAME, version: input.validatorVersion },
      bids_schema_version: schemaVersion,
      computed_at: input.computedAt,
    },
    passed: counts.error === 0,
    counts,
    issues: all.slice(0, CONFORMANCE_MAX_ISSUES),
    issues_truncated: Math.max(all.length - CONFORMANCE_MAX_ISSUES, 0),
  };
  // Past the stored record's byte cap, leave out more entries (the last first: warnings before errors),
  // each counted as truncated, so the document is stored rather than refused.
  const bytes = (d: ConformanceDocument) => encoder.encode(JSON.stringify(d)).length;
  while (bytes(document) > CONFORMANCE_DOCUMENT_MAX_BYTES && document.issues.length > 0) {
    const over = bytes(document) - CONFORMANCE_DOCUMENT_MAX_BYTES;
    // Each entry is at least ~60 bytes; drop enough at once to converge in a few rounds.
    const drop = Math.max(1, Math.min(document.issues.length, Math.ceil(over / 400)));
    document.issues = document.issues.slice(0, document.issues.length - drop);
    document.issues_truncated += drop;
  }
  // The reduction's own invariant (the issues add up to the counts); a breach is a bug, not a dataset.
  if (checkConformance(document).length > 0) return unexpected;
  return { ok: true, document, facts: { skipped: { annex_unreadable: skipped } } };
}
