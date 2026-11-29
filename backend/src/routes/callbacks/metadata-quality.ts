/**
 * Metadata-quality callbacks, called by the `run-metadata-quality` workflow (ADR 0146, epic #2524
 * phase 1a.2).
 *
 *   POST /metadata-quality-claim    the workflow's first real step, before it mints a token or reads
 *                                   anything: take the run. A dispatch that cannot present the token
 *                                   gets 401 and buys nothing; an attempt already claimed or past its
 *                                   deadline gets 409. The answer is the commit the attempt is bound to
 *                                   and, when the dataset row says a Zarr serving index exists, a
 *                                   presigned GET of it, good for 15 minutes (the job holds no S3
 *                                   credential).
 *   POST /metadata-quality-result   the report, or the word for why there is none.
 *
 * Both are authed by a per-attempt HMAC token in X-Webhook-Token, signed over the dataset row's
 * stamped {dataset_id, version, commit, nonce} with PRESCREEN_CALLBACK_SECRET under the
 * `metadata-quality` domain tag. The token is spent by the RESULT: storing anything (a record, its
 * duplicate, an error word or a refusal) clears the nonce, so a replayed or late result finds nothing
 * to verify and gets 401. The CLAIM is one-shot by `$.metadata_quality_claimed_at`, and a result is
 * taken only within `METADATA_QUALITY_RESULT_DEADLINE_MINUTES` of it (else `result_late`).
 *
 * Body: `{ dataset_id, version, ... }` (the claim) and the report of `shared/contract/quality-records.ts`
 * (the result). Every field is untrusted: `dataset_id` and `version` are shape-checked before they are
 * used or logged, and the report reaches nothing except through `parseQualityReport` and the checks of
 * {@link refusalOf}, in the order the phase card gives: the version and commit are the stamped ones
 * (the stamp holds what `versionTagCommit` answered at dispatch, so this is the "report is about the
 * tag's commit" check); each document is well-formed, under the byte cap, valid against the vendored
 * schema, about the stamped version and commit, by the namespace's checker, with exactly the inventory's
 * item ids, and consistent under the item checks. A `conformance` document (phase 1a.3) passes the same
 * caps, schema and identity checks, the conformance checks (its issues add up to its counts), names the
 * conformance checker and an `X.Y.Z` validator version. A report is all or nothing: one refused document
 * refuses the report, and the documents it carries are stored in one batch, so a run never leaves half a
 * record.
 *
 * Every log line is ids, versions and fixed words: never a token, a nonce, a secret or a byte of the
 * body. A database fault is answered with a fixed 500 the job may retry, and logged by its class only.
 */

import {
  CONFORMANCE_CHECKER,
  CONFORMANCE_VALIDATOR_NAME,
  VALIDATOR_VERSION_SHAPE,
} from "../../../../shared/conformance/reduce.js";
import { checkConformance } from "../../../../shared/contract/quality-checks.js";
import {
  type MetadataQualityRefusal,
  type MetadataQualityReportError,
  QUALITY_DOCUMENT_MAX_BYTES,
  QUALITY_FACTS_MAX_BYTES,
  type QualityReportReported,
  parseQualityReport,
} from "../../../../shared/contract/quality-records.js";
import { METADATA_CHECKER } from "../../../../shared/metadata-quality/version.js";
import { isValidDatasetId } from "../../services/datasetId.js";
import { verifyMetadataQualityCallbackToken } from "../../services/github/callback-tokens.js";
import { errorClassName } from "../../services/github/dispatch.js";
import {
  METADATA_QUALITY_INDEX_URL_SECONDS,
  METADATA_QUALITY_VERSION_RE,
  type MetadataQualityAttempt,
  claimMetadataQualityRun,
  closeFailedAttempt,
  closeStoredStatement,
  metadataItemIds,
  pendingMetadataQualityAttempt,
} from "../../services/metadata-quality-dispatch.js";
import {
  insertQualityRecordStatement,
  qualityItemsConsistent,
  qualitySchemaValid,
} from "../../services/quality-records.js";
import { generatePresignedGetUrl } from "../../services/s3.js";
import type { Bindings } from "../../types/bindings.js";
import type { WebhookContext, WebhookRouter } from "../webhooks/shared.js";
import { readBoundedJsonObject } from "./bounded-json.js";

/** Every refusal of the door says the same bytes, so the answer does not tell which runs are live. */
const UNAUTHORIZED = { error: "Invalid or expired callback token" } as const;

