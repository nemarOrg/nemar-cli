/**
 * The links the data plane writes into a body answer on the host they were written for (#1785).
 *
 * The over-bound `manifest.json` 413 names a `listing_url`, and a tombstone 404 names a
 * `last_seen_url`. Both are driven through the real worker entry (`worker.fetch`), so the
 * data-host fork in `index.ts` (which rewrites `data.nemar.org/<rest>` to `/data/<rest>` before
 * the data routes see it) is on the path, as it is in production. Each link is then FOLLOWED
 * through the same entry and must not 404: on `data.nemar.org` the link has no `/data` mount, and
 * on `api.nemar.org/data` (and the `/nemar/data` mount) it keeps the mount.
 *
 * Real SQLite with every migration, and a loopback HTTP stand-in for S3 through `S3_ENDPOINT_URL`
 * under ENVIRONMENT `test` (the override is fenced to non-production environments).
 *
 * CI TIER: unit-pure. Offline: a local `Bun.serve` stand-in, no real S3.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import worker from "../src/index";
import { MAX_MANIFEST_JSON_ENTRIES } from "../src/routes/data";
import { resetManifestAnswerMemo } from "../src/services/manifest-source";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { largeManifestEntryCount, largeManifestText } from "./helpers/large-manifest";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

const BIG = "nm000281";
const BIG_OPTS = { subjects: 100, runsPerSession: 50, datasetId: BIG };
const SMALL = "nm000779";
const HASH = "cd".repeat(32);
const KEY = `SHA256E-s10--${HASH}.edf.gz`;
const REMOVED = "sub-01/eeg/sub-01_task-rest_eeg.edf.gz";
const KEPT = "sub-02/eeg/sub-02_task-rest_eeg.edf.gz";
const TIMEOUT_MS = 60_000;

function manifest(version: string, paths: string[]): string {
  return JSON.stringify({
    dataset_id: SMALL,
    version,
    doi: null,
    concept_doi: null,
    created: "2026-11-01T00:00:00Z",
    files: Object.fromEntries(
      paths.map((p) => [p, { key: KEY, size: 10, checksum: `sha256:${HASH}` }]),
    ),
  });
}

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let s3: S3ManifestStandin;
let db: Database;

beforeAll(() => {
  s3 = startS3ManifestStandin();
  s3.put(`/${BIG}/version/v1.0.3.json`, largeManifestText(BIG_OPTS));
  s3.put(`/${SMALL}/version/v1.0.0.json`, manifest("1.0.0", [REMOVED, KEPT]));
  s3.put(`/${SMALL}/version/v1.1.0.json`, manifest("1.1.0", [KEPT]));
  s3.put(`/${SMALL}/objects/${KEY}`, "0123456789");
});
afterAll(() => s3.stop());

function seed(id: string, versions: [string, string][]) {
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
     VALUES (?, ?, 1, 'active', 'public', 0)`,
  ).run(id, id);
  for (const [v, created] of versions) {
    db.prepare(
      `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
       VALUES (?, ?, ?, 'ezid', ?)`,
    ).run(id, v, `10.5072/FK2${id}${v}`, created);
  }
}

beforeEach(() => {
  db = freshDb();
  seed(BIG, [["1.0.3", "2026-11-01 00:00:00"]]);
  seed(SMALL, [
    ["1.0.0", "2026-10-01 00:00:00"],
    ["1.1.0", "2026-11-01 00:00:00"],
  ]);
  resetManifestAnswerMemo();
});

function env(dataHostname?: string): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "test",
    DATA_BASE_URL: "https://data.nemar.org",
    ...(dataHostname ? { DATA_HOSTNAME: dataHostname } : {}),
    S3_ENDPOINT_URL: s3.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "secret",
  } as Bindings;
}

async function call(url: string, dataHostname?: string, init: RequestInit = {}): Promise<Response> {
  resetManifestAnswerMemo();
  const headers = { "CF-Connecting-IP": "192.0.2.1" };
  const request = new Request(url, { redirect: "manual", headers, ...init });
  return worker.fetch(request, env(dataHostname), ctx);
}

/** Percent-encode the id's first letter: the route decodes it, the raw path keeps it. */
function encodedId(id: string): string {
  return `%${id.charCodeAt(0).toString(16).toUpperCase()}${id.slice(1)}`;
}

interface Case {
  /** The public base the request is made on, and the base each link must carry. */
  base: string;
  /** The staging worker answers the data plane on its own host (`DATA_HOSTNAME`). */
  dataHostname?: string;
  /** Request the dataset by a percent-encoded id. */
  encoded?: boolean;
}

const CASES: Case[] = [
  { base: "https://data.nemar.org" },
  { base: "https://api.nemar.org/data" },
  { base: "https://api.nemar.org/nemar/data" },
  { base: "https://data-test.nemar.org", dataHostname: "data-test.nemar.org" },
  { base: "https://data.nemar.org", encoded: true },
  { base: "https://api.nemar.org/data", encoded: true },
  { base: "https://api.nemar.org/nemar/data", encoded: true },
];

function label(c: Case): string {
  return `${c.base}${c.encoded ? " (percent-encoded id)" : ""}`;
}

describe("the over-bound manifest.json names a listing that answers on its own host", () => {
  for (const c of CASES) {
    test(
      label(c),
      async () => {
        expect(largeManifestEntryCount(BIG_OPTS)).toBeGreaterThan(MAX_MANIFEST_JSON_ENTRIES);
        const id = c.encoded ? encodedId(BIG) : BIG;
        const res = await call(`${c.base}/${id}/latest/manifest.json`, c.dataHostname);
        expect(res.status).toBe(413);
        const body = (await res.json()) as { listing_url: string; error: string };
        expect(body.listing_url).toBe(`${c.base}/${BIG}/v1.0.3/?format=json`);
        expect(body.error).toContain(body.listing_url);

        const listing = await call(body.listing_url, c.dataHostname);
        expect(listing.status).toBe(200);
        expect(listing.headers.get("Content-Type")).toContain("application/json");

        // The full list (#1506) is named on the same base, and answers there with its redirect.
        const full = (body as unknown as { full_manifest_url: string }).full_manifest_url;
        expect(full).toBe(`${c.base}/${BIG}/v1.0.3/files.json.gz`);
        expect(body.error).toContain(full);
        const fullRes = await call(full, c.dataHostname);
        expect(fullRes.status).toBe(302);
        expect(fullRes.headers.get("Location")).toContain(`/${BIG}/version/v1.0.3-files.json.gz?`);
      },
      TIMEOUT_MS,
    );
  }
});

describe("a tombstone's last_seen_url answers on its own host", () => {
  for (const c of CASES) {
    test(label(c), async () => {
      const id = c.encoded ? encodedId(SMALL) : SMALL;
      const res = await call(`${c.base}/${id}/v1.1.0/${REMOVED}`, c.dataHostname);
      expect(res.status).toBe(404);
      const body = (await res.json()) as { reason: string; last_seen_url: string };
      expect(body.reason).toBe("removed");
      expect(body.last_seen_url).toBe(`${c.base}/${SMALL}/v1.0.0/${REMOVED}`);

      const follow = await call(body.last_seen_url, c.dataHostname, { method: "HEAD" });
      expect(follow.status).toBe(200);
    });
  }
});
