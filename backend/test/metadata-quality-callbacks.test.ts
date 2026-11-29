/**
 * The metadata-quality callbacks (ADR 0146, epic #2524 phase 1a.2), through the real `/webhooks` router
 * over a real bun:sqlite D1 with every migration, with real WebCrypto tokens and documents the real
 * checker computed over a synthetic fixture tree (helpers/metadata-quality-harness.ts).
 *
 * What is pinned, each case by the mutation it names:
 *  - the claim is taken once (200, then 409 `already_claimed`), not past the deadline (409 `expired`),
 *    and answers the stamped commit and, only when the row says a serving index exists and the Worker
 *    has S3 credentials, a presigned GET of `<id>/zarr/index.json` good for 15 minutes;
 *  - a missing, wrong, other-version or other-kind token (publication review, identifier sweep) is 401
 *    with the same bytes, and nothing is written;
 *  - a result is refused before its claim (401); a good one is stored once with the stamped identity and
 *    closes the attempt; a replay is 401; the same input after a new dispatch is a `duplicate`;
 *  - every refusal word of the phase card's rule 7, each on a real document changed in one place, is a
 *    422 that closes the attempt with the word and stores nothing;
 *  - an error outcome stores nothing and records its word; a body over the cap is 413;
 *  - (phase 1a.3) a report with a conformance document stores two rows in one batch; a report is all or
 *    nothing (one refused document refuses the report and stores neither); a pin bump is a new record.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  METADATA_QUALITY_REFUSALS,
  QUALITY_REPORT_MAX_BYTES,
} from "../../shared/contract/quality-records";
import { MAX_CALLBACK_BODY_BYTES } from "../src/routes/callbacks/bounded-json";
import { refusalOf } from "../src/routes/callbacks/metadata-quality";
import {
  signIdentifierSweepCallbackToken,
  signPublicationReviewCallbackToken,
} from "../src/services/github/callback-tokens";
import {
  METADATA_QUALITY_REPORT_DEADLINE_MINUTES,
  METADATA_QUALITY_RESULT_DEADLINE_MINUTES,
} from "../src/services/metadata-quality-dispatch";
import { freshDb } from "./helpers/d1";
import {
  CALLBACK_SECRET,
  DS,
  type GithubStandIn,
  envFor,
  goodReport,
  post,
  seedDataset,
  seedVersion,
  stampAttempt,
  stampsOf,
  startGithubStandIn,
  tokenFor,
  webhookApp,
  withConformance,
} from "./helpers/metadata-quality-harness";

const VERSION = "1.0.0";
const COMMIT = "c".repeat(40);
const CLAIM = "/webhooks/metadata-quality-claim";
const RESULT = "/webhooks/metadata-quality-result";

// biome-ignore lint/suspicious/noExplicitAny: documents are changed field by field
type Loose = Record<string, any>;

let db: Database;
let gh: GithubStandIn;
const app = webhookApp();

beforeAll(() => {
  gh = startGithubStandIn();
});
afterAll(() => gh.stop());

beforeEach(() => {
  gh.reset();
  db = freshDb();
  seedDataset(db, DS);
  seedVersion(db, DS, VERSION);
  stampAttempt(db, DS, VERSION, COMMIT);
});

const records = () =>
  db.query("SELECT * FROM dataset_quality_records ORDER BY id").all() as Loose[];

async function claim(token?: string | null, body?: unknown, env = envFor(db)) {
  return post(
    app,
    env,
    CLAIM,
    body ?? { dataset_id: DS, version: VERSION },
    token === undefined ? await tokenFor(db, DS) : token,
  );
}

async function result(report: unknown, token?: string | null) {
  return post(
    app,
    envFor(db),
    RESULT,
    report,
    token === undefined ? await tokenFor(db, DS) : token,
  );
}

const UNAUTHORIZED = { error: "Invalid or expired callback token" };

describe("the conformance record (phase 1a.3)", () => {
  test("a report with both documents stores two rows, bound to the stamp, in one go", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    const report = (await withConformance(await goodReport(DS, VERSION, COMMIT))) as Loose;
    const r = await result(report);
    expect(r).toEqual({
      status: 200,
      body: { ok: true, dataset_id: DS, stored: "stored", conformance: "stored" },
    });
    const rows = records();
    expect(rows.map((x) => x.namespace)).toEqual(["metadataQuality", "conformance"]);
    const doc = report.documents.conformance;
    expect(rows[1]).toMatchObject({
      dataset_id: DS,
      dataset_version: VERSION,
      checker_name: "nemar-conformance",
      checker_version: "1.0.0",
      source_commit: COMMIT,
      tool_commit: "7".repeat(40),
      input_sha256: doc.provenance.input_sha256,
    });
    expect(JSON.parse(rows[1].document)).toEqual(doc);
    expect(JSON.parse(rows[1].facts)).toEqual({ skipped: { annex_unreadable: 0 } });
    expect(stampsOf(db, DS).metadata_quality_nonce).toBeUndefined();
  });

  test("a pin bump re-run: the metadata row is a duplicate, the conformance row is new", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    const report = await goodReport(DS, VERSION, COMMIT);
    expect((await result(await withConformance(report))).body.conformance).toBe("stored");
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true, nonce: "m".repeat(64) });
    const bumped = await withConformance(report, "warnings-only", "3.1.0");
    expect((await result(bumped)).body).toEqual({
      ok: true,
      dataset_id: DS,
      stored: "duplicate",
      conformance: "stored",
    });
    expect(records().map((x) => x.namespace)).toEqual([
      "metadataQuality",
      "conformance",
      "conformance",
    ]);
  });

  test("a validator failure word in the metadata facts is stored with the metadata record alone", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    const report = (await goodReport(DS, VERSION, COMMIT)) as Loose;
    report.facts.metadataQuality.conformance_failure = "validator_failed";
    expect((await result(report)).body).toEqual({ ok: true, dataset_id: DS, stored: "stored" });
    const rows = records();
    expect(rows.map((x) => x.namespace)).toEqual(["metadataQuality"]);
    expect(JSON.parse(rows[0].facts).conformance_failure).toBe("validator_failed");
  });

  /** All or nothing: each change refuses the whole report, and neither row is stored. */
  const CONFORMANCE_REFUSALS: [string, string, (r: Loose) => void][] = [
    [
      "report_invalid",
      "a document without its facts",
      (r) => {
        r.facts.conformance = undefined;
      },
    ],
    [
      "report_invalid",
      "a document beside a failure word",
      (r) => {
        r.facts.metadataQuality.conformance_failure = "validator_failed";
      },
    ],
    [
      "document_invalid",
      "a path where a code goes",
      (r) => {
        r.documents.conformance.issues[0].code = "/sub-01/eeg/x.json";
      },
    ],
    [
      "document_invalid",
      "a stale member, which the schema does not have",
      (r) => {
        r.documents.conformance.stale = { validator_version: "3.0.1" };
      },
    ],
    [
      "document_invalid",
      "a validator version that is not X.Y.Z",
      (r) => {
        r.documents.conformance.provenance.validator.version = "3.0.2-beta";
      },
    ],
    [
      "document_invalid",
      "another validator",
      (r) => {
        r.documents.conformance.provenance.validator.name = "bids-validator";
      },
    ],
    [
      "identity_mismatch",
      "the document names another commit",
      (r) => {
        r.documents.conformance.provenance.source_commit = "d".repeat(40);
      },
    ],
    [
      "checker_unknown",
      "the metadata checker's name",
      (r) => {
        r.documents.conformance.provenance.checker.name = "nemar-metadata";
      },
    ],
    [
      "items_inconsistent",
      "issues that do not add up to the counts",
      (r) => {
        r.documents.conformance.counts.warning += 1;
      },
    ],
  ];

  for (const [word, what, change] of CONFORMANCE_REFUSALS) {
    test(`refused, and neither record stored: ${word} (${what})`, async () => {
      stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
      const report = (await withConformance(await goodReport(DS, VERSION, COMMIT))) as Loose;
      change(report);
      expect(await result(report)).toEqual({ status: 422, body: { ok: false, refused: word } });
      expect(records()).toEqual([]);
      expect(stampsOf(db, DS).metadata_quality_error).toBe(word);
    });
  }
});

