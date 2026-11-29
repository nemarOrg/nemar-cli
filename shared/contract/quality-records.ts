/**
 * The quality records' contract (ADR 0146 decisions 11 and 12, epic #2524 phase 1a.2): the report the
 * central `run-metadata-quality` workflow posts to the Worker, the byte caps, and the closed words both
 * sides use. `scripts/ci/metadata-quality.ts` builds the report and checks it with
 * {@link parseQualityReport} before it writes it; `backend/src/routes/callbacks/metadata-quality.ts`
 * parses it again, since every field arrives untrusted.
 *
 * The report carries each namespace's document (checked by the Worker against the vendored neuroschema
 * schema, not here) and, beside it, the facts the closed 0.7.0 schema has no member for: for
 * `metadataQuality` the recording tally, the reader the result relied on, the legacy profile and, when
 * the same run's validator stage produced no conformance document, the word for why
 * (`conformance_failure`); for `conformance` (phase 1a.3) the errors set apart as unreadable annexed
 * content. A `conformance` document and its facts come together or not at all, and never beside a
 * `conformance_failure`. Counts, booleans and closed words only. Every object is closed: an unknown key
 * is refused. Pure: no I/O.
 */

import { z } from "zod";
import { RECORDING_DATATYPES } from "../bids/recordings";
import { CONFORMANCE_FAILURES } from "../conformance/reduce";
import { LEGACY_PROFILE_ID } from "../metadata-quality/version";

/** The largest document a record keeps, in UTF-8 bytes of its `JSON.stringify`, as for a `dataQuality` summary. */
export const QUALITY_DOCUMENT_MAX_BYTES = 65_536;

/** The largest `facts` a record keeps, in UTF-8 bytes of its `JSON.stringify`. A real one is a few hundred. */
export const QUALITY_FACTS_MAX_BYTES = 16_384;

/** The largest report the result route reads, in bytes: the callback body cap (`MAX_CALLBACK_BODY_BYTES`). */
export const QUALITY_REPORT_MAX_BYTES = 256 * 1024;

/** The namespaces a record may hold (the table's CHECK); `annotationQuality` is not written yet. */
export const QUALITY_NAMESPACES = ["metadataQuality", "conformance", "annotationQuality"] as const;
export type QualityNamespace = (typeof QUALITY_NAMESPACES)[number];

/** The `repository_dispatch` event type of the central workflow. */
export const METADATA_QUALITY_EVENT = "run-metadata-quality";

/** The two callback routes, under the API origin. */
export const METADATA_QUALITY_CLAIM_PATH = "/webhooks/metadata-quality-claim";
export const METADATA_QUALITY_RESULT_PATH = "/webhooks/metadata-quality-result";

/**
 * The API origin of each environment NAME the dispatch carries. The workflow holds the same table in
 * shell and never builds an origin from the payload; test/metadata-quality-workflow.test.ts keeps the
 * two equal.
 */
export const METADATA_QUALITY_ORIGINS = Object.freeze({
  production: "https://api.nemar.org",
  dev: "https://api-test.nemar.org",
} as const);

/**
 * Why a run produced no document, as a job may post it: the tag names another commit than the one
 * dispatched (`tag_mismatch`), the repository could not be fetched (`fetch_failed`), the checker threw
 * (`checker_failed`), the claim's answer could not be read (`inputs_unavailable`), the report would pass
 * the body cap (`report_too_large`), or a step failed before the script could report (`workflow_failed`).
 */
export const METADATA_QUALITY_REPORT_ERRORS = [
  "tag_mismatch",
  "fetch_failed",
  "checker_failed",
  "inputs_unavailable",
  "report_too_large",
  "workflow_failed",
] as const;
export type MetadataQualityReportError = (typeof METADATA_QUALITY_REPORT_ERRORS)[number];

/**
 * Why the Worker refused a report it could verify, in the order the result route checks: the body is
 * not a report (`report_invalid`); its version or commit is not the dispatched one (`commit_mismatch`);
 * a document passes the byte cap (`document_too_large`) or a facts object does (`facts_too_large`); a
 * document is not valid against the vendored schema (`document_invalid`); its provenance names another
 * version or commit (`identity_mismatch`); its checker is not the namespace's (`checker_unknown`); its
 * item ids are not the inventory's (`items_mismatch`); or a row breaks the item checks
 * (`items_inconsistent`). Before all of them, a result posted longer after its claim than the result
 * deadline is refused (`result_late`). Logged with ids; the answer is a fixed 422 body with the word.
 */
