/** CI TIER: unit-pure. The Worker entry point with local Miniflare D1 and loopback S3. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import backend from "../src/index";
import { countD1 } from "../src/lib/d1-guard";
import type { VersionManifest } from "../src/services/manifest";
import type { Bindings } from "../src/types/bindings";
import { DrainingCache } from "./helpers/cache";
import { miniflareD1ForFile } from "./helpers/miniflare-d1";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

const DATASET = "nm000132";
const VERSION = "v1.1.1";
const HOST = "data.localhost";
const FIRST_FILE = "stimuli/task-N170/cars scrambled/S_back_V1.bmp";
const OTHER_FILE = "stimuli/task-N170/cars scrambled/S_back_V10.bmp";

const db = miniflareD1ForFile({
  seed: async (d1) => {
    await d1.batch([
      d1
        .prepare(
          `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
           VALUES (?, ?, -1, 'active', 'public', 0)`,
        )
        .bind(DATASET, DATASET),
      d1
        .prepare(
          `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
           VALUES (?, ?, '10.5072/test', 'ezid', '2026-04-04 06:05:15')`,
        )
        .bind(DATASET, VERSION.slice(1)),
    ]);
  },
});

let s3: S3ManifestStandin;
const cacheStorage = globalThis as { caches?: unknown };
let originalCaches: unknown;

beforeAll(async () => {
  const text = await Bun.file(`${import.meta.dir}/fixtures/manifest-nm000132-v1.1.1.json`).text();
  const manifest: VersionManifest = JSON.parse(text);
  s3 = startS3ManifestStandin();
  s3.put(`/${DATASET}/version/${VERSION}.json`, text);
  for (const path of [FIRST_FILE, OTHER_FILE]) {
    const file = manifest.files[path];
    s3.put(`/${DATASET}/objects/${file.key}`, new Uint8Array(file.size));
  }
});

afterAll(() => s3.stop());

beforeEach(() => {
  originalCaches = cacheStorage.caches;
  cacheStorage.caches = { default: new DrainingCache() };
});

afterEach(() => {
  cacheStorage.caches = originalCaches;
});

async function getData(version = VERSION, path = FIRST_FILE) {
  const env = {
    DB: db.d1 as unknown as D1Database,
    ENVIRONMENT: "test",
    DATA_HOSTNAME: HOST,
    S3_ENDPOINT_URL: s3.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "local-only",
  } as Bindings;
  const deferred: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(work: Promise<unknown>) {
      deferred.push(work);
    },
    passThroughOnException() {},
  } as ExecutionContext;
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const request = new Request(`http://${HOST}/${DATASET}/${version}/${encodedPath}`, {
    headers: { Accept: "text/html", "CF-Connecting-IP": "192.0.2.1" },
  });
  const result = await countD1(() => backend.fetch(request, env, ctx));
  await Promise.all(deferred);
  return result;
}

test.each([
  ["first pinned file GET", 1, VERSION, FIRST_FILE, false],
  ["repeat pinned file GET", 1, VERSION, FIRST_FILE, true],
  ["another file GET in the same pinned version", 1, VERSION, OTHER_FILE, true],
  ["latest file GET", 2, "latest", FIRST_FILE, false],
] as const)("%s has a D1 statement count of %i", async (_name, expected, version, path, warm) => {
  if (warm) expect((await getData()).value.status).toBe(302);
  const { value, statements } = await getData(version, path);
  expect(value.status).toBe(302);
  expect(statements).toBe(expected);
});

test.each([
  ["pinned HTML directory GET", 2, VERSION, "stimuli/task-N170/cars scrambled/", 200],
  ["latest HTML directory GET", 3, "latest", "stimuli/task-N170/cars scrambled/", 200],
  ["pinned missing-path GET", 2, VERSION, "missing-file.txt", 404],
  ["latest missing-path GET", 3, "latest", "missing-file.txt", 404],
] as const)("%s has a D1 statement count of %i", async (_name, expected, version, path, status) => {
  const { value, statements } = await getData(version, path);
  expect(value.status).toBe(status);
  expect(value.headers.get("Content-Type")).toStartWith("text/html");
  expect(statements).toBe(expected);
});

test("the next file GET refuses a dataset flipped private with a warm manifest", async () => {
  expect((await getData()).value.status).toBe(302);
  await db.d1
    .prepare("UPDATE datasets SET visibility = 'private' WHERE dataset_id = ?")
    .bind(DATASET)
    .run();
  try {
    // The data plane streams a manifest and revalidates its edge copy: the
    // visibility read runs on every request, ahead of the warm manifest.
    const { value } = await getData();
    expect(value.status).toBe(404);
  } finally {
    await db.d1
      .prepare("UPDATE datasets SET visibility = 'public' WHERE dataset_id = ?")
      .bind(DATASET)
      .run();
  }
});
