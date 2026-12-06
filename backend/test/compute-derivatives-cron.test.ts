/**
 * The derivative store's own cron (ADR 0148 decision 9, as amended): the REAL `scheduled()` entry point, through
 * the Worker's default export (the D1 guard and the heartbeat ledger around it), fired with
 * `DERIVATIVE_STORE_CRON` ("* * * * *") and with the auto-import tick (`AUTO_IMPORT_CRON`).
 *
 * The world is the derivative store suite's: a real migrated database, Miniflare's R2 through the Worker's own
 * bindings for the records, results and derivatives buckets, the S3-interface stand-in over those buckets for
 * the server-side copy, and a loopback stand-in for the two external services a Zarr dispatch reads (GitHub,
 * and the serving copy's index). Nothing of NEMAR is stood in for. A runner job is dispatched through the real
 * `dispatchPipelineJob`, its product and the launcher's manifest are written where the launcher would have
 * uploaded them, and its job is set `finished`; its stamp is left `dispatched`, as production has it until
 * something runs the stamp sync.
 *
 * The pass is observed by what it leaves: the stamp `succeeded`, a `stored` derivative row and its objects, and
 * the ledger's rows. `scheduled()` receives a recording `ctx` whose `waitUntil` collects the promises it is
 * handed: the ledger's finalizer hands it one, and the pass adds one in production. A fence on `fetch` answers
 * every host but the loopback 503 and records it, so a job of the tick reaches nothing real.
 *
 * MUTATIONS (each fails a test below): move the pass back into the tick's branch (the production test finds the
 * stamp open and the tick test finds it closed); drop the production guard of the pass's branch (the staging
 * test counts an extra `waitUntil`, though the pass itself still refuses there); drop the branch's early
 * `return` (the daily section's jobs are handed too); drop `beat` (no job row in the ledger); drop the
 * pending-rows term of `derivativeStoreStalled` (the stalled pass writes the job's row, and the job is not
 * late). The wiring and the committed triggers are pinned in `cron-sweep-wiring.test.ts`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Miniflare } from "miniflare";
import { findRecipe, recipeRequiredOutputs } from "../../shared/compute-recipes";
import { resultsLauncherKey, resultsOutputKey } from "../../shared/contract/compute-launch";
import { inputDigestV2 } from "../../shared/contract/derivatives";
import worker from "../src/index";
import { AUTO_IMPORT_CRON } from "../src/services/auto-import";
import {
  DERIVATIVE_STORE_CRON,
  DERIVATIVE_STORE_D1_CEILING,
} from "../src/services/compute-derivatives";
import { dispatchPipelineJob } from "../src/services/compute-pipeline";
import { sha256Hex } from "../src/services/compute-records";
import { type JobHeartbeatRow, ledgerTime } from "../src/services/heartbeat";
import { D1_TICK_STATEMENT_THRESHOLD, evaluateJob } from "../src/services/heartbeat-check";
import { HEARTBEAT_REGISTRY } from "../src/services/heartbeat-registry";
import type { Bindings } from "../src/types/bindings";
import { seedComputeUsers } from "./helpers/compute-app";
import { COMPUTE_RESET_BUDGET_MS, HARNESS_BUCKETS } from "./helpers/compute-harness";
import { type LifecycleFixture, startLifecycleFixture } from "./helpers/compute-lifecycle-fixture";
import {
  fundPipelines,
  recipeRecord,
  seedEegDataset,
  seedPipelinesAccount,
} from "./helpers/compute-pipeline-fixture";
import { type ComputeS3Standin, startComputeS3Standin } from "./helpers/compute-s3-standin";
import { seedUser } from "./helpers/compute-seed";
import {
  type GithubCompareStandin,
  startGithubCompareStandin,
} from "./helpers/github-compare-standin";
import { keepMiniflareForFile } from "./helpers/miniflare-lifecycle";
import { retryInfrastructure } from "./helpers/neurobagel-harness";

const DERIVATIVES_BUCKET = "nemar-compute-derivatives";
const DATASET = "nm031001";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STORES = ["sub-01/eeg/sub-01_task-rest_eeg.edf", "sub-02/eeg/sub-02_task-rest_eeg.edf"];
const NOW = new Date("2026-12-05T12:01:00Z");
/** One pass over five files, or a tick's jobs on a fenced network: they settle well inside this. */
const SETTLE_TIMEOUT_MS = 40_000;

