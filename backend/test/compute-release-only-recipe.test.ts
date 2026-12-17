/** CI TIER: process. Drives the admin routes with migrated local D1, R2 and loopback services. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Miniflare } from "miniflare";
import { recipeRequiredOutputs } from "../../shared/compute-recipes";
import { resultsLauncherKey, resultsOutputKey } from "../../shared/contract/compute-launch";
import { DERIVATIVE_HOST_PROXY_MOUNT } from "../../shared/contract/derivative-host";
import { inputDigestV2 } from "../../shared/contract/derivatives";
import {
  FIRST_PARTY_IMAGE_REPOSITORY,
  parseManifestV0,
  releaseObjectKey,
} from "../../shared/contract/pipeline-release";
import { createDerivativesHostRoutes } from "../src/routes/derivatives-host";
import { syncDerivatives } from "../src/services/compute-derivatives";
import { launcherDocumentLimit } from "../src/services/compute-lifecycle";
import { outputsBodyCap } from "../src/services/compute-outputs";
import { syncPipelineStamps } from "../src/services/compute-pipeline";
import { runComputePipelineDispatchCron } from "../src/services/compute-pipeline-dispatch";
import { getPolicy } from "../src/services/compute-policy";
import { outputsBodyLimitBytes, recordKey, sha256Hex } from "../src/services/compute-records";
import { sweepRunnerLeases } from "../src/services/compute-runner-queue";
import { hashApiKey } from "../src/services/token";
import type { Bindings } from "../src/types/bindings";
import { COMPUTE_KEYS, makeComputeApp } from "./helpers/compute-app";
import { HARNESS_BUCKETS } from "./helpers/compute-harness";
import { type LifecycleFixture, startLifecycleFixture } from "./helpers/compute-lifecycle-fixture";
import {
  floorTable,
  fundPipelines,
  recipeRecord,
  seedEegDataset,
  seedPipelinesAccount,
} from "./helpers/compute-pipeline-fixture";
import { startComputeS3Standin } from "./helpers/compute-s3-standin";
import { seedUser } from "./helpers/compute-seed";
import {
  type GithubCompareStandin,
  startGithubCompareStandin,
} from "./helpers/github-compare-standin";
import { sizedServingIndex } from "./helpers/serving-index-fixture";

const name = "nemar-import";
const digest = `sha256:${"a".repeat(64)}`;
const earlier = `sha256:${"b".repeat(64)}`;
const commit = "0123456789abcdef0123456789abcdef01234567";
const print = (file: string) =>
  Bun.file(
    new URL(`../../test/fixtures/pipeline-release/${file}.print.txt`, import.meta.url),
  ).text();
const imported = await print("v0.1.12-import-cuda");
const parsed = parseManifestV0(imported);
if (!parsed.ok) throw new Error(parsed.field);
const { recipes } = parsed.manifest;
const offer = recipes[name];

const app = makeComputeApp();
const seams = globalThis as {
  NEMAR_GITHUB_API_URL?: string;
  NEMAR_ZARR_INDEX_BASE?: string;
  NEMAR_COMPUTE_S3_URL?: string;
};
let prior: typeof seams;
let fx: LifecycleFixture;
let github: GithubCompareStandin;
let env: Bindings;
let owner: number;

beforeEach(async () => {
  prior = {
    NEMAR_GITHUB_API_URL: seams.NEMAR_GITHUB_API_URL,
    NEMAR_ZARR_INDEX_BASE: seams.NEMAR_ZARR_INDEX_BASE,
  };
  fx = await startLifecycleFixture({ withD1: true });
  const db = fx.harness.d1;
  if (!db) throw new Error("missing migrated D1");
  env = fx.env({ DB: db, ENVIRONMENT: "development", COMPUTE_RUNNERS_ENABLED: "1" });
  github = startGithubCompareStandin();
  seams.NEMAR_GITHUB_API_URL = github.url;
  seams.NEMAR_ZARR_INDEX_BASE = github.indexBase;
  for (const role of ["owner", "admin"] as const) {
    const id = await seedUser(db, { role });
    if (role === "owner") owner = id;
    const key = COMPUTE_KEYS[role];
    await sql(
      "INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)",
      id,
      await hashApiKey(key),
      key.slice(0, 8),
    );
  }
  await seedPipelinesAccount(env);
}, 120_000);

afterEach(async () => {
  github?.stop();
  Object.assign(seams, prior);
  await fx?.dispose();
}, 30_000);

const sql = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();
const row = <T>(query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .first<T>();
const image = (id: string) => `${FIRST_PARTY_IMAGE_REPOSITORY}@${id}`;

async function call(
  path: string,
  body?: object,
  who: "owner" | "admin" = "owner",
  method = body ? "POST" : "GET",
  settings = env,
) {
  const response = await app(
    new Request(`http://api.test/admin/compute/${path}`, {
      method,
      headers: { Authorization: `Bearer ${COMPUTE_KEYS[who]}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    settings,
  );
  return { status: response.status, body: await response.json() };
}

const admit = (id: string, manifest: string, release = "0.1.12") =>
  call("releases", { image: image(id), manifest, release, apply: true });
const promote = (id: string, accept: boolean) =>
  call("releases/promote", { cuda: id, accept, apply: true });

async function installImport() {
  expect((await admit(digest, imported)).status).toBe(200);
  expect((await promote(digest, true)).status).toBe(200);
}

async function dataset(id = "nm041001") {
  await seedEegDataset(env, id, { owner });
  github.tag(id, "v1.0.0", commit);
  github.index(id, sizedServingIndex(commit));
  await sql(
    "UPDATE datasets SET zarr_source_commit = ?, zarr_status = 'ready', zarr_store_count = 3, license = 'CC-BY-4.0', license_tier = 'attribution' WHERE dataset_id = ?",
    commit,
    id,
  );
  return id;
}

const run = (id: string, dry = false) =>
  call("pipeline/run", { recipe: name, executor: "runner", dataset: id, dry_run: dry }, "admin");

async function launch(id: string): Promise<{ job_id: string; stamp_id: number }> {
  const result = await run(id);
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body.results[0];
}

const storedSpec = async (job: string) =>
  (await fx.harness.records.get(recordKey(job, "spec.json")))?.json();

async function finish(job: string, id: string, recipe = name) {
  const entry = recipes[recipe];
  const [pkg, version] = entry.engine.split("@", 2);
  const stores = [
    {
      path: "sub-01/eeg/sub-01_eeg.edf",
      group: "eeg",
      content_sha256: "ab".repeat(32),
      locations: "cd".repeat(32),
    },
  ];
  const wanted = recipeRequiredOutputs({ name: recipe });
  const outputs = [
    {
      path: wanted.record,
      content: recipeRecord({
        recipe: { id: recipe, version: entry.version },
        engine: { package: pkg, version },
        dataset: { id, version: "v1.0.0", source_commit: commit },
        reader: "eegprep-lean@0.3.1+89abcdef0123456789abcdef0123456789abcdef",
        counts: { discovered: 2, succeeded: 1, failed: 1, skipped: 0 },
        input: {
          kind: "zarr",
          zarr_engine_version: "0.4.2",
          input_digest: await inputDigestV2(stores),
          stores: stores.map(({ path }) => path),
          stores_content: stores,
          stores_unread: [],
        },
      }),
    },
    {
      path: wanted.table,
      content: floorTable([
        [stores[0].path, "succeeded", null, null],
        ["sub-02/eeg/sub-02_eeg.edf", "failed", "unreadable_header", "load"],
      ]),
    },
  ];
  const files = [];
  for (const { path, content } of outputs) {
    const bytes = new TextEncoder().encode(content);
    await fx.harness.results.put(resultsOutputKey(job, path), bytes);
    files.push({ path, size: bytes.length, sha256: await sha256Hex(bytes) });
  }
  await fx.harness.results.put(
    resultsLauncherKey(job, "manifest.json"),
    JSON.stringify({ job_id: job, files }),
  );
  await sql(
    "UPDATE compute_jobs SET state = 'finished', ended_at = datetime('now') WHERE id = ?",
    job,
  );
}

test("promoting a new first-party recipe requires owner acceptance and names it in the note", async () => {
  expect(await admit(earlier, imported.replaceAll(name, "acme-erp"))).toMatchObject({
    status: 400,
    body: { code: "invalid_manifest", field: "recipes" },
  });
  expect((await admit(digest, imported)).status).toBe(200);
  expect(await promote(digest, false)).toMatchObject({
    status: 409,
    body: {
      code: "owner_changes_need_accept",
      changes: expect.arrayContaining([{ recipe: name, change: "recipe_added", class: "owner" }]),
    },
  });
  expect(await row("SELECT count(*) AS versions FROM compute_policy")).toEqual({ versions: 0 });
  expect((await promote(digest, true)).status).toBe(200);
  expect((await getPolicy(env.DB)).policy.pipelines.release).toMatchObject({
    release: "0.1.12",
    images: { cuda: { digest } },
  });
  expect(await row("SELECT note FROM compute_policy ORDER BY version DESC LIMIT 1")).toEqual({
    note: "release 0.1.12 promoted; recipes added: nemar-import",
  });
});

test("named dispatch, grid and dry run use the promoted release and rollback removes the offer", async () => {
  const id = await dataset();
  expect(await run(id)).toMatchObject({ body: { code: "recipe_unknown" } });
  expect(await row("SELECT count(*) AS stamps FROM compute_pipeline_stamps")).toEqual({
    stamps: 0,
  });
  expect(await row("SELECT count(*) AS jobs FROM compute_jobs")).toEqual({ jobs: 0 });
  expect((await admit(earlier, await print("v0.1.12-cuda"), "0.1.11")).status).toBe(200);
  expect((await promote(earlier, true)).status).toBe(200);
  await installImport();

  expect(await run(id, true)).toMatchObject({
    status: 200,
    body: {
      would_dispatch: [{ dataset_id: id }],
    },
  });
  const launched = await launch(id);
  expect(
    await row(
      "SELECT recipe, recipe_version, engine FROM compute_pipeline_stamps WHERE id = ?",
      launched.stamp_id,
    ),
  ).toEqual({ recipe: name, recipe_version: offer.version, engine: offer.engine });
  expect(await storedSpec(launched.job_id)).toMatchObject({ image: image(digest) });
  expect(await call(`pipeline/grid?recipe=${name}`)).toMatchObject({
    status: 200,
    body: {
      summary: { recipe: name, recipe_version: offer.version, columns: ["import", "stored"] },
    },
  });
  expect(await call("pipeline/coverage")).toMatchObject({
    status: 200,
    body: {
      recipes: expect.arrayContaining([
        expect.objectContaining({ recipe: name, offered: true, auto_dispatch: false }),
        expect.objectContaining({ recipe: "nemar-floor", offered: true }),
        expect.objectContaining({ recipe: "nemar-ica", offered: true }),
      ]),
    },
  });

  expect((await call("releases/rollback", { apply: true })).status).toBe(200);
  expect(await run(id)).toMatchObject({ body: { code: "recipe_not_in_release" } });
  await fx.harness.records.delete(recordKey(launched.job_id, "spec.json"));
  await sql(
    "UPDATE compute_jobs SET records_written_at = NULL, examined_at = NULL, created_at = datetime('now', '-61 minutes') WHERE id = ?",
    launched.job_id,
  );
  expect(await sweepRunnerLeases(env)).toMatchObject({ replayed: 1, records_lost: 0 });
  expect(await storedSpec(launched.job_id)).toMatchObject({ image: image(digest) });
});

test("the daily tick considers compiled recipes while an administrator can queue nemar-import", async () => {
  await installImport();
  await dataset();
  await fundPipelines(env);
  const tick = await runComputePipelineDispatchCron({
    ...env,
    ENVIRONMENT: "production",
    COMPUTE_PIPELINES_DISPATCH_ENABLED: "1",
  });
  expect(tick.recipes.map(({ recipe }) => recipe)).toContain("nemar-floor");
  expect(tick.recipes.map(({ recipe }) => recipe)).not.toContain(name);
  expect(await row("SELECT id FROM compute_pipeline_stamps WHERE recipe = ?", name)).toBeNull();
  // A skipped recipe leaves no observable tick outcome. Pin the source of the daily tick's enumeration too.
  const source = await Bun.file(
    new URL("../src/services/compute-pipeline-dispatch.ts", import.meta.url),
  ).text();
  expect(source).toMatch(/for \(const recipe of RECIPE_TRAITS\)/);
  expect(
    await call("pipeline/run", { recipe: name, eligible: true, limit: 1 }, "admin"),
  ).toMatchObject({ status: 201, body: { dispatched: 1 } });
  expect(
    await row("SELECT input, recipe_version FROM compute_pipeline_stamps WHERE recipe = ?", name),
  ).toEqual({ input: "bids", recipe_version: offer.version });
});

test("sync finishes nemar-import and its bound checkpoints key a private derivative", async () => {
  const id = await dataset();
  await installImport();
  const launched = await launch(id);
  expect((await call("releases/clear", { apply: true })).status).toBe(200);
  await finish(launched.job_id, id);
  expect(await syncPipelineStamps(env)).toMatchObject({ succeeded: 1, reconciled: 1 });
  expect(
    await row("SELECT state FROM compute_pipeline_stamps WHERE id = ?", launched.stamp_id),
  ).toEqual({ state: "succeeded" });
  expect(
    await row(
      "SELECT passed, failed, reconciled FROM compute_pipeline_progress WHERE stamp_id = ? AND checkpoint = 'import'",
      launched.stamp_id,
    ),
  ).toEqual({ passed: 1, failed: 1, reconciled: 1 });

  const privateName = "private-import-derivatives";
  const publicName = "public-import-derivatives";
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2024-12-01",
    r2Buckets: [privateName, publicName],
  });
  const savedS3 = seams.NEMAR_COMPUTE_S3_URL;
  let standin: ReturnType<typeof startComputeS3Standin> | undefined;
  try {
    const bucket = (await mf.getR2Bucket(privateName)) as unknown as R2Bucket;
    const publicBucket = (await mf.getR2Bucket(publicName)) as unknown as R2Bucket;
    standin = startComputeS3Standin({
      accessKeyId: fx.harness.standin.accessKeyId,
      secretAccessKey: fx.harness.standin.secretAccessKey,
      buckets: {
        [HARNESS_BUCKETS.records]: fx.harness.records,
        [HARNESS_BUCKETS.results]: fx.harness.results,
        [privateName]: bucket,
        [publicName]: publicBucket,
      },
      versioned: [publicName],
    });
    seams.NEMAR_COMPUTE_S3_URL = standin.url;
    const storage = {
      ...env,
      COMPUTE_DERIVATIVES: bucket,
      COMPUTE_DERIVATIVES_BUCKET_NAME: privateName,
      S3_BUCKET: publicName,
      S3_ENDPOINT_URL: `${standin.url}/${publicName}`,
      AWS_REGION: "auto",
      AWS_ACCESS_KEY_ID: standin.accessKeyId,
      AWS_SECRET_ACCESS_KEY: standin.secretAccessKey,
      DERIVATIVES_HOSTNAME: "derivatives.test",
    };
    expect(await syncDerivatives(storage)).toMatchObject({ created: 1, stored: 1 });
    const derivative = await row<{ key: string }>(
      "SELECT key, checkpoint_map, recipe, recipe_version FROM compute_derivatives WHERE job_id = ? AND state = 'stored'",
      launched.job_id,
    );
    expect(derivative).toMatchObject({
      recipe: name,
      recipe_version: offer.version,
      checkpoint_map: JSON.stringify(offer.checkpoints),
    });
    if (!derivative) throw new Error("missing private derivative");
    expect(
      await call(`derivatives/${derivative.key}/relocate`, {}, "admin", "POST", storage),
    ).toMatchObject({ body: { code: "runner_facts_unseparated" } });
    const host = createDerivativesHostRoutes({ cache: () => null });
    const listing = await host.request(
      `http://api.test${DERIVATIVE_HOST_PROXY_MOUNT}/${id}/`,
      {},
      storage,
    );
    expect(listing.status).toBe(404);
    expect((await publicBucket.list()).objects).toEqual([]);
  } finally {
    seams.NEMAR_COMPUTE_S3_URL = savedS3;
    standin?.stop();
    await mf.dispose();
  }
}, 30_000);

test("a refused bound digest cannot finish a compiled recipe from fallback", async () => {
  const id = await dataset();
  await installImport();
  const dispatched = await call(
    "pipeline/run",
    {
      recipe: "nemar-floor",
      executor: "runner",
      dataset: id,
    },
    "admin",
  );
  expect(dispatched.status).toBe(201);
  const { job_id, stamp_id } = dispatched.body.results[0];
  await finish(job_id, id, "nemar-floor");
  await fx.harness.records.delete(releaseObjectKey(digest));
  expect(await syncPipelineStamps(env)).toMatchObject({ succeeded: 0, failed: 1 });
  expect(
    await row("SELECT state, refusal_code FROM compute_pipeline_stamps WHERE id = ?", stamp_id),
  ).toEqual({ state: "failed", refusal_code: "recipe_unknown" });
});

test("a refused bound digest grants only the policy's output limit", async () => {
  const id = await dataset();
  await installImport();
  const dispatched = await call(
    "pipeline/run",
    { recipe: "nemar-floor", executor: "runner", dataset: id },
    "admin",
  );
  expect(dispatched.status).toBe(201);
  const job = { id: dispatched.body.results[0].job_id, source: "pipeline" };
  const recipeCap = outputsBodyLimitBytes(25_000);
  expect(await outputsBodyCap(env, job)).toBe(recipeCap);
  expect(await launcherDocumentLimit(env, job)).toBe(recipeCap);

  await fx.harness.records.delete(releaseObjectKey(digest));
  const { policy } = await getPolicy(env.DB);
  const policyCap = outputsBodyLimitBytes(policy.resultLimits.maxFiles);
  expect(policyCap).toBeLessThan(recipeCap);
  expect(await outputsBodyCap(env, job)).toBe(policyCap);
  expect(await launcherDocumentLimit(env, job)).toBe(policyCap);
});

test("the policy reader strips provider and publication keys while PUT refuses them", async () => {
  await installImport();
  const { policy } = await getPolicy(env.DB);
  const extensions = [
    { ...policy.pipelines, providers: { acme: {} } },
    { ...policy.pipelines, release: { ...policy.pipelines.release, public: [] } },
  ];
  await sql(
    "INSERT INTO compute_policy (policy_json, set_by) VALUES (?, ?)",
    JSON.stringify({
      ...policy,
      pipelines: { ...extensions[0], release: extensions[1].release },
    }),
    owner,
  );
  expect(await call("policy")).toMatchObject({ status: 200, body: { policy } });
  expect((await call("policy")).body.policy).toEqual(policy);
  for (const pipelines of extensions) {
    expect(
      await call("policy", { policy: { ...policy, pipelines } }, "owner", "PUT"),
    ).toMatchObject({
      status: 400,
      body: {
        code: "invalid_body",
        fields: [expect.objectContaining({ code: "unrecognized_keys" })],
      },
    });
  }
});
