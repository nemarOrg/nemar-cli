/**
 * The MeSH mirror's daily cron: the REAL `scheduled()` entry point fired with the mirror's own cron
 * string, and `runMeshSyncCron` (what that branch starts) called directly, on Miniflare D1 with
 * every migration applied, against the `Bun.serve` stand-in for NLM's download directory serving
 * the committed desc2026 excerpt (14 descriptors, 88 terms) at `desc<now's UTC year>.gz`.
 *
 * `scheduled()` receives a recording `ctx` whose `waitUntil` collects the promises it is handed:
 * the daily section hands it many, so exactly one call proves the mirror's branch returned before
 * it. Every env handed over carries no credential and points every MeSH base URL at the stand-in,
 * and a fence on `fetch` refuses any host but loopback for the whole file, so even a mutant that
 * falls through to the daily section reaches nothing real.
 *
 * MUTATIONS (each fails a test below): remove the early `return` of the mirror's branch in
 * `scheduled()` (more than one `waitUntil`); drop its production guard (a `waitUntil` outside
 * production); stop counting chunk steps (the 4-chunk test); continue after `failed` (the 503
 * test).
 *
 * CI TIER: unit-pure. Miniflare D1 in memory and a loopback stand-in; nothing is spawned.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import worker from "../src/index";
import { MESH_SYNC_CRON, runMeshSyncCron } from "../src/services/mesh/cron";
import { readMeshMirrorState } from "../src/services/mesh/store";
import type { Bindings } from "../src/types/bindings";
import { logged } from "./helpers/logs";
import { applyMigrations, migrationFiles } from "./helpers/miniflare-d1";
import {
  type NlmMeshDownloadStandin,
  startNlmMeshDownloadStandin,
} from "./helpers/nlm-mesh-download-standin";

const FIXTURE_XML = new Uint8Array(
  readFileSync(join(import.meta.dir, "fixtures/mesh/desc2026-excerpt.xml")),
);
const TEST_FLOORS = { minDescriptors: 1, minTerms: 1, minShareOfActive: 0.9 };
const NOW = new Date("2026-03-02T05:20:00Z");
const YEAR = NOW.getUTCFullYear();
const LAST_MODIFIED = "Wed, 12 Aug 2026 18:33:47 GMT";
const ETAG = '"1008a44-658ddd3fe86cb"';

let mf: Miniflare;
let nlm: NlmMeshDownloadStandin;
let counter = 0;
const DB_COUNT = 12;
let db: D1Database;
const realFetch = globalThis.fetch;
const refusedHosts: string[] = [];

beforeAll(() => {
  // Loopback only: the stand-in, Miniflare's D1 proxy. Anything else is recorded and refused.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      refusedHosts.push(url.hostname);
      return Promise.reject(new Error(`test fence: ${url.hostname} is not reachable from here`));
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  nlm = startNlmMeshDownloadStandin();
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    d1Databases: Object.fromEntries(
      Array.from({ length: DB_COUNT }, (_, i) => [`DB${i + 1}`, `mesh-cron-${i + 1}`]),
    ),
  });
});

afterAll(async () => {
  nlm.stop();
  await mf.dispose();
  globalThis.fetch = realFetch;
});

beforeEach(async () => {
  counter += 1;
  if (counter > DB_COUNT) throw new Error("raise DB_COUNT");
  db = (await mf.getD1Database(`DB${counter}`)) as unknown as D1Database;
  await applyMigrations(db, migrationFiles());
  nlm.files.clear();
  nlm.headStatus.clear();
  nlm.getOverride = null;
  nlm.log.length = 0;
  refusedHosts.length = 0;
  nlm.files.set(YEAR, { xml: FIXTURE_XML, lastModified: LAST_MODIFIED, etag: ETAG });
});

/** No credential of any kind, and every MeSH origin at the stand-in. */
function env(environment: string): Bindings {
  return {
    DB: db,
    ENVIRONMENT: environment,
    MESH_DOWNLOAD_BASE_URL: nlm.url,
    MESH_NLM_BASE_URL: nlm.url,
    MESH_OLS_BASE_URL: nlm.url,
  } as unknown as Bindings;
}

/** Fire `scheduled()` with the mirror's cron; the promises it handed to `waitUntil`. */
async function fire(environment: string): Promise<{ handed: Promise<unknown>[]; lines: string[] }> {
  const handed: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => void handed.push(p),
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  const event = { cron: MESH_SYNC_CRON, scheduledTime: NOW.getTime() } as ScheduledEvent;
  const lines = await logged(async () => {
    await worker.scheduled(event, env(environment), ctx);
    await Promise.allSettled(handed);
  });
  return { handed, lines };
}