let fx: LifecycleFixture;
let github: GithubCompareStandin;
let standin: ComputeS3Standin;
let derivatives: R2Bucket;
let stampId: number;
let offHost: string[] = [];
const standinBuckets: Record<string, R2Bucket> = {};
const realFetch = globalThis.fetch;
const seams = globalThis as {
  NEMAR_GITHUB_API_URL?: string;
  NEMAR_ZARR_INDEX_BASE?: string;
  NEMAR_COMPUTE_S3_URL?: string;
};
const previous = {
  github: seams.NEMAR_GITHUB_API_URL,
  index: seams.NEMAR_ZARR_INDEX_BASE,
  s3: seams.NEMAR_COMPUTE_S3_URL,
};

// The derivatives bucket's own instance, replaced before a test when an abandoned one took workerd down.
const derivativesHost = keepMiniflareForFile({
  start: () =>
    retryInfrastructure("miniflare", async () => {
      const mf = new Miniflare({
        modules: true,
        script: "export default { fetch() { return new Response('ok') } }",
        compatibilityDate: "2024-12-01",
        r2Buckets: ["COMPUTE_DERIVATIVES"],
      });
      try {
        const bucket = (await mf.getR2Bucket("COMPUTE_DERIVATIVES")) as unknown as R2Bucket;
        await bucket.list({ limit: 1 });
        return { mf, bucket };
      } catch (err) {
        await mf.dispose().catch(() => {});
        throw err;
      }
    }),
  probe: ({ bucket }) => bucket.list({ limit: 1 }),
});

const enc = (text: string) => new TextEncoder().encode(text);

/** The Worker's environment with the store bound, in `environment`. */
const envOf = (environment: string): Bindings =>
  fx.env({
    ENVIRONMENT: environment,
    COMPUTE_RUNNERS_ENABLED: "1",
    COMPUTE_DERIVATIVES: derivatives,
    COMPUTE_DERIVATIVES_BUCKET_NAME: DERIVATIVES_BUCKET,
  });

/**
 * A finished runner job of `nemar-floor` over a public dataset's Zarr copy, dispatched for real, its five
 * product files and manifest in the results bucket, its stamp still `dispatched`.
 */
async function finishedJobWithOpenStamp(): Promise<number> {
  const env = envOf("development");
  await seedPipelinesAccount(env, { reuse: true });
  await fundPipelines(env);
  await seedEegDataset(env, DATASET, { owner: await seedUser(env.DB, {}) });
  github.tag(DATASET, "v1.0.0", COMMIT);
  github.index(DATASET, { source_commit: COMMIT, store_count: 3 });
  await env.DB.prepare(
    "UPDATE datasets SET zarr_source_commit = ?1, zarr_status = 'ready', zarr_store_count = 3 WHERE dataset_id = ?2",
  )
    .bind(COMMIT, DATASET)
    .run();
  const r = await dispatchPipelineJob(env, {
    recipe: "nemar-floor",
    datasetId: DATASET,
    actor: { kind: "admin", userId: 1 },
    executor: "runner",
  });
  if (!r.ok) throw new Error(`not dispatched: ${r.code}`);
  const rows = STORES.map((path) => ({
    path,
    group: "eeg",
    content_sha256: "ab".repeat(32),
    locations: "cd".repeat(32),
  }));
  const record = recipeRecord({
    dataset: { id: DATASET, version: r.version, source_commit: COMMIT },
    reader: "eegprep-lean@0.3.1+89abcdef0123456789abcdef0123456789abcdef",
    process: { build: "nemar-process-test", image_tag: "test" },
    input: {
      kind: "zarr",
      zarr_engine_version: "0.4.2",
      input_digest: await inputDigestV2(rows as never),
      stores: STORES,
      stores_content: rows,
      stores_unread: [],
    },
  });
  const table = `${[
    "path\tdatatype\tstatus\tcode\tstep\tdetail",
    ...STORES.map((p) => `${p}\teeg\tsucceeded\tn/a\tn/a\tn/a`),
  ].join("\n")}\n`;
  const floor = findRecipe("nemar-floor") as NonNullable<ReturnType<typeof findRecipe>>;
  const wanted = recipeRequiredOutputs(floor);
  const files = new Map<string, string>([
    [wanted.record, record],
    [wanted.table, table],
  ]);
  for (let n = 1; n <= 3; n++) files.set(`product/sub-0${n}_qc.json`, JSON.stringify({ n }));
  const manifest: Array<{ path: string; size: number; sha256: string }> = [];
  for (const [path, text] of files) {
    const bytes = enc(text);
    await fx.harness.results.put(resultsOutputKey(r.jobId, path), bytes);
    manifest.push({ path, size: bytes.length, sha256: await sha256Hex(bytes) });
  }
  await fx.harness.results.put(
    resultsLauncherKey(r.jobId, "manifest.json"),
    enc(JSON.stringify({ job_id: r.jobId, files: manifest })),
  );
  await env.DB.prepare(
    "UPDATE compute_jobs SET state = 'finished', ended_at = datetime('now') WHERE id = ?1",
  )
    .bind(r.jobId)
    .run();
  return r.stampId;
}

