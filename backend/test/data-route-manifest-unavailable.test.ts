/**
 * An unreadable version manifest answers 503, not "Version not published" (#1507).
 *
 * When S3 answers the manifest object with a 5xx, or with a 403 that survives the signed fallback
 * (dead credentials, IAM without GetObject), the data plane cannot tell whether the version exists.
 * `manifest.json`, a file GET, a directory listing and a HEAD then answer 503 with `Retry-After`
 * and `Cache-Control: no-store` ("A transient backend condition answers 503 with Retry-After"),
 * recorded as `s3-manifest-unavailable`; only a real absence (S3's 404) still answers 404
 * "Version not published". `metadata.json` keeps serving without its digest (ADR 0005, availability
 * is reported, never a precondition for serving) but is not cacheable while the digest is missing for
 * that reason. The tombstone hint and the "removed since" footer keep degrading silently.
 *
 * Driven through the real worker entry (`worker.fetch`) on the data host, so the host fork, the
 * no-store middleware and the error recorder are all on the path. Real SQLite with every migration,
 * a loopback HTTP stand-in for S3 through `S3_ENDPOINT_URL` under ENVIRONMENT `test` (the override is
 * fenced to non-production environments), and an Analytics Engine binding whose `writeDataPoint`
 * appends to an array (the accepted test binding, as in `server-errors.test.ts`).
 *
 * CI TIER: unit-pure. Offline: a local `Bun.serve` stand-in, no real S3.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import worker from "../src/index";
import {
  ERROR_REASON_HEADER,
  __resetServerErrorCapForTests,
} from "../src/middleware/server-errors";
import { MANIFEST_UNAVAILABLE_RETRY_AFTER_SECONDS } from "../src/routes/data";
import { resetManifestAnswerMemo } from "../src/services/manifest-source";
import { getManifest, headManifestObject, s3OptionsFromEnv } from "../src/services/s3";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

const ID = "nm000779";
const HASH = "cd".repeat(32);
const KEY = `SHA256E-s10--${HASH}.edf.gz`;
const FILE = "sub-01/eeg/sub-01_task-rest_eeg.edf.gz";
const KEPT = "sub-02/eeg/sub-02_task-rest_eeg.edf.gz";
const V1 = `/${ID}/version/v1.0.0.json`;
const V2 = `/${ID}/version/v1.1.0.json`;
const BASE = `https://data.nemar.org/${ID}`;

function manifest(version: string, paths: string[]): string {
  return JSON.stringify({
    dataset_id: ID,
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
let points: AnalyticsEngineDataPoint[];

beforeAll(() => {
  s3 = startS3ManifestStandin();
});
afterAll(() => s3.stop());

beforeEach(() => {
  db = freshDb();
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
     VALUES (?, ?, 1, 'active', 'public', 0)`,
  ).run(ID, ID);
  for (const [v, created] of [
    ["1.0.0", "2026-10-01 00:00:00"],
    ["1.1.0", "2026-11-01 00:00:00"],
  ]) {
    db.prepare(
      `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
       VALUES (?, ?, ?, 'ezid', ?)`,
    ).run(ID, v, `10.5072/FK2${ID}${v}`, created);
  }
  // v1.0.0 has FILE and KEPT; v1.1.0 removed FILE.
  s3.put(V1, manifest("1.0.0", [FILE, KEPT]));
  s3.put(V2, manifest("1.1.0", [KEPT]));
  s3.put(`/${ID}/objects/${KEY}`, "0123456789");
  s3.setFixedStatus(V1, null);
  s3.setFixedStatus(V2, null);
  points = [];
  __resetServerErrorCapForTests();
  resetManifestAnswerMemo();
});

function env(): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "test",
    DATA_BASE_URL: "https://data.nemar.org",
    S3_ENDPOINT_URL: s3.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "secret",
    ANALYTICS_ERRORS: {
      writeDataPoint: (point?: AnalyticsEngineDataPoint) => {
        if (point) points.push(point);
      },
    } as AnalyticsEngineDataset,
  } as Bindings;
}

async function call(url: string, init: RequestInit = {}) {
  resetManifestAnswerMemo();
  const res = await worker.fetch(new Request(url, init), env(), ctx);
  return { status: res.status, headers: res.headers, body: await res.text() };
}

/** The four primary answers that read the version's own manifest. */
const PRIMARY: { name: string; url: string; init?: RequestInit }[] = [
  { name: "manifest.json", url: `${BASE}/v1.0.0/manifest.json` },
  { name: "file GET", url: `${BASE}/v1.0.0/${FILE}`, init: { redirect: "manual" } },
  { name: "directory JSON", url: `${BASE}/v1.0.0/sub-01/?format=json` },
  { name: "file HEAD", url: `${BASE}/v1.0.0/${FILE}`, init: { method: "HEAD" } },
];

