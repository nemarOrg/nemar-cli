/**
 * A data-plane read in production ignores `S3_ENDPOINT_URL` (#1987).
 *
 * The override is a test-only origin for S3 reads; `s3OptionsFromEnv` passes it through
 * `testS3EndpointOverride`, which honors it only in a recognized non-production environment.
 * Driven through the real `GET /<id>/<version>/summary.json` route on real SQLite, with a local
 * stand-in as the override's target. In `test` the stand-in serves the read (the control: the
 * stand-in is reachable and the route uses it); in `production`, an unset `ENVIRONMENT` or an
 * unknown one, the stand-in is NOT reached and the read goes to the bucket's own host.
 *
 * The bucket host is answered by an HTTP response fixture at the fetch boundary: the request is
 * recorded and answered with a distinguishable body, so nothing leaves the process and the URL
 * the production code built is what gets asserted. Every other non-local request is refused.
 *
 * CI TIER: unit-pure. Offline: a local `Bun.serve` stand-in, no real S3.
 */

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { dataRoutes } from "../src/routes/data";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { type FixtureServer, startFixtureServer } from "./helpers/fixture-server";

const ID = "nm000890";
const SUMMARY_KEY = `${ID}/version/v1.0.0-summary.json`;
const BUCKET_HOST_URL = `https://nemar.s3.us-east-2.amazonaws.com/${SUMMARY_KEY}`;

let db: Database;
let standin: FixtureServer;
let bucketHostRequests: string[];
const realFetch = globalThis.fetch;

beforeEach(() => {
  db = freshDb();
  standin = startFixtureServer({
    [SUMMARY_KEY]: new TextEncoder().encode('{"from":"standin"}'),
  });
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
     VALUES (?, ?, 1, 'active', 'public', 0)`,
  ).run(ID, ID);
  db.prepare(
    `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
     VALUES (?, '1.0.0', ?, 'ezid', '2026-01-01 00:00:00')`,
  ).run(ID, `10.5072/FK2${ID}`);

  bucketHostRequests = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith(standin.url)) return realFetch(input, init);
    if (new URL(href).hostname === "nemar.s3.us-east-2.amazonaws.com") {
      bucketHostRequests.push(href);
      return new Response('{"from":"bucket-host"}', {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected non-local request: ${href}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  standin.stop();
});

async function readSummary(environment: string | undefined): Promise<Response> {
  const hono = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  hono.route("/", dataRoutes);
  const env = {
    DB: realD1(db),
    ENVIRONMENT: environment,
    DATA_BASE_URL: "https://data.nemar.org",
    S3_ENDPOINT_URL: standin.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "secret",
  } as Bindings;
  return hono.request(`https://data.nemar.org/${ID}/v1.0.0/summary.json`, {}, env);
}

describe("summary.json: the S3 endpoint override is fenced to non-production", () => {
  test("control: in test the override is honored and the stand-in serves the read", async () => {
    const res = await readSummary("test");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ from: "standin" });
    expect(standin.requestLog.map((r) => r.url)).toEqual([SUMMARY_KEY]);
    expect(bucketHostRequests).toEqual([]);
  });

  for (const environment of ["production", undefined, "prod"]) {
    test(`ENVIRONMENT=${String(environment)}: the stand-in is NOT reached; the bucket's own host is`, async () => {
      const res = await readSummary(environment);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ from: "bucket-host" });
      expect(standin.requestLog).toEqual([]);
      expect(bucketHostRequests).toEqual([BUCKET_HOST_URL]);
    });
  }
});