export const METADATA_QUALITY_REFUSALS = [
  "result_late",
  "report_invalid",
  "commit_mismatch",
  "document_too_large",
  "facts_too_large",
  "document_invalid",
  "identity_mismatch",
  "checker_unknown",
  "items_mismatch",
  "items_inconsistent",
] as const;
export type MetadataQualityRefusal = (typeof METADATA_QUALITY_REFUSALS)[number];

const DATASET_ID = /^(nm|on|xx)[0-9]{6}$/;
const VERSION = /^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const count = z.number().int().nonnegative().max(10_000_000);

/** The legacy profile's 13 booleans; the two reader lines may be null. */
const LegacyProfileSchema = z
  .object({
    README: z.boolean(),
    EthicsApprovals: z.boolean(),
    TaskDescription: z.boolean(),
    EEGReference: z.boolean(),
    PowerLineFrequency: z.boolean(),
    ChannelTypes: z.boolean(),
    ElectrodePositions: z.boolean(),
    ParticipantsAgeAndGender: z.boolean(),
    SubjectArtefactDescription: z.boolean(),
    ChannelConsistency: z.boolean().nullable(),
    StandardChannelLabels: z.boolean(),
    ReadableByReader: z.boolean().nullable(),
    HED: z.boolean(),
  })
  .strict();

/** The legacy profile's line names, in the profile's order. */
export const LEGACY_PROFILE_KEYS = Object.freeze(Object.keys(LegacyProfileSchema.shape));

/** What the metadata checker computed beside its document (`MetadataCheckResult` without the document). */
export const MetadataQualityFactsSchema = z
  .object({
    recordings: z
      .object({
        total: count,
        by_datatype: z.record(z.enum(RECORDING_DATATYPES), count),
      })
      .strict(),
    reader: z
      .object({
        engine: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
        version: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[0-9A-Za-z.+-]+$/),
        source_commit: z.string().regex(COMMIT),
        index_sha256: z.string().regex(SHA256),
      })
      .strict()
      .nullable(),
    profiles: z.object({ [LEGACY_PROFILE_ID]: LegacyProfileSchema.optional() }).strict(),
    /** The same run's validator stage produced no conformance document, and why (phase 1a.3). */
    conformance_failure: z.enum(CONFORMANCE_FAILURES).optional(),
  })
  .strict();
export type MetadataQualityFacts = z.infer<typeof MetadataQualityFactsSchema>;

/**
 * What the conformance stage computed beside its document: the errors set apart, by count, and how many
 * symlinks were removed from the tree before the validator read it (not annex links; review round 2).
 */
export const ConformanceFactsSchema = z
  .object({
    skipped: z.object({ annex_unreadable: count }).strict(),
    symlinks_removed: count.optional(),
  })
  .strict();
export type ConformanceFactsReported = z.infer<typeof ConformanceFactsSchema>;

/** A JSON object; its members are checked by the Worker against the namespace's vendored schema. */
const DocumentSchema = z.record(z.string(), z.unknown());

const ReportedSchema = z
  .object({
    dataset_id: z.string().regex(DATASET_ID),
    version: z.string().regex(VERSION),
    outcome: z.literal("reported"),
    source_commit: z.string().regex(COMMIT),
    tool_commit: z.string().regex(COMMIT),
    documents: z
      .object({ metadataQuality: DocumentSchema, conformance: DocumentSchema.optional() })
      .strict(),
    facts: z
      .object({
        metadataQuality: MetadataQualityFactsSchema,
        conformance: ConformanceFactsSchema.optional(),
      })
      .strict(),
  })
  .strict();

const ErrorSchema = z
  .object({
    dataset_id: z.string().regex(DATASET_ID),
    version: z.string().regex(VERSION),
    outcome: z.literal("error"),
    error: z.enum(METADATA_QUALITY_REPORT_ERRORS),
  })
  .strict();

export const QualityReportSchema = z.discriminatedUnion("outcome", [ReportedSchema, ErrorSchema]);
export type QualityReport = z.infer<typeof QualityReportSchema>;
export type QualityReportReported = z.infer<typeof ReportedSchema>;

/**
 * The report, or `report_invalid` for anything outside the contract (an unknown key included, a
 * conformance document without its facts or the other way round, or one beside a `conformance_failure`).
 */
export function parseQualityReport(
  body: unknown,
): { ok: true; report: QualityReport } | { ok: false; reason: "report_invalid" } {
  const parsed = QualityReportSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "report_invalid" };
  const report = parsed.data;
  if (report.outcome === "reported") {
    const hasDocument = report.documents.conformance !== undefined;
    if (hasDocument !== (report.facts.conformance !== undefined)) {
      return { ok: false, reason: "report_invalid" };
    }
    if (hasDocument && report.facts.metadataQuality.conformance_failure !== undefined) {
      return { ok: false, reason: "report_invalid" };
    }
  }
  return { ok: true, report };
}