interface Verified {
  datasetId: string;
  version: string;
  attempt: MetadataQualityAttempt;
  body: Record<string, unknown>;
}

/** The shared door: token present, body bounded and shaped, secret set, attempt found, HMAC good. */
async function verify(c: WebhookContext, route: string): Promise<Verified | Response> {
  const token = c.req.header("X-Webhook-Token");
  if (!token) return c.json(UNAUTHORIZED, 401);

  const read = await readBoundedJsonObject(c);
  if (!read.ok) return c.json({ error: read.error }, read.status);
  const b = read.body;
  if (typeof b.dataset_id !== "string" || !isValidDatasetId(b.dataset_id)) {
    return c.json({ error: "dataset_id must be a dataset id" }, 400);
  }
  if (typeof b.version !== "string" || !METADATA_QUALITY_VERSION_RE.test(b.version)) {
    return c.json({ error: "version must be X.Y.Z" }, 400);
  }
  const datasetId = b.dataset_id;
  const version = b.version;

  const secret = c.env.PRESCREEN_CALLBACK_SECRET;
  if (!secret) {
    console.error(`[${route}] PRESCREEN_CALLBACK_SECRET is unset; rejecting`);
    return c.json({ error: "Server misconfigured: callback secret unset" }, 500);
  }

  let attempt: MetadataQualityAttempt | null;
  try {
    attempt = await pendingMetadataQualityAttempt(c.env.DB, datasetId);
  } catch (err) {
    console.error(`[${route}] ${datasetId}: attempt read failed (${errorClassName(err)})`);
    return c.json({ error: "The callback could not be checked; try again" }, 500);
  }
  if (attempt === null) {
    console.warn(`[${route}] no live attempt for ${datasetId}`);
    return c.json(UNAUTHORIZED, 401);
  }
  // The HMAC is over the STAMPED version, commit and nonce, and a body that names another version than
  // the one dispatched is refused like a forged token, whatever token it carries.
  const ok =
    version === attempt.version &&
    (await verifyMetadataQualityCallbackToken(
      token,
      { datasetId, version: attempt.version, commit: attempt.commit, nonce: attempt.nonce },
      secret,
    ));
  if (!ok) {
    console.warn(`[${route}] token mismatch for ${datasetId}@${version}`);
    return c.json(UNAUTHORIZED, 401);
  }
  return { datasetId, version, attempt, body: b };
}

/** A string holds a lone surrogate, which is not UTF-8 and would not survive storage as itself. */
const NOT_UTF8 = /\p{Cs}/u;

const encoder = new TextEncoder();

/** The UTF-8 length of a string, in bytes. */
const utf8Bytes = (text: string): number => encoder.encode(text).length;

/** The facts and document the result route stores for one namespace, once checked. */
interface Checked {
  document: string;
  facts: string;
  toolCommit: string;
  inputSha256: string;
  checkerVersion: string;
  computedAt: string;
}

/** What a reported run stores: the metadata record and, when the run carried one, the conformance record. */
interface CheckedReport {
  metadata: Checked;
  conformance: Checked | null;
}

/** The provenance members the identity checks read. */
interface CheckedProvenance {
  checker: { name: string; version: string };
  dataset_version: string | null;
  source_commit: string | null;
  input_sha256: string;
  computed_at: string;
  validator?: { name: string; version: string } | null;
}

/** The serialized document and facts, or the cap word; caps are UTF-8 bytes of what is stored. */
function serialized(
  doc: Record<string, unknown>,
  factsObject: unknown,
): { refusal: MetadataQualityRefusal } | { document: string; facts: string } {
  const document = JSON.stringify(doc);
  if (utf8Bytes(document) > QUALITY_DOCUMENT_MAX_BYTES) return { refusal: "document_too_large" };
  const facts = JSON.stringify(factsObject);
  if (utf8Bytes(facts) > QUALITY_FACTS_MAX_BYTES) return { refusal: "facts_too_large" };
  if (NOT_UTF8.test(document)) return { refusal: "document_invalid" };
  return { document, facts };
}