describe("an unreadable manifest answers 503 with Retry-After and no-store (#1507)", () => {
  for (const status of [500, 403]) {
    for (const p of PRIMARY) {
      test(`S3 ${status} on the manifest: ${p.name} answers 503`, async () => {
        s3.setFixedStatus(V1, status);
        const r = await call(p.url, p.init);
        expect(r.status).toBe(503);
        expect(r.headers.get("Retry-After")).toBe(String(MANIFEST_UNAVAILABLE_RETRY_AFTER_SECONDS));
        expect(r.headers.get("Cache-Control")).toBe("no-store");
        expect(r.headers.get(ERROR_REASON_HEADER)).toBeNull();
        if (p.init?.method !== "HEAD") {
          const body = JSON.parse(r.body) as { error: string; retry_after: number };
          expect(body.error).toBe("Service Unavailable");
          expect(body.retry_after).toBe(MANIFEST_UNAVAILABLE_RETRY_AFTER_SECONDS);
          expect(r.body).not.toContain("Version not published");
        }
        expect(points.map((pt) => [pt.doubles?.[0], pt.blobs?.[6]])).toEqual([
          [503, "s3-manifest-unavailable"],
        ]);
      });
    }
  }

  test("the 403 case really went through the signed fallback before giving up", async () => {
    s3.setFixedStatus(V1, 403);
    const before = s3.log.length;
    await call(`${BASE}/v1.0.0/manifest.json`);
    const tried = s3.log.slice(before).filter((l) => l.path === V1);
    expect(tried.map((l) => [l.signed, l.status])).toEqual([
      [false, 403],
      [true, 403],
    ]);
  });

  for (const p of PRIMARY) {
    test(`control, the manifest object removed: ${p.name} still answers 404`, async () => {
      s3.remove(V1);
      const r = await call(p.url, p.init);
      expect(r.status).toBe(404);
      expect(r.headers.get("Retry-After")).toBeNull();
      if (p.init?.method !== "HEAD") {
        expect(JSON.parse(r.body)).toEqual({ error: "Version not published" });
      }
      expect(points).toEqual([]);
    });
  }

  test("control, a readable manifest: the file GET still redirects", async () => {
    const r = await call(`${BASE}/v1.0.0/${FILE}`, { redirect: "manual" });
    expect(r.status).toBe(302);
  });
});

describe("metadata.json keeps its 200 but is uncacheable when the digest was unavailable", () => {
  test("S3 500 on the latest manifest: 200 with no-store and no BIDS index", async () => {
    s3.setFixedStatus(V2, 500);
    const r = await call(`${BASE}/metadata.json`);
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const doc = JSON.parse(r.body) as { extensions: { nemar: { bids_index: unknown } } };
    expect(doc.extensions.nemar.bids_index).toBeNull();
  });

  test("S3 403 on the latest manifest: 200 with no-store", async () => {
    s3.setFixedStatus(V2, 403);
    const r = await call(`${BASE}/metadata.json`);
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
  });

  test("control: a readable manifest keeps the 60-second lifetime", async () => {
    const r = await call(`${BASE}/metadata.json`);
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=60");
  });

  test("control: an absent manifest is a stable answer and keeps the 60-second lifetime", async () => {
    s3.remove(V2);
    const r = await call(`${BASE}/metadata.json`);
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=60");
  });
});

describe("the secondary reads keep their silent degrade", () => {
  test("tombstone walk: an unreadable older manifest only costs the hint", async () => {
    // FILE is gone from v1.1.0; the walk would find it in v1.0.0, which S3 now refuses.
    s3.setFixedStatus(V1, 500);
    const r = await call(`${BASE}/v1.1.0/${FILE}`);
    expect(r.status).toBe(404);
    const body = JSON.parse(r.body) as { error: string; last_seen_version?: string };
    expect(body.last_seen_version).toBeUndefined();
    expect(points).toEqual([]);
  });

  test("control: with v1.0.0 readable the walk does find it", async () => {
    const r = await call(`${BASE}/v1.1.0/${FILE}`);
    expect(r.status).toBe(404);
    expect((JSON.parse(r.body) as { last_seen_version?: string }).last_seen_version).toBe("v1.0.0");
  });

  test("removed-since footer: an unreadable prior manifest only costs the footer", async () => {
    s3.setFixedStatus(V1, 500);
    const r = await call(`${BASE}/v1.1.0/`, { headers: { Accept: "text/html" } });
    expect(r.status).toBe(200);
    expect(r.body).not.toContain("sub-01");
  });

  test("control: with v1.0.0 readable the footer names the removed directory", async () => {
    const r = await call(`${BASE}/v1.1.0/`, { headers: { Accept: "text/html" } });
    expect(r.status).toBe(200);
    expect(r.body).toContain("sub-01");
  });
});

describe("getManifest and headManifestObject no longer read a refusal as absence", () => {
  test("getManifest: 404 is null, a 403 that survives the signed fallback throws", async () => {
    const opts = s3OptionsFromEnv(env());
    s3.remove(V1);
    expect(await getManifest(opts, ID, "v1.0.0")).toBeNull();
    s3.put(V1, manifest("1.0.0", [FILE]));
    s3.setFixedStatus(V1, 403);
    await expect(getManifest(opts, ID, "v1.0.0")).rejects.toThrow(
      "forbidden-after-signed-fallback",
    );
  });

  test("headManifestObject: 404 is absent, a 403 that survives the signed fallback throws", async () => {
    const opts = s3OptionsFromEnv(env());
    s3.remove(V1);
    expect(await headManifestObject(opts, ID, "v1.0.0")).toEqual({ kind: "absent" });
    s3.put(V1, manifest("1.0.0", [FILE]));
    s3.setFixedStatus(V1, 403);
    await expect(headManifestObject(opts, ID, "v1.0.0")).rejects.toThrow(
      "forbidden-after-signed-fallback",
    );
  });
});