describe("the claim", () => {
  test("is taken once and answers the stamped commit; no index without a serving copy", async () => {
    const first = await claim();
    expect(first).toEqual({
      status: 200,
      body: { ok: true, claimed: true, commit: COMMIT, reader_index_url: null },
    });
    expect(typeof stampsOf(db, DS).metadata_quality_claimed_at).toBe("string");
    const again = await claim();
    expect(again).toEqual({
      status: 409,
      body: { ok: false, claimed: false, reason: "already_claimed" },
    });
  });

  test("hands a presigned GET of the serving index when the row has one and S3 is configured", async () => {
    db.run("UPDATE datasets SET zarr_source_commit = ? WHERE dataset_id = ?", [COMMIT, DS]);
    const env = envFor(db, {
      S3_BUCKET: "nemar",
      AWS_REGION: "us-east-2",
      AWS_ACCESS_KEY_ID: "AKIATESTONLY0000",
      AWS_SECRET_ACCESS_KEY: "test-only-secret",
    });
    const r = await claim(undefined, undefined, env);
    expect(r.status).toBe(200);
    const url = new URL(String(r.body.reader_index_url));
    expect(url.origin).toBe("https://nemar.s3.us-east-2.amazonaws.com");
    expect(url.pathname).toBe(`/${DS}/zarr/index.json`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("is refused past the deadline, and the attempt is left for the next dispatch", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, {
      minutesAgo: METADATA_QUALITY_REPORT_DEADLINE_MINUTES + 1,
    });
    expect(await claim()).toEqual({
      status: 409,
      body: { ok: false, claimed: false, reason: "expired" },
    });
    expect(stampsOf(db, DS).metadata_quality_claimed_at).toBeUndefined();
  });

  test("a missing, wrong or other-version token is 401 with the same bytes, and writes nothing", async () => {
    const before = stampsOf(db, DS);
    for (const r of [
      await claim(null),
      await claim("0".repeat(64)),
      await claim(await tokenFor(db, DS, "1.0.1"), { dataset_id: DS, version: "1.0.1" }),
      await claim(undefined, { dataset_id: DS, version: "1.0.1" }),
    ]) {
      expect(r).toEqual({ status: 401, body: UNAUTHORIZED });
    }
    expect(stampsOf(db, DS)).toEqual(before);
  });

  test("a token of another kind for the same dataset and nonce is refused (domain separation)", async () => {
    const nonce = String(stampsOf(db, DS).metadata_quality_nonce);
    const review = await signPublicationReviewCallbackToken(
      { datasetId: DS, reviewId: 1, nonce },
      CALLBACK_SECRET,
    );
    const sweep = await signIdentifierSweepCallbackToken({ datasetId: DS, nonce }, CALLBACK_SECRET);
    expect(await claim(review)).toEqual({ status: 401, body: UNAUTHORIZED });
    expect(await claim(sweep)).toEqual({ status: 401, body: UNAUTHORIZED });
  });

  test("a dataset with no live attempt is 401; malformed ids are 400 before anything is read", async () => {
    db.run("UPDATE datasets SET sweep_stamps = NULL WHERE dataset_id = ?", [DS]);
    expect(await claim("x".repeat(64))).toEqual({ status: 401, body: UNAUTHORIZED });
    expect((await claim("x", { dataset_id: "../etc", version: VERSION })).status).toBe(400);
    expect((await claim("x", { dataset_id: DS, version: "v1.0.0" })).status).toBe(400);
  });
});

describe("the result", () => {
  test("is refused before the claim", async () => {
    const r = await result(await goodReport(DS, VERSION, COMMIT));
    expect(r).toEqual({ status: 401, body: UNAUTHORIZED });
    expect(records()).toEqual([]);
  });

  test("a good report is stored once, bound to the stamp, and closes the attempt; a replay is 401", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true, failures: 2 });
    const report = await goodReport(DS, VERSION, COMMIT);
    const token = await tokenFor(db, DS);
    const r = await result(report, token);
    expect(r).toEqual({ status: 200, body: { ok: true, dataset_id: DS, stored: "stored" } });
    const [row] = records();
    const doc = (report.documents as Loose).metadataQuality;
    expect(row).toMatchObject({
      dataset_id: DS,
      dataset_version: VERSION,
      namespace: "metadataQuality",
      checker_name: "nemar-metadata",
      checker_version: doc.provenance.checker.version,
      source_commit: COMMIT,
      tool_commit: "7".repeat(40),
      input_sha256: doc.provenance.input_sha256,
      computed_at: doc.provenance.computed_at,
    });
    expect(JSON.parse(row.document)).toEqual(doc);
    expect(JSON.parse(row.facts)).toEqual((report.facts as Loose).metadataQuality);
    const s = stampsOf(db, DS);
    expect(s.metadata_quality_nonce).toBeUndefined();
    expect(s.metadata_quality_failures).toBeUndefined();
    expect(s.metadata_quality_error).toBeUndefined();
    // The token is spent: the same request again finds nothing to verify.
    expect(await result(report, token)).toEqual({ status: 401, body: UNAUTHORIZED });
    expect(records()).toHaveLength(1);
  });

  test("a record landing clears a queued version it is at or above, and keeps a later one", async () => {
    const queue = (version: string) =>
      db.run(
        `UPDATE datasets SET sweep_stamps = json_set(sweep_stamps, '$.metadata_quality_queued_version', ?)
          WHERE dataset_id = ?`,
        [version, DS],
      );
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    queue("0.9.0");
    expect((await result(await goodReport(DS, VERSION, COMMIT))).body.stored).toBe("stored");
    expect(stampsOf(db, DS).metadata_quality_queued_version).toBeUndefined();
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true, nonce: "m".repeat(64) });
    queue("1.1.0");
    expect(
      (await result(await goodReport(DS, VERSION, COMMIT, "eeg-placeholders"))).body.stored,
    ).toBe("stored");
    expect(stampsOf(db, DS).metadata_quality_queued_version).toBe("1.1.0");
  });

  test("the same input after a new dispatch is a duplicate: no second row, the attempt closed", async () => {
    const report = await goodReport(DS, VERSION, COMMIT);
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    expect((await result(report)).body.stored).toBe("stored");
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true, nonce: "m".repeat(64) });
    expect(await result(report)).toEqual({
      status: 200,
      body: { ok: true, dataset_id: DS, stored: "duplicate" },
    });
    expect(records()).toHaveLength(1);
    expect(stampsOf(db, DS).metadata_quality_nonce).toBeUndefined();
  });

  test("a new input (the reader's facts) for the same version and checker adds a record", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    const without = await goodReport(DS, VERSION, COMMIT, "reader-match");
    expect((await result(without)).body.stored).toBe("stored");
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true, nonce: "m".repeat(64) });
    const withReader = await goodReport(DS, VERSION, COMMIT, "reader-match", {
      readerOfCommit: true,
    });
    expect((await result(withReader)).body.stored).toBe("stored");
    const rows = records();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => JSON.parse(r.facts).reader?.source_commit ?? null)).toEqual([
      null,
      COMMIT,
    ]);
  });

  /** Each refusal on a good report changed in one place: the word, what changed, the change. */
  const REFUSALS: [string, string, (r: Loose) => void][] = [
    [
      "report_invalid",
      "an unknown key",
      (r) => {
        r.extra = true;
      },
    ],
    [
      "report_invalid",
      "a negative count in the facts",
      (r) => {
        r.facts.metadataQuality.recordings.total = -1;
      },
    ],
    [
      "commit_mismatch",
      "another commit than the stamped one",
      (r) => {
        r.source_commit = "d".repeat(40);
      },
    ],
    [
      "document_too_large",
      "a document past the byte cap",
      (r) => {
        r.documents.metadataQuality.padding = "x".repeat(QUALITY_REPORT_MAX_BYTES / 3);
      },
    ],
    [
      "document_invalid",
      "a required member missing",
      (r) => {
        r.documents.metadataQuality.provenance.input_sha256 = undefined;
      },
    ],
    [
      "document_invalid",
      "a stale member, which the schema does not have",
      (r) => {
        r.documents.metadataQuality.stale = { dataset_version: "0.9.0" };
      },
    ],
    [
      "document_invalid",
      "a lone surrogate, which is not UTF-8",
      (r) => {
        r.documents.metadataQuality.items[0].id = "\ud800";
      },
    ],
    [
      "identity_mismatch",
      "the document names another commit",
      (r) => {
        r.documents.metadataQuality.provenance.source_commit = "d".repeat(40);
      },
    ],
    [
      "identity_mismatch",
      "the document names another version",
      (r) => {
        r.documents.metadataQuality.provenance.dataset_version = "0.9.0";
      },
    ],
    [
      "identity_mismatch",
      "the facts name a reader of another commit",
      (r) => {
        r.facts.metadataQuality.reader = {
          engine: "biosigio",
          version: "1.2.10",
          source_commit: "d".repeat(40),
          index_sha256: "e".repeat(64),
        };
      },
    ],
    [
      "checker_unknown",
      "another checker's name",
      (r) => {
        r.documents.metadataQuality.provenance.checker.name = "someone-else";
      },
    ],
    [
      "items_mismatch",
      "an item missing",
      (r) => {
        r.documents.metadataQuality.items.pop();
      },
    ],
    [
      "items_mismatch",
      "the items out of inventory order",
      (r) => {
        r.documents.metadataQuality.items.reverse();
      },
    ],
    [
      "items_inconsistent",
      "with greater than of",
      (r) => {
        const row = r.documents.metadataQuality.items.find((i: Loose) => i.of !== null);
        row.with = row.of + 1;
      },
    ],
  ];

  for (const [word, what, change] of REFUSALS) {
    test(`refused: ${word} (${what})`, async () => {
      stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
      const report = (await goodReport(DS, VERSION, COMMIT)) as Loose;
      change(report);
      const r = await result(report);
      expect(r).toEqual({ status: 422, body: { ok: false, refused: word } });
      expect(records()).toEqual([]);
      const s = stampsOf(db, DS);
      expect(s.metadata_quality_nonce).toBeUndefined();
      expect(s.metadata_quality_error).toBe(word);
      expect(s.metadata_quality_failures).toBe(1);
    });
  }

  test("every refusal word is reached: through the cases above, the deadline's own case, or its function", () => {
    const reached = new Set(REFUSALS.map(([w]) => w));
    // A facts object over its cap cannot pass the report's closed schema, so the route cannot see one;
    // the check stays as a second guard and is reached here.
    expect(METADATA_QUALITY_REFUSALS.filter((w) => !reached.has(w))).toEqual([
      "result_late",
      "facts_too_large",
    ]);
  });

  test("facts_too_large: the second guard, by the pure check", async () => {
    const report = (await goodReport(DS, VERSION, COMMIT)) as Loose;
    report.facts.metadataQuality.profiles = { big: "x".repeat(20_000) };
    expect(refusalOf(report as never, { version: VERSION, commit: COMMIT })).toEqual({
      refusal: "facts_too_large",
    });
  });

  test("result_late: a result posted past the deadline after its claim is refused, and stores nothing", async () => {
    const report = await goodReport(DS, VERSION, COMMIT);
    // The deadline is the job's 65-minute timeout plus 15 minutes for its posting tries.
    expect(METADATA_QUALITY_RESULT_DEADLINE_MINUTES).toBe(80);
    const D = METADATA_QUALITY_RESULT_DEADLINE_MINUTES;
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true, claimedMinutesAgo: D - 1 });
    expect((await result(report)).body.stored).toBe("stored");
    stampAttempt(db, DS, VERSION, COMMIT, {
      claimed: true,
      claimedMinutesAgo: D + 1,
      nonce: "m".repeat(64),
    });
    const late = await result(await goodReport(DS, VERSION, COMMIT, "eeg-placeholders"));
    expect(late).toEqual({ status: 422, body: { ok: false, refused: "result_late" } });
    expect(records()).toHaveLength(1);
    expect(stampsOf(db, DS)).toMatchObject({ metadata_quality_error: "result_late" });
    // An error word posted late is refused the same way.
    stampAttempt(db, DS, VERSION, COMMIT, {
      claimed: true,
      claimedMinutesAgo: D + 1,
      nonce: "k".repeat(64),
    });
    const lateError = await result({
      dataset_id: DS,
      version: VERSION,
      outcome: "error",
      error: "checker_failed",
    });
    expect(lateError.body).toEqual({ ok: false, refused: "result_late" });
  });

  test("the document cap is UTF-8 bytes, not characters", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    const report = (await goodReport(DS, VERSION, COMMIT)) as Loose;
    // About 40,000 characters and 80,000 bytes: under the cap in characters, over it in bytes.
    report.documents.metadataQuality.padding = "\u00e9".repeat(40_000);
    expect(JSON.stringify(report.documents.metadataQuality).length).toBeLessThan(65_536);
    expect(await result(report)).toEqual({
      status: 422,
      body: { ok: false, refused: "document_too_large" },
    });
  });

  test("an error outcome stores nothing and records its word", async () => {
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    const r = await result({
      dataset_id: DS,
      version: VERSION,
      outcome: "error",
      error: "tag_mismatch",
    });
    expect(r).toEqual({
      status: 200,
      body: { ok: true, dataset_id: DS, stored: "none", error: "tag_mismatch" },
    });
    expect(records()).toEqual([]);
    const s = stampsOf(db, DS);
    expect([
      s.metadata_quality_nonce,
      s.metadata_quality_error,
      s.metadata_quality_failures,
    ]).toEqual([undefined, "tag_mismatch", 1]);
  });

  test("a body over the callback cap is 413, and the report cap is the route's", async () => {
    expect(QUALITY_REPORT_MAX_BYTES).toBe(MAX_CALLBACK_BODY_BYTES);
    stampAttempt(db, DS, VERSION, COMMIT, { claimed: true });
    const report = (await goodReport(DS, VERSION, COMMIT)) as Loose;
    report.documents.metadataQuality.padding = "x".repeat(MAX_CALLBACK_BODY_BYTES);
    expect((await result(report)).status).toBe(413);
    expect(typeof stampsOf(db, DS).metadata_quality_nonce).toBe("string");
  });
});