beforeAll(async () => {
  fx = await startLifecycleFixture();
  github = startGithubCompareStandin();
  seams.NEMAR_GITHUB_API_URL = github.url;
  seams.NEMAR_ZARR_INDEX_BASE = github.indexBase;
  standin = startComputeS3Standin({
    accessKeyId: fx.harness.standin.accessKeyId,
    secretAccessKey: fx.harness.standin.secretAccessKey,
    buckets: standinBuckets,
  });
  seams.NEMAR_COMPUTE_S3_URL = standin.url;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const host = new URL(req.url).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") {
      offHost.push(host);
      return Promise.resolve(new Response("refused by the test", { status: 503 }));
    }
    return realFetch(req);
  }) as typeof fetch;
}, 120_000);

beforeEach(async () => {
  github.reset();
  await fx.reset();
  derivatives = derivativesHost.current.bucket;
  standinBuckets[HARNESS_BUCKETS.records] = fx.harness.records;
  standinBuckets[HARNESS_BUCKETS.results] = fx.harness.results;
  standinBuckets[DERIVATIVES_BUCKET] = derivatives;
  const listed = await derivatives.list();
  if (listed.objects.length > 0) await derivatives.delete(listed.objects.map((o) => o.key));
  standin.log.length = 0;
  standin.clearFailures();
  offHost = [];
  await seedComputeUsers(fx.harness.db);
  stampId = await finishedJobWithOpenStamp();
}, COMPUTE_RESET_BUDGET_MS + 20_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  github?.stop();
  seams.NEMAR_GITHUB_API_URL = previous.github;
  seams.NEMAR_ZARR_INDEX_BASE = previous.index;
  seams.NEMAR_COMPUTE_S3_URL = previous.s3;
  standin?.stop();
  await fx?.dispose();
}, 30_000);

/** Fire `scheduled()` with `cron`, quietly; the promises it handed to `waitUntil`, all settled. */
async function fire(cron: string, environment: string): Promise<Promise<unknown>[]> {
  const handed: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => void handed.push(p),
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  const event = { cron, scheduledTime: NOW.getTime() } as ScheduledEvent;
  const { log, warn, error } = console;
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  try {
    await worker.scheduled(event, envOf(environment), ctx);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(handed),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("the handed jobs did not settle")),
          SETTLE_TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  } finally {
    console.log = log;
    console.warn = warn;
    console.error = error;
  }
  return handed;
}

const db = () => envOf("development").DB;

const stampState = async (): Promise<string | undefined> =>
  (
    await db()
      .prepare("SELECT state FROM compute_pipeline_stamps WHERE id = ?1")
      .bind(stampId)
      .first<{ state: string }>()
  )?.state;

const derivativeStates = async (): Promise<string[]> =>
  (
    await db().prepare("SELECT state FROM compute_derivatives").all<{ state: string }>()
  ).results.map((row) => row.state);

/** Every job and trigger the ledger holds an outcome for. */
const reported = async () =>
  (
    await db()
      .prepare(
        "SELECT job_id, last_outcome, last_d1_statements FROM job_heartbeats WHERE last_outcome IS NOT NULL ORDER BY job_id",
      )
      .all<{ job_id: string; last_outcome: string; last_d1_statements: number | null }>()
  ).results;

const storeTicks = async () =>
  (
    await db()
      .prepare(
        "SELECT jobs, jobs_failed, finished_at, d1_statements FROM scheduled_tick_runs WHERE cron = ?1",
      )
      .bind(DERIVATIVE_STORE_CRON)
      .all<{
        jobs: number | null;
        jobs_failed: number | null;
        finished_at: string | null;
        d1_statements: number | null;
      }>()
  ).results;

