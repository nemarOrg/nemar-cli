/**
 * nemar-api passes the backend conformance suite (ADR 0197): the whole suite, in process, through
 * `worker.fetch`, so the host fork, the routes and the global middleware are the production ones, over
 * a database with every migration and a loopback stand-in for S3 that holds a real dataset's manifest.
 * Nothing of nemar-api is replaced. The suite's own cases, each made to fail, are
 * `test/backend-conformance.unit.test.ts`.
 *
 * No one dataset of nemar-api can be asked every case. Anyone may read a published one, so its `errors`
 * cases are skipped; the last test asks them of a pre-published one, with its owner's key and a
 * stranger's, whose manifest is a 404 for its owner too, as the data plane serves published datasets
 * only.
 *
 * CI TIER: unit-pure. Offline: a local `Bun.serve` stand-in, no real S3.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CaseResult,
  type ConformanceCredential,
  runBackendConformance,
} from "../../shared/contract/backend-conformance/run";
import worker from "../src/index";
import { ABSENT_DATASET_ID } from "../src/services/datasetId";
import { resetManifestAnswerMemo } from "../src/services/manifest-source";
import type { Bindings } from "../src/types/bindings";
import {
  BYPASS,
  ISSUER,
  MEMBER_KEY,
  OWNER_KEY,
  type OidcHarness,
  startOidcHarness,
} from "./helpers/oidc-harness";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

const PUBLISHED = "nm000132";
const PRE_PUBLISHED = "nm000200";
const MANIFEST = readFileSync(
  join(import.meta.dir, "fixtures/manifest-nm000132-v1.1.1.json"),
  "utf8",
);

const bearer = (key: string): ConformanceCredential => ({
  header: "Authorization",
  value: `Bearer ${key}`,
});

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let h: OidcHarness;
let s3: S3ManifestStandin;

beforeAll(() => {
  s3 = startS3ManifestStandin();
  s3.put(`/${PUBLISHED}/version/v1.1.1.json`, MANIFEST);
});
afterAll(() => s3.stop());

function seed(id: string, visibility: "public" | "private", version: string): void {
  h.db
    .prepare(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
       VALUES (?, ?, ?, 'active', ?, 0)`,
    )
    .run(id, `Dataset ${id}`, h.ids.owner, visibility);
  h.db
    .prepare(
      "INSERT INTO dataset_versions (dataset_id, version, doi, provider) VALUES (?, ?, ?, 'ezid')",
    )
    .run(id, version, `10.5072/FK2${id}`);
}

beforeEach(async () => {
  resetManifestAnswerMemo();
  h = await startOidcHarness({
    DATA_BASE_URL: "https://data.nemar.org",
    S3_ENDPOINT_URL: s3.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "secret",
  } as Partial<Bindings>);
  seed(PUBLISHED, "public", "1.1.1");
  seed(PRE_PUBLISHED, "private", "1.0.0");
});

interface Sent {
  origin: string;
  authorization: string | null;
}

/** One run against the Worker, and where each request went with which credential. */
async function conform(target: {
  dataset: string;
  credential?: ConformanceCredential;
  otherCredential?: ConformanceCredential;
}): Promise<{ results: CaseResult[]; sent: Sent[] }> {
  const sent: Sent[] = [];
  const results = await runBackendConformance({
    base: ISSUER,
    unknown: ABSENT_DATASET_ID,
    ...target,
    fetch: async (request) => {
      sent.push({
        origin: new URL(request.url).origin,
        authorization: request.headers.get("Authorization"),
      });
      const headers = new Headers(request.headers);
      // The rate limiter's documented bypass: bun has no Cache API for it to count in.
      headers.set("X-Test-Bypass", BYPASS);
      return worker.fetch(new Request(request, { headers }), h.env, ctx);
    },
  });
  for (const { id, detail } of results) {
    for (const key of [OWNER_KEY, MEMBER_KEY]) expect(detail, id).not.toContain(key);
    expect(detail, id).not.toMatch(/https?:|\?/);
  }
  return { results, sent };
}

const outcomes = (results: readonly CaseResult[]) =>
  Object.fromEntries(results.map(({ id, outcome, detail }) => [id, `${outcome}: ${detail}`]));

const NEEDS_OTHER = "skipped: needs another account's credential";

describe("nemar-api passes the suite of the contract it declares", () => {
  test("every case of a published dataset passes, but those that need a dataset not everyone may read", async () => {
    const { results } = await conform({ dataset: PUBLISHED, credential: bearer(OWNER_KEY) });
    expect(outcomes(results)).toEqual({
      "descriptor.answers": "pass: 200",
      "descriptor.parses": "pass: a client reads it",
      "descriptor.version": "pass: 1.0.0",
      "descriptor.words": "pass: every word is the contract's",
      "descriptor.capabilities": "pass: 2 declared, each with cases",
      "descriptor.paths": "pass: no absolute address",
      "descriptor.headers": "pass: Cache-Control, X-Nemar-Api-Version",
      "descriptor.open": "pass: the same bytes with a credential",
      "catalog.ids": "pass: datasets.ids matches both",
      // The owner's key: the pre-published dataset is in the list too.
      "catalog.list": "pass: 200, 2 entries",
      "catalog.item": "pass: 200",
      "catalog.unknown": "pass: 404",
      "manifest.entries": `pass: 200, ${Object.keys(JSON.parse(MANIFEST).files).length} entries`,
      "manifest.git-tracked": "pass: 200",
      "manifest.annexed": "pass: 200",
      "errors.item": NEEDS_OTHER,
      "errors.manifest": NEEDS_OTHER,
    });
  });

  test("a reader with no key gets the same, but for the one case that compares the two", async () => {
    const { results } = await conform({ dataset: PUBLISHED });
    const notPassed = results.filter(({ outcome }) => outcome !== "pass").map(({ id }) => id);
    expect(notPassed).toEqual(["descriptor.open", "errors.item", "errors.manifest"]);
    expect(results.filter(({ outcome }) => outcome === "fail")).toEqual([]);
  });

  test("the key goes to the API's origin alone, though every file's address is the data host's", async () => {
    const { sent } = await conform({ dataset: PUBLISHED, credential: bearer(OWNER_KEY) });
    const byOrigin = (origin: string) => sent.filter((request) => request.origin === origin);
    expect(byOrigin("https://data.nemar.org").map((request) => request.authorization)).toEqual([
      null,
      null,
    ]);
    expect(byOrigin(ISSUER).length).toBe(sent.length - 2);
    expect(byOrigin(ISSUER).some((request) => request.authorization !== null)).toBe(true);
  });

  test("a stranger's answers for a pre-published dataset are those for one that is not there", async () => {
    const { results } = await conform({
      dataset: PRE_PUBLISHED,
      credential: bearer(OWNER_KEY),
      otherCredential: bearer(MEMBER_KEY),
    });
    const said = outcomes(results);
    expect(said["catalog.item"]).toBe("pass: 200");
    expect(said["manifest.entries"]).toBe("fail: 404 at manifest, not 200");
    expect(said["errors.item"]).toBe("pass: 404 for both");
    expect(said["errors.manifest"]).toBe("pass: 404 for both");
  });
});
