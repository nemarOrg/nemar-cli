// CI TIER: unit-pure. Migrated in-memory SQLite, loopback S3, and an in-process Cache API seam.
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { RECORDS_CACHE_PREFIX, dataRoutes } from "../src/routes/data";
import { publicGateKey } from "../src/services/public-gate";
import type { Bindings } from "../src/types/bindings";
import { DrainingCache } from "./helpers/cache";
import { freshDb, realD1 } from "./helpers/d1";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

const ID = "nm000132";
const VERSION = "v1.1.1";
const OBJECT = `/${ID}/version/${VERSION}-records.json`;
const KEY = `${RECORDS_CACHE_PREFIX}${ID}/${VERSION}`;
const BODY = '[\n  {"name":"électroencéphalographie"}\n]\n';
const CLIENT_CACHE_CONTROL = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
const ETAG = `"sha256:${createHash("sha256").update(BODY).digest("hex")}"`;

const cacheStorage = globalThis as { caches?: unknown };
let originalCaches: unknown;
let db: Database;
let env: Bindings;
let cache: DrainingCache;
let s3: S3ManifestStandin;

function seedVersion(version: string, createdAt: string): void {
  db.prepare(
    `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
     VALUES (?, ?, '10.5072/test', 'ezid', ?)`,
  ).run(ID, version, createdAt);
}

beforeEach(() => {
  db = freshDb();
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
     VALUES (?, 'Records route fixture', -1, 'active', 'public', 0)`,
  ).run(ID);
  seedVersion("1.1.1", "2026-04-04 06:05:15");
  s3 = startS3ManifestStandin();
  s3.put(OBJECT, BODY);
  originalCaches = cacheStorage.caches;
  cache = new DrainingCache();
  cacheStorage.caches = { default: cache };
  env = {
    DB: realD1(db),
    ENVIRONMENT: "test",
    DATA_HOSTNAME: "data.localhost",
    S3_ENDPOINT_URL: s3.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
  } as Bindings;
});

afterEach(() => {
  cacheStorage.caches = originalCaches;
  s3.stop();
  db.close();
});

async function get(version = VERSION, condition?: string): Promise<Response> {
  const work: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      work.push(promise);
    },
    passThroughOnException() {},
  } as ExecutionContext;
  const headers = condition === undefined ? undefined : { "If-None-Match": condition };
  const response = await dataRoutes.request(
    `http://data.localhost/${ID}/${version}/records.json`,
    { headers },
    env,
    ctx,
  );
  await Promise.all(work);
  return response;
}

test("hashes the bytes served and answers a cache hit without a second S3 read", async () => {
  const first = await get();
  expect(first.status).toBe(200);
  expect(first.headers.get("ETag")).toBe(ETAG);
  expect(first.headers.get("X-Nemar-Cache")).toBe("miss");
  expect(first.headers.get("Cache-Control")).toBe(CLIENT_CACHE_CONTROL);
  expect(await first.text()).toBe(BODY);
  expect(cache.store.get(KEY)?.status).toBe(200);
  expect(cache.store.get(KEY)?.headers.get("Cache-Control")).toBe("public, max-age=3600");
  expect(s3.log.map(({ path }) => path)).toEqual([OBJECT]);

  const second = await get();
  expect(second.status).toBe(200);
  expect(second.headers.get("ETag")).toBe(ETAG);
  expect(second.headers.get("X-Nemar-Cache")).toBe("hit");
  expect(second.headers.get("Cache-Control")).toBe(CLIENT_CACHE_CONTROL);
  expect(await second.text()).toBe(BODY);
  expect(s3.log.map(({ path }) => path)).toEqual([OBJECT]);
});

test("answers matching strong, weak, list and wildcard conditions with 304", async () => {
  for (const condition of [ETAG, `W/${ETAG}`, `"other,tag", W/${ETAG}, "third"`, "*"]) {
    const response = await get(VERSION, condition);
    expect(response.status).toBe(304);
    expect(response.body).toBeNull();
    expect(await response.text()).toBe("");
    expect(response.headers.get("ETag")).toBe(ETAG);
    expect(response.headers.get("Cache-Control")).toBe(CLIENT_CACHE_CONTROL);
  }
  // Even a cold conditional request filled the cache with a full 200 copy.
  const different = await get(VERSION, 'W/"different"');
  expect(different.status).toBe(200);
  expect(different.headers.get("X-Nemar-Cache")).toBe("hit");
  expect(await different.text()).toBe(BODY);
  expect(s3.log).toHaveLength(1);
});

test("a private dataset is refused without consulting the warm records cache", async () => {
  expect((await get()).status).toBe(200);
  expect(cache.store.has(KEY)).toBe(true);

  db.prepare("UPDATE datasets SET visibility = 'private' WHERE dataset_id = ?").run(ID);
  // The public gate's edge entry is the one removed on a visibility change.
  const gateKey = publicGateKey(env, ID);
  if (!gateKey) throw new Error("Missing fixture public gate key");
  expect(await cache.delete(gateKey)).toBe(true);
  const matchesBefore = cache.matches;
  const response = await get(VERSION, ETAG);
  expect(response.status).toBe(404);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(cache.matches - matchesBefore).toBe(1);
  expect(cache.store.has(KEY)).toBe(true);
  expect(s3.log).toHaveLength(1);
});

test.each([404, 503])(
  "S3 %i is served no-store and never put in the records cache",
  async (status) => {
    s3.setFixedStatus(OBJECT, status);
    const response = await get(VERSION, "*");
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(cache.puts).toBe(1); // Only the public gate.
    expect([...cache.store.keys()]).toEqual([publicGateKey(env, ID)]);
    expect(s3.log.map(({ status }) => status)).toEqual([status]);
  },
);

test("latest resolves the newest version and shares its version-tagged key", async () => {
  seedVersion("1.0.0", "2026-03-14 12:20:43");
  s3.put(`/${ID}/version/v1.0.0-records.json`, "[]");
  const latest = await get("latest");
  expect(latest.status).toBe(200);
  expect(await latest.text()).toBe(BODY);
  expect([...cache.store.keys()].filter((key) => key.startsWith(RECORDS_CACHE_PREFIX))).toEqual([
    `https://data.nemar.org/__edge/records/v1/${ID}/${VERSION}`,
  ]);
  expect((await get()).headers.get("X-Nemar-Cache")).toBe("hit");
  expect(s3.log.map(({ path }) => path)).toEqual([OBJECT]);
});

test("regenerated records replace the cached bytes after an hour", async () => {
  let now = Date.now();
  cache.getNow = () => now;
  expect((await get()).headers.get("ETag")).toBe(ETAG);
  s3.put(OBJECT, "[]");

  now += 3_599_000;
  expect((await get(VERSION, ETAG)).status).toBe(304);
  now += 1_000;
  const regenerated = await get(VERSION, ETAG);
  expect(regenerated.status).toBe(200);
  expect(regenerated.headers.get("X-Nemar-Cache")).toBe("miss");
  expect(regenerated.headers.get("ETag")).not.toBe(ETAG);
  expect(await regenerated.text()).toBe("[]");
  expect(s3.log.map(({ path }) => path)).toEqual([OBJECT, OBJECT]);
});