/** The conformance document's refusal word, or what to store. Same order as the metadata document's. */
function conformanceRefusalOf(
  report: QualityReportReported,
  attempt: Pick<MetadataQualityAttempt, "version" | "commit">,
): { refusal: MetadataQualityRefusal } | { checked: Checked | null } {
  const doc = report.documents.conformance;
  if (doc === undefined) return { checked: null };
  const s = serialized(doc, report.facts.conformance);
  if ("refusal" in s) return s;
  if (!qualitySchemaValid("conformance", doc)) return { refusal: "document_invalid" };
  const p = (doc as { provenance: CheckedProvenance }).provenance;
  if (p.dataset_version !== attempt.version || p.source_commit !== attempt.commit) {
    return { refusal: "identity_mismatch" };
  }
  if (p.checker.name !== CONFORMANCE_CHECKER.name) return { refusal: "checker_unknown" };
  if (
    p.validator?.name !== CONFORMANCE_VALIDATOR_NAME ||
    !VALIDATOR_VERSION_SHAPE.test(p.validator.version)
  ) {
    return { refusal: "document_invalid" };
  }
  if (checkConformance(doc).length > 0) return { refusal: "items_inconsistent" };
  return {
    checked: {
      document: s.document,
      facts: s.facts,
      toolCommit: report.tool_commit,
      inputSha256: p.input_sha256,
      checkerVersion: p.checker.version,
      computedAt: p.computed_at,
    },
  };
}

/**
 * The refusal word for a reported run, or what to store. Pure over the report and the stamped attempt;
 * the order is the phase card's rule 7, the metadata document first, then the conformance document.
 */
export function refusalOf(
  report: QualityReportReported,
  attempt: Pick<MetadataQualityAttempt, "version" | "commit">,
  itemIds: readonly string[] = metadataItemIds(),
): { refusal: MetadataQualityRefusal } | { checked: CheckedReport } {
  if (report.version !== attempt.version || report.source_commit !== attempt.commit) {
    return { refusal: "commit_mismatch" };
  }
  const doc = report.documents.metadataQuality;
  const factsObject = report.facts.metadataQuality;
  const s = serialized(doc, factsObject);
  if ("refusal" in s) return s;
  if (!qualitySchemaValid("metadataQuality", doc)) return { refusal: "document_invalid" };
  const p = (doc as { provenance: CheckedProvenance }).provenance;
  if (
    doc.level !== "dataset" ||
    p.dataset_version !== attempt.version ||
    p.source_commit !== attempt.commit ||
    (factsObject.reader !== null && factsObject.reader.source_commit !== attempt.commit)
  ) {
    return { refusal: "identity_mismatch" };
  }
  if (p.checker.name !== METADATA_CHECKER.name) return { refusal: "checker_unknown" };
  const ids = (doc.items as { id: string }[]).map((i) => i.id);
  if (ids.length !== itemIds.length || ids.some((id, i) => id !== itemIds[i])) {
    return { refusal: "items_mismatch" };
  }
  if (!qualityItemsConsistent(doc)) return { refusal: "items_inconsistent" };
  const conformance = conformanceRefusalOf(report, attempt);
  if ("refusal" in conformance) return conformance;
  return {
    checked: {
      metadata: {
        document: s.document,
        facts: s.facts,
        toolCommit: report.tool_commit,
        inputSha256: p.input_sha256,
        checkerVersion: p.checker.version,
        computedAt: p.computed_at,
      },
      conformance: conformance.checked,
    },
  };
}

/** The presigned GET of the dataset's serving index, or null when there is none or no credential. */
async function readerIndexUrl(env: Bindings, attempt: MetadataQualityAttempt, datasetId: string) {
  if (attempt.zarrSourceCommit === null) return null;
  if (!env.S3_BUCKET || !env.AWS_REGION || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    return null;
  }
  return generatePresignedGetUrl(
    {
      bucket: env.S3_BUCKET,
      region: env.AWS_REGION,
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    },
    `${datasetId}/zarr/index.json`,
    METADATA_QUALITY_INDEX_URL_SECONDS,
  );
}