/** The pass's own row in the ledger, whole. */
const jobRow = async (): Promise<JobHeartbeatRow> => {
  const row = await db()
    .prepare("SELECT * FROM job_heartbeats WHERE job_id = 'compute-derivatives-store'")
    .first<JobHeartbeatRow>();
  if (!row) throw new Error("the pass has no ledger row");
  return row;
};

/** The most D1 statements a pass with nothing to do makes: its seven scans and reads, with room for two more. */
const IDLE_PASS_D1_STATEMENTS = 9;

const copiesMade = () =>
  standin.log.filter((r) => r.op === "CopyObject" && r.bucket === DERIVATIVES_BUCKET).length;

describe("scheduled() and the derivative store's own cron", () => {
  test("the pass's cron is every minute, and is not the tick's", () => {
    expect(DERIVATIVE_STORE_CRON).toBe("* * * * *");
    expect(DERIVATIVE_STORE_CRON).not.toBe(AUTO_IMPORT_CRON);
  });

  test("in production, it runs the storing pass and nothing else: the stamp is synced, the product stored, and exactly one trigger and one job report ok", async () => {
    expect(await stampState()).toBe("dispatched");
    const handed = await fire(DERIVATIVE_STORE_CRON, "production");
    // The ledger's finalizer and the pass: no job of the tick or of the daily section.
    expect(handed).toHaveLength(2);
    expect(await stampState()).toBe("succeeded");
    expect(await derivativeStates()).toEqual(["stored"]);
    expect(copiesMade()).toBe(5);
    expect(offHost).toEqual([]);
    const rows = await reported();
    expect(rows.map(({ job_id, last_outcome }) => ({ job_id, last_outcome }))).toEqual([
      { job_id: "compute-derivatives-store", last_outcome: "ok" },
      { job_id: "tick-derivative-store", last_outcome: "ok" },
    ]);
    const ticks = await storeTicks();
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toMatchObject({ jobs: 1, jobs_failed: 0 });
    expect(ticks[0]?.finished_at).not.toBeNull();
    // What the ledger measured: the pass inside its ceiling, and the tick, with the ledger's own statements,
    // under the count at which the daily check reports a tick.
    const job = rows.find((row) => row.job_id === "compute-derivatives-store");
    expect(job?.last_d1_statements).toBeGreaterThan(0);
    expect(job?.last_d1_statements).toBeLessThanOrEqual(DERIVATIVE_STORE_D1_CEILING);
    expect(ticks[0]?.d1_statements).toBeGreaterThan(job?.last_d1_statements ?? 0);
    expect(ticks[0]?.d1_statements).toBeLessThanOrEqual((job?.last_d1_statements ?? 0) + 4);
    expect(ticks[0]?.d1_statements).toBeLessThanOrEqual(D1_TICK_STATEMENT_THRESHOLD);
  }, 60_000);

  test("in production, an idle pass still reports: a second firing with nothing to do leaves both ok and a second finished tick row", async () => {
    await fire(DERIVATIVE_STORE_CRON, "production");
    const handed = await fire(DERIVATIVE_STORE_CRON, "production");
    expect(handed).toHaveLength(2);
    expect(copiesMade()).toBe(5);
    expect(
      (await reported()).map(({ job_id, last_outcome }) => ({ job_id, last_outcome })),
    ).toEqual([
      { job_id: "compute-derivatives-store", last_outcome: "ok" },
      { job_id: "tick-derivative-store", last_outcome: "ok" },
    ]);
    expect((await storeTicks()).map(({ jobs, jobs_failed }) => ({ jobs, jobs_failed }))).toEqual([
      { jobs: 1, jobs_failed: 0 },
      { jobs: 1, jobs_failed: 0 },
    ]);
    // The ledger holds the idle pass's own count, which is small: an idle minute costs D1 a handful of reads.
    const idle = (await jobRow()).last_d1_statements;
    expect(idle).toBeGreaterThan(0);
    expect(idle).toBeLessThanOrEqual(IDLE_PASS_D1_STATEMENTS);
  }, 60_000);

  test("in production, a pass with work that copies nothing leaves the job's ledger row as it was, and the job reads late 92 minutes after its last progress (MUTATION: drop the pending-rows term of derivativeStoreStalled)", async () => {
    const entry = HEARTBEAT_REGISTRY.find((e) => e.id === "compute-derivatives-store");
    if (!entry) throw new Error("the pass is not registered");
    expect(entry.everyMinutes + entry.graceMinutes).toBe(91);
    /** The product's last quality file is refused with a status that is the object's own. */
    const refuseOne = (times: number) =>
      standin.failWith({
        op: "CopyObject",
        bucket: DERIVATIVES_BUCKET,
        keyIncludes: "sub-03_qc.json",
        status: 404,
        times,
      });
    // 1. A pass that makes progress up to the refused file: it reports ok.
    refuseOne(1);
    await fire(DERIVATIVE_STORE_CRON, "production");
    expect(await derivativeStates()).toEqual(["copying"]);
    const progressed = copiesMade();
    expect(progressed).toBeGreaterThan(1);
    expect((await jobRow()).last_outcome).toBe("ok");
    // 92 minutes go by: the ledger's times of that pass are moved back, nothing else.
    const then = ledgerTime(new Date(Date.now() - 92 * 60_000));
    await db()
      .prepare(
        "UPDATE job_heartbeats SET last_started_at = ?1, last_finished_at = ?1, last_ok_at = ?1 WHERE job_id = 'compute-derivatives-store'",
      )
      .bind(then)
      .run();
    const before = await jobRow();

    // 2. A pass with a row pending that copies nothing (nothing stops it: the refusal is the object's own).
    refuseOne(100);
    const handed = await fire(DERIVATIVE_STORE_CRON, "production");
    expect(handed).toHaveLength(2);
    expect(copiesMade()).toBe(progressed + 1);
    expect(await derivativeStates()).toEqual(["copying"]);
    const stalled = await jobRow();
    expect(stalled).toEqual(before);
    expect(evaluateJob(entry, stalled, new Date())).toBe("late");
    // The boundary is the job's minute and its grace: at 91 minutes it is not late yet.
    const lastOk = Date.parse(`${then.replace(" ", "T")}Z`);
    expect(evaluateJob(entry, stalled, new Date(lastOk + 91 * 60_000))).toBe("on_time");
    expect(evaluateJob(entry, stalled, new Date(lastOk + 92 * 60_000))).toBe("late");
    // The pass ran and did not fail: its trigger reports, and the tick counts the job with no failure.
    const trigger = (await reported()).find((row) => row.job_id === "tick-derivative-store");
    expect(trigger?.last_outcome).toBe("ok");
    expect((await storeTicks()).at(-1)).toMatchObject({ jobs: 1, jobs_failed: 0 });

    // 3. The refusal ends: the next pass copies, stores, and reports ok again.
    standin.clearFailures();
    await fire(DERIVATIVE_STORE_CRON, "production");
    expect(await derivativeStates()).toEqual(["stored"]);
    const again = await jobRow();
    expect(again.last_outcome).toBe("ok");
    expect(again.last_ok_at).not.toBe(then);
    expect(evaluateJob(entry, again, new Date())).toBe("on_time");
  }, 90_000);

  for (const environment of ["staging", "development", "test"]) {
    test(`in ${environment}, its cron hands no job and leaves the stamp and the store alone`, async () => {
      const handed = await fire(DERIVATIVE_STORE_CRON, environment);
      expect(handed).toHaveLength(1);
      expect(await stampState()).toBe("dispatched");
      expect(await derivativeStates()).toEqual([]);
      expect(copiesMade()).toBe(0);
      // These fixtures invoke a production-only trigger directly. Only the ledger's own writes happen.
      expect(
        (await reported()).map(({ job_id, last_outcome }) => ({ job_id, last_outcome })),
      ).toEqual([{ job_id: "tick-derivative-store", last_outcome: "ok" }]);
      expect((await storeTicks()).map(({ jobs, jobs_failed }) => ({ jobs, jobs_failed }))).toEqual([
        { jobs: 0, jobs_failed: 0 },
      ]);
    }, 60_000);
  }

  test("in production, the 30-minute tick no longer runs a storing pass", async () => {
    const handed = await fire(AUTO_IMPORT_CRON, "production");
    // The tick still ran its own jobs, so the stamp was reachable and simply not synced or keyed.
    expect(handed.length).toBeGreaterThan(2);
    expect(await stampState()).toBe("dispatched");
    expect(await derivativeStates()).toEqual([]);
    expect(copiesMade()).toBe(0);
    const ids = (await reported()).map((row) => row.job_id);
    expect(ids).toContain("tick-30m");
    expect(ids).not.toContain("compute-derivatives-store");
    expect(ids).not.toContain("compute-derivatives-tick");
    expect(ids).not.toContain("tick-derivative-store");
    expect(await storeTicks()).toEqual([]);
  }, 90_000);
});
