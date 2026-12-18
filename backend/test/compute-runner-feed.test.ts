/**
 * CI TIER: process. The promoted runner queue runs against real SQLite and local R2.
 * GitHub and S3 reads reach loopback services. The transport refuses all other hosts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { RECIPE_TRAITS, type RecipeExecutor } from "../../shared/compute-recipes";
import { DEFAULT_COMPUTE_POLICY } from "../../shared/contract/compute";
import { COMPUTE_PIPELINE_RUN_PER_INVOCATION } from "../../shared/contract/compute-admin";
import worker from "../src/index";
import { countD1, guardD1 } from "../src/lib/d1-guard";
import {
  D1_QUERIES_PER_INVOCATION,
  SUBREQUESTS_PER_INVOCATION,
} from "../src/lib/invocation-budget";
import { PIPELINE_RUN_EXTRA_TRIES, dispatchPipelineJob } from "../src/services/compute-pipeline";
import {
  RUNNER_FEED_CRON,
  RUNNER_FEED_SCAN_BUDGET,
  RUNNER_FEED_TICK_WORST_CASE,
  runComputeRunnerFeedCron,
} from "../src/services/compute-pipeline-runner-queue";
import { exchangeRunnerSecret, registerRunner } from "../src/services/compute-runners";
import { admitRelease, promoteRelease } from "../src/services/pipeline-release";
import { type ComputeHarness, startComputeHarness } from "./helpers/compute-harness";
import { seedEegDataset, seedPipelinesAccount } from "./helpers/compute-pipeline-fixture";
import { seedUser, setPolicy } from "./helpers/compute-seed";
import {
  GITHUB_TAGS_ENV,
  type GithubTags,
  startGithubTags,
  tagCommitOf,
} from "./helpers/github-tags";
import { sizedServingIndex } from "./helpers/serving-index-fixture";

const ON = {
  ENVIRONMENT: "production",
  COMPUTE_ENABLED: "1",
  COMPUTE_RUNNERS_ENABLED: "1",
  COMPUTE_RUNNER_FEED_ENABLED: "1",
};
const RECIPE = "nemar-floor";
const TAG = "v1.0.0";
const S3_HOST = "feed-fixture.s3.us-west-2.amazonaws.com";

describe("the production runner feed", () => {
  const realFetch = globalThis.fetch;
  let harness: ComputeHarness | undefined;
  let tags: GithubTags | undefined;
  let s3: ReturnType<typeof Bun.serve> | undefined;
  const blockedHosts: string[] = [];

  afterEach(async () => {
    globalThis.fetch = realFetch;
    s3?.stop(true);
    tags?.stop();
    await harness?.dispose();
    s3 = undefined;
    tags = undefined;
    harness = undefined;
    const blocked = blockedHosts.splice(0);
    expect(blocked).toEqual([]);
  }, 30_000);

  async function world(count = 5, unsized = 0) {
    harness = await startComputeHarness();
    tags = startGithubTags();
    const indexes = new Map<string, unknown>();
    const indexReads: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const id = new URL(req.url).pathname.split("/")[1] ?? "";
        indexReads.push(id);
        const index = indexes.get(id);
        return index === undefined ? new Response(null, { status: 404 }) : Response.json(index);
      },
    });
    s3 = server;
    // Route only the fixture's signed bucket requests to the loopback S3 stand-in.
    // The production S3 reader ignores its non-production endpoint override.
    globalThis.fetch = new Proxy(realFetch, {
      apply(fetch, _thisArg, [input, init]: Parameters<typeof fetch>) {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return fetch(input, init);
        if (url.hostname === S3_HOST) {
          return fetch(new Request(new URL(url.pathname, server.url), new Request(input, init)));
        }
        blockedHosts.push(url.hostname);
        return Promise.reject(new Error("runner feed fixture refuses external HTTP"));
      },
    });

    const env = harness.env({
      ...ON,
      ...GITHUB_TAGS_ENV,
      AWS_REGION: "us-west-2",
      S3_BUCKET: "feed-fixture",
      AWS_ACCESS_KEY_ID: "fixture",
      AWS_SECRET_ACCESS_KEY: "fixture",
      API_BASE_URL: "https://worker.example.test",
    });
    const db = env.DB;
    const owner = await seedUser(db, { role: "owner" });
    await seedPipelinesAccount(env);
    await setPolicy(db, owner, {
      // Runner feeding is independent of the Tapis dispatch switch and room.
      pipelines: { ...DEFAULT_COMPUTE_POLICY.pipelines, dailyJobCap: 0 },
      runners: { maxLiveJobs: { cpu: 3, gpu: 8 } },
    });
    const digest = `sha256:${"f1".repeat(32)}`;
    const manifestRaw = await Bun.file(
      new URL("../../test/fixtures/pipeline-release/engine-unseen.print.txt", import.meta.url),
    ).text();
    await admitRelease(env, {
      ref: `ghcr.io/nemarorg/nemar-python@${digest}`,
      manifestRaw,
      release: "0.1.12-test",
      userId: owner,
      apply: true,
    });
    await promoteRelease(env, owner, { cuda: digest, recompute: "all", accept: true, apply: true });
    const { runnerId } = await registerRunner(db, owner, {
      name: "lab_a_cpu",
      pool: "cpu",
      cores: 16,
      memory_mb: 64_000,
      gpus: 0,
      scratch_gb: 500,
      backend: "local",
      runtimes: ["docker"],
      arch: "amd64",
      accounting: "none",
      site: "lab_a",
      trust: "lab",
    });
    expect(await exchangeRunnerSecret(db, runnerId, "0.1.0")).not.toBeNull();

    const datasets = Array.from(
      { length: count },
      (_, i) => `nm${String(1000 + i).padStart(6, "0")}`,
    );
    for (const [i, id] of datasets.entries()) {
      const commit = tagCommitOf(id, TAG);
      await seedEegDataset(env, id, { owner });
      await db
        .prepare(
          "UPDATE datasets SET zarr_source_commit = ?1, zarr_status = 'ready', zarr_store_count = 3 WHERE dataset_id = ?2",
        )
        .bind(commit, id)
        .run();
      indexes.set(
        id,
        i < unsized
          ? {
              source_commit: commit,
              store_count: 1,
              stores: [{ groups: [{ modality: "EEG" }] }],
            }
          : sizedServingIndex(commit),
      );
    }

    const jobs = async () =>
      (
        await db
          .prepare(
            `SELECT s.dataset_id, s.input, s.recipe_version, j.executor, j.accounting
         FROM compute_jobs j JOIN compute_pipeline_stamps s ON s.job_id = j.id ORDER BY s.dataset_id`,
          )
          .all()
      ).results;
    return { env, datasets, indexReads, jobs };
  }

  test("development with all switches on returns null and issues no statements", async () => {
    const { env } = await world(0);
    const attempt = await countD1(() =>
      runComputeRunnerFeedCron({ ...env, DB: guardD1(env.DB), ENVIRONMENT: "development" }),
    );
    expect(attempt).toEqual({ value: null, calls: 0, statements: 0 });
  });

  test.each([undefined, "true", " 1"])(
    "production with feed binding %p issues no statements",
    async (value) => {
      const { env } = await world(0);
      const attempt = await countD1(() =>
        runComputeRunnerFeedCron({
          ...env,
          DB: guardD1(env.DB),
          COMPUTE_RUNNER_FEED_ENABLED: value,
        }),
      );
      expect(attempt).toEqual({ value: { outcome: "off" }, calls: 0, statements: 0 });
    },
  );

  test("production fills three slots from the promoted recipe and reports its stop word", async () => {
    const { env, datasets, indexReads, jobs } = await world();
    expect(await runComputeRunnerFeedCron(env)).toEqual({
      outcome: "ok",
      dispatched: 3,
      recipes: [{ recipe: RECIPE, dispatched: 3, stoppedBy: "live_cap" }],
    });
    expect(indexReads).toEqual(datasets.slice(0, 3));
    expect(await jobs()).toEqual(
      datasets.slice(0, 3).map((dataset_id) => ({
        dataset_id,
        input: "zarr",
        recipe_version: "9.9.9-test",
        executor: "runner",
        accounting: "none",
      })),
    );
  });

  test("the service requires the feed switch for cron runner jobs and refuses other non-Tapis executors", async () => {
    const { env, datasets, jobs } = await world(1);
    const input = {
      recipe: RECIPE,
      datasetId: datasets[0] as string,
      actor: { kind: "cron" },
      executor: "runner",
    } as const;
    expect(
      await dispatchPipelineJob({ ...env, COMPUTE_RUNNER_FEED_ENABLED: undefined }, input),
    ).toMatchObject({ ok: false, code: "runner_feed_off" });
    // There are only two registered executors. An untyped caller exercises this boundary.
    expect(
      await dispatchPipelineJob(env, { ...input, executor: "other" as RecipeExecutor }),
    ).toMatchObject({ ok: false, code: "recipe_not_automatic" });
    expect(await jobs()).toEqual([]);
    expect(await dispatchPipelineJob(env, input)).toMatchObject({
      ok: true,
      submit: "waiting_for_runner",
    });
  });

  test("the scan stops after 16 serving-index reads even with room and a sized dataset next", async () => {
    const { env, datasets, indexReads, jobs } = await world(17, 16);
    expect(await runComputeRunnerFeedCron(env)).toEqual({
      outcome: "ok",
      dispatched: 0,
      recipes: [{ recipe: RECIPE, dispatched: 0, stoppedBy: "scan_budget" }],
    });
    expect(indexReads).toEqual(datasets.slice(0, 16));
    expect(await jobs()).toEqual([]);
  });

  test("the scheduled trigger records and runs only the runner feed", async () => {
    const { env, jobs } = await world(5);
    const pending: Promise<unknown>[] = [];
    await worker.scheduled(
      { cron: RUNNER_FEED_CRON, scheduledTime: Date.now() } as ScheduledEvent,
      env,
      { waitUntil: (work: Promise<unknown>) => pending.push(work) } as ExecutionContext,
    );
    await Promise.all(pending);
    expect(await jobs()).toHaveLength(3);
    const heartbeats = await env.DB.prepare(
      "SELECT job_id FROM job_heartbeats ORDER BY job_id",
    ).all<{ job_id: string }>();
    expect(heartbeats.results.map(({ job_id }) => job_id)).toEqual([
      "compute-runner-feed",
      "tick-runner-feed",
    ]);
  });
});

test("the feed's computed worst case fits both budgets of its own invocation", () => {
  const recipes = RECIPE_TRAITS.filter(
    (recipe) => recipe.autoDispatch && recipe.executors.includes("runner"),
  ).length;
  const dispatches = COMPUTE_PIPELINE_RUN_PER_INVOCATION;
  const extraCandidates = RUNNER_FEED_SCAN_BUDGET - dispatches;
  expect(extraCandidates).toBeGreaterThan(0);
  expect(extraCandidates).toBeLessThanOrEqual(PIPELINE_RUN_EXTRA_TRIES);
  const stampSync = 1 + 50 * 9;
  const candidateReads = 20 * (Math.floor((dispatches + extraCandidates) / 11) + recipes);
  const ledger = 4;
  expect(RUNNER_FEED_TICK_WORST_CASE).toEqual({
    subrequests:
      stampSync +
      90 +
      ledger +
      8 * recipes +
      candidateReads +
      (dispatches + extraCandidates) * (26 + 1 + 30),
    d1Queries:
      stampSync + 52 + ledger + 6 * recipes + candidateReads + (dispatches + extraCandidates) * 24,
  });
  expect(RUNNER_FEED_TICK_WORST_CASE.subrequests).toBeLessThan(SUBREQUESTS_PER_INVOCATION);
  expect(RUNNER_FEED_TICK_WORST_CASE.d1Queries).toBeLessThan(D1_QUERIES_PER_INVOCATION);
});