export function registerMetadataQualityRoutes(webhooks: WebhookRouter): void {
  webhooks.post("/metadata-quality-claim", async (c) => {
    const v = await verify(c, "metadata-quality-claim");
    if (v instanceof Response) return v;
    let claim: Awaited<ReturnType<typeof claimMetadataQualityRun>>;
    try {
      claim = await claimMetadataQualityRun(c.env.DB, v.datasetId, v.attempt.nonce);
    } catch (err) {
      console.error(
        `[metadata-quality-claim] ${v.datasetId}@${v.version}: claim failed (${errorClassName(err)})`,
      );
      return c.json({ error: "The claim could not be taken; try again" }, 500);
    }
    console.log(`[metadata-quality-claim] ${v.datasetId}@${v.version}: ${claim}`);
    if (claim !== "claimed") return c.json({ ok: false, claimed: false, reason: claim }, 409);
    let url: string | null = null;
    try {
      url = await readerIndexUrl(c.env, v.attempt, v.datasetId);
    } catch (err) {
      // The run goes on without the reader's facts, which its record then says (not processed).
      console.warn(
        `[metadata-quality-claim] ${v.datasetId}: index url unavailable (${errorClassName(err)})`,
      );
    }
    return c.json({ ok: true, claimed: true, commit: v.attempt.commit, reader_index_url: url });
  });

  webhooks.post("/metadata-quality-result", async (c) => {
    const v = await verify(c, "metadata-quality-result");
    if (v instanceof Response) return v;
    const route = "[metadata-quality-result]";
    if (!v.attempt.claimed) {
      // A report implies a claim, and a run reads nothing before it has one.
      console.warn(`${route} ${v.datasetId}@${v.version}: report refused (not_claimed)`);
      return c.json(UNAUTHORIZED, 401);
    }
    // A result is taken within the deadline after its claim (the job's timeout and its posting tries),
    // never later: a late report is refused and closes the attempt like any other refusal.
    let outcome:
      | { kind: "refused"; word: MetadataQualityRefusal }
      | { kind: "error"; word: MetadataQualityReportError }
      | { kind: "store"; checked: CheckedReport };
    const parsed = parseQualityReport(v.body);
    if (v.attempt.late) outcome = { kind: "refused", word: "result_late" };
    else if (!parsed.ok) outcome = { kind: "refused", word: parsed.reason };
    else if (parsed.report.outcome === "error")
      outcome = { kind: "error", word: parsed.report.error };
    else {
      const checked = refusalOf(parsed.report, v.attempt);
      outcome =
        "refusal" in checked
          ? { kind: "refused", word: checked.refusal }
          : { kind: "store", checked: checked.checked };
    }

    try {
      if (outcome.kind === "store") {
        const { metadata: m, conformance: k } = outcome.checked;
        const row = (
          namespace: "metadataQuality" | "conformance",
          checkerName: string,
          x: Checked,
        ) =>
          insertQualityRecordStatement(c.env.DB, {
            datasetId: v.datasetId,
            datasetVersion: v.attempt.version,
            namespace,
            checkerName,
            checkerVersion: x.checkerVersion,
            sourceCommit: v.attempt.commit,
            toolCommit: x.toolCommit,
            inputSha256: x.inputSha256,
            document: x.document,
            facts: x.facts,
            computedAt: x.computedAt,
          });
        // One batch, one transaction: both records and the attempt's close, or nothing.
        const results = await c.env.DB.batch([
          row("metadataQuality", METADATA_CHECKER.name, m),
          ...(k === null ? [] : [row("conformance", CONFORMANCE_CHECKER.name, k)]),
          closeStoredStatement(c.env.DB, v.datasetId, v.attempt),
        ]);
        const word = (r: D1Result | undefined) =>
          (r?.meta.changes ?? 0) === 1 ? ("stored" as const) : ("duplicate" as const);
        const stored = word(results[0]);
        if (k === null) {
          console.log(`${route} ${v.datasetId}@${v.version}: ${stored}`);
          return c.json({ ok: true, dataset_id: v.datasetId, stored });
        }
        const conformance = word(results[1]);
        console.log(`${route} ${v.datasetId}@${v.version}: ${stored} conformance=${conformance}`);
        return c.json({ ok: true, dataset_id: v.datasetId, stored, conformance });
      }
      await closeFailedAttempt(c.env.DB, v.datasetId, v.attempt.nonce, outcome.word);
      if (outcome.kind === "refused") {
        console.warn(`${route} ${v.datasetId}@${v.version}: report refused (${outcome.word})`);
        return c.json({ ok: false, refused: outcome.word }, 422);
      }
      console.log(`${route} ${v.datasetId}@${v.version}: error (${outcome.word})`);
      return c.json({ ok: true, dataset_id: v.datasetId, stored: "none", error: outcome.word });
    } catch (err) {
      // Nothing was stored and the token is not spent (a batch is one transaction), so the job may
      // try again.
      console.error(`${route} ${v.datasetId}@${v.version}: store failed (${errorClassName(err)})`);
      return c.json({ error: "The result could not be stored; try again" }, 500);
    }
  });
}