async function syncRow(): Promise<unknown> {
  return db.prepare("SELECT * FROM mesh_sync_state").all();
}

async function rows(sql: string): Promise<number> {
  const row = await db.prepare(sql).first<{ n: number }>();
  return row?.n ?? -1;
}

describe("scheduled() with the mirror's cron", () => {
  test("in production: one waitUntil, which leaves the 14-record load refused under the production floors", async () => {
    const { handed, lines } = await fire("production");
    expect(handed).toHaveLength(1);
    expect(refusedHosts).toEqual([]);

    const state = await readMeshMirrorState(db);
    expect(state.active).toBeNull();
    expect(state.loading).toBeNull();
    expect(state.sync.refused).toMatchObject({
      year: YEAR,
      lastModified: LAST_MODIFIED,
      etag: ETAG,
      at: NOW.toISOString(),
    });
    expect(state.sync.lastCheckOkAt).toBe(NOW.toISOString());
    expect(lines[0]).toBe("[mesh-sync] start");
    expect(lines).toContain(
      "[mesh-sync] steps=2 last=activation_refused freshness=empty reasons=none alerted=none",
    );
    expect(nlm.log.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      `GET /desc${YEAR}.gz`,
      `HEAD /desc${YEAR}.gz`,
      `HEAD /desc${YEAR + 1}.gz`,
    ]);
  });

  for (const environment of ["staging", "development", "test"]) {
    test(`in ${environment}: no waitUntil, no request and no write`, async () => {
      const before = await syncRow();
      const { handed } = await fire(environment);
      expect(handed).toHaveLength(0);
      expect(nlm.log).toHaveLength(0);
      expect(refusedHosts).toEqual([]);
      expect(await rows("SELECT COUNT(*) AS n FROM mesh_releases")).toBe(0);
      expect(await rows("SELECT COUNT(*) AS n FROM audit_log")).toBe(0);
      expect(await syncRow()).toEqual(before);
    });
  }
});

describe("runMeshSyncCron", () => {
  test("loads and activates the fixture in one run at 5 records a chunk, then idles", async () => {
    const r = await runMeshSyncCron(env("production"), {
      now: NOW,
      floors: TEST_FLOORS,
      chunkDescriptors: 5,
    });
    expect(r).toEqual({
      steps: 5,
      last: "idle",
      freshness: { status: "current", reasons: [] },
      alerted: [],
    });
    expect(nlm.log.filter((q) => q.method === "GET")).toHaveLength(3);
    expect((await readMeshMirrorState(db)).active?.descriptorCount).toBe(14);
  });

  test("stops after 4 chunk steps, and the next run finishes the load", async () => {
    const opts = { now: NOW, floors: TEST_FLOORS, chunkDescriptors: 3 };
    const first = await runMeshSyncCron(env("production"), opts);
    expect(first).toMatchObject({ steps: 5, last: "loaded_chunk" });
    expect(nlm.log.filter((q) => q.method === "GET")).toHaveLength(4);
    expect((await readMeshMirrorState(db)).loading?.cursor).toBe(12);

    const second = await runMeshSyncCron(env("production"), opts);
    expect(second).toMatchObject({
      steps: 2,
      last: "idle",
      freshness: { status: "current", reasons: [] },
    });
    expect((await readMeshMirrorState(db)).active?.descriptorCount).toBe(14);
  });

  test("stops at a failed check after one step", async () => {
    nlm.headStatus.set(YEAR, 503);
    nlm.headStatus.set(YEAR + 1, 503);
    const r = await runMeshSyncCron(env("production"), { now: NOW, floors: TEST_FLOORS });
    expect(r).toMatchObject({ steps: 1, last: "failed", freshness: { status: "empty" } });
    expect(nlm.log.filter((q) => q.method === "HEAD")).toHaveLength(2);
  });

  test("refuses outside production on its own", async () => {
    expect(await runMeshSyncCron(env("staging"), { now: NOW })).toBeNull();
    expect(nlm.log).toHaveLength(0);
  });
});

describe("wrangler-sccn.toml", () => {
  const config = Bun.TOML.parse(
    readFileSync(join(import.meta.dir, "../wrangler-sccn.toml"), "utf8"),
  ) as {
    triggers?: { crons?: string[] };
    env?: { dev?: { triggers?: { crons?: string[] } } };
  };

  test("the mirror's cron fires in production only", () => {
    expect(config.triggers?.crons).toContain(MESH_SYNC_CRON);
    expect(config.env?.dev?.triggers?.crons ?? []).not.toContain(MESH_SYNC_CRON);
  });
});
