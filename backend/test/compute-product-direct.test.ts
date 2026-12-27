/**
 * The direct derivative store (plan derivative-store-direct, card D2; ADR 0175): a pipeline job's product
 * uploaded straight into the public S3 bucket at `{dataset}/nemar-derivatives/{folder}/` (its runner file into the
 * records bucket at `derivative-records/{dataset}/{folder}/`), keyed after its last address has expired, verified
 * by size and SHA-256 where it is, and published with no copy.
 *
 * Real stores and real routes, no mocks: the outputs and complete calls go through the REAL compute router (the
 * launcher's job token and the runner's lease, as a claimed runner job holds them), every sync through the REAL
 * admin route, over a real migrated database (bun:sqlite behind `realD1`), Miniflare's R2 through the Worker's
 * own bindings, and the one S3 stand-in (`helpers/compute-s3-standin.ts`) over the records, results and
 * derivatives buckets AND the public bucket (`nemar-dev`, versioned as `nemar` is), reached through the
 * signer's test global and the public bucket's test-only endpoint. The test plays the launcher (it PUTs to the
 * addresses it is handed, with the headers each one names) and a container's end (the job's state set with SQL
 * the table accepts, as `compute-derivatives.test.ts` does); NEMAR's own logic is never stood in for.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { Miniflare } from "miniflare";
import {
  findRecipe,
  recipeInputStoresPath,
  recipeRequiredOutputs,
} from "../../shared/compute-recipes";
import { DEFAULT_COMPUTE_POLICY } from "../../shared/contract/compute";
import { COMPUTE_JOB_TOKEN_HEADER } from "../../shared/contract/compute-launch";
import { RUNNER_LEASE_HEADER } from "../../shared/contract/compute-runner";
import { inputDigestV2, inputDigestV3 } from "../../shared/contract/derivatives";
import worker from "../src/index";
import {
  D1_QUERIES_PER_INVOCATION,
  SUBREQUESTS_PER_INVOCATION,
} from "../src/lib/invocation-budget";
import {
  buildPublicAccessPolicy,
  withExactDerivativeCarveOuts,
} from "../src/services/bucket-policy";
import {
  ADVANCE_VERIFIED_SQL,
  DERIVATIVE_TICK_MAX_OBJECTS,
  DERIVATIVE_TICK_ROWS,
  DERIVATIVE_TICK_STAMPS,
  DIRECT_KEYING_MARGIN_MINUTES,
  DIRECT_UNREAD_SPACING_MINUTES,
  DIRECT_UNREAD_TURNS,
  type DerivativeRow,
  type DerivativeSyncOptions,
  type DirectPassWork,
  ORPHAN_DAYS,
  PRODUCT_LIST_AUDIT_ACTION,
  TOUCH_ROW_SQL,
  derivativeSql,
  derivativeTickWorstCase,
  derivativeTickWorstCaseD1,
  derivativesLogLine,
  getDerivative,
  runComputeDerivativesCron,
  runComputeDerivativesTickCron,
  runComputeDirectStoringCron,
  syncDerivatives,
} from "../src/services/compute-derivatives";
import {
  DIRECT_PASS_FILES,
  DIRECT_PASS_GROUPS,
  DIRECT_PASS_REQUESTS,
  DIRECT_PASS_RETRIES,
  DIRECT_PASS_ROWS,
  DIRECT_PASS_STAMPS,
  DIRECT_PASS_WORK_MS,
  DIRECT_STORE_CRON,
  type DirectPassUse,
  directPassCost,
  directPassWorstCase,
  isFullDirectPass,
} from "../src/services/compute-direct-pass";
import {
  DIRECT_CHECK_BYTES_PER_PASS,
  DIRECT_ONE_BY_ONE_BYTES,
  type DirectReads,
  directGroupEnd,
} from "../src/services/compute-direct-verify";
import { readInputStores } from "../src/services/compute-input-stores";
import { CHECKSUM_RUNNER_VERSION } from "../src/services/compute-outputs";
import {
  PIPELINES_ACCOUNT_USERNAME,
  dispatchPipelineJob,
  syncPipelineStamps,
} from "../src/services/compute-pipeline";
import {
  PRODUCT_LIST_MAX_BYTES,
  productListFits,
  productListText,
  writeProductList,
} from "../src/services/compute-product-list";
import { declaredKey, readJobProduct } from "../src/services/compute-product-location";
import { sha256Hex } from "../src/services/compute-records";
import { signComputeToken } from "../src/services/compute-tokens";
import { deleteDatasetCascade } from "../src/services/deletion";
import {
  type StoreAge,
  readStoreAge,
  runDirectStoreAgeCron,
} from "../src/services/direct-store-age";
import { deleteDatasetObjects, presignDerivativePut, s3OptionsFromEnv } from "../src/services/s3";
import { hashApiKey } from "../src/services/token";
import type { Bindings } from "../src/types/bindings";
import { COMPUTE_KEYS, makeComputeApp, seedComputeUsers } from "./helpers/compute-app";
import { COMPUTE_RESET_BUDGET_MS, HARNESS_BUCKETS } from "./helpers/compute-harness";
import {
  CALLBACK_SECRET,
  type LifecycleFixture,
  startLifecycleFixture,
} from "./helpers/compute-lifecycle-fixture";
import {
  FLOOR_TUPLE,
  GRANDFATHERED_FLOOR_VERSION,
  floorTable,
  fundPipelines,
  pinGrandfatheredFloor,
  recipeRecord,
  seedEegDataset,
  seedPipelinesAccount,
} from "./helpers/compute-pipeline-fixture";
import { makeRoutesApp } from "./helpers/compute-routes-app";
import { type ComputeS3Standin, startComputeS3Standin } from "./helpers/compute-s3-standin";
import { setPolicy } from "./helpers/compute-seed";
import { seedUser } from "./helpers/compute-seed";
import {
  type GithubCompareStandin,
  startGithubCompareStandin,
} from "./helpers/github-compare-standin";
import { keepMiniflareForFile, startMiniflare } from "./helpers/miniflare-lifecycle";
import { retryInfrastructure } from "./helpers/neurobagel-harness";
import { sizedServingIndex } from "./helpers/serving-index-fixture";

// --- The world -------------------------------------------------------------------------------------------------

const PUBLIC_BUCKET = "nemar-dev";
const DERIVATIVES_BUCKET = "nemar-compute-derivatives";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const READER = "eegprep-lean@0.3.1+89abcdef0123456789abcdef0123456789abcdef";
const STORES = ["sub-01/eeg/sub-01_task-rest_eeg.edf", "sub-02/eeg/sub-02_task-rest_eeg.edf"];
const CONTENT = "ab".repeat(32);
const LOCATIONS = "cd".repeat(32);
const ADMIN = { kind: "admin", userId: 1 } as const;
const LEASE = "0123456789abcdef0123456789abcdef";
const FLOOR = findRecipe("nemar-floor") as NonNullable<ReturnType<typeof findRecipe>>;
const WANTED = recipeRequiredOutputs(FLOOR);
const RUNNER_FILE = "product/desc-nemarfloor_runner.json";

let fx: LifecycleFixture;
let users: Awaited<ReturnType<typeof seedComputeUsers>>;
let standin: ComputeS3Standin;
let github: GithubCompareStandin;
const admin = makeComputeApp();
const routes = makeRoutesApp();
const seams = globalThis as {
  NEMAR_GITHUB_API_URL?: string;
  NEMAR_ZARR_INDEX_BASE?: string;
  NEMAR_COMPUTE_S3_URL?: string;
  NEMAR_CHECKSUM_RUNNER_VERSION?: string;
  NEMAR_SEPARATED_RECIPES?: unknown;
  NEMAR_SIGNAL_RECIPES?: unknown;
};
const previous = {
  github: seams.NEMAR_GITHUB_API_URL,
  index: seams.NEMAR_ZARR_INDEX_BASE,
  s3: seams.NEMAR_COMPUTE_S3_URL,
};

const host = keepMiniflareForFile({
  start: () =>
    retryInfrastructure("miniflare", () =>
      startMiniflare(
        () =>
          new Miniflare({
            modules: true,
            script: "export default { fetch() { return new Response('ok') } }",
            compatibilityDate: "2024-12-01",
            r2Buckets: ["COMPUTE_DERIVATIVES", "PUBLIC"],
          }),
        async (mf) => {
          const derivatives = (await mf.getR2Bucket("COMPUTE_DERIVATIVES")) as unknown as R2Bucket;
          const pub = (await mf.getR2Bucket("PUBLIC")) as unknown as R2Bucket;
          await derivatives.list({ limit: 1 });
          await pub.list({ limit: 1 });
          return { derivatives, pub };
        },
      ),
    ),
  probe: ({ derivatives }) => derivatives.list({ limit: 1 }),
});

/** What the S3 stand-in serves, refreshed before each test. */
const served: Record<string, R2Bucket> = {};
const pub = (): R2Bucket => host.current.pub;
const derivatives = (): R2Bucket => host.current.derivatives;

function useLiveBuckets(): void {
  served[HARNESS_BUCKETS.records] = fx.harness.records;
  served[HARNESS_BUCKETS.results] = fx.harness.results;
  served[DERIVATIVES_BUCKET] = derivatives();
  served[PUBLIC_BUCKET] = pub();
}

async function emptyBucket(bucket: R2Bucket): Promise<void> {
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ cursor });
    const keys = listed.objects.map((o) => o.key);
    if (keys.length > 0) await bucket.delete(keys);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

beforeAll(async () => {
  fx = await startLifecycleFixture();
  github = startGithubCompareStandin();
  seams.NEMAR_GITHUB_API_URL = github.url;
  seams.NEMAR_ZARR_INDEX_BASE = github.indexBase;
  useLiveBuckets();
  standin = startComputeS3Standin({
    accessKeyId: fx.harness.standin.accessKeyId,
    secretAccessKey: fx.harness.standin.secretAccessKey,
    buckets: served,
    versioned: [PUBLIC_BUCKET],
  });
  seams.NEMAR_COMPUTE_S3_URL = standin.url;
}, 120_000);

beforeEach(async () => {
  github.reset();
  await fx.reset();
  useLiveBuckets();
  await emptyBucket(derivatives());
  await emptyBucket(pub());
  standin.log.length = 0;
  standin.clearFailures();
  standin.resetVersions();
  seams.NEMAR_CHECKSUM_RUNNER_VERSION = undefined;
  seams.NEMAR_SEPARATED_RECIPES = undefined;
  seams.NEMAR_SIGNAL_RECIPES = undefined;
  users = await seedComputeUsers(fx.harness.db);
}, COMPUTE_RESET_BUDGET_MS);

afterAll(async () => {
  github?.stop();
  seams.NEMAR_GITHUB_API_URL = previous.github;
  seams.NEMAR_ZARR_INDEX_BASE = previous.index;
  seams.NEMAR_COMPUTE_S3_URL = previous.s3;
  seams.NEMAR_CHECKSUM_RUNNER_VERSION = undefined;
  seams.NEMAR_SEPARATED_RECIPES = undefined;
  seams.NEMAR_SIGNAL_RECIPES = undefined;
  standin?.stop();
  await fx?.dispose();
}, 30_000);

/** Development, the store bound, the public bucket configured through its test endpoint, the switch on. */
const envOf = (over: Partial<Bindings> = {}): Bindings =>
  fx.env({
    ENVIRONMENT: "development",
    COMPUTE_RUNNERS_ENABLED: "1",
    COMPUTE_DERIVATIVES: derivatives(),
    COMPUTE_DERIVATIVES_BUCKET_NAME: DERIVATIVES_BUCKET,
    S3_BUCKET: PUBLIC_BUCKET,
    AWS_REGION: "auto",
    AWS_ACCESS_KEY_ID: standin.accessKeyId,
    AWS_SECRET_ACCESS_KEY: standin.secretAccessKey,
    S3_ENDPOINT_URL: `${standin.url}/${PUBLIC_BUCKET}`,
    COMPUTE_PRODUCT_DIRECT: "1",
    ...over,
  });

const OFF: Partial<Bindings> = { COMPUTE_PRODUCT_DIRECT: undefined };

const enc = (text: string) => new TextEncoder().encode(text);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

let seq = 0;
const freshId = () => `nm${String(40_000 + ++seq).padStart(6, "0")}`;

const sql = async (env: Bindings, text: string, ...binds: unknown[]) =>
  env.DB.prepare(text)
    .bind(...binds)
    .run();

/** A public EEG dataset whose Zarr copy is ready, of the license tier asked for (`attribution` by default). */
async function dataset(env: Bindings, tier = "attribution", id = freshId()): Promise<string> {
  await seedEegDataset(env, id, { owner: await seedUser(env.DB, {}) });
  github.tag(id, "v1.0.0", COMMIT);
  github.index(id, sizedServingIndex(COMMIT));
  await sql(
    env,
    `UPDATE datasets SET zarr_source_commit = ?1, zarr_status = 'ready', zarr_store_count = 3,
            license_tier = ?2, license = 'CC-BY-4.0', authors = 'Ada Lovelace; Alan Turing'
      WHERE dataset_id = ?3`,
    COMMIT,
    tier,
    id,
  );
  return id;
}

/** A dispatched runner job of `nemar-floor`, as a runner holds it after its claim: its lease and its token. */
interface Job {
  env: Bindings;
  id: string;
  jobId: string;
  stampId: number;
  version: string;
  /** The stamp's recipe version (the registry's floor unless a case sets another). */
  recipeVersion: string;
  token: string;
}

/** A version a case lists as `checked` (the global `NEMAR_SEPARATED_RECIPES`), which writes the runner file. */
const CHECKED_VERSION = "1.0.0-test-checked";
const checkedLists = () => {
  seams.NEMAR_SEPARATED_RECIPES = [{ recipe: "nemar-floor", recipe_version: CHECKED_VERSION }];
};

async function dispatchJob(
  env: Bindings,
  o: {
    id?: string;
    tier?: string;
    rerun?: boolean;
    recipeVersion?: string;
    signals?: boolean;
    /** Keep the version the dispatcher claimed, the registry's, with its signal bytes. */
    atRegistryVersion?: boolean;
  } = {},
): Promise<Job> {
  await seedPipelinesAccount(env, { reuse: true });
  await fundPipelines(env);
  const id = o.id ?? (await dataset(env, o.tier));
  const r = await dispatchPipelineJob(env, {
    recipe: "nemar-floor",
    datasetId: id,
    actor: ADMIN,
    executor: "runner",
    rerun: o.rerun === true,
  });
  if (!r.ok) throw new Error(`not dispatched: ${r.code}`);
  const nonce = crypto.randomUUID();
  await sql(
    env,
    "UPDATE compute_jobs SET lease_id = ?1, webhook_nonce = ?2 WHERE id = ?3",
    LEASE,
    nonce,
    r.jobId,
  );
  const token = await signComputeToken("job", { jobId: r.jobId, nonce }, CALLBACK_SECRET);
  // The world's stamps name the grandfathered floor version, or a case's own (a separated one through the
  // `NEMAR_SEPARATED_RECIPES` seam), never the registry's current version (card B6).
  const recipeVersion =
    o.atRegistryVersion === true
      ? FLOOR_TUPLE.version
      : (o.recipeVersion ?? GRANDFATHERED_FLOOR_VERSION);
  if (o.atRegistryVersion !== true) {
    await pinGrandfatheredFloor(env.DB, r.stampId, {
      version: recipeVersion,
      rerun: o.rerun === true,
      signals: o.signals === true,
    });
  }
  return { env, id, jobId: r.jobId, stampId: r.stampId, version: r.version, recipeVersion, token };
}

/** A Zarr record of the job's run, version 2 (the lists in the record) or 3 (the lists in their own file). */
async function recordOf(
  job: Job,
  o: { v3?: boolean; storesText?: string; nemar?: Record<string, unknown> },
): Promise<string> {
  const rows = STORES.map((path) => ({
    path,
    group: "eeg",
    content_sha256: CONTENT,
    locations: LOCATIONS,
  }));
  const lists = { stores: STORES, stores_content: rows, stores_unread: [] };
  const digest = o.v3 ? await inputDigestV3(rows as never, []) : await inputDigestV2(rows as never);
  const storesFile =
    o.storesText === undefined
      ? undefined
      : { sha256: sha(enc(o.storesText)), bytes: enc(o.storesText).length };
  return recipeRecord({
    recipe: { id: "nemar-floor", version: job.recipeVersion },
    dataset: { id: job.id, version: job.version, source_commit: COMMIT },
    reader: READER,
    process: { build: "nemar-process-test", image_tag: "test" },
    input: {
      kind: "zarr",
      zarr_engine_version: "0.4.2",
      input_digest: digest,
      ...(o.v3 ? { input_digest_scheme: "nemar.input-digest.v3", stores_file: storesFile } : lists),
    },
    ...(o.nemar ?? {}),
  });
}

interface ProductOptions {
  /** Extra product files by path under `product/`, as bytes. */
  extra?: Array<[string, Uint8Array]>;
  v3?: boolean;
  recipeVersion?: string;
  nemar?: Record<string, unknown>;
  runnerFile?: string;
}

/** The job's outputs, every path as the launcher declares it (`product/...`), with their bytes. */
async function productOf(job: Job, o: ProductOptions = {}): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  let storesText: string | undefined;
  if (o.v3) {
    storesText = JSON.stringify({
      stores: STORES,
      stores_content: STORES.map((path) => ({
        path,
        group: "eeg",
        content_sha256: CONTENT,
        locations: LOCATIONS,
      })),
      stores_unread: [],
      stores_unread_rows: [],
      reader_locations: null,
    });
    files.set(recipeInputStoresPath(FLOOR), enc(storesText));
  }
  files.set(WANTED.record, enc(await recordOf(job, { ...o, storesText })));
  files.set(
    WANTED.table,
    enc(
      floorTable(STORES.map((p) => [p, "succeeded", null, null] as [string, string, null, null])),
    ),
  );
  files.set("product/sub-01_qc.json", enc(JSON.stringify({ n: 1, id: job.id })));
  files.set("product/sub-02_qc.json", enc(JSON.stringify({ n: 2, id: job.id })));
  files.set("product/sub-01_signal.bin", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  if (o.runnerFile !== undefined) files.set(RUNNER_FILE, enc(o.runnerFile));
  for (const [path, bytes] of o.extra ?? []) files.set(`product/${path}`, bytes);
  return files;
}

/** The launcher's own four files for these outputs. */
function launcherOf(job: Job, files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  const manifest = {
    job_id: job.jobId,
    files: [...files].map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha(bytes) })),
  };
  return new Map([
    ["result.json", enc(JSON.stringify({ job_id: job.jobId, failure_code: null, exit_number: 0 }))],
    ["provenance.json", enc(JSON.stringify({ job_id: job.jobId }))],
    ["manifest.json", enc(JSON.stringify(manifest))],
    ["launcher.log", enc("launcher log line\n")],
  ]);
}

interface Upload {
  path: string;
  url: string;
  headers?: Record<string, string>;
}

interface OutputsReply {
  status: number;
  body: { uploads?: Upload[]; expires_at?: string; code?: string; field?: string };
}

const jobHeaders = (job: Job) => ({
  "Content-Type": "application/json",
  [COMPUTE_JOB_TOKEN_HEADER]: job.token,
  [RUNNER_LEASE_HEADER]: LEASE,
});

/** The launcher's outputs call, through the real compute router. */
async function outputs(
  job: Job,
  files: Map<string, Uint8Array>,
  o: { env?: Bindings; launcherVersion?: string; sizes?: Map<string, number> } = {},
): Promise<OutputsReply> {
  const launcher = launcherOf(job, files);
  const res = await routes(
    new Request(`http://api.test/compute/jobs/${job.jobId}/outputs`, {
      method: "POST",
      headers: jobHeaders(job),
      body: JSON.stringify({
        ...(o.launcherVersion === undefined ? {} : { launcher_version: o.launcherVersion }),
        outputs: [...files].map(([path, bytes]) => ({
          path,
          size: o.sizes?.get(path) ?? bytes.length,
          sha256: sha(bytes),
        })),
        launcher: [...launcher].map(([name, bytes]) => ({ name, size: bytes.length })),
      }),
    }),
    o.env ?? job.env,
  );
  return { status: res.status, body: (await res.json()) as OutputsReply["body"] };
}

/** PUT every file to its address, with exactly the headers the address names; the statuses, by path. */
async function upload(
  job: Job,
  files: Map<string, Uint8Array>,
  uploads: Upload[],
  body: (path: string, bytes: Uint8Array) => Uint8Array = (_p, b) => b,
): Promise<Map<string, number>> {
  const launcher = launcherOf(job, files);
  const statuses = new Map<string, number>();
  for (const u of uploads) {
    const bytes = u.path.startsWith("outputs/")
      ? (files.get(u.path.slice("outputs/".length)) as Uint8Array)
      : (launcher.get(u.path.slice("launcher/".length)) as Uint8Array);
    const res = await fetch(u.url, {
      method: "PUT",
      headers: u.headers ?? {},
      body: body(u.path, bytes),
    });
    await res.text();
    statuses.set(u.path, res.status);
  }
  return statuses;
}

async function complete(job: Job, env: Bindings = job.env): Promise<number> {
  const res = await routes(
    new Request(`http://api.test/compute/jobs/${job.jobId}/outputs/complete`, {
      method: "POST",
      headers: jobHeaders(job),
    }),
    env,
  );
  await res.text();
  return res.status;
}

/** The container's end: the job finished, its stamp synced by the real stamp sync. */
async function finish(job: Job): Promise<void> {
  await sql(
    job.env,
    "UPDATE compute_jobs SET state = 'finished', ended_at = datetime('now'), results_verified_at = datetime('now') WHERE id = ?1",
    job.jobId,
  );
  const sync = await syncPipelineStamps(job.env);
  if (sync.succeeded !== 1) throw new Error(`the stamp did not succeed: ${JSON.stringify(sync)}`);
  const held = await job.env.DB.prepare(
    "SELECT input_digest FROM compute_pipeline_stamps WHERE id = ?1",
  )
    .bind(job.stampId)
    .first<{ input_digest: string | null }>();
  // The record states its stores whole, so the stamp's coverage check stores its digest; a stamp without one
  // would be keyed by nothing here, so say so rather than patch it.
  if (held?.input_digest === null) throw new Error("the stamp stored no input digest");
}

/** The product a job uploaded, kept per job so `finish` can read the record back. */
const uploaded = new Map<string, Map<string, Uint8Array>>();
const productOfStamp = async (job: Job) => uploaded.get(job.jobId) as Map<string, Uint8Array>;

/** Rewind the stamp's addresses past the keying margin: the hour and the 15 minutes have passed. */
const addressesExpired = (job: Job) =>
  sql(
    job.env,
    `UPDATE compute_pipeline_stamps SET product_signed_until = datetime('now', '-${
      DIRECT_KEYING_MARGIN_MINUTES + 1
    } minutes') WHERE id = ?1`,
    job.stampId,
  );

/** A job declared, uploaded, completed and finished; its addresses expired unless `wait`. */
async function runJob(
  env: Bindings,
  o: ProductOptions & {
    id?: string;
    tier?: string;
    rerun?: boolean;
    launcherVersion?: string;
    wait?: boolean;
    body?: (path: string, bytes: Uint8Array) => Uint8Array;
  } = {},
): Promise<{ job: Job; files: Map<string, Uint8Array>; reply: OutputsReply }> {
  const job = await dispatchJob(env, o);
  const files = await productOf(job, o);
  uploaded.set(job.jobId, files);
  const reply = await outputs(job, files, { launcherVersion: o.launcherVersion });
  expect(reply.status).toBe(200);
  const statuses = await upload(job, files, reply.body.uploads as Upload[], o.body);
  expect([...statuses.values()].every((s) => s === 200)).toBe(true);
  expect(await complete(job)).toBe(200);
  await finish(job);
  if (o.wait !== true) await addressesExpired(job);
  return { job, files, reply };
}

interface Counts {
  status: number;
  [name: string]: unknown;
}

/** A sync through the real admin route. */
async function sync(env: Bindings, body: Record<string, unknown> = {}): Promise<Counts> {
  const res = await admin(
    new Request("http://api.test/admin/compute/derivatives/sync", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${COMPUTE_KEYS.admin}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    env,
  );
  return { status: res.status, ...((await res.json()) as Record<string, unknown>) };
}

interface Row {
  key: string;
  state: string;
  failure: string | null;
  copied: number;
  object_count: number;
  location: string | null;
  job_id: string;
  stamp_id: number;
  retention: string;
}

const rowOf = (env: Bindings, stampId: number) =>
  env.DB.prepare(
    "SELECT key, state, failure, copied, object_count, location, job_id, stamp_id, retention FROM compute_derivatives WHERE stamp_id = ?1",
  )
    .bind(stampId)
    .first<Row>();

const folderOf = (job: Job) =>
  `nemar-floor_${job.recipeVersion}_v${job.version.replace(/^v/, "")}_zarr_${job.jobId}`;
const publicPrefix = (job: Job) => `${job.id}/nemar-derivatives/${folderOf(job)}/`;
const recordsPrefix = (job: Job) => `derivative-records/${job.id}/${folderOf(job)}/`;

async function keysOf(bucket: R2Bucket, prefix: string): Promise<string[]> {
  return (await bucket.list({ prefix })).objects.map((o) => o.key).sort();
}

const bytesOf = async (bucket: R2Bucket, key: string): Promise<Uint8Array | null> => {
  const o = await bucket.get(key);
  return o === null ? null : new Uint8Array(await o.arrayBuffer());
};

/** The bucket a presigned address points into, from its path (`/<bucket>/<key>`). */
const bucketOfUrl = (url: string) => new URL(url).pathname.split("/")[1];

// --- The cases, in the card's order ------------------------------------------------------------------------------

describe("the world pins its stamps, never to the registry's version (card B6)", () => {
  test("a stamp is pinned to the grandfathered floor version with its own attempt, and pinning the registry's current version is refused (MUTATION: drop the guard)", async () => {
    const env = envOf();
    const job = await dispatchJob(env);
    const row = await env.DB.prepare(
      "SELECT recipe_version, attempt, rerun_of, signal_bytes FROM compute_pipeline_stamps WHERE id = ?1",
    )
      .bind(job.stampId)
      .first();
    expect(row).toEqual({
      recipe_version: GRANDFATHERED_FLOOR_VERSION,
      attempt: 1,
      rerun_of: 0,
      signal_bytes: null,
    });
    await expect(
      pinGrandfatheredFloor(env.DB, job.stampId, { version: FLOOR_TUPLE.version }),
    ).rejects.toThrow(/never pins the registry's current version/);
  });
});

describe("a pipeline product goes straight into the public store (card D2)", () => {
  test("(a) the outputs answer signs every product file into S3, the launcher files into results, after the stamp is raised", async () => {
    const env = envOf();
    const job = await dispatchJob(env);
    const files = await productOf(job);
    uploaded.set(job.jobId, files);
    const before = Date.now();
    const reply = await outputs(job, files);
    expect(reply.status).toBe(200);
    const uploads = reply.body.uploads as Upload[];
    // Every product file into the public bucket at its folder; the folder names the stamp's `v1.0.0` with one `v`.
    for (const [path] of files) {
      const u = uploads.find((x) => x.path === `outputs/${path}`) as Upload;
      const signedPath = decodeURIComponent(new URL(u.url).pathname);
      expect(bucketOfUrl(u.url)).toBe(PUBLIC_BUCKET);
      expect(signedPath).toContain(`_v1.0.0_zarr_${job.jobId}/`);
      expect(signedPath).not.toContain("_vv");
      expect(signedPath).toBe(
        `/${PUBLIC_BUCKET}/${job.id}/nemar-derivatives/nemar-floor_${GRANDFATHERED_FLOOR_VERSION}_v1.0.0_zarr_${job.jobId}/${path.slice("product/".length)}`,
      );
      expect(u.headers).toEqual({});
    }
    // The address signs the declared length: a longer body is refused by the store.
    const bin = uploads.find((x) => x.path === "outputs/product/sub-01_signal.bin") as Upload;
    const longer = await fetch(bin.url, { method: "PUT", body: new Uint8Array(9) });
    await longer.text();
    expect(longer.status).toBe(403);
    for (const u of uploads.filter((x) => x.path.startsWith("launcher/"))) {
      expect(bucketOfUrl(u.url)).toBe(HARNESS_BUCKETS.results);
    }
    // The stamp covers the last address issued: it holds exactly the addresses' expiry. That it is raised BEFORE any
    // address is signed is (a'')'s.
    const stamp = await env.DB.prepare(
      "SELECT product_signed_until FROM compute_pipeline_stamps WHERE id = ?1",
    )
      .bind(job.stampId)
      .first<{ product_signed_until: string }>();
    const until = Date.parse(`${stamp?.product_signed_until.replace(" ", "T")}Z`);
    expect(until).toBe(Date.parse(reply.body.expires_at as string));
    expect(until).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 + 3600_000);
    // declared.json says where the product went.
    expect(await readJobProduct(env, job.jobId)).toEqual({
      product_location: publicPrefix(job),
      product_records: recordsPrefix(job),
      product_rule: "as_written",
    });
    // The launcher PUTs every file, and `complete` lists the public prefix and succeeds.
    const statuses = await upload(job, files, uploads);
    expect([...statuses.values()].every((s) => s === 200)).toBe(true);
    expect(await keysOf(fx.harness.results, `jobs/${job.jobId}/outputs/`)).toEqual([]);
    expect(await complete(job)).toBe(200);
  });

  test("(a'') a stamp that cannot be raised refuses the outputs request bad_state, and no address is signed", async () => {
    const env = envOf();
    const job = await dispatchJob(env);
    // The raise becomes a no-op: the outputs route must not sign an address the store's keying would not wait for.
    fx.harness.db.run(
      "CREATE TRIGGER test_no_raise BEFORE UPDATE OF product_signed_until ON compute_pipeline_stamps BEGIN SELECT RAISE(IGNORE); END",
    );
    try {
      const reply = await outputs(job, await productOf(job));
      expect([reply.status, reply.body.code, reply.body.uploads]).toEqual([
        409,
        "bad_state",
        undefined,
      ]);
      expect(standin.log.filter((e) => e.presigned)).toEqual([]);
      expect(await keysOf(pub(), `${job.id}/`)).toEqual([]);
      const stamp = await env.DB.prepare(
        "SELECT product_signed_until FROM compute_pipeline_stamps WHERE id = ?1",
      )
        .bind(job.stampId)
        .first<{ product_signed_until: string | null }>();
      expect(stamp?.product_signed_until).toBeNull();
      // The declaration was written first, as decision 3 orders, so a replay follows it and is refused the same.
      expect((await fx.harness.results.head(declaredKey(job.jobId))) !== null).toBe(true);
      expect((await outputs(job, await productOf(job))).body.code).toBe("bad_state");
    } finally {
      fx.harness.db.run("DROP TRIGGER test_no_raise");
    }
  });

  test("(a') complete lists the public prefix: a file not uploaded there is results_incomplete", async () => {
    const env = envOf();
    const job = await dispatchJob(env);
    const files = await productOf(job);
    const reply = await outputs(job, files);
    const uploads = (reply.body.uploads as Upload[]).filter(
      (u) => u.path !== "outputs/product/sub-01_qc.json",
    );
    await upload(job, files, uploads);
    expect(await complete(job)).toBe(409);
  });

  test("(b) a sync before product_signed_until + 15 minutes keys nothing and answers awaiting_addresses 1", async () => {
    const env = envOf();
    const { job } = await runJob(env, { wait: true });
    const r = await sync(env);
    expect(r.status).toBe(200);
    expect([r.created, r.awaiting_addresses, r.examined]).toEqual([0, 1, 0]);
    expect(await rowOf(env, job.stampId)).toBeNull();
    // Inside the 15-minute margin after the last address expired: still waiting.
    await sql(
      env,
      "UPDATE compute_pipeline_stamps SET product_signed_until = datetime('now', '-5 minutes') WHERE id = ?1",
      job.stampId,
    );
    const inside = await sync(env);
    expect([inside.created, inside.awaiting_addresses]).toEqual([0, 1]);
    expect(await rowOf(env, job.stampId)).toBeNull();
    // Past the margin: keyed.
    await addressesExpired(job);
    const past = await sync(env);
    expect([past.created, past.awaiting_addresses]).toEqual([1, 0]);
  });

  test("(b'') a stamp already skipped is not counted as awaiting its addresses, whatever its product_signed_until", async () => {
    const env = envOf();
    const { job } = await runJob(env, { wait: true });
    expect((await sync(env)).awaiting_addresses).toBe(1);
    await sql(
      env,
      "UPDATE compute_pipeline_stamps SET derivative_skip = 'recording_subset', derivative_skip_at = datetime('now') WHERE id = ?1",
      job.stampId,
    );
    const r = await sync(env);
    expect([r.awaiting_addresses, r.created, r.examined]).toEqual([0, 0, 0]);
  });

  test("(b') an object the manifest does not name, in the public folder or the records prefix, fails the first pass upload_mismatch", async () => {
    const env = envOf();
    for (const where of ["public", "records"] as const) {
      const { job } = await runJob(env);
      if (where === "public") await pub().put(`${publicPrefix(job)}stray.json`, "{}");
      else await fx.harness.records.put(`${recordsPrefix(job)}stray.json`, "{}");
      const r = await sync(env);
      expect([where, r.created, r.failed, r.verified]).toEqual([where, 1, 1, 0]);
      const row = (await rowOf(env, job.stampId)) as Row;
      expect([row.failure, row.copied]).toEqual(["upload_mismatch", 0]);
    }
  });

  test("(c) a sync after it keys the stamp, hashes every file, writes both descriptions and stores the row with no copy", async () => {
    const env = envOf();
    const { job, files } = await runJob(env);
    // The stamp sync read the record from the public bucket (`readFinishedRecord`): nothing is in results.
    expect(await keysOf(fx.harness.results, `jobs/${job.jobId}/outputs/`)).toEqual([]);
    standin.log.length = 0;
    const r = await sync(env);
    expect([r.created, r.stored, r.verified, r.failed, r.errored]).toEqual([
      1,
      1,
      files.size,
      0,
      0,
    ]);
    const row = (await rowOf(env, job.stampId)) as Row;
    expect([row.state, row.location, row.copied, row.object_count]).toEqual([
      "stored",
      null,
      files.size,
      files.size,
    ]);
    // Every public object holds the uploaded bytes: no redacted copy, no other object but the description.
    const keys = await keysOf(pub(), publicPrefix(job));
    expect(keys).toEqual(
      [...[...files.keys()].map((p) => p.slice("product/".length)), "derivative.json"]
        .map((p) => `${publicPrefix(job)}${p}`)
        .sort(),
    );
    for (const [path, bytes] of files) {
      expect(await bytesOf(pub(), `${publicPrefix(job)}${path.slice("product/".length)}`)).toEqual(
        bytes,
      );
    }
    const publicDoc = JSON.parse(
      new TextDecoder().decode(
        (await bytesOf(pub(), `${publicPrefix(job)}derivative.json`)) as Uint8Array,
      ),
    );
    const fullDoc = JSON.parse(
      new TextDecoder().decode(
        (await bytesOf(fx.harness.records, `${recordsPrefix(job)}derivative.json`)) as Uint8Array,
      ),
    );
    expect(publicDoc.format).toBe("nemar.derivative-public.v1");
    expect(fullDoc.format).toBe("nemar.derivative.v1");
    expect(fullDoc.location).toBe(publicPrefix(job));
    expect(fullDoc.SourceDatasets[0]).toMatchObject({
      id: job.id,
      license: "CC-BY-4.0",
      license_tier: "attribution",
    });
    expect(fullDoc.Attribution).toContain("Ada Lovelace; Alan Turing");
    expect(fullDoc.Attribution).toContain("CC-BY-4.0");
    expect(publicDoc.files).toHaveLength(files.size);
    expect(fullDoc.GeneratedBy.process).toBeDefined();
    expect(publicDoc.GeneratedBy.process).toBeUndefined();
    // No byte was copied.
    expect(standin.log.filter((e) => e.op === "CopyObject")).toEqual([]);
  });

  test("(d') the pass's byte budget: a file that would pass it waits for the next pass, never stored early", async () => {
    const env = envOf();
    const { job, files } = await runJob(env);
    // Each file is a few dozen bytes; a byte budget of 1 lets one file through a pass (a file over the budget is
    // hashed alone, in a pass of its own).
    const states: string[] = [];
    for (let pass = 0; pass < files.size; pass++) {
      const r = await syncDerivatives(env, { maxHashBytes: 1 });
      if (!r.available) throw new Error("the store is dark");
      expect(r.errored).toBe(0);
      const row = (await rowOf(env, job.stampId)) as Row;
      states.push(`${row.state}:${row.copied}`);
    }
    expect(states).toEqual([
      ...Array.from({ length: files.size - 1 }, (_, i) => `copying:${i + 1}`),
      `stored:${files.size}`,
    ]);
  });

  test("(d) a product larger than one pass's budget is stored over several passes, never early", async () => {
    const env = envOf();
    const { job, files } = await runJob(env);
    // One object unit a pass: the first pass lists (the listing always leaves room for one file) and hashes
    // one file, each later pass one more.
    const states: string[] = [];
    for (let pass = 0; pass < files.size; pass++) {
      const r = await sync(env, { max_objects: 1 });
      expect(r.errored).toBe(0);
      const row = (await rowOf(env, job.stampId)) as Row;
      states.push(`${row.state}:${row.copied}`);
    }
    expect(states).toEqual([
      ...Array.from({ length: files.size - 1 }, (_, i) => `copying:${i + 1}`),
      `stored:${files.size}`,
    ]);
  });

  test("(e) switch absent: the product goes to the results bucket and today's copy stores it under d/{key}/", async () => {
    const env = envOf(OFF);
    const { job, reply } = await runJob(env);
    for (const u of reply.body.uploads as Upload[]) {
      expect(bucketOfUrl(u.url)).toBe(HARNESS_BUCKETS.results);
    }
    expect(await readJobProduct(env, job.jobId)).toBeNull();
    const r = await sync(env);
    expect(r.stored).toBe(1);
    const row = (await rowOf(env, job.stampId)) as Row;
    expect(row.location).toBe(`d/${row.key}/`);
    expect(standin.log.some((e) => e.op === "CopyObject")).toBe(true);
    expect(await keysOf(pub(), `${job.id}/`)).toEqual([]);
  });

  test("(f) a noderiv and an unknown dataset, and a dataset made ineligible, go to the results bucket", async () => {
    const env = envOf();
    for (const tier of ["noderiv", "unknown"]) {
      const job = await dispatchJob(env, { tier });
      const reply = await outputs(job, await productOf(job));
      expect(reply.status).toBe(200);
      for (const u of reply.body.uploads as Upload[]) {
        expect(bucketOfUrl(u.url)).toBe(HARNESS_BUCKETS.results);
      }
    }
    const job = await dispatchJob(env);
    await sql(env, "UPDATE datasets SET visibility = 'private' WHERE dataset_id = ?1", job.id);
    const reply = await outputs(job, await productOf(job));
    for (const u of reply.body.uploads as Upload[]) {
      expect(bucketOfUrl(u.url)).toBe(HARNESS_BUCKETS.results);
    }
  });

  test("(g) a file whose bytes differ from its digest fails the row upload_mismatch, copied 0, its objects kept", async () => {
    const env = envOf();
    const flip = (path: string, bytes: Uint8Array) => {
      if (path !== "outputs/product/sub-01_signal.bin") return bytes;
      const out = Uint8Array.from(bytes);
      out[0] = (out[0] as number) ^ 1;
      return out;
    };
    const { job } = await runJob(env, { body: flip });
    const r = await sync(env);
    expect([r.created, r.failed, r.stored]).toEqual([1, 1, 0]);
    const row = (await rowOf(env, job.stampId)) as Row;
    expect([row.state, row.failure, row.copied]).toEqual(["failed", "upload_mismatch", 0]);
    const kept = await keysOf(pub(), publicPrefix(job));
    // A cleanup pass leaves them to the orphan sweep (card D4).
    await sync(env);
    expect(await keysOf(pub(), publicPrefix(job))).toEqual(kept);
    expect(kept.length).toBeGreaterThan(0);
  });

  test("(h) after (g), a cleanup pass with ten older failed copy rows still cleans them", async () => {
    const env = envOf();
    const flip = (path: string, bytes: Uint8Array) =>
      path === "outputs/product/sub-01_signal.bin" ? Uint8Array.from(bytes).reverse() : bytes;
    const { job } = await runJob(env, { body: flip });
    await sync(env);
    expect((await rowOf(env, job.stampId))?.failure).toBe("upload_mismatch");
    // The direct failed row is the OLDEST, so a cleanup that selected it would take its turn first.
    await sql(
      env,
      "UPDATE compute_derivatives SET created_at = datetime('now', '-10 days') WHERE stamp_id = ?1",
      job.stampId,
    );
    const kept = await keysOf(pub(), publicPrefix(job));
    expect(kept.length).toBeGreaterThan(0);
    const stamp = job.stampId;
    for (let i = 0; i < 10; i++) {
      const key = `${String(i).padStart(2, "0")}${"e".repeat(62)}`;
      await sql(
        env,
        `INSERT INTO compute_derivatives
           (key, dataset_id, version, recipe, recipe_version, engine, input, profile, input_digest, image_digest,
            job_id, stamp_id, object_count, bytes, state, failure, copied, ended_at, created_at, location)
         SELECT ?1, dataset_id, version, recipe, recipe_version, engine, input, profile, input_digest,
                image_digest, job_id, 1000 + ?2, 1, 1, 'failed', 'copy_failed', 1, datetime('now', '-3 days'),
                datetime('now', '-5 days'), 'd/' || ?1 || '/'
           FROM compute_derivatives WHERE stamp_id = ?3`,
        key,
        i,
        stamp,
      );
      await derivatives().put(`d/${key}/a.json`, "{}");
    }
    const r = await sync(env);
    expect(r.errored).toBe(0);
    expect(r.deleted).toBe(10);
    expect(await keysOf(derivatives(), "d/")).toEqual([]);
    expect(await keysOf(pub(), publicPrefix(job))).toEqual(kept);
  });

  test("(i) after (g), a later run of the same key restores the row with the new job's refs", async () => {
    const env = envOf();
    const flip = (path: string, bytes: Uint8Array) =>
      path === "outputs/product/sub-01_signal.bin" ? Uint8Array.from(bytes).reverse() : bytes;
    const first = await runJob(env, { body: flip });
    await sync(env);
    const failed = (await rowOf(env, first.job.stampId)) as Row;
    expect(failed.failure).toBe("upload_mismatch");
    const second = await runJob(env, { id: first.job.id, rerun: true });
    const r = await sync(env);
    expect(r.restored).toBe(1);
    const row = (await env.DB.prepare(
      "SELECT key, state, failure, copied, object_count, location, job_id, stamp_id, retention FROM compute_derivatives WHERE key = ?1",
    )
      .bind(failed.key)
      .first<Row>()) as Row;
    expect([row.job_id, row.stamp_id, row.location, row.state]).toEqual([
      second.job.jobId,
      second.job.stampId,
      null,
      "stored",
    ]);
    expect(await keysOf(pub(), publicPrefix(second.job))).toContain(
      `${publicPrefix(second.job)}derivative.json`,
    );
  });

  test("(j) a replay keeps the decision: direct after the switch is removed, results after it is set", async () => {
    const env = envOf();
    const job = await dispatchJob(env);
    const files = await productOf(job);
    expect((await outputs(job, files)).status).toBe(200);
    const replay = await outputs(job, files, { env: envOf(OFF) });
    expect(replay.status).toBe(200);
    const product = (replay.body.uploads as Upload[]).filter((u) =>
      u.path.startsWith("outputs/product/"),
    );
    expect(product.every((u) => bucketOfUrl(u.url) === PUBLIC_BUCKET)).toBe(true);

    const offJob = await dispatchJob(envOf(OFF));
    const offFiles = await productOf(offJob);
    expect((await outputs(offJob, offFiles)).status).toBe(200);
    const later = await outputs(offJob, offFiles, { env: envOf() });
    expect(later.status).toBe(200);
    expect(
      (later.body.uploads as Upload[]).every((u) => bucketOfUrl(u.url) === HARNESS_BUCKETS.results),
    ).toBe(true);
  });

  test("(k) a product path whose S3 key would pass 1,024 bytes is invalid_spec before any claim; the signer refuses other keys", async () => {
    const env = envOf();
    const job = await dispatchJob(env);
    // Three bytes a character: the results key stays under 1,024 bytes, the public key does not.
    const segment = "あ".repeat(100);
    const long = `${segment}/${segment}/${segment}/${"あ".repeat(16)}.json`;
    const files = await productOf(job, { extra: [[long, enc("{}")]] });
    const reply = await outputs(job, files);
    expect(reply.status).toBe(400);
    expect(reply.body.code).toBe("invalid_spec");
    const claimed = await env.DB.prepare("SELECT results_bytes FROM compute_jobs WHERE id = ?1")
      .bind(job.jobId)
      .first<{ results_bytes: number | null }>();
    expect(claimed?.results_bytes).toBeNull();
    // Off, the same path is fine in the results bucket (the refusal is the public key's).
    const off = await dispatchJob(envOf(OFF));
    expect((await outputs(off, await productOf(off, { extra: [[long, enc("{}")]] }))).status).toBe(
      200,
    );

    const options = s3OptionsFromEnv(env);
    const folder = folderOf(job);
    const ok = `${job.id}/nemar-derivatives/${folder}/a.json`;
    expect((await presignDerivativePut(options, ok, { expiresIn: 60 })).url).toContain(
      "X-Amz-Signature",
    );
    for (const bad of [
      `${job.id}/zarr/a.json`,
      `${job.id}/objects/a.json`,
      `${job.id}/nemar-derivatives/not_a_folder/a.json`,
      `${job.id}/nemar-derivatives/${folder}/`,
      `${job.id}/nemar-derivatives/${folder}/../x`,
      `xx/nemar-derivatives/${folder}/a.json`,
    ]) {
      await expect(presignDerivativePut(options, bad, { expiresIn: 60 })).rejects.toThrow();
    }
  });

  test("(l) a filtered sync stores only the named dataset; result links of a direct job carry product_location", async () => {
    const env = envOf();
    const a = await runJob(env);
    const b = await runJob(env);
    const r = await sync(env, { datasets: [a.job.id] });
    expect(r.stored).toBe(1);
    expect((await rowOf(env, a.job.stampId))?.state).toBe("stored");
    expect(await rowOf(env, b.job.stampId)).toBeNull();
    // The filter holds for copying rows too: key both (one object unit: the first row takes it), then a filtered
    // sync works only on the named one.
    const c = await runJob(env);
    const d = await runJob(env);
    await sync(env, { max_objects: 1, datasets: [b.job.id, c.job.id, d.job.id] });
    const before = (await rowOf(env, d.job.stampId)) as Row;
    expect(before.state).toBe("copying");
    const filtered = await sync(env, { datasets: [c.job.id] });
    expect(filtered.errored).toBe(0);
    const after = (await rowOf(env, d.job.stampId)) as Row;
    expect([after.state, after.copied]).toEqual([before.state, before.copied]);
    expect((await rowOf(env, c.job.stampId))?.state).toBe("stored");
    // A bad filter is refused by the route.
    expect((await sync(env, { datasets: [] })).status).toBe(400);
    expect((await sync(env, { datasets: ["NM1"] })).status).toBe(400);

    // The results route, as the job's owner (the pipelines account) reads it.
    const ownerKey = "cmp-pipelines-key-0123456789abcdef0123456789abcd";
    const owner = await seedPipelinesAccount(env, { reuse: true });
    await sql(
      env,
      "INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?1, ?2, ?3)",
      owner,
      await hashApiKey(ownerKey),
      ownerKey.slice(0, 8),
    );
    const res = await routes(
      new Request(`http://api.test/compute/jobs/${a.job.jobId}/results`, {
        headers: { Authorization: `Bearer ${ownerKey}` },
      }),
      env,
    );
    const body = (await res.json()) as {
      files?: Array<{ path: string; url: string }>;
      product_location?: string;
    };
    expect(res.status).toBe(200);
    expect(body.product_location).toBe(publicPrefix(a.job));
    expect((body.files ?? []).some((f) => f.path.startsWith("product/"))).toBe(false);
    expect((body.files ?? []).every((f) => bucketOfUrl(f.url) === HARNESS_BUCKETS.results)).toBe(
      true,
    );
  });

  test("(m) a deleted dataset's stored canary goes through the cleanup; a published folder survives deleteDatasetObjects and the carve-out stays", async () => {
    const env = envOf();
    const { job } = await runJob(env);
    await sync(env);
    expect((await rowOf(env, job.stampId))?.state).toBe("stored");
    // The cascade's D1 half dates the canary; its S3 half is skipped here, as the store's suites do.
    await deleteDatasetCascade(env.DB, { ...env, ENVIRONMENT: "production" }, job.id, {
      skipS3: true,
    });
    for (let pass = 0; pass < 6; pass++) await sync(env);
    expect((await rowOf(env, job.stampId))?.state).toBe("expired");
    expect(standin.versionsOf(PUBLIC_BUCKET, publicPrefix(job))).toEqual([]);
    expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
    expect(await keysOf(fx.harness.records, recordsPrefix(job))).toEqual([]);

    // A dev-owned dataset whose one derivative is published: its folder is spared, everything else goes, and
    // the policy is not written (its carve-out stays).
    const devId = "xx090123";
    await seedEegDataset(env, devId, { owner: await seedUser(env.DB, {}) });
    const folder = `nemar-floor_${GRANDFATHERED_FLOOR_VERSION}_v1.0.0_zarr_job_${"a".repeat(24)}`;
    await sql(
      env,
      `INSERT INTO compute_derivatives
         (key, dataset_id, version, recipe, recipe_version, engine, input, profile, input_digest, image_digest,
          job_id, stamp_id, object_count, bytes, state, retention, copied, stored_at, location)
       VALUES (?1, ?2, 'v1.0.0', 'nemar-floor', ?3, ?4, 'zarr', 'serving', ?5, ?6, ?7, 2000, 1, 1,
               'stored', 'published', 1, datetime('now'), NULL)`,
      "f".repeat(64),
      devId,
      GRANDFATHERED_FLOOR_VERSION,
      FLOOR_TUPLE.engine,
      `sha256:${"1".repeat(64)}`,
      `sha256:${"2".repeat(64)}`,
      `job_${"a".repeat(24)}`,
    );
    // Its stamp is not seeded, so migration 0196's trigger gave it `d/<key>/`; a row stored direct has none.
    await sql(env, "UPDATE compute_derivatives SET location = NULL WHERE key = ?1", "f".repeat(64));
    await pub().put(`${devId}/nemar-derivatives/${folder}/a.json`, "{}");
    await pub().put(`${devId}/objects/blob`, "x");
    standin.setBucketPolicy(PUBLIC_BUCKET, buildPublicAccessPolicy(PUBLIC_BUCKET, [devId]));
    standin.log.length = 0;
    const deleted = await deleteDatasetCascade(env.DB, env, devId);
    expect(await keysOf(pub(), `${devId}/`)).toEqual([
      `${devId}/nemar-derivatives/${folder}/a.json`,
    ]);
    expect(deleted.warnings.join(" ")).toContain("carve-out kept");
    expect(standin.log.some((e) => e.op === "GetBucketPolicy")).toBe(false);
    // One root that cannot be listed is named in the warnings, and the other is still cleared.
    await pub().put(`${devId}/objects/blob`, "x");
    standin.failWith({
      op: "ListObjectsV2",
      bucket: PUBLIC_BUCKET,
      status: 403,
      code: "AccessDenied",
    });
    const again = await deleteDatasetCascade(env.DB, env, devId);
    expect(again.steps.s3.failed.map((f) => f.key)).toEqual([`prepublish/${devId}/*`]);
    expect(again.warnings.join("\n")).toContain(`S3 deletion failed under prepublish/${devId}/*: `);
    expect(await keysOf(pub(), `${devId}/objects/`)).toEqual([]);
    // deleteDatasetObjects refuses a kept prefix that is not the dataset's own derivative folder.
    await expect(
      deleteDatasetObjects(s3OptionsFromEnv(env), devId, false, [`${devId}/objects/`]),
    ).rejects.toThrow("a kept prefix is not one of the dataset's derivative folders");
  });

  test("a direct product is keyed and stored before older products that are copied (MUTATION: drop the direct term from either order)", async () => {
    const env = envOf();
    const oldest = await runJob(envOf(OFF), { wait: true });
    const older = await runJob(envOf(OFF), { wait: true });
    const tick = async () => {
      const r = await syncDerivatives(env, {
        maxStamps: 1,
        maxRows: 1,
        maxObjects: 1,
        retention: false,
      });
      if (!r.available) throw new Error("the store is dark");
      expect(r.errored).toBe(0);
      return r;
    };
    // One copying row, older than all that follows and never yet given a turn.
    expect((await tick()).created).toBe(1);
    await sql(
      env,
      "UPDATE compute_derivatives SET created_at = datetime('now', '-3 hours'), last_attempt_at = NULL",
    );
    const copiedBefore = (await rowOf(env, oldest.job.stampId))?.copied;
    const direct = await runJob(env);
    let passes = 0;
    let state: string | undefined;
    while (state !== "stored" && passes < 20) {
      passes++;
      await tick();
      state = (await rowOf(env, direct.job.stampId))?.state;
      // The one stamp a pass keys is the direct one, though an older stamp waits.
      if (passes === 1)
        expect([state, await rowOf(env, older.job.stampId)]).toEqual(["copying", null]);
    }
    expect(state).toBe("stored");
    expect((await rowOf(env, oldest.job.stampId))?.copied).toBe(copiedBefore as number);
  });

  test("(n') CHECKSUM_RUNNER_VERSION is launcher 0.2.0: an older one, or one that names no version, is offered no checksum, and an address into the results bucket never names one (MUTATION: null; an older version; sign the results bucket's)", async () => {
    expect(CHECKSUM_RUNNER_VERSION).toBe("0.2.0");
    const env = envOf();
    const headersOf = async (launcherVersion: string | undefined, at: Bindings = env) => {
      const job = await dispatchJob(at);
      const reply = await outputs(job, await productOf(job), { launcherVersion });
      expect(reply.status).toBe(200);
      const uploads = reply.body.uploads as Upload[];
      return new Set(
        uploads.map((u) => `${bucketOfUrl(u.url)} ${Object.keys(u.headers ?? {}).join()}`),
      );
    };
    const plain = new Set([`${PUBLIC_BUCKET} `, `${HARNESS_BUCKETS.results} `]);
    expect(await headersOf(undefined)).toEqual(plain);
    expect(await headersOf("0.1.9")).toEqual(plain);
    expect(await headersOf("0.2.0")).toEqual(
      new Set([`${PUBLIC_BUCKET} x-amz-checksum-sha256`, `${HARNESS_BUCKETS.results} `]),
    );
    // With the owner's switch off nothing goes direct, and a new launcher uploads as it always did.
    expect(await headersOf("0.2.0", envOf(OFF))).toEqual(new Set([`${HARNESS_BUCKETS.results} `]));
  });

  test("a checked version's job, signals and all, goes direct from launcher 0.2.0 and is stored; one with a runner fact in a public file is not (MUTATION: a null CHECKSUM_RUNNER_VERSION)", async () => {
    // The version is the case's own; the launcher floor is the code's.
    checkedLists();
    const env = envOf();
    const product = {
      recipeVersion: CHECKED_VERSION,
      launcherVersion: "0.2.0",
      runnerFile: JSON.stringify({ recipe: { id: "nemar-floor" }, threads: 1 }),
      v3: true,
    };
    const bzx = "sub-01/eeg/sub-01_task-rest_desc-nemarfloor_eeg.bzx";
    const good = await runJob(env, { ...product, extra: [[bzx, new Uint8Array(96).fill(7)]] });
    const buckets = new Map(
      (good.reply.body.uploads as Upload[]).map((u) => [u.path, bucketOfUrl(u.url)]),
    );
    expect(buckets.get(`outputs/product/${bzx}`)).toBe(PUBLIC_BUCKET);
    expect(buckets.get(`outputs/${RUNNER_FILE}`)).toBe(HARNESS_BUCKETS.records);
    expect(await sync(env)).toMatchObject({ created: 1, stored: 1, copied: 0, errored: 0 });
    expect(await rowOf(env, good.job.stampId)).toMatchObject({ state: "stored", location: null });

    const leaky = await runJob(env, {
      ...product,
      extra: [["sub-01_extra.json", enc(JSON.stringify({ threads: 4 }))]],
    });
    await sync(env);
    expect(await rowOf(env, leaky.job.stampId)).toMatchObject({
      state: "failed",
      failure: "runner_facts_public",
    });
  });

  test("the registry's floor version is not listed: with the switch on, launcher 0.2.0 and no seam, its product goes to the results bucket (MUTATION: list 1.0.0-b7)", async () => {
    const env = envOf();
    const job = await dispatchJob(env, { atRegistryVersion: true });
    expect(job.recipeVersion).toBe("1.0.0-b7");
    const reply = await outputs(job, await productOf(job), { launcherVersion: "0.2.0" });
    expect(reply.status).toBe(200);
    expect(
      (reply.body.uploads as Upload[]).every((u) => bucketOfUrl(u.url) === HARNESS_BUCKETS.results),
    ).toBe(true);
  });

  test("(n) signed checksums: none below CHECKSUM_RUNNER_VERSION (hashed); with a new launcher every address names one, a wrong body is refused, the store verifies by HEAD", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const old = await runJob(env, { launcherVersion: "1.9.0" });
    expect(
      (old.reply.body.uploads as Upload[]).every((u) => Object.keys(u.headers ?? {}).length === 0),
    ).toBe(true);
    standin.log.length = 0;
    expect((await sync(env)).stored).toBe(1);
    const reads = (op: string) =>
      standin.log.filter(
        (e) => e.op === op && e.bucket === PUBLIC_BUCKET && e.key?.endsWith(".bin"),
      );
    expect(reads("GetObject")).toHaveLength(1);

    const fresh = await dispatchJob(env);
    const files = await productOf(fresh);
    uploaded.set(fresh.jobId, files);
    const reply = await outputs(fresh, files, { launcherVersion: "2.0.0" });
    const product = (reply.body.uploads as Upload[]).filter((u) => u.path.startsWith("outputs/"));
    for (const u of product) {
      const bytes = files.get(u.path.slice("outputs/".length)) as Uint8Array;
      expect(u.headers).toEqual({
        "x-amz-checksum-sha256": createHash("sha256").update(bytes).digest("base64"),
      });
    }
    const bin = product.find((u) => u.path.endsWith(".bin")) as Upload;
    const wrong = await fetch(bin.url, {
      method: "PUT",
      headers: bin.headers,
      body: new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]),
    });
    await wrong.text();
    expect(wrong.status).toBe(400);
    await upload(fresh, files, reply.body.uploads as Upload[]);
    expect(await complete(fresh)).toBe(200);
    await finish(fresh);
    await addressesExpired(fresh);
    standin.log.length = 0;
    expect((await sync(env)).stored).toBe(1);
    expect(reads("GetObject")).toHaveLength(0);
    expect(reads("HeadObject")).toHaveLength(1);
  });

  test("(o) a 2 GiB product file from an old runner sends the job to the results bucket", async () => {
    const env = envOf();
    const job = await dispatchJob(env);
    const files = await productOf(job);
    const reply = await outputs(job, files, {
      sizes: new Map([["product/sub-01_signal.bin", 2 * 1024 ** 3]]),
    });
    expect(reply.status).toBe(200);
    expect(
      (reply.body.uploads as Upload[]).every((u) => bucketOfUrl(u.url) === HARNESS_BUCKETS.results),
    ).toBe(true);
  });

  test("(o') a replay of a direct job declaring a file over 1 GiB without signed checksums is refused bad_state", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const job = await dispatchJob(env);
    const files = await productOf(job);
    const sizes = new Map([["product/sub-01_signal.bin", 2 * 1024 ** 3]]);
    const first = await outputs(job, files, { sizes, launcherVersion: "2.0.0" });
    expect(first.status).toBe(200);
    const bin = (first.body.uploads as Upload[]).find((u) => u.path.endsWith(".bin")) as Upload;
    expect(bucketOfUrl(bin.url)).toBe(PUBLIC_BUCKET);
    expect(Object.keys(bin.headers ?? {})).toEqual(["x-amz-checksum-sha256"]);
    // The same declaration, from a launcher that is not offered checksums: never signed without them.
    const replay = await outputs(job, files, { sizes, launcherVersion: "1.0.0" });
    expect([replay.status, replay.body.code, replay.body.uploads]).toEqual([
      409,
      "bad_state",
      undefined,
    ]);
    expect((await outputs(job, files, { sizes, launcherVersion: "2.0.0" })).status).toBe(200);
  });

  test("(p) a cleanup deletes every version and delete marker under the prefix", async () => {
    const env = envOf();
    const { job } = await runJob(env);
    await sync(env);
    // A retried upload's earlier body (a noncurrent version) and a delete marker, written as S3 clients do.
    const client = new AwsClient({
      accessKeyId: standin.accessKeyId,
      secretAccessKey: standin.secretAccessKey,
      service: "s3",
      region: "auto",
    });
    const url = (path: string) => `${standin.url}/${PUBLIC_BUCKET}/${publicPrefix(job)}${path}`;
    expect((await client.fetch(url("sub-01_qc.json"), { method: "PUT", body: "{}" })).status).toBe(
      200,
    );
    expect((await client.fetch(url("extra.json"), { method: "PUT", body: "{}" })).status).toBe(200);
    expect((await client.fetch(url("extra.json"), { method: "DELETE" })).status).toBe(204);
    const before = standin.versionsOf(PUBLIC_BUCKET, publicPrefix(job));
    expect(before.some((v) => v.deleteMarker)).toBe(true);
    expect(before.some((v) => !v.isLatest && !v.deleteMarker)).toBe(true);
    await sql(
      env,
      "UPDATE compute_derivatives SET expires_at = datetime('now', '-1 minutes') WHERE stamp_id = ?1",
      job.stampId,
    );
    for (let pass = 0; pass < 6; pass++) expect((await sync(env)).errored).toBe(0);
    expect(standin.versionsOf(PUBLIC_BUCKET, publicPrefix(job))).toEqual([]);
    expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
  });

  test("(q) an unknown dataset goes direct only when POL1 carves out its derivative folder", async () => {
    const env = envOf();
    const carved = await dispatchJob(env, { tier: "unknown" });
    const open = await dispatchJob(env, { tier: "unknown" });
    standin.setBucketPolicy(
      PUBLIC_BUCKET,
      withExactDerivativeCarveOuts(buildPublicAccessPolicy(PUBLIC_BUCKET, []), PUBLIC_BUCKET, [
        carved.id,
      ]),
    );
    const a = await outputs(carved, await productOf(carved));
    const b = await outputs(open, await productOf(open));
    const into = (r: OutputsReply) =>
      new Set(
        (r.body.uploads as Upload[])
          .filter((u) => u.path.startsWith("outputs/"))
          .map((u) => bucketOfUrl(u.url)),
      );
    expect([...into(a)]).toEqual([PUBLIC_BUCKET]);
    expect([...into(b)]).toEqual([HARNESS_BUCKETS.results]);
  });

  test("(q') a license tier this code does not know needs the carve-out, as noderiv and unknown do (fails closed)", async () => {
    const env = envOf();
    const into = (r: OutputsReply) =>
      new Set(
        (r.body.uploads as Upload[])
          .filter((u) => u.path.startsWith("outputs/"))
          .map((u) => bucketOfUrl(u.url)),
      );
    const odd = await dispatchJob(env, { tier: "attributon" });
    expect([...into(await outputs(odd, await productOf(odd)))]).toEqual([HARNESS_BUCKETS.results]);
    const carved = await dispatchJob(env, { tier: "attributon" });
    standin.setBucketPolicy(
      PUBLIC_BUCKET,
      withExactDerivativeCarveOuts(buildPublicAccessPolicy(PUBLIC_BUCKET, []), PUBLIC_BUCKET, [
        carved.id,
      ]),
    );
    expect([...into(await outputs(carved, await productOf(carved)))]).toEqual([PUBLIC_BUCKET]);
    // Each of the four open tiers goes direct with no policy read at all.
    for (const tier of ["public", "attribution", "sharealike", "noncommercial"]) {
      const open = await dispatchJob(env, { tier });
      standin.log.length = 0;
      expect([tier, ...into(await outputs(open, await productOf(open)))]).toEqual([
        tier,
        PUBLIC_BUCKET,
      ]);
      expect(standin.log.some((e) => e.op === "GetBucketPolicy")).toBe(false);
    }
  });

  /** Where a checked job of these declared sizes is sent, from its real outputs call: a bucket for each file. */
  const sentTo = async (
    sizes: Map<string, number>,
    o: { env?: Bindings; version?: string } = {},
  ) => {
    const env = o.env ?? envOf();
    const job = await dispatchJob(env, { recipeVersion: o.version ?? CHECKED_VERSION });
    const files = await productOf(job, {
      runnerFile: "{}",
      extra: [...sizes.keys()].map((path) => [path.slice("product/".length), enc("{}")]),
    });
    const reply = await outputs(job, files, { sizes });
    expect(reply.status).toBe(200);
    const buckets = new Map(
      (reply.body.uploads as Upload[])
        .filter((u) => u.path.startsWith("outputs/"))
        .map((u) => [u.path.slice("outputs/".length), bucketOfUrl(u.url)]),
    );
    return { job, buckets, all: [...new Set(buckets.values())].sort() };
  };
  const MIB = 1024 * 1024;
  const DIRECT = [HARNESS_BUCKETS.records, PUBLIC_BUCKET].sort();
  /** 1,600 text files of 1 MiB, far over what a pass of the store reads. */
  const manyTexts = () =>
    new Map(Array.from({ length: 1_600 }, (_, i) => [`product/t${i}.json`, MIB] as const));

  test("(r) a checked job goes direct whatever its public text files take together, and only while each is at most 128 MiB (MUTATION: bound their sum; drop the bound; count the runner file)", async () => {
    checkedLists();
    const hundred = new Map(
      Array.from({ length: 100 }, (_, i) => [`product/t${i}.json`, MIB] as const),
    );
    expect((await sentTo(hundred)).all).toEqual(DIRECT);
    expect((await sentTo(manyTexts())).all).toEqual(DIRECT);
    for (const [path, size, all] of [
      ["product/a.json", 128 * MIB, DIRECT],
      ["product/a.json", 128 * MIB + 1, [HARNESS_BUCKETS.results]],
      ["product/a.tsv", 128 * MIB + 1, [HARNESS_BUCKETS.results]],
      // neither is read by the check: no public text, and the private runner file
      ["product/a.bin", 128 * MIB + 1, DIRECT],
      [RUNNER_FILE, 128 * MIB + 1, DIRECT],
    ] as const) {
      expect([path, size, (await sentTo(new Map([[path, size]]))).all]).toEqual([path, size, all]);
    }
  }, 60_000);

  test("(r1) a job whose list of files is over 6 MiB goes to the results bucket, and one within it direct (MUTATION: drop the limit; measure it in characters)", async () => {
    checkedLists();
    // Paths of 500 characters, about 610 bytes a file in the list: 9,500 files are under 6 MiB and 11,000 over.
    const long = (files: number) =>
      new Map(
        Array.from(
          { length: files },
          (_, i) => [`product/${`${i}`.padEnd(480, "x")}.bin`, 1] as const,
        ),
      );
    expect((await sentTo(long(9_500))).all).toEqual(DIRECT);
    expect((await sentTo(long(11_000))).all).toEqual([HARNESS_BUCKETS.results]);
    // The limit itself, in bytes and not in characters.
    const product = {
      product_location: "a/",
      product_records: "b/",
      product_rule: "checked",
    } as const;
    const listed = (path: string) => [{ path, size: 1, sha256: "0".repeat(64) }];
    const empty = productListText({ product, files: [{ source: "", ...listed("")[0] }] as never });
    const room = PRODUCT_LIST_MAX_BYTES - empty.text.length;
    for (const [path, fits] of [
      ["x".repeat(room), true],
      ["x".repeat(room + 1), false],
      ["é".repeat(room / 2 + 1), false],
    ] as [string, boolean][]) {
      expect([path.slice(0, 1), productListFits(product, listed(path))]).toEqual([
        path.slice(0, 1),
        fits,
      ]);
    }
  }, 120_000);

  test("(r2) with the switch off, or a version nobody listed, a job of any size goes to the results bucket (MUTATION: skip the switch; default the rule)", async () => {
    const listed = [{ recipe: "nemar-floor", recipe_version: CHECKED_VERSION }];
    for (const [name, separated, env, version] of [
      ["switch absent", listed, envOf(OFF), CHECKED_VERSION],
      ["switch not 1", listed, envOf({ COMPUTE_PRODUCT_DIRECT: "true" }), CHECKED_VERSION],
      ["no version listed", [], envOf(), CHECKED_VERSION],
      ["another version listed", listed, envOf(), "1.0.0-b6"],
    ] as const) {
      seams.NEMAR_SEPARATED_RECIPES = [...separated];
      const { job, all } = await sentTo(manyTexts(), { env, version });
      expect([name, all]).toEqual([name, [HARNESS_BUCKETS.results]]);
      expect([name, await readJobProduct(env, job.jobId)]).toEqual([name, null]);
    }
  }, 60_000);

  test("(r3) a job that declares a small file and uploads a large one is refused by S3, and an object of another size than declared fails its row unread (MUTATION: sign no length; skip the sizes of the listing)", async () => {
    checkedLists();
    const env = envOf();
    const job = await dispatchJob(env, { recipeVersion: CHECKED_VERSION });
    const files = await productOf(job, { runnerFile: "{}" });
    uploaded.set(job.jobId, files);
    const reply = await outputs(job, files);
    const small = "outputs/product/sub-01_qc.json";
    const large = new Uint8Array(2 * MIB).fill(0x20);
    const statuses = await upload(job, files, reply.body.uploads as Upload[], (path, bytes) =>
      path === small ? large : bytes,
    );
    expect(statuses.get(small)).toBe(403);
    expect(await complete(job)).toBe(409);
    // The object is put there all the same, after the job was found whole.
    await upload(
      job,
      files,
      (reply.body.uploads as Upload[]).filter((u) => u.path === small),
    );
    expect(await complete(job)).toBe(200);
    await finish(job);
    await addressesExpired(job);
    await pub().put(`${publicPrefix(job)}sub-01_qc.json`, large);
    standin.log.length = 0;
    expect((await sync(env)).failed).toBe(1);
    const row = (await rowOf(env, job.stampId)) as Row;
    expect([row.state, row.failure, row.copied]).toEqual(["failed", "upload_mismatch", 0]);
    expect(standin.log.filter((e) => e.key?.endsWith("sub-01_qc.json"))).toEqual([]);
  }, 30_000);

  test("(r4) a checked job's text file is read once, hashed and checked from the same bytes; the check reads no other kind", async () => {
    checkedLists();
    const env = envOf();
    const { job } = await runJob(env, {
      recipeVersion: CHECKED_VERSION,
      runnerFile: JSON.stringify({ threads: 8 }),
    });
    expect((await readJobProduct(env, job.jobId))?.product_rule).toBe("checked");
    standin.log.length = 0;
    expect((await sync(env)).stored).toBe(1);
    const gets = (suffix: string) =>
      standin.log.filter(
        (e) => e.op === "GetObject" && e.bucket === PUBLIC_BUCKET && e.key?.endsWith(suffix),
      ).length;
    // The binary file is headed and read once, to hash it, and never checked; a JSON file is read once, and those
    // bytes are both hashed and checked (no HEAD).
    const heads = (suffix: string) =>
      standin.log.filter(
        (e) => e.op === "HeadObject" && e.bucket === PUBLIC_BUCKET && e.key?.endsWith(suffix),
      ).length;
    expect([gets(".bin"), heads(".bin")]).toEqual([1, 1]);
    expect([gets("sub-02_qc.json"), heads("sub-02_qc.json")]).toEqual([1, 0]);
  });

  test("(s) an expired direct row is cleaned by cleanRow, not errored", async () => {
    const env = envOf();
    const { job } = await runJob(env);
    await sync(env);
    await sql(
      env,
      "UPDATE compute_derivatives SET expires_at = datetime('now', '-1 minutes') WHERE stamp_id = ?1",
      job.stampId,
    );
    const r = await sync(env);
    expect([r.expired, r.errored]).toEqual([1, 0]);
    expect(r.deleted).toBeGreaterThan(0);
  });

  test("(s') an owner's takedown of a stored direct row expires it, and the cleanup deletes every version and its records", async () => {
    const env = envOf();
    const { job } = await runJob(env);
    await sync(env);
    const row = (await rowOf(env, job.stampId)) as Row;
    expect([row.state, row.location]).toEqual(["stored", null]);
    // A retried upload's earlier body: a noncurrent version the cleanup must also delete.
    const client = new AwsClient({
      accessKeyId: standin.accessKeyId,
      secretAccessKey: standin.secretAccessKey,
      service: "s3",
      region: "auto",
    });
    const res = await client.fetch(
      `${standin.url}/${PUBLIC_BUCKET}/${publicPrefix(job)}sub-01_qc.json`,
      { method: "PUT", body: "{}" },
    );
    expect(res.status).toBe(200);
    const taken = await admin(
      new Request(`http://api.test/admin/compute/derivatives/${row.key}/takedown`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${COMPUTE_KEYS.owner}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ category: "license" }),
      }),
      env,
    );
    expect(taken.status).toBe(200);
    let errored = 0;
    for (let pass = 0; pass < 5; pass++) errored += Number((await sync(env)).errored);
    expect(errored).toBe(0);
    expect((await rowOf(env, job.stampId))?.state).toBe("expired");
    expect(standin.versionsOf(PUBLIC_BUCKET, publicPrefix(job))).toEqual([]);
    expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
    expect(await keysOf(fx.harness.records, recordsPrefix(job))).toEqual([]);
  });

  test("(t) which versions go direct: ica b5 and floor b6 do not; floor b5 is stored as written; a checked version's runner file goes to records and a runner fact fails it; a vv version does not", async () => {
    const env = envOf();
    const into = (r: OutputsReply) =>
      new Set(
        (r.body.uploads as Upload[])
          .filter((u) => u.path.startsWith("outputs/"))
          .map((u) => bucketOfUrl(u.url)),
      );
    for (const [recipe, version] of [
      ["nemar-ica", "1.0.0-b5"],
      ["nemar-floor", "1.0.0-b6"],
    ]) {
      const job = await dispatchJob(env);
      await sql(
        env,
        "UPDATE compute_pipeline_stamps SET recipe = ?1, recipe_version = ?2 WHERE id = ?3",
        recipe,
        version,
        job.stampId,
      );
      expect([...into(await outputs(job, await productOf(job)))]).toEqual([
        HARNESS_BUCKETS.results,
      ]);
    }
    const vv = await dispatchJob(env);
    await sql(
      env,
      "UPDATE compute_pipeline_stamps SET version = 'vv1.0.0' WHERE id = ?1",
      vv.stampId,
    );
    expect([...into(await outputs(vv, await productOf(vv)))]).toEqual([HARNESS_BUCKETS.results]);

    // nemar-floor 1.0.0-b5 with thread counts in its record: stored as written, unchecked.
    const asWritten = await runJob(env, { nemar: { threads: 4, threadpools: { blas: 2 } } });
    expect((await sync(env)).stored).toBe(1);
    expect((await rowOf(env, asWritten.job.stampId))?.state).toBe("stored");

    // A checked version: its runner file signed into the records bucket; a thread count in a public file fails it.
    checkedLists();
    const checked = await runJob(env, {
      recipeVersion: CHECKED_VERSION,
      runnerFile: JSON.stringify({ threads: 8 }),
      nemar: { threads: 4 },
    });
    const runnerUpload = (checked.reply.body.uploads as Upload[]).find(
      (u) => u.path === `outputs/${RUNNER_FILE}`,
    ) as Upload;
    expect(bucketOfUrl(runnerUpload.url)).toBe(HARNESS_BUCKETS.records);
    expect(decodeURIComponent(new URL(runnerUpload.url).pathname)).toBe(
      `/${HARNESS_BUCKETS.records}/${recordsPrefix(checked.job)}desc-nemarfloor_runner.json`,
    );
    const r = await sync(env);
    expect(r.failed).toBe(1);
    // Failed with objects left, so the cleanup keeps selecting it (`CLEAN_ROWS_SQL` needs copied > 0).
    const failed = (await rowOf(env, checked.job.stampId)) as Row;
    expect([failed.failure, failed.copied > 0]).toEqual(["runner_facts_public", true]);
    expect(standin.versionsOf(PUBLIC_BUCKET, publicPrefix(checked.job))).toEqual([]);
    expect(await keysOf(pub(), publicPrefix(checked.job))).toEqual([]);
    expect(await keysOf(fx.harness.records, recordsPrefix(checked.job))).toEqual([
      `${recordsPrefix(checked.job)}desc-nemarfloor_runner.json`,
    ]);
  });

  test("(t') a runner fact found with the pass's delete budget used up is still cleaned: by the next passes, records kept", async () => {
    checkedLists();
    const env = envOf();
    const checked = await runJob(env, {
      recipeVersion: CHECKED_VERSION,
      runnerFile: JSON.stringify({ threads: 8 }),
      nemar: { threads: 4 },
    });
    // An ended copy row older than everything takes the pass's one delete before the runner fact is found.
    await sql(
      env,
      `INSERT INTO compute_derivatives
         (key, dataset_id, version, recipe, recipe_version, engine, input, profile, input_digest, image_digest,
          job_id, stamp_id, object_count, bytes, state, failure, copied, ended_at, created_at, location)
       VALUES (?1, ?2, 'v1.0.0', 'nemar-floor', ?3, ?4, 'zarr', 'serving', ?5, ?6, ?7, 3000, 1, 1,
               'failed', 'copy_failed', 1, datetime('now', '-3 days'), datetime('now', '-5 days'),
               'd/' || ?1 || '/')`,
      "9".repeat(64),
      checked.job.id,
      GRANDFATHERED_FLOOR_VERSION,
      FLOOR_TUPLE.engine,
      `sha256:${"1".repeat(64)}`,
      `sha256:${"2".repeat(64)}`,
      `job_${"b".repeat(24)}`,
    );
    await derivatives().put(`d/${"9".repeat(64)}/a.json`, "{}");
    const r = await syncDerivatives(env, { maxDeletes: 1 });
    if (!r.available) throw new Error("the store is dark");
    expect([r.failed, r.deleted]).toEqual([1, 1]);
    const failed = (await rowOf(env, checked.job.stampId)) as Row;
    expect([failed.failure, failed.copied > 0]).toEqual(["runner_facts_public", true]);
    // Nothing of its folder was deleted in that pass: it is still public, and the cleanup selects it.
    expect((await keysOf(pub(), publicPrefix(checked.job))).length).toBeGreaterThan(0);
    for (let pass = 0; pass < 4; pass++) expect((await sync(env)).errored).toBe(0);
    expect(standin.versionsOf(PUBLIC_BUCKET, publicPrefix(checked.job))).toEqual([]);
    expect(await keysOf(pub(), publicPrefix(checked.job))).toEqual([]);
    expect(await keysOf(fx.harness.records, recordsPrefix(checked.job))).toEqual([
      `${recordsPrefix(checked.job)}desc-nemarfloor_runner.json`,
    ]);
  });

  test("(t'') a checked job with more text files than one pass's budget is checked file by file, a pass's reads bounded", async () => {
    checkedLists();
    const env = envOf();
    const extra: Array<[string, Uint8Array]> = Array.from({ length: 6 }, (_, i) => [
      `sub-0${i + 3}_qc.json`,
      enc(JSON.stringify({ n: i + 3 })),
    ]);
    // The last text file in manifest order holds the runner fact.
    extra.push(["sub-99_qc.json", enc(JSON.stringify({ num_threads: 2 }))]);
    const { job, files } = await runJob(env, {
      recipeVersion: CHECKED_VERSION,
      runnerFile: JSON.stringify({ threads: 8 }),
      extra,
    });
    const reads: number[] = [];
    let failure: string | null = null;
    for (let pass = 0; pass < files.size + 1 && failure === null; pass++) {
      standin.log.length = 0;
      const r = await sync(env, { max_objects: 2 });
      expect(r.errored).toBe(0);
      reads.push(
        standin.log.filter(
          (e) => (e.op === "GetObject" || e.op === "HeadObject") && e.bucket === PUBLIC_BUCKET,
        ).length,
      );
      failure = ((await rowOf(env, job.stampId)) as Row).failure;
    }
    expect(failure).toBe("runner_facts_public");
    // At most two files a pass, each read once (a text file) or headed and read (another public file).
    expect(reads.length).toBeGreaterThan(3);
    expect(Math.max(...reads)).toBeLessThanOrEqual(4);
  });
});

describe("derivative signals in the store and the outputs route (card SIG1c; ADR 0176 decisions 8 and 11)", () => {
  const GIB = 1024 ** 3;
  const BZX = "sub-01/eeg/sub-01_task-rest_desc-nemarfloor_eeg.bzx";
  /** A small packed signal's bytes: the store never reads them, so their content is the test's. */
  const BZX_BYTES = new Uint8Array(Array.from({ length: 96 }, (_, i) => i));

  const signalOps = (op: string) =>
    standin.log.filter(
      (e) => e.op === op && e.bucket === PUBLIC_BUCKET && e.key?.endsWith(".bzx") === true,
    );

  /** The 30 GiB of int16 split across 120 EEG stores so each recording fits the floor's memory grant. */
  const thirtyGibIndex = () => ({
    source_commit: COMMIT,
    store_count: 120,
    stores: Array.from({ length: 120 }, (_, i) => ({
      path: `sub-${i}/eeg/sub-${i}_task-rest_eeg.edf`,
      zarr: `sub-${i}/eeg/sub-${i}_task-rest_eeg.zarr`,
      groups: [
        { name: "eeg_250hz", modality: "EEG", rate: 250, n_channels: 64, n_samples: 2_097_152 },
      ],
    })),
  });

  /**
   * A floor job over 30 GiB of int16: the registry's floor writes signals from 1.0.0-b6 on (card B6), so its claim
   * keeps the stores' bytes on the stamp, and the world's pin keeps them (`signals`), the case being about signals.
   */
  async function signalJob(env: Bindings): Promise<Job> {
    const id = await dataset(env);
    github.index(id, thirtyGibIndex());
    return await dispatchJob(env, { id, signals: true });
  }

  /** Ten declared signal files of 4.5 GiB, 45 GiB in all, each under the 5 GB a file. */
  const fortyFiveGib = () => {
    const extra: Array<[string, Uint8Array]> = [];
    const sizes = new Map<string, number>();
    for (let i = 0; i < 10; i++) {
      const path = `sub-${i}/eeg/sub-${i}_task-rest_desc-nemarfloor_eeg.bzx`;
      extra.push([path, BZX_BYTES]);
      sizes.set(`product/${path}`, 4.5 * GIB);
    }
    return { extra, sizes };
  };

  const resultsBytes = async (env: Bindings, jobId: string) =>
    (
      await env.DB.prepare("SELECT results_bytes FROM compute_jobs WHERE id = ?1")
        .bind(jobId)
        .first<{ results_bytes: number | null }>()
    )?.results_bytes;

  test("a .bzx from a launcher below CHECKSUM_RUNNER_VERSION sends the job to the results bucket, however small (MUTATION: drop the signal rule)", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const job = await dispatchJob(env);
    const files = await productOf(job, { extra: [[BZX, BZX_BYTES]] });
    const reply = await outputs(job, files, { launcherVersion: "1.9.0" });
    expect(reply.status).toBe(200);
    const uploads = reply.body.uploads as Upload[];
    expect(uploads.every((u) => bucketOfUrl(u.url) === HARNESS_BUCKETS.results)).toBe(true);
    expect(uploads.every((u) => Object.keys(u.headers ?? {}).length === 0)).toBe(true);
    // The same product without the signal goes direct from that launcher: the .bzx alone decided it.
    const plain = await dispatchJob(env);
    const direct = await outputs(plain, await productOf(plain), { launcherVersion: "1.9.0" });
    const bin = (direct.body.uploads as Upload[]).find((u) => u.path.endsWith(".bin")) as Upload;
    expect(bucketOfUrl(bin.url)).toBe(PUBLIC_BUCKET);
  });

  test("a replay of a direct job declaring a .bzx without signed checksums is refused bad_state (MUTATION: drop the signal from the replay rule)", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const job = await dispatchJob(env);
    const files = await productOf(job, { extra: [[BZX, BZX_BYTES]] });
    const first = await outputs(job, files, { launcherVersion: "2.0.0" });
    expect(first.status).toBe(200);
    const replay = await outputs(job, files, { launcherVersion: "1.0.0" });
    expect([replay.status, replay.body.code]).toEqual([409, "bad_state"]);
  });

  test("a .bzx over the pass's read budget is verified by one HEAD, never read, and does not count against the budget (MUTATION: hash it; count it; let it end a pass)", async () => {
    // The S3 stand-in holds real bytes, so a .bzx of gigabytes cannot be uploaded here: the size is simulated through
    // the budget, a 96-byte .bzx against a budget of one byte a pass. D2's test (o') covers a 2 GiB product file
    // signed with its checksum at the outputs route.
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    // The store, with a read budget of one byte a pass: each other file takes a pass of its own (test (d')), and a
    // .bzx (96 bytes, over the budget) never ends a pass nor fills one. The manifest is in path order: one .bzx
    // starts the first pass and the file after it still fits (it adds nothing to the bytes read), and one ends the
    // last pass after a file that was hashed (it is not stopped by them): two passes fewer than files.
    const first = "aa/sub-00_task-rest_desc-nemarfloor_eeg.bzx";
    const last = "zz/sub-99_task-rest_desc-nemarfloor_eeg.bzx";
    const { job, files } = await runJob(env, {
      launcherVersion: "2.0.0",
      extra: [
        [first, BZX_BYTES],
        [last, BZX_BYTES],
      ],
    });
    // The other files again, through addresses that sign no checksum: S3 holds no digest of them, so they are read.
    for (const [path, bytes] of files) {
      const name = path.slice("product/".length);
      if (path === RUNNER_FILE || name.endsWith(".bzx")) continue;
      const unsigned = await presignDerivativePut(
        s3OptionsFromEnv(env),
        `${publicPrefix(job)}${name}`,
        { expiresIn: 60 },
      );
      const put = await fetch(unsigned.url, {
        method: "PUT",
        headers: unsigned.headers,
        body: bytes,
      });
      await put.text();
      expect(put.status).toBe(200);
    }
    standin.log.length = 0;
    let passes = 0;
    let row: Row | null = null; // the first pass keys the stamp and makes the row
    while (row?.state !== "stored" && passes < files.size) {
      const r = await syncDerivatives(env, { maxHashBytes: 1 });
      if (!r.available) throw new Error("the store is dark");
      expect(r.errored).toBe(0);
      passes++;
      row = await rowOf(env, job.stampId);
    }
    expect([row?.state, row?.copied, passes]).toEqual(["stored", files.size, files.size - 2]);
    expect(signalOps("GetObject")).toHaveLength(0);
    expect(signalOps("HeadObject")).toHaveLength(2);
  });

  test("a .bzx whose HEAD names no digest fails the row upload_mismatch and is never read back (MUTATION: fall back to hashing it)", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const { job } = await runJob(env, { launcherVersion: "2.0.0", extra: [[BZX, BZX_BYTES]] });
    // The same bytes uploaded again through an address that signs no checksum: S3 holds no verified digest for them.
    const unsigned = await presignDerivativePut(
      s3OptionsFromEnv(env),
      `${publicPrefix(job)}${BZX}`,
      {
        expiresIn: 60,
      },
    );
    const put = await fetch(unsigned.url, { method: "PUT", body: BZX_BYTES });
    await put.text();
    expect(put.status).toBe(200);
    standin.log.length = 0;
    expect((await sync(env)).errored).toBe(0);
    const row = (await rowOf(env, job.stampId)) as Row;
    expect([row.state, row.failure]).toEqual(["failed", "upload_mismatch"]);
    expect(signalOps("GetObject")).toHaveLength(0);
    expect(signalOps("HeadObject")).toHaveLength(1);
  });

  test("a signal recipe's job over 30 GiB of int16 is bounded at 50 GiB: a 45 GiB product is accepted, 51 GiB is not, and the b5 floor's 20 GiB exactly refuses 45 (MUTATION: read the policy's bound alone; keep the b6 claim's signal bytes on a pinned b5 stamp)", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const { extra, sizes } = fortyFiveGib();
    const job = await signalJob(env);
    const files = await productOf(job, { extra });
    const accepted = await outputs(job, files, { launcherVersion: "2.0.0", sizes });
    expect(accepted.status).toBe(200);

    const over = await signalJob(env);
    const overSizes = new Map(sizes);
    overSizes.set("product/sub-0/eeg/sub-0_task-rest_desc-nemarfloor_eeg.bzx", 4.5 * GIB + 6 * GIB);
    const refused = await outputs(over, await productOf(over, { extra }), {
      launcherVersion: "2.0.0",
      sizes: overSizes,
    });
    expect([refused.status, refused.body.code]).toEqual([413, "results_too_large"]);

    // The world's b5 floor writes no signals: its stamp keeps no signal bytes, so its bound is the policy's 20 GiB
    // exactly (the dispatch's sized index gave the registry's b6 claim 312,000,000 bytes, which the pin cleared).
    const plain = await dispatchJob(env);
    const kept = await env.DB.prepare(
      "SELECT signal_bytes FROM compute_pipeline_stamps WHERE id = ?1",
    )
      .bind(plain.stampId)
      .first<{ signal_bytes: number | null }>();
    expect(kept?.signal_bytes).toBeNull();
    const plainReply = await outputs(plain, await productOf(plain, { extra }), {
      launcherVersion: "2.0.0",
      sizes,
    });
    expect([plainReply.status, plainReply.body.code]).toEqual([413, "results_too_large"]);
  });

  test("a direct job's product bytes are not in the quota claim, its launcher files are; a replay a pre-deploy Worker claimed in full is accepted; a results-bucket job claims everything (MUTATION: claim the total; accept only the new figure on a replay)", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    // A platform total of 1 GiB: a 45 GiB direct product still claims only its launcher's bytes.
    const env = envOf();
    await setPolicy(env.DB, users.owner, {
      resultLimits: { ...DEFAULT_COMPUTE_POLICY.resultLimits, maxStoredBytesTotal: GIB },
    });
    const { extra, sizes } = fortyFiveGib();
    const job = await signalJob(env);
    const files = await productOf(job, { extra });
    const reply = await outputs(job, files, { launcherVersion: "2.0.0", sizes });
    expect(reply.status).toBe(200);
    const launcherBytes = [...launcherOf(job, files).values()].reduce((n, b) => n + b.length, 0);
    expect(await resultsBytes(env, job.jobId)).toBe(launcherBytes);
    // A replay is the same claim, and only that.
    expect((await outputs(job, files, { launcherVersion: "2.0.0", sizes })).status).toBe(200);
    expect(await resultsBytes(env, job.jobId)).toBe(launcherBytes);
    // Across the deploy: a Worker from before this change claimed the whole declaration, the product included. The
    // same request replayed to this Worker is still the same request; any other claimed figure is not.
    const total =
      launcherBytes +
      [...files].reduce((n, [path, bytes]) => n + (sizes.get(path) ?? bytes.length), 0);
    await sql(env, "UPDATE compute_jobs SET results_bytes = ?1 WHERE id = ?2", total, job.jobId);
    expect((await outputs(job, files, { launcherVersion: "2.0.0", sizes })).status).toBe(200);
    expect(await resultsBytes(env, job.jobId)).toBe(total);
    await sql(
      env,
      "UPDATE compute_jobs SET results_bytes = ?1 WHERE id = ?2",
      total - 1,
      job.jobId,
    );
    const other = await outputs(job, files, { launcherVersion: "2.0.0", sizes });
    expect([other.status, other.body.code]).toEqual([409, "bad_state"]);
    // Back to this Worker's claim, so the platform total below holds only the launcher's bytes of this job.
    await sql(
      env,
      "UPDATE compute_jobs SET results_bytes = ?1 WHERE id = ?2",
      launcherBytes,
      job.jobId,
    );

    // With the switch off, first-party jobs claim every byte in the results bucket, even above the total.
    const off = envOf(OFF);
    const results = await signalJob(off);
    const resultsFiles = await productOf(results, { extra });
    const accepted = await outputs(results, resultsFiles, {
      env: off,
      launcherVersion: "2.0.0",
      sizes,
    });
    expect([accepted.status, accepted.body.code]).toEqual([200, undefined]);
    const resultsTotal =
      [...launcherOf(results, resultsFiles).values()].reduce((n, b) => n + b.length, 0) +
      [...resultsFiles].reduce((n, [path, bytes]) => n + (sizes.get(path) ?? bytes.length), 0);
    expect(await resultsBytes(off, results.jobId)).toBe(resultsTotal);
    // A small results-bucket job claims its outputs and its launcher's files together.
    const small = await dispatchJob(off);
    const smallFiles = await productOf(small);
    expect((await outputs(small, smallFiles, { env: off })).status).toBe(200);
    const all =
      [...smallFiles.values()].reduce((n, b) => n + b.length, 0) +
      [...launcherOf(small, smallFiles).values()].reduce((n, b) => n + b.length, 0);
    expect(await resultsBytes(off, small.jobId)).toBe(all);
  });
});

describe("a direct product is verified in groups (ADR 0175 decision 4)", () => {
  const LARGE = DIRECT_ONE_BY_ONE_BYTES + 1;
  const limits = globalThis as { NEMAR_DERIVATIVE_REQUEST_TIMEOUT_MS?: unknown };
  const ORIGINAL_FETCH = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    setSystemTime();
    limits.NEMAR_DERIVATIVE_REQUEST_TIMEOUT_MS = undefined;
  });

  /** A JSON document of at least `size` bytes, holding `member` at its end. */
  const document = (size: number, member = "a") => enc(`{"s":"${"x".repeat(size)}","${member}":1}`);

  /** `n` small text files, `t000.json` on, in manifest order after the product's own. */
  const texts = (n: number, over: Record<number, Uint8Array> = {}): Array<[string, Uint8Array]> =>
    Array.from({ length: n }, (_, i) => [
      `t${String(i).padStart(3, "0")}.json`,
      over[i] ?? enc(JSON.stringify({ i })),
    ]);

  /** A job of a checked version from a launcher that signs checksums, uploaded and ready to be keyed. */
  async function checkedJob(
    env: Bindings,
    extra: Array<[string, Uint8Array]>,
    body?: (path: string, bytes: Uint8Array) => Uint8Array,
  ) {
    checkedLists();
    const { job, files } = await runJob(env, {
      recipeVersion: CHECKED_VERSION,
      runnerFile: JSON.stringify({ threads: 8 }),
      extra,
      body,
    });
    standin.log.length = 0;
    return { job, paths: [...files.keys()].map((p) => p.slice("product/".length)).sort(), files };
  }

  /** The requests for one public file, or for every one. */
  const asked = (path = "") =>
    standin.log.filter(
      (e) =>
        (e.op === "GetObject" || e.op === "HeadObject") &&
        e.bucket === PUBLIC_BUCKET &&
        e.key?.endsWith(path) === true,
    );

  const stateOf = async (env: Bindings, job: Job) => {
    const row = (await rowOf(env, job.stampId)) as Row;
    const { attempts } = (await env.DB.prepare(
      "SELECT attempts FROM compute_derivatives WHERE key = ?1",
    )
      .bind(row.key)
      .first<{ attempts: number }>()) as { attempts: number };
    return { state: row.state, failure: row.failure, copied: row.copied, attempts };
  };

  /** Every statement that counts verified files, as the pass prepares it. */
  function countingAdvances(env: Bindings, before: (n: number) => void = () => undefined) {
    const real = env.DB;
    const seen = { advances: 0 };
    const DB = {
      prepare: (text: string) => {
        if (text === ADVANCE_VERIFIED_SQL) before(++seen.advances);
        return real.prepare(text);
      },
      batch: (statements: D1PreparedStatement[]) => real.batch(statements),
    } as unknown as D1Database;
    return { env: { ...env, DB }, seen };
  }

  /** Watch every request for a public file: `during` runs before it is sent, and its answer is held `hold` ms. */
  function watchingRequests(
    hold: number,
    during: (key: string) => Promise<void> | void = () => {},
  ) {
    const flight = { now: 0, most: 0, large: 0, mostLarge: 0 };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const key = decodeURIComponent(new URL(request.url).pathname);
      const file = key.startsWith(`/${PUBLIC_BUCKET}/`) && !key.endsWith("/");
      if (!file || (request.method !== "GET" && request.method !== "HEAD")) {
        return ORIGINAL_FETCH(request);
      }
      const large = key.includes("/large") ? 1 : 0;
      flight.most = Math.max(flight.most, ++flight.now);
      flight.large += large;
      flight.mostLarge = Math.max(flight.mostLarge, flight.large);
      try {
        await during(key);
        const response = await ORIGINAL_FETCH(request);
        await Bun.sleep(hold);
        return response;
      } finally {
        flight.now--;
        flight.large -= large;
      }
    }) as typeof fetch;
    return flight;
  }

  test("a group is one D1 write, whatever its files, and 16 MiB of text ends one (MUTATION: count each file; drop the byte bound)", async () => {
    const env = envOf();
    const nine = 9 * 1024 * 1024;
    const { job, files } = await checkedJob(env, [
      ...texts(30),
      ["u1.json", document(nine)],
      ["u2.json", document(nine)],
      ["v.json", enc("{}")],
    ]);
    const counted = countingAdvances(env);
    const r = await sync(counted.env);
    expect([r.stored, r.verified, r.errored]).toEqual([1, files.size, 0]);
    // the first group ends before u2.json, which with u1.json would pass 16 MiB
    expect(counted.seen.advances).toBe(2);
    expect((await stateOf(env, job)).state).toBe("stored");
  }, 30_000);

  test("five requests are in flight at most, and one of them at most is a text over 64 KiB (MUTATION: a sixth lane; let every lane take a large text)", async () => {
    const env = envOf();
    const { files } = await checkedJob(env, [
      ...texts(20),
      ...["large1", "large2", "large3", "large4"].map(
        (name) => [`${name}.json`, document(LARGE)] as [string, Uint8Array],
      ),
    ]);
    const flight = watchingRequests(15);
    const r = await sync(env);
    expect([r.stored, r.verified]).toEqual([1, files.size]);
    expect([flight.most, flight.mostLarge]).toEqual([5, 1]);
  }, 30_000);

  test("a runner fact fails the row though a file before it is wrong and another cannot be read (MUTATION: decide the mismatch first; stop at the unread file)", async () => {
    const env = envOf();
    const wrong = (path: string, bytes: Uint8Array) =>
      path.endsWith("t002.json") ? enc(new TextDecoder().decode(bytes).replace("2", "3")) : bytes;
    // An old launcher signs no checksum, so S3 takes the wrong bytes.
    const { job } = await checkedJob(env, texts(20, { 19: enc('{"threads":2}') }), wrong);
    standin.failWith({ op: "GetObject", keyIncludes: "t004.json", status: 403, times: 1000 });
    const r = await sync(env);
    expect([r.failed, r.stored]).toEqual([1, 0]);
    expect(await stateOf(env, job)).toMatchObject({
      state: "failed",
      failure: "runner_facts_public",
    });
    expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
  });

  test("a wrong file in mid-group fails the row upload_mismatch, a fact in that same file unsaid, and counts nothing (MUTATION: count the files before it; look for facts in other bytes)", async () => {
    const env = envOf();
    const wrong = (path: string, bytes: Uint8Array) =>
      path.endsWith("t005.json") ? enc('{"threads":1}') : bytes;
    const { job } = await checkedJob(env, texts(12, { 5: enc('{"threadx":1}') }), wrong);
    const counted = countingAdvances(env);
    const r = await sync(counted.env);
    expect([r.failed, r.stored, r.verified, counted.seen.advances]).toEqual([1, 0, 0, 0]);
    expect(await stateOf(env, job)).toMatchObject({
      state: "failed",
      failure: "upload_mismatch",
      copied: 0,
    });
  });

  test("a pass that dies between two groups loses only the second: the next pass goes on after the first (MUTATION: count a group before it is verified)", async () => {
    const env = envOf();
    const nine = 9 * 1024 * 1024;
    const { job, paths, files } = await checkedJob(env, [
      ["u1.json", document(nine)],
      ["u2.json", document(nine)],
    ]);
    const dying = countingAdvances(env, (n) => {
      if (n === 2) throw new Error("the invocation was ended");
    });
    expect((await sync(dying.env)).errored).toBe(1);
    const first = paths.indexOf("u2.json");
    expect(await stateOf(env, job)).toMatchObject({ state: "copying", copied: first });
    standin.log.length = 0;
    expect((await sync(env)).stored).toBe(1);
    // only what was not counted is read again (and the record, which the description is made from)
    const read = asked().map((e) => e.key?.slice(publicPrefix(job).length));
    expect(read.filter((path) => `product/${path}` !== WANTED.record)).toEqual(paths.slice(first));
    expect((await stateOf(env, job)).copied).toBe(files.size);
  }, 30_000);

  test("two passes on one row: the files count once, and the one that lost stops (MUTATION: drop the count from the guard)", async () => {
    const env = envOf();
    const { job, paths, files } = await checkedJob(env, texts(12));
    const first = paths.indexOf("t000.json");
    // the listing takes one unit: the row now waits just before the first small text
    expect((await sync(env, { max_objects: first + 1 })).verified).toBe(first);
    let other: Counts | null = null;
    let begun = false;
    watchingRequests(0, async (key) => {
      if (begun || !key.endsWith("t000.json")) return;
      begun = true;
      other = await sync(env, { max_objects: 3 });
    });
    // Both groups fit in what is left of the row, so only the guard keeps the slower one from adding its own.
    const r = await sync(env, { max_objects: 5 });
    expect((other as Counts | null)?.verified).toBe(3);
    expect([r.verified, r.stored, r.errored]).toEqual([0, 0, 0]);
    expect(await stateOf(env, job)).toMatchObject({ state: "copying", copied: first + 3 });
    globalThis.fetch = ORIGINAL_FETCH;
    expect((await sync(env)).stored).toBe(1);
    expect((await stateOf(env, job)).copied).toBe(files.size);
  });

  test("files verified for one run are never counted for a later run of the key (MUTATION: drop the job from the guard)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(6));
    const later = `job_${"c".repeat(24)}`;
    let begun = false;
    watchingRequests(0, async (key) => {
      if (begun || !key.endsWith("t000.json")) return;
      begun = true;
      // The row was ended and a later stamp started it again from 0, while this pass was reading.
      await sql(
        env,
        "UPDATE compute_derivatives SET job_id = ?1 WHERE stamp_id = ?2",
        later,
        job.stampId,
      );
    });
    expect((await sync(env)).verified).toBe(0);
    expect(await rowOf(env, job.stampId)).toMatchObject({
      state: "copying",
      copied: 0,
      job_id: later,
    });
  });

  test("a 503 that passes is tried again in the same turn (MUTATION: one try), and one that stays is tried three times, the files before it kept (MUTATION: count past it)", async () => {
    const env = envOf();
    const { job, paths, files } = await checkedJob(env, texts(6));
    standin.failWith({ op: "GetObject", keyIncludes: "t001.json", status: 503, times: 2 });
    standin.failWith({ op: "GetObject", keyIncludes: "t003.json", status: 503, times: 3 });
    const r = await sync(env);
    const at = paths.indexOf("t003.json");
    expect([r.errored, r.verified, r.stored]).toEqual([1, at, 0]);
    expect([asked("t001.json").length, asked("t003.json").length]).toEqual([3, 3]);
    expect(await stateOf(env, job)).toMatchObject({ state: "copying", copied: at, attempts: 0 });
    expect((await sync(env)).stored).toBe(1);
    expect((await stateOf(env, job)).copied).toBe(files.size);
  });

  test("a refusal that a second request cannot change is not tried again (MUTATION: try every failure again)", async () => {
    const env = envOf();
    await checkedJob(env, texts(3));
    standin.failWith({ op: "GetObject", keyIncludes: "t001.json", status: 403, times: 1000 });
    expect((await sync(env)).errored).toBe(1);
    expect(asked("t001.json")).toHaveLength(1);
  });

  test("a read that hangs is given up at the limit and not tried again; the group's other files are still checked (MUTATION: try a time limit again)", async () => {
    const env = envOf();
    const { job, paths } = await checkedJob(env, texts(6, { 5: enc('{"threads":1}') }));
    limits.NEMAR_DERIVATIVE_REQUEST_TIMEOUT_MS = 250;
    standin.failWith({
      op: "GetObject",
      keyIncludes: "t000.json",
      status: 500,
      times: 1000,
      beforeAnswer: () => Bun.sleep(1_500),
    });
    const r = await sync(env, { max_objects: paths.indexOf("t000.json") + 3 });
    expect([r.errored, r.failed]).toEqual([1, 0]);
    expect(asked("t000.json")).toHaveLength(1);
    expect(await stateOf(env, job)).toMatchObject({ copied: paths.indexOf("t000.json") });
    // with the last file in the group too, its fact decides
    expect((await sync(env)).failed).toBe(1);
    expect((await stateOf(env, job)).failure).toBe("runner_facts_public");
  }, 20_000);

  test("an outage of S3 costs a bounded number of requests and never ends a row, however long (MUTATION: count every turn; keep starting files)", async () => {
    const env = envOf();
    const { job, files } = await checkedJob(env, texts(60));
    // past the runner file, which is not in S3 (the listing takes one unit)
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    const withTurns = (attempts: number) =>
      sql(
        env,
        "UPDATE compute_derivatives SET attempts = ?1, last_attempt_at = datetime('now', '-1 days') WHERE stamp_id = ?2",
        attempts,
        job.stampId,
      );
    for (const op of ["GetObject", "HeadObject"] as const) {
      standin.failWith({ op, bucket: PUBLIC_BUCKET, status: 503, times: 10_000 });
    }
    // a row with no such turn behind it, which starts a whole group, and one a turn from its end
    for (const attempts of [0, DIRECT_UNREAD_TURNS - 1, DIRECT_UNREAD_TURNS - 1]) {
      await withTurns(attempts);
      standin.log.length = 0;
      const r = await sync(env);
      expect([r.errored, r.failed, r.verified]).toEqual([1, 0, 0]);
      // at most nine files are started (five failed, four beside the fifth), three tries each, and one more HEAD
      expect(asked().length).toBeLessThanOrEqual(9 * 3 + 1);
      expect(await stateOf(env, job)).toMatchObject({
        state: "copying",
        copied: 3,
        attempts,
      });
    }
    standin.clearFailures();
    expect((await sync(env)).stored).toBe(1);
    expect(await stateOf(env, job)).toMatchObject({ copied: files.size, attempts: 0 });
  }, 30_000);

  test("a listing that fails is an outage too: it counts toward no row's end (MUTATION: count a turn that threw)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(2));
    standin.failWith({ op: "ListObjectsV2", bucket: PUBLIC_BUCKET, status: 503 });
    expect((await sync(env)).errored).toBe(1);
    expect(await stateOf(env, job)).toMatchObject({ state: "copying", copied: 0, attempts: 0 });
  });

  test("a file that can never be read ends its row, after enough spaced turns, and its folder is swept (MUTATION: never count; ignore the spacing)", async () => {
    const env = envOf();
    const { job, paths } = await checkedJob(env, texts(3));
    const at = paths.indexOf("t001.json");
    standin.failWith({ op: "GetObject", keyIncludes: "t001.json", status: 403, times: 100_000 });
    const turn = async (minutes: number) => {
      await sql(
        env,
        `UPDATE compute_derivatives SET last_attempt_at = datetime('now', '-${minutes} minutes') WHERE stamp_id = ?1`,
        job.stampId,
      );
      await sync(env);
      return (await stateOf(env, job)).attempts;
    };
    // the turn that verifies the files before it does not count, nor does one too soon after the last
    await sync(env);
    expect(await stateOf(env, job)).toMatchObject({ copied: at, attempts: 0 });
    expect(await turn(DIRECT_UNREAD_SPACING_MINUTES - 1)).toBe(0);
    expect(await turn(DIRECT_UNREAD_SPACING_MINUTES + 1)).toBe(1);
    expect(await turn(DIRECT_UNREAD_SPACING_MINUTES + 1)).toBe(2);
    await sql(
      env,
      "UPDATE compute_derivatives SET attempts = ?1 WHERE stamp_id = ?2",
      DIRECT_UNREAD_TURNS - 2,
      job.stampId,
    );
    expect(await turn(DIRECT_UNREAD_SPACING_MINUTES + 1)).toBe(DIRECT_UNREAD_TURNS - 1);
    expect((await stateOf(env, job)).state).toBe("copying");
    await turn(DIRECT_UNREAD_SPACING_MINUTES + 1);
    expect(await stateOf(env, job)).toMatchObject({ state: "failed", failure: "upload_mismatch" });
    expect((await keysOf(pub(), publicPrefix(job))).length).toBeGreaterThan(0);
    await sql(
      env,
      `UPDATE compute_jobs SET ended_at = datetime('now', '-${ORPHAN_DAYS + 1} days') WHERE id = ?1`,
      job.jobId,
    );
    expect((await sync(env)).orphans_deleted).toBe(1);
    expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
  }, 30_000);

  test("whether the store answers is read from the group's other files, or asked with one request of the same method for a file outside it (MUTATION: always ask; ask for the unread file)", async () => {
    const env = envOf();
    const { job, paths } = await checkedJob(env, texts(3));
    const name = (e: { key: string | null }) => e.key?.slice(publicPrefix(job).length);
    const spaced = () =>
      sql(
        env,
        "UPDATE compute_derivatives SET last_attempt_at = datetime('now', '-1 days') WHERE stamp_id = ?1",
        job.stampId,
      );
    // Keyed, with nothing verified yet: the first file of the product is the one that cannot be read.
    standin.failWith({ op: "ListObjectsV2", bucket: PUBLIC_BUCKET, status: 503 });
    await sync(env);
    const [first, , second] = paths as [string, string, string];
    standin.failWith({ op: "GetObject", keyIncludes: first, status: 403 });
    await spaced();
    standin.log.length = 0;
    await sync(env, { max_objects: 2 });
    expect(asked().map((e) => [e.op, name(e)])).toEqual([
      ["GetObject", first],
      ["GetObject", second],
    ]);
    expect((await stateOf(env, job)).attempts).toBe(1);
    // Now one in the middle: the file after it was read in the same group, so nothing else is asked.
    standin.failWith({ op: "GetObject", keyIncludes: "t001.json", status: 403, times: 2 });
    await sync(env);
    await spaced();
    standin.log.length = 0;
    await sync(env);
    // sent together, so they arrive in either order
    expect(
      asked()
        .map((e) => `${e.op} ${name(e)}`)
        .sort(),
    ).toEqual(["GetObject t001.json", "GetObject t002.json"]);
    expect((await stateOf(env, job)).attempts).toBe(1);
  });

  test("a signal served under a content encoding is upload_mismatch, though S3 verified its digest (MUTATION: ignore the encoding of a HEAD)", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const path = "sub-01/eeg/sub-01_task-rest_desc-nemarfloor_eeg.bzx";
    const bytes = new Uint8Array(Array.from({ length: 96 }, (_, i) => i));
    const outcomes: unknown[] = [];
    for (const encoding of ["identity", "GZIP", "aws-chunked, gzip"]) {
      const { job } = await runJob(env, { launcherVersion: "2.0.0", extra: [[path, bytes]] });
      const again = await presignDerivativePut(
        s3OptionsFromEnv(env),
        `${publicPrefix(job)}${path}`,
        { expiresIn: 60, sha256Hex: sha(bytes) },
      );
      const put = await fetch(again.url, {
        method: "PUT",
        headers: { ...again.headers, "Content-Encoding": encoding },
        body: bytes,
      });
      await put.text();
      expect(put.status).toBe(200);
      await sync(env);
      outcomes.push([encoding, (await rowOf(env, job.stampId))?.failure ?? "stored"]);
    }
    expect(outcomes).toEqual([
      ["identity", "stored"],
      ["GZIP", "upload_mismatch"],
      ["aws-chunked, gzip", "upload_mismatch"],
    ]);
  });

  /** One pass at the storing tick's bounds, and what it cost: every subrequest, and the D1 queries of them. */
  async function measuredTick(env: Bindings) {
    const counts = { all: 0, d1: 0 };
    const counting = <T extends object>(real: T, names: string[], d1 = false): T =>
      new Proxy(real, {
        get(target, name) {
          const value = Reflect.get(target, name, target);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (names.includes(String(name))) {
              counts.all++;
              if (d1) counts.d1++;
            }
            return value.apply(target, args);
          };
        },
      });
    const buckets = ["head", "get", "put", "list", "delete"];
    const before = standin.log.length;
    // a statement is prepared once for each time it runs here, so preparing one counts it
    const r = await syncDerivatives(
      {
        ...env,
        DB: counting(env.DB, ["prepare"], true),
        COMPUTE_RESULTS: counting(env.COMPUTE_RESULTS as R2Bucket, buckets),
        COMPUTE_RECORDS: counting(env.COMPUTE_RECORDS as R2Bucket, buckets),
        COMPUTE_DERIVATIVES: counting(env.COMPUTE_DERIVATIVES as R2Bucket, buckets),
      },
      {
        maxObjects: DERIVATIVE_TICK_MAX_OBJECTS,
        maxStamps: DERIVATIVE_TICK_STAMPS,
        maxRows: DERIVATIVE_TICK_ROWS,
        retention: false,
      },
    );
    if (!r.available) throw new Error("the store is dark");
    const all = counts.all + standin.log.length - before;
    expect(all).toBeLessThanOrEqual(derivativeTickWorstCase());
    expect(counts.d1).toBeLessThanOrEqual(derivativeTickWorstCaseD1());
    return { ...r, all, d1: counts.d1 };
  }

  test("a pass at the storing tick's bounds stays inside its counts on direct rows, with every request it may repeat repeated (MUTATION: retries without a budget)", async () => {
    const env = envOf();
    // No checksum is signed, so the .bin files take two requests each: the dearest a public file can be.
    const extra = Array.from(
      { length: 60 },
      (_, i) => [`b${String(i).padStart(3, "0")}.bin`, enc(`${i}`)] as [string, Uint8Array],
    );
    const { job } = await runJob(env, { extra });
    standin.log.length = 0;
    // Every request for one of them fails once, its HEAD and its GET.
    for (let i = 0; i < 60; i++) {
      const name = `b${String(i).padStart(3, "0")}.bin`;
      standin.failWith({ op: "GetObject", keyIncludes: name, status: 503 });
      standin.failWith({ op: "HeadObject", keyIncludes: name, status: 503 });
    }
    const r = await measuredTick(env);
    expect(r.verified).toBeGreaterThan(0);
    expect(r.verified).toBeLessThan(DERIVATIVE_TICK_MAX_OBJECTS);
    // two requests a file at most, and one more for each object of the budget
    expect(asked().length).toBeGreaterThan(DERIVATIVE_TICK_MAX_OBJECTS * 2);
    expect(asked().length).toBeLessThanOrEqual(DERIVATIVE_TICK_MAX_OBJECTS * 3 + 1);
    expect((await rowOf(env, job.stampId))?.state).toBe("copying");
  }, 30_000);

  test("so does a checked product with a file that cannot be read, on every turn to its end, and one with a runner fact (MUTATION: look for facts outside the budget)", async () => {
    const env = envOf();
    const unread = await checkedJob(env, texts(120));
    const fact = await checkedJob(env, texts(60, { 30: enc('{"threads":1}') }));
    // Both rows made, and the first one brought to its unread file.
    standin.failWith({
      op: "GetObject",
      keyIncludes: `${folderOf(unread.job)}/t001.json`,
      status: 503,
      times: 100_000,
    });
    let turns = 0;
    let failed = 0;
    const spaced = "UPDATE compute_derivatives SET last_attempt_at = datetime('now', '-1 days')";
    for (; turns < 8 && failed < 2; turns++) {
      const r = await measuredTick(env);
      failed += r.failed;
      await sql(env, `${spaced} WHERE state = 'copying'`);
      if (turns === 4) {
        await sql(
          env,
          "UPDATE compute_derivatives SET attempts = ?1 WHERE stamp_id = ?2 AND attempts > 0",
          DIRECT_UNREAD_TURNS - 1,
          unread.job.stampId,
        );
        standin.log.length = 0;
      }
    }
    // the last turn: the unread file three times, another file once, and the rest of the budget looked over
    expect(turns).toBe(6);
    const last = asked().filter((e) => e.key?.includes(folderOf(unread.job)) === true);
    expect(last).toHaveLength(3 + 1 + DERIVATIVE_TICK_MAX_OBJECTS - 1);
    expect((await stateOf(env, unread.job)).failure).toBe("upload_mismatch");
    expect((await stateOf(env, fact.job)).failure).toBe("runner_facts_public");
  }, 60_000);

  /** Put another job on the row, from 0, as a restore of its key by a later run does. */
  const LATER = `job_${"d".repeat(24)}`;
  const swap = (env: Bindings, job: Job) =>
    sql(
      env,
      "UPDATE compute_derivatives SET job_id = ?1, copied = 0, attempts = 0, last_attempt_at = NULL WHERE stamp_id = ?2",
      LATER,
      job.stampId,
    );

  test("what a slow pass found of one run never ends, notes or touches a later run's row (MUTATION: drop the job from any of these writes)", async () => {
    for (const kind of ["mismatch", "fact", "unread", "turn"] as const) {
      const env = envOf();
      const wrong = (path: string, bytes: Uint8Array) =>
        kind === "mismatch" && path.endsWith("t002.json") ? enc('{"i":3}') : bytes;
      const over = kind === "fact" ? { 2: enc('{"threads":1}') } : {};
      const { job } = await checkedJob(env, texts(6, over), wrong);
      expect((await sync(env, { max_objects: 7 })).verified).toBe(6);
      if (kind === "unread") {
        standin.failWith({ op: "GetObject", keyIncludes: "t000.json", status: 403 });
      }
      await sql(
        env,
        "UPDATE compute_derivatives SET last_attempt_at = datetime('now', '-1 days') WHERE stamp_id = ?1",
        job.stampId,
      );
      let begun = false;
      if (kind !== "turn") {
        watchingRequests(0, async (key) => {
          if (begun || !key.endsWith("t000.json")) return;
          begun = true;
          await swap(env, job);
        });
      }
      const real = env.DB;
      const DB = {
        prepare: (text: string) => {
          const statement = real.prepare(text);
          if (kind !== "turn" || text !== TOUCH_ROW_SQL) return statement;
          return {
            bind: (...binds: unknown[]) => ({
              run: async () => {
                await swap(env, job);
                return statement.bind(...binds).run();
              },
            }),
          };
        },
        batch: (statements: D1PreparedStatement[]) => real.batch(statements),
      } as unknown as D1Database;
      const r = await sync({ ...env, DB });
      globalThis.fetch = ORIGINAL_FETCH;
      standin.clearFailures();
      const row = await env.DB.prepare(
        "SELECT job_id, state, copied, attempts, last_attempt_at FROM compute_derivatives WHERE stamp_id = ?1",
      )
        .bind(job.stampId)
        .first();
      expect([kind, r.failed, row]).toEqual([
        kind,
        0,
        { job_id: LATER, state: "copying", copied: 0, attempts: 0, last_attempt_at: null },
      ]);
      await sql(
        env,
        "UPDATE compute_derivatives SET expires_at = datetime('now') WHERE stamp_id = ?1",
        job.stampId,
      );
    }
  }, 30_000);

  test("nor does it store the later run's row, or count down its cleanup (MUTATION: drop the job from the store; from either count of the cleanup)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(4));
    let begun = false;
    const records = new Proxy(env.COMPUTE_RECORDS as R2Bucket, {
      get(target, name) {
        const value = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          // The description is written: the later run is as far as this one was.
          if (name === "put" && !begun && String(args[0]).endsWith("/derivative.json")) {
            begun = true;
            await sql(
              env,
              "UPDATE compute_derivatives SET job_id = ?1 WHERE stamp_id = ?2",
              LATER,
              job.stampId,
            );
          }
          return value.apply(target, args);
        };
      },
    });
    const r = await sync({ ...env, COMPUTE_RECORDS: records });
    expect([begun, r.stored, r.later]).toEqual([true, 0, 1]);
    expect(await rowOf(env, job.stampId)).toMatchObject({ state: "copying", job_id: LATER });

    // A failed row's folder is emptied in two passes: one deletes the versions, one finds none.
    for (const [op, ended] of [
      ["DeleteObjects", "-1 hours"],
      ["ListObjectVersions", "-3 days"],
    ] as const) {
      await sql(
        env,
        `UPDATE compute_derivatives SET job_id = ?1, state = 'failed', failure = 'runner_facts_public', copied = 9,
                ended_at = datetime('now', '${ended}') WHERE stamp_id = ?2`,
        job.jobId,
        job.stampId,
      );
      let swapped = false;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const query = new URL(request.url).searchParams;
        if (!swapped && query.has(op === "DeleteObjects" ? "delete" : "versions")) {
          swapped = true;
          await sql(
            env,
            "UPDATE compute_derivatives SET job_id = ?1 WHERE stamp_id = ?2",
            LATER,
            job.stampId,
          );
        }
        return ORIGINAL_FETCH(request);
      }) as typeof fetch;
      await sync(env);
      globalThis.fetch = ORIGINAL_FETCH;
      expect([op, swapped, (await rowOf(env, job.stampId))?.copied]).toEqual([op, true, 9]);
    }
  }, 30_000);

  test("a fault of GETs alone ends no row, though HEADs are answered (MUTATION: take a HEAD as proof)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(20));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    standin.failWith({ op: "GetObject", bucket: PUBLIC_BUCKET, status: 503, times: 100_000 });
    for (const attempts of [0, DIRECT_UNREAD_TURNS - 1]) {
      await sql(
        env,
        "UPDATE compute_derivatives SET attempts = ?1, last_attempt_at = datetime('now', '-1 days') WHERE stamp_id = ?2",
        attempts,
        job.stampId,
      );
      standin.log.length = 0;
      expect((await sync(env)).errored).toBe(1);
      expect(await stateOf(env, job)).toMatchObject({ state: "copying", attempts });
    }
    standin.clearFailures();
    expect((await sync(env)).stored).toBe(1);
  }, 30_000);

  test("a stuck row asks for its unread file and one other, leaving the pass to other rows, and goes on in the turn that reads it (MUTATION: a whole group each turn)", async () => {
    const env = envOf();
    const { job, paths, files } = await checkedJob(env, texts(40));
    const name = (e: { key: string | null }) => e.key?.slice(publicPrefix(job).length);
    const later = () =>
      sql(
        env,
        "UPDATE compute_derivatives SET last_attempt_at = datetime('now', '-1 days') WHERE stamp_id = ?1",
        job.stampId,
      );
    standin.failWith({ op: "GetObject", keyIncludes: "t001.json", status: 403, times: 4 });
    await sync(env);
    for (const attempts of [1, 2, 3]) {
      await later();
      standin.log.length = 0;
      await sync(env);
      expect((await stateOf(env, job)).attempts).toBe(attempts);
    }
    expect(asked().map(name)).toEqual(["t001.json", paths[0] as string]);
    await later();
    // read at last: it is counted alone, and the rest of the row in one group
    const counted = countingAdvances(env);
    expect((await sync(counted.env)).stored).toBe(1);
    expect(counted.seen.advances).toBe(2);
    expect(await stateOf(env, job)).toMatchObject({ copied: files.size, attempts: 0 });
  }, 30_000);

  test("a row that ends for an unread file is looked over once for a runner fact in the files after it, as far as the budget goes (MUTATION: end it unlooked)", async () => {
    for (const [budget, failure, left] of [
      [100, "runner_facts_public", 0],
      [10, "upload_mismatch", 1],
    ] as const) {
      const env = envOf();
      const { job, paths } = await checkedJob(env, texts(30, { 25: enc('{"gpu_name":"x"}') }));
      const at = paths.indexOf("t001.json");
      standin.failWith({ op: "GetObject", keyIncludes: "t001.json", status: 403, times: 100 });
      expect((await sync(env, { max_objects: at + 3 })).verified).toBe(at);
      await sql(
        env,
        "UPDATE compute_derivatives SET attempts = ?1, last_attempt_at = datetime('now', '-1 days') WHERE stamp_id = ?2",
        DIRECT_UNREAD_TURNS - 1,
        job.stampId,
      );
      await sync(env, { max_objects: budget });
      expect((await stateOf(env, job)).failure).toBe(failure);
      expect(Math.min((await keysOf(pub(), publicPrefix(job))).length, 1)).toBe(left);
      standin.clearFailures();
    }
  }, 30_000);

  test("a dataset made private, or withdrawn, while its files are verified is not stored, waits untouched, and is stored once it qualifies again (MUTATION: drop the rule from the store; from the scan)", async () => {
    for (const [out, back] of [
      ["visibility = 'private'", "visibility = 'public'"],
      ["withdrawn_at = datetime('now')", "withdrawn_at = NULL"],
    ]) {
      const env = envOf();
      const { job, files } = await checkedJob(env, texts(4));
      const set = (text: string) =>
        sql(env, `UPDATE datasets SET ${text} WHERE dataset_id = ?1`, job.id);
      let begun = false;
      watchingRequests(0, async (key) => {
        if (begun || !key.endsWith("t001.json")) return;
        begun = true;
        await set(out);
      });
      const r = await sync(env);
      globalThis.fetch = ORIGINAL_FETCH;
      expect([out, begun, r.verified, r.stored, r.later]).toEqual([out, true, files.size, 0, 1]);
      expect(await stateOf(env, job)).toMatchObject({ state: "copying", copied: files.size });
      // Nothing is read, described or written for it while it waits.
      standin.log.length = 0;
      expect((await sync(env)).stored).toBe(0);
      expect(standin.log.filter((e) => e.key?.startsWith(`${job.id}/`) === true)).toEqual([]);
      await set(back);
      expect((await sync(env)).stored).toBe(1);
    }
  }, 30_000);

  /** Two ways a dataset stays public and stops being eligible, and back. */
  const INELIGIBLE = [
    ["modalities = 'ieeg'", "modalities = 'eeg'"],
    ["ezid_status = 'unavailable'", "ezid_status = NULL"],
  ] as const;

  test("a half-checked product of a public dataset that is no longer eligible is checked to its end: its runner fact is found and deleted (MUTATION: take only rows of eligible datasets)", async () => {
    for (const [out] of INELIGIBLE) {
      const env = envOf();
      const { job } = await checkedJob(env, texts(8, { 6: enc('{"threads":1}') }));
      expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
      await sql(env, `UPDATE datasets SET ${out} WHERE dataset_id = ?1`, job.id);
      const fact = `${publicPrefix(job)}t006.json`;
      expect(await keysOf(pub(), publicPrefix(job))).toContain(fact);
      expect((await sync(env)).failed).toBe(1);
      expect([out, (await stateOf(env, job)).failure]).toEqual([out, "runner_facts_public"]);
      expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
      expect(standin.versionsOf(PUBLIC_BUCKET, fact)).toEqual([]);
    }
  }, 30_000);

  test("a clean one is checked to its end, not stored, left alone by later passes, and stored once its dataset qualifies (MUTATION: take it again when all is checked; drop the rule from the store)", async () => {
    for (const [out, back] of INELIGIBLE) {
      const env = envOf();
      const { job, files } = await checkedJob(env, texts(8));
      expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
      const set = (text: string) =>
        sql(env, `UPDATE datasets SET ${text} WHERE dataset_id = ?1`, job.id);
      await set(out);
      const r = await sync(env);
      expect([out, r.verified, r.stored]).toEqual([out, files.size - 3, 0]);
      const checked = { state: "copying", copied: files.size };
      expect(await stateOf(env, job)).toMatchObject(checked);
      standin.log.length = 0;
      for (let pass = 0; pass < 3; pass++) expect((await sync(env)).later).toBe(0);
      expect(standin.log.filter((e) => e.key?.startsWith(`${job.id}/`) === true)).toEqual([]);
      expect(await stateOf(env, job)).toMatchObject(checked);
      await set(back);
      expect((await sync(env)).stored).toBe(1);
    }
  }, 30_000);

  test("a dataset deleted while its files are verified is never stored (MUTATION: drop the rule and the date from the store)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(4));
    let deleted: unknown = null;
    let begun = false;
    watchingRequests(0, async (key) => {
      if (begun || !key.endsWith("t001.json")) return;
      begun = true;
      // Kept, not thrown: a throw here would only fail the request this runs before.
      deleted = await deleteDatasetCascade(env.DB, { ...env, ENVIRONMENT: "production" }, job.id, {
        skipS3: true,
      }).then(
        () => "deleted",
        (err: unknown) => err,
      );
    });
    const r = await sync(env);
    globalThis.fetch = ORIGINAL_FETCH;
    expect([deleted, r.stored]).toEqual(["deleted", 0]);
    const left = await env.DB.prepare("SELECT 1 AS found FROM datasets WHERE dataset_id = ?1")
      .bind(job.id)
      .first();
    expect(left).toBeNull();
    for (let pass = 0; pass < 6; pass++) expect((await sync(env)).stored).toBe(0);
    expect((await rowOf(env, job.stampId))?.state).toBe("expired");
    // The purge takes everything of the dataset, the kept list with it.
    expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
    expect(await keysOf(fx.harness.records, `derivative-records/${job.id}/`)).toEqual([]);
  }, 30_000);

  // --- The product list kept from keying to storing (plan store-rate, card SR3) ---

  const listKey = (job: Job) => `${recordsPrefix(job).slice(0, -1)}.product.json`;
  const keptList = (job: Job) => bytesOf(fx.harness.records, listKey(job));
  const listAudits = async (env: Bindings, job: Job) =>
    (
      await env.DB.prepare(
        `SELECT a.details FROM audit_log a JOIN compute_derivatives r ON r.key = a.resource_id
          WHERE a.action = ?1 AND a.resource_type = 'compute_derivative' AND r.stamp_id = ?2 ORDER BY a.id`,
      )
        .bind(PRODUCT_LIST_AUDIT_ACTION, job.stampId)
        .all<{ details: string }>()
    ).results.map((row) => JSON.parse(row.details));
  /** What the results bucket's expiry takes: the job's manifest, its declaration, everything. */
  const resultsExpired = async (job: Job) => {
    const keys = await keysOf(fx.harness.results, `jobs/${job.jobId}/`);
    expect(keys.length).toBeGreaterThan(0);
    await fx.harness.results.delete(keys);
  };
  const ended = (env: Bindings, job: Job, days: number) =>
    sql(
      env,
      `UPDATE compute_jobs SET ended_at = datetime('now', '-${days} days') WHERE id = ?1`,
      job.jobId,
    );

  test("the list is kept beside the records folder with its digest in D1, the row is stored from it after the results have expired, and it is then gone (MUTATION: read the results bucket; keep the list; write no digest)", async () => {
    const env = envOf();
    const { job, paths, files } = await checkedJob(env, texts(8));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    const bytes = (await keptList(job)) as Uint8Array;
    expect(await listAudits(env, job)).toEqual([{ job_id: job.jobId, sha256: sha(bytes) }]);
    const list = JSON.parse(new TextDecoder().decode(bytes));
    expect(list).toEqual({
      format: "nemar.product-list.v1",
      product_location: publicPrefix(job),
      product_records: recordsPrefix(job),
      product_rule: "checked",
      files: paths.map((path) => {
        const file = files.get(`product/${path}`) as Uint8Array;
        return { path, size: file.length, sha256: sha(file) };
      }),
    });
    // Private: in the records bucket only, and not in the folder, which must list exactly the product's files.
    expect((await keysOf(pub(), "")).filter((key) => key.includes(".product.json"))).toEqual([]);
    expect(await keysOf(fx.harness.records, recordsPrefix(job))).toEqual([
      `${recordsPrefix(job)}desc-nemarfloor_runner.json`,
    ]);
    await resultsExpired(job);
    expect((await sync(env, { max_objects: 5 })).verified).toBe(5);
    const r = await sync(env);
    expect([r.stored, r.errored]).toEqual([1, 0]);
    expect(await keptList(job)).toBeNull();
    const described = (await keysOf(pub(), publicPrefix(job))).concat(
      await keysOf(fx.harness.records, recordsPrefix(job)),
    );
    for (const key of described.filter((k) => k.endsWith("derivative.json"))) {
      const text = await bytesOf(
        key.startsWith("derivative-records/") ? fx.harness.records : pub(),
        key,
      );
      expect(new TextDecoder().decode(text as Uint8Array)).not.toContain(".product.json");
    }
  }, 30_000);

  test("a list whose results are gone still finds the runner fact its files hold (MUTATION: take the rule from anywhere else)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(8, { 7: enc('{"threads":1}') }));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    await resultsExpired(job);
    expect((await sync(env)).failed).toBe(1);
    expect((await stateOf(env, job)).failure).toBe("runner_facts_public");
    expect(await keysOf(pub(), publicPrefix(job))).toEqual([]);
  }, 30_000);

  test("a row keyed before lists were kept is stored from the results bucket, and a list D1 holds no digest of is not read (MUTATION: trust it)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(8));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    await sql(env, "DELETE FROM audit_log WHERE action = ?1", PRODUCT_LIST_AUDIT_ACTION);
    await fx.harness.records.put(listKey(job), '{"files":[]}');
    const r = await sync(env);
    expect([r.stored, r.errored, r.later]).toEqual([1, 0, 0]);
  }, 30_000);

  test("a restore by code that keeps no list does not take the digest of the run before (MUTATION: drop the job from the scan's lookup)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(4));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    const other = { job_id: `job_${"a".repeat(24)}`, sha256: "0".repeat(64) };
    await sql(
      env,
      "UPDATE audit_log SET details = ?1 WHERE action = ?2",
      JSON.stringify(other),
      PRODUCT_LIST_AUDIT_ACTION,
    );
    const r = await sync(env);
    expect([r.stored, r.later]).toEqual([1, 0]);
  }, 30_000);

  test("a later run that restores the key brings its own list and digest, and is stored from them after its results have expired (MUTATION: restore without the digest)", async () => {
    const env = envOf();
    const wrong = (path: string, bytes: Uint8Array) =>
      path.endsWith("sub-01_signal.bin") ? Uint8Array.from(bytes).reverse() : bytes;
    const first = await runJob(env, { body: wrong });
    expect((await sync(env)).failed).toBe(1);
    const second = await runJob(env, { id: first.job.id, rerun: true });
    expect((await sync(env, { max_objects: 3 })).restored).toBe(1);
    const digest = sha((await keptList(second.job)) as Uint8Array);
    expect((await listAudits(env, second.job)).map((d) => d.job_id)).toEqual([
      first.job.jobId,
      second.job.jobId,
    ]);
    expect((await listAudits(env, second.job))[1].sha256).toBe(digest);
    await resultsExpired(second.job);
    expect((await sync(env)).stored).toBe(1);
    expect(await keptList(second.job)).toBeNull();
  }, 30_000);

  /** Ways a kept list is no longer the one that was written. */
  const SPOILED: [string, (text: string) => string | null][] = [
    ["missing", () => null],
    ["cut short", (text) => text.slice(0, -40)],
    ["empty", () => ""],
    ["another rule", (text) => text.replace('"checked"', '"as_written"')],
    ["a file less", (text) => text.replace(/\{"path":"t007[^}]*\},?/, "").replace(",]", "]")],
  ];
  const spoil = async (job: Job, how: (text: string) => string | null) => {
    const text = new TextDecoder().decode((await keptList(job)) as Uint8Array);
    const changed = how(text);
    expect(changed).not.toBe(text);
    if (changed === null) await fx.harness.records.delete(listKey(job));
    else await fx.harness.records.put(listKey(job), changed);
    return text;
  };

  test("a list that is missing, cut or changed is never used: it is written again from the results that made it, and the fact it would have hidden is found (MUTATION: skip the digest; go on with what the results say in the same turn)", async () => {
    for (const [what, how] of SPOILED) {
      const env = envOf();
      const { job } = await checkedJob(env, texts(8, { 7: enc('{"threads":1}') }));
      expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
      const text = await spoil(job, how);
      const r = await sync(env);
      expect([what, r.later, r.verified, r.failed, r.stored]).toEqual([what, 1, 0, 0, 0]);
      expect(new TextDecoder().decode((await keptList(job)) as Uint8Array)).toBe(text);
      expect((await sync(env)).failed).toBe(1);
      expect([what, (await stateOf(env, job)).failure]).toEqual([what, "runner_facts_public"]);
    }
  }, 60_000);

  test("with nothing left to write it from, or results that are not what was keyed, the row ends unstored and its public files are deleted (MUTATION: wait for ever; take the results as they are)", async () => {
    for (const [what, how, results] of [
      ["missing", SPOILED[0]?.[1], "expired"],
      ["another rule", SPOILED[3]?.[1], "expired"],
      ["missing", SPOILED[0]?.[1], "changed"],
    ] as [string, (text: string) => string | null, string][]) {
      const env = envOf();
      const { job, files } = await checkedJob(env, texts(8, { 7: enc('{"threads":1}') }));
      expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
      await spoil(job, how);
      if (results === "expired") await resultsExpired(job);
      else {
        // The fact file is not in this manifest any more.
        const less = new Map([...files].filter(([path]) => !path.endsWith("t007.json")));
        await fx.harness.results.put(
          `jobs/${job.jobId}/launcher/manifest.json`,
          launcherOf(job, less).get("manifest.json") as Uint8Array,
        );
      }
      await ended(env, job, ORPHAN_DAYS + 1);
      const r = await sync(env);
      expect([what, results, r.failed, r.stored, r.verified]).toEqual([what, results, 1, 0, 0]);
      const { state, failure } = await stateOf(env, job);
      expect([what, results, state, failure]).toEqual([what, results, "failed", "source_missing"]);
      // The orphan sweep runs in the same pass, after the row has ended.
      expect([r.orphans_deleted, await keysOf(pub(), publicPrefix(job))]).toEqual([1, []]);
      expect(await keysOf(fx.harness.records, recordsPrefix(job).slice(0, -1))).toEqual([]);
    }
  }, 60_000);

  /** Make `text` the row's kept list, its digest in D1 with it: what no code writes, so only the other guards see it. */
  const forgeList = async (env: Bindings, job: Job, text: string) => {
    await fx.harness.records.put(listKey(job), text);
    await sql(
      env,
      "UPDATE audit_log SET details = ?1 WHERE action = ?2",
      JSON.stringify({ job_id: job.jobId, sha256: sha(enc(text)) }),
      PRODUCT_LIST_AUDIT_ACTION,
    );
  };
  const listText = async (job: Job) =>
    new TextDecoder().decode((await keptList(job)) as Uint8Array);

  test("a list D1 has the digest of is still not used when it names another folder or is over 6 MiB (MUTATION: drop either check)", async () => {
    for (const [what, forged] of [
      ["another folder", (t: string, job: Job) => t.replaceAll(`${job.id}/`, "nm000001/")],
      ["over 6 MiB", (t: string) => t.padEnd(PRODUCT_LIST_MAX_BYTES + 1)],
    ] as [string, (text: string, job: Job) => string][]) {
      const env = envOf();
      const { job } = await checkedJob(env, texts(8));
      expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
      const text = await listText(job);
      expect(forged(text, job)).not.toBe(text);
      await forgeList(env, job, forged(text, job));
      await resultsExpired(job);
      const r = await sync(env);
      expect([what, r.failed, r.stored, r.verified]).toEqual([what, 1, 0, 0]);
      expect([what, (await stateOf(env, job)).failure]).toEqual([what, "source_missing"]);
    }
    // At the bound it is read: the size alone refused the one above.
    const env = envOf();
    const { job } = await checkedJob(env, texts(8));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    await forgeList(env, job, (await listText(job)).padEnd(PRODUCT_LIST_MAX_BYTES));
    await resultsExpired(job);
    expect((await sync(env)).stored).toBe(1);
  }, 60_000);

  test("a row with no list is not checked against a declaration that names another folder (MUTATION: drop the folder check)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(8));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    await sql(env, "DELETE FROM audit_log WHERE action = ?1", PRODUCT_LIST_AUDIT_ACTION);
    const declared = declaredKey(job.jobId);
    const text = new TextDecoder().decode(
      (await bytesOf(fx.harness.results, declared)) as Uint8Array,
    );
    const other = text.replaceAll(job.id, "nm000001");
    expect((JSON.parse(other) as { product_location: string }).product_location).not.toBe(
      publicPrefix(job),
    );
    await fx.harness.results.put(declared, other);
    const r = await sync(env);
    expect([r.failed, r.stored, (await stateOf(env, job)).failure]).toEqual([
      1,
      0,
      "upload_mismatch",
    ]);
  }, 30_000);

  test("only the audit rows of kept lists give a row its digest (MUTATION: drop the action from the scan's lookup)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(8));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    await sql(
      env,
      `INSERT INTO audit_log (action, resource_type, resource_id, details)
       VALUES ('compute.derivative.other', 'compute_derivative', ?1, ?2)`,
      ((await rowOf(env, job.stampId)) as Row).key,
      JSON.stringify({ job_id: job.jobId, sha256: "0".repeat(64) }),
    );
    await resultsExpired(job);
    expect((await sync(env)).stored).toBe(1);
  }, 30_000);

  test("R2 refuses a list whose bytes are not of the digest it is written with (MUTATION: put it without the digest)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(4));
    await sync(env, { max_objects: 3 });
    const { key } = (await rowOf(env, job.stampId)) as Row;
    const row = (await getDerivative(env.DB, key)) as DerivativeRow;
    const text = await listText(job);
    await expect(
      writeProductList(fx.harness.records, row, { text: `${text} `, sha256: sha(enc(text)) }),
    ).rejects.toThrow();
    expect(await listText(job)).toBe(text);
  }, 30_000);

  test("no row is made without its list, and a list that cannot be deleted leaves the row stored (MUTATION: insert before the list; throw on the delete)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(4));
    const refusing = (method: "put" | "delete") => ({
      ...env,
      COMPUTE_RECORDS: new Proxy(env.COMPUTE_RECORDS as R2Bucket, {
        get(target, name) {
          const value = Reflect.get(target, name, target);
          if (typeof value !== "function") return value;
          return async (...args: unknown[]) => {
            if (name === method && args[0] === listKey(job)) throw new Error("R2 is down");
            return value.apply(target, args);
          };
        },
      }),
    });
    expect(await sync(refusing("put"))).toMatchObject({ created: 0, errored: 1 });
    expect(await rowOf(env, job.stampId)).toBeNull();
    const r = await sync(refusing("delete"));
    expect([r.created, r.stored, r.errored]).toEqual([1, 1, 0]);
    expect((await stateOf(env, job)).state).toBe("stored");
    expect(await keptList(job)).not.toBeNull();
    // What is left goes with the dataset, as any object straight under its records prefix does.
    await deleteDatasetCascade(env.DB, { ...env, ENVIRONMENT: "production" }, job.id, {
      skipS3: true,
    });
    for (let pass = 0; pass < 6; pass++) await sync(env);
    expect(await keysOf(fx.harness.records, `derivative-records/${job.id}/`)).toEqual([]);
  }, 60_000);

  test("the list goes when its row ends: with an orphaned folder, with a runner-fact row's cleanup, which keeps the runner file, and with an expired row's (MUTATION: list the folder alone; keep the list with the records)", async () => {
    const env = envOf();
    const wrong = (path: string, bytes: Uint8Array) =>
      path.endsWith("t002.json") ? enc('{"i":3}') : bytes;
    const orphan = await checkedJob(env, texts(4), wrong);
    expect((await sync(env)).failed).toBe(1);
    expect(await keptList(orphan.job)).not.toBeNull();
    await ended(env, orphan.job, ORPHAN_DAYS + 1);
    expect((await sync(env)).orphans_deleted).toBe(1);
    expect(await keysOf(fx.harness.records, recordsPrefix(orphan.job).slice(0, -1))).toEqual([]);

    const fact = await checkedJob(env, texts(4, { 2: enc('{"threads":1}') }));
    expect((await sync(env)).failed).toBe(1);
    await sync(env);
    expect(await keysOf(fx.harness.records, recordsPrefix(fact.job).slice(0, -1))).toEqual([
      `${recordsPrefix(fact.job)}desc-nemarfloor_runner.json`,
    ]);

    const expired = await checkedJob(env, texts(4));
    expect((await sync(env, { max_objects: 4 })).verified).toBe(3);
    await sql(
      env,
      "UPDATE compute_derivatives SET expires_at = datetime('now', '-1 hours') WHERE stamp_id = ?1",
      expired.job.stampId,
    );
    for (let pass = 0; pass < 3; pass++) await sync(env);
    expect((await rowOf(env, expired.job.stampId))?.state).toBe("expired");
    expect(await keysOf(fx.harness.records, recordsPrefix(expired.job).slice(0, -1))).toEqual([]);
  }, 60_000);

  test("a pass at the storing tick's bounds stays inside its counts while it keys two products and stores three, and while it writes lists again", async () => {
    const env = envOf();
    const jobs = [];
    for (let n = 0; n < 5; n++) jobs.push((await checkedJob(env, texts(4))).job);
    const stored: number[] = [];
    for (let pass = 0; pass < 4; pass++) {
      stored.push((await measuredTick(env)).stored);
      if (pass === 0) {
        for (const job of jobs) await fx.harness.records.delete(listKey(job));
      }
    }
    expect(stored.reduce((a, b) => a + b)).toBe(5);
  }, 60_000);

  test("where a group ends: 250 files, 16 MiB to read, a larger file alone, signals free, and what the pass has left (MUTATION: any bound)", () => {
    const mib = 1024 * 1024;
    const file = (size: number, path = "a.json") => ({ path, size, sha256: "" });
    const all = 1000 * mib;
    const ends = (
      files: ReturnType<typeof file>[],
      start: number,
      most: number,
      o: Partial<DirectReads> & { checked?: boolean } = {},
    ) => {
      const { checked = true, ...reads } = o;
      const pass = { bytes: 0, bytesMax: all, text: 0, textMax: all, ...reads };
      return directGroupEnd(files, start, most, pass, checked);
    };
    const small = Array.from({ length: 600 }, () => file(1));
    expect([ends(small, 0, 1000), ends(small, 550, 1000), ends(small, 0, 40)]).toEqual([
      250, 600, 40,
    ]);
    const mixed = [file(9 * mib), file(7 * mib), file(1), file(20 * mib), file(0), file(1)];
    expect([ends(mixed, 0, 250), ends(mixed, 2, 250), ends(mixed, 3, 250)]).toEqual([2, 3, 4]);
    const signals = [file(all, "a.bzx"), file(16 * mib), file(all, "b.bzx"), file(1)];
    expect(ends(signals, 0, 250)).toBe(3);
    // the pass's own limits: a file that would go over one waits, unless nothing was read yet
    for (const limit of ["bytes", "text"] as const) {
      const max = { [`${limit}Max`]: 8 * mib };
      expect([limit, ends(mixed, 0, 250, max)]).toEqual([limit, 1]);
      expect([limit, ends(mixed, 0, 250, { ...max, [limit]: 1 })]).toEqual([limit, 0]);
      expect([limit, ends(signals, 0, 250, { ...max, [limit]: 1 })]).toEqual([limit, 1]);
      expect([limit, ends(mixed, 1, 250, { ...max, [limit]: mib })]).toEqual([limit, 2]);
    }
    // only what is checked counts as text: not a version stored as written, another kind of file or the runner file
    const text = { textMax: 8 * mib, text: 1 };
    expect(ends(mixed, 0, 250, { ...text, checked: false })).toBe(2);
    const others = [file(8 * mib, "a.bin"), file(8 * mib, RUNNER_FILE.slice("product/".length))];
    expect(ends(others, 0, 250, text)).toBe(2);
    // two files over half of the largest are never in one pass
    const large = [file(65 * mib), file(65 * mib)];
    const pass = { bytesMax: 256 * mib, textMax: DIRECT_CHECK_BYTES_PER_PASS };
    expect(ends(large, 0, 250, pass)).toBe(1);
    expect(ends(large, 1, 250, { ...pass, bytes: 65 * mib, text: 65 * mib })).toBe(1);
  });

  /** A clean document of `size` bytes that costs little to make. */
  const blank = (size: number) => {
    const bytes = new Uint8Array(size).fill(0x20);
    bytes.set(enc("[]"));
    return bytes;
  };

  test("one file over 64 MiB a pass, whatever rows it takes: the second waits for the next pass, unasked for and blameless (MUTATION: a limit a row; count nothing)", async () => {
    const env = envOf();
    const jobs: Job[] = [];
    for (let n = 0; n < 2; n++) {
      jobs.push((await checkedJob(env, [["a-large.json", blank(65 * 1024 * 1024)]])).job);
    }
    const asked: number[] = [];
    const states: string[][] = [];
    const turns = async () =>
      (
        await env.DB.prepare("SELECT state, last_attempt_at FROM compute_derivatives").all<{
          state: string;
          last_attempt_at: string | null;
        }>()
      ).results
        .map((row) => `${row.state} ${row.last_attempt_at === null ? "no turn" : "a turn"}`)
        .sort();
    for (let pass = 0; pass < 2; pass++) {
      const flight = watchingRequests(0);
      standin.log.length = 0;
      const r = await sync(env);
      globalThis.fetch = ORIGINAL_FETCH;
      expect([r.errored, r.failed, flight.mostLarge <= 1]).toEqual([0, 0, true]);
      asked.push(
        standin.log.filter((e) => e.op === "GetObject" && e.key?.endsWith("large.json")).length,
      );
      const now = await Promise.all(jobs.map((job) => stateOf(env, job)));
      expect(now.map((s) => s.attempts)).toEqual([0, 0]);
      states.push(now.map((s) => s.state).sort());
      // The row that waited keeps its place: it had no turn, as the pass did nothing for it.
      if (pass === 0) expect(await turns()).toEqual(["copying no turn", "stored a turn"]);
    }
    expect(asked).toEqual([1, 1]);
    expect(states).toEqual([
      ["copying", "stored"],
      ["stored", "stored"],
    ]);
  }, 60_000);

  test("the last look before a row ends reads no more than the pass may (MUTATION: count nothing of it)", async () => {
    const mib = 1024 * 1024;
    const fact = blank(9 * mib);
    fact.set(enc('{"threads":1}'));
    for (const [most, failure] of [
      [30 * mib, "runner_facts_public"],
      [12 * mib, "upload_mismatch"],
    ] as const) {
      const env = envOf();
      const { job, paths } = await checkedJob(env, [
        ["t001.json", enc("[1]")],
        ["u1.json", blank(9 * mib)],
        ["u2.json", fact],
      ]);
      standin.failWith({ op: "GetObject", keyIncludes: "t001.json", status: 403, times: 100 });
      const at = paths.indexOf("t001.json");
      expect((await sync(env, { max_objects: at + 2 })).verified).toBe(at);
      await sql(
        env,
        "UPDATE compute_derivatives SET attempts = ?1, last_attempt_at = datetime('now', '-1 days') WHERE stamp_id = ?2",
        DIRECT_UNREAD_TURNS - 1,
        job.stampId,
      );
      await syncDerivatives(env, { maxHashBytes: most });
      expect([most, (await stateOf(env, job)).failure]).toEqual([most, failure]);
      standin.clearFailures();
    }
  }, 30_000);

  test("a file that is over the pass's bytes by itself is still tried again after a 503, and one that is only hashed is counted as it breaks (MUTATION: refuse the first; do not count the second)", async () => {
    const env = envOf();
    const refused = await runJob(env, { extra: [["a-large.bin", blank(1000)]] });
    standin.failWith({ op: "GetObject", keyIncludes: "a-large.bin", status: 503 });
    const r = await syncDerivatives(env, { maxHashBytes: 1 });
    expect(r).toMatchObject({ verified: 1, errored: 0 });
    for (let pass = 0; pass < 20; pass++) await sync(env);
    expect((await rowOf(env, refused.job.stampId))?.state).toBe("stored");

    const { job } = await runJob(env, { extra: [["a-large.bin", blank(1000)]] });
    const seen = breaking("a-large.bin", 1, 600);
    const broken = await syncDerivatives(env, { maxHashBytes: 1500 });
    globalThis.fetch = ORIGINAL_FETCH;
    expect([seen.asked, broken]).toMatchObject([1, { verified: 0, errored: 1 }]);
    expect((await sync(env)).stored).toBe(1);
    expect((await rowOf(env, job.stampId))?.state).toBe("stored");
  }, 30_000);

  test("a row that has no room to be listed keeps its place too, and one that was worked on does not (MUTATION: count the first turn; give every turn back)", async () => {
    const env = envOf();
    const first = await checkedJob(env, texts(4));
    await checkedJob(env, texts(4));
    // One unit for the first row's listings, one for each of its files, and one left: not enough to list the second.
    await sync(env, { max_objects: first.files.size + 2 });
    const rows = await env.DB.prepare(
      "SELECT state, copied, last_attempt_at IS NULL AS waited FROM compute_derivatives ORDER BY state",
    ).all();
    expect(rows.results).toEqual([
      { state: "copying", copied: 0, waited: 1 },
      { state: "stored", copied: first.files.size, waited: 0 },
    ] as never);
    // A turn that verified something is one, though files are left.
    await sync(env, { max_objects: 3 });
    const next = await env.DB.prepare(
      "SELECT copied, last_attempt_at IS NULL AS waited FROM compute_derivatives WHERE state = 'copying'",
    ).first();
    expect(next).toEqual({ copied: 2, waited: 0 } as never);
  }, 30_000);

  test("the private runner file is read, and counted, as the public ones are (MUTATION: count none of it)", async () => {
    const env = envOf();
    const { job, files } = await checkedJob(env, texts(2));
    let passes = 0;
    while ((await rowOf(env, job.stampId))?.state !== "stored" && passes <= files.size) {
      await syncDerivatives(env, { maxHashBytes: 1 });
      passes++;
    }
    // With one byte to read, each file takes a pass of its own.
    expect(passes).toBe(files.size);
  }, 30_000);

  test("a file whose digest its HEAD names is not read, and takes nothing of what a pass may read (MUTATION: count every file)", async () => {
    seams.NEMAR_CHECKSUM_RUNNER_VERSION = "2.0.0";
    const env = envOf();
    const extra = Array.from(
      { length: 6 },
      (_, i) => [`b${i}.bin`, enc(`file ${i}`)] as [string, Uint8Array],
    );
    const { job } = await runJob(env, { launcherVersion: "2.0.0", extra });
    const r = await syncDerivatives(env, { maxHashBytes: 1 });
    expect(r).toMatchObject({ stored: 1, errored: 0 });
    expect((await rowOf(env, job.stampId))?.state).toBe("stored");
  }, 30_000);

  /** Break the body of the first `times` GETs of `name` once `after` bytes of it have come; how often it was asked. */
  function breaking(name: string, times: number, after: number) {
    const seen = { asked: 0 };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const response = await ORIGINAL_FETCH(request);
      if (request.method !== "GET" || !new URL(request.url).pathname.endsWith(name))
        return response;
      if (++seen.asked > times) return response;
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      let left = after;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { value } = left > 0 ? await reader.read() : { value: undefined };
          if (value === undefined) {
            await reader.cancel();
            controller.error(new Error("the connection broke"));
            return;
          }
          controller.enqueue(value.subarray(0, left));
          left -= value.length;
        },
      });
      return new Response(body, { status: response.status, headers: response.headers });
    }) as typeof fetch;
    return seen;
  }

  test("what a broken read had read is counted: a large file is not begun again in the same pass, but a small one is, and so is one that broke before its first byte (MUTATION: count no failed read; refuse every second try)", async () => {
    const mib = 1024 * 1024;
    for (const [size, after, asked, verified] of [
      [70 * mib, 60 * mib, 1, false],
      [70 * mib, 0, 2, true],
      [mib, mib / 2, 2, true],
    ] as const) {
      const env = envOf();
      const { job } = await checkedJob(env, [["a-large.json", blank(size)]]);
      const seen = breaking("a-large.json", 1, after);
      const r = await sync(env);
      globalThis.fetch = ORIGINAL_FETCH;
      expect([size, after, seen.asked, r.stored]).toEqual([size, after, asked, verified ? 1 : 0]);
      if (!verified) expect((await sync(env)).stored).toBe(1);
      expect((await stateOf(env, job)).state).toBe("stored");
    }
  }, 60_000);

  // --- The direct pass, its trigger and its bounds (ADR 0175, amendment of 2026-12-26) ---

  /**
   * The network of a production-shaped pass. The test endpoint of the public bucket is dropped there, so a request
   * goes to the bucket's own host: here it is signed again for the stand-in, and any other host is refused.
   */
  let network: typeof fetch | null = null;
  function productionNetwork(): void {
    if (network !== null && globalThis.fetch === network) return;
    const inner = globalThis.fetch;
    const host = `${PUBLIC_BUCKET}.s3.auto.amazonaws.com`;
    const signer = new AwsClient({
      accessKeyId: standin.accessKeyId,
      secretAccessKey: standin.secretAccessKey,
      service: "s3",
      region: "auto",
    });
    network = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (url.hostname === "127.0.0.1") return inner(request);
      if (url.hostname !== host) throw new Error(`a request to ${url.hostname} was refused`);
      const headers = new Headers(request.headers);
      for (const name of ["authorization", "x-amz-date", "host"]) headers.delete(name);
      const signed = await signer.sign(
        `${standin.url}/${PUBLIC_BUCKET}${url.pathname}${url.search}`,
        {
          method: request.method,
          headers,
          body: request.body === null ? undefined : await request.arrayBuffer(),
          signal: request.signal,
        },
      );
      return inner(signed);
    }) as typeof fetch;
    globalThis.fetch = network;
  }

  /** Exact production with the owner's switch on: where the direct pass runs. */
  const PRODUCTION: Partial<Bindings> = {
    ENVIRONMENT: "production",
    COMPUTE_DERIVATIVES_CRON: "1",
  };
  /** A time whose pass looks at recent jobs only, and one whose pass looks at every stamp. */
  const RECENT = new Date("2026-12-26T04:27:00Z");
  const FULL = new Date("2026-12-26T04:12:00Z");
  const directPass = async (env: Bindings, at = RECENT) => {
    productionNetwork();
    const r = await runComputeDirectStoringCron({ ...env, ...PRODUCTION }, at);
    if (!r?.available) throw new Error("the direct pass did not run");
    return r;
  };
  const states = async (env: Bindings) =>
    (
      await env.DB.prepare(
        "SELECT stamp_id, state, copied, location IS NULL AS direct FROM compute_derivatives ORDER BY stamp_id",
      ).all<{ stamp_id: number; state: string; copied: number; direct: number }>()
    ).results;

  test("the direct pass runs in exact production with the switch at 1 and nowhere else, and then reads nothing at all (MUTATION: drop either fence)", async () => {
    const env = envOf();
    await checkedJob(env, texts(2));
    const untouched = new Proxy({} as D1Database & R2Bucket, {
      get() {
        throw new Error("a binding was used");
      },
    });
    for (const over of [
      { ENVIRONMENT: "development" },
      { ENVIRONMENT: "staging" },
      { ENVIRONMENT: undefined },
      { COMPUTE_DERIVATIVES_CRON: undefined },
      { COMPUTE_DERIVATIVES_CRON: "true" },
      { COMPUTE_DERIVATIVES_CRON: "1 " },
    ] as Partial<Bindings>[]) {
      const dark = {
        ...env,
        ...PRODUCTION,
        ...over,
        DB: untouched,
        COMPUTE_RESULTS: untouched,
        COMPUTE_RECORDS: untouched,
      } as Bindings;
      expect([over, await runComputeDirectStoringCron(dark, FULL)]).toEqual([over, null]);
    }
    expect(await states(env)).toEqual([]);
  });

  test("the trigger runs the direct pass and nothing else, and reports it (MUTATION: fall through to the daily jobs)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(2));
    productionNetwork();
    const work: Promise<unknown>[] = [];
    await worker.scheduled(
      { cron: DIRECT_STORE_CRON, scheduledTime: RECENT.getTime() } as ScheduledEvent,
      { ...env, ...PRODUCTION },
      { waitUntil: (p: Promise<unknown>) => work.push(p) } as unknown as ExecutionContext,
    );
    await Promise.all(work);
    expect((await rowOf(env, job.stampId))?.state).toBe("stored");
    const beats = await env.DB.prepare(
      "SELECT job_id, last_outcome FROM job_heartbeats ORDER BY job_id",
    ).all();
    expect(beats.results).toEqual([
      { job_id: "compute-direct-store", last_outcome: "ok" },
      { job_id: "tick-direct-store", last_outcome: "ok" },
    ] as never);
  }, 30_000);

  test("the direct pass takes only products that went direct, the 30-minute tick only copied ones, and a manual sync both (MUTATION: drop the scope from either scan)", async () => {
    productionNetwork();
    const world = async () => {
      const env = envOf();
      const direct = await checkedJob(env, texts(2));
      const copied = await runJob(envOf(OFF), { wait: true });
      return { env, direct: direct.job.stampId, copied: copied.job.stampId };
    };
    const kinds = async (w: Awaited<ReturnType<typeof world>>) => {
      const all = await states(w.env);
      const of = (stamp: number) => all.find((row) => row.stamp_id === stamp)?.state ?? null;
      return [of(w.direct), of(w.copied)];
    };
    const one = await world();
    await directPass(one.env, FULL);
    expect(await kinds(one)).toEqual(["stored", null]);
    await runComputeDerivativesTickCron({ ...one.env, ...PRODUCTION });
    expect(await kinds(one)).toEqual(["stored", "stored"]);

    const other = await world();
    await runComputeDerivativesTickCron({ ...other.env, ...PRODUCTION });
    expect(await kinds(other)).toEqual([null, "stored"]);
    // A direct row that is copying is left alone too, by the tick.
    await sync(other.env, { max_objects: 3 });
    const before = await states(other.env);
    expect(before.find((row) => row.stamp_id === other.direct)?.state).toBe("copying");
    await runComputeDerivativesTickCron({ ...other.env, ...PRODUCTION });
    expect(await states(other.env)).toEqual(before);

    // And a copied row that is copying, by the direct pass.
    const third = await world();
    await syncDerivatives(third.env, { scope: "copied", maxObjects: 3 });
    expect(await kinds(third)).toEqual([null, "copying"]);
    const copiedRow = async () =>
      (await states(third.env)).find((row) => row.stamp_id === third.copied);
    const left = await copiedRow();
    await directPass(third.env, FULL);
    expect(await copiedRow()).toEqual(left);
    expect(await kinds(third)).toEqual(["stored", "copying"]);

    const both = await world();
    await sync(both.env);
    expect(await kinds(both)).toEqual(["stored", "stored"]);
    const daily = await world();
    await runComputeDerivativesCron({ ...daily.env, ...PRODUCTION });
    expect(await kinds(daily)).toEqual(["stored", "stored"]);
  }, 60_000);

  test("no stamp is missed: every hour a pass looks at all of them, and the passes between find at least the jobs of the last hours (MUTATION: drop the full pass; narrow either scan)", async () => {
    // The trigger's 96 passes of a day: the first of each hour starts a scan of every stamp.
    const [minutes] = DIRECT_STORE_CRON.split(" ") as [string];
    const passes = Array.from({ length: 24 }, (_, hour) =>
      minutes.split(",").map((minute) => new Date(Date.UTC(2026, 11, 26, hour, Number(minute)))),
    ).flat();
    expect(passes).toHaveLength(96);
    expect(passes.filter(isFullDirectPass).map((at) => at.getUTCHours())).toEqual(
      Array.from({ length: 24 }, (_, hour) => hour),
    );

    // What each scan finds of the same stamps, in every state a stamp can wait in.
    const env = envOf();
    const minutesAgo = (n: number) => `datetime('now', '-${n} minutes')`;
    const iso = (n: number) => `strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-${n} minutes')`;
    const cases: [name: string, change: string[], full: boolean, recent: boolean][] = [
      ["ended just now", [], true, true],
      ["ended five hours ago", [`j.ended_at = ${minutesAgo(300)}`], true, true],
      ["ended five hours ago by a runner's clock", [`j.ended_at = ${iso(300)}`], true, true],
      ["ended long ago", [`j.ended_at = ${minutesAgo(14 * 1440)}`], true, false],
      ["ended long ago by a runner's clock", [`j.ended_at = ${iso(14 * 1440)}`], true, false],
      ["addresses not expired", [`s.product_signed_until = ${minutesAgo(-30)}`], false, false],
      ["addresses expired late", [`s.product_signed_until = ${minutesAgo(16)}`], true, true],
      ["in the margin", [`s.product_signed_until = ${minutesAgo(14)}`], false, false],
      ["results claimed by another account", ["j.account_id = NULL"], true, false],
      ["dataset not eligible", ["d.modalities = 'ieeg'"], false, false],
      [
        "skipped",
        ["s.derivative_skip = 'duplicate_key', derivative_skip_at = datetime('now')"],
        false,
        false,
      ],
      ["job not finished", ["j.state = 'failed', failure_code = 'timeout'"], false, false],
      ["stamp not succeeded", ["s.state = 'failed', refusal_code = 'job_cancelled'"], false, false],
      ["copied, not direct", ["s.product_signed_until = NULL"], false, false],
    ];
    const tables = {
      j: ["compute_jobs", "id = ?1"],
      s: ["compute_pipeline_stamps", "job_id = ?1"],
      d: [
        "datasets",
        "dataset_id = (SELECT dataset_id FROM compute_pipeline_stamps WHERE job_id = ?1)",
      ],
    } as const;
    const expected = { full: [] as number[], recent: [] as number[] };
    for (const [, change, full, recent] of cases) {
      const { job } = await checkedJob(env, []);
      for (const set of change) {
        const [table, where] = tables[set[0] as keyof typeof tables];
        await sql(env, `UPDATE ${table} SET ${set.slice(2)} WHERE ${where}`, job.jobId);
      }
      if (full) expected.full.push(job.stampId);
      if (recent) expected.recent.push(job.stampId);
    }
    const text = derivativeSql(env);
    const found = async (query: string, ...binds: unknown[]) =>
      (
        await env.DB.prepare(query)
          .bind(100, null, ...binds)
          .all<{ id: number; product_signed_until: string | null }>()
      ).results;
    const every = await found(text.directCandidates, 0);
    expect(every.map((s) => s.id)).toEqual(expected.full);
    // The full scan is the rule every other pass uses, for what went direct.
    const ruled = (await found(text.candidates)).filter((s) => s.product_signed_until !== null);
    expect(ruled.map((s) => s.id).sort((a, b) => a - b)).toEqual(expected.full);
    const recent = await found(text.recentDirectCandidates, PIPELINES_ACCOUNT_USERNAME);
    expect(recent.map((s) => s.id)).toEqual(expected.recent);
  }, 60_000);

  test("a stamp the recent passes no longer see is stored by the next full one: held behind a cleanup, its dataset back, ended long ago (MUTATION: look at recent jobs only)", async () => {
    const env = envOf();
    const wrong = (path: string, bytes: Uint8Array) =>
      path.endsWith("t001.json") ? enc('{"i":9}') : bytes;
    const old = async (job: Job) =>
      sql(
        env,
        "UPDATE compute_jobs SET ended_at = datetime('now', '-3 days') WHERE id = ?1",
        job.jobId,
      );
    const long = await checkedJob(env, texts(2));
    await old(long.job);
    const away = await checkedJob(env, texts(2));
    await sql(env, "UPDATE datasets SET visibility = 'private' WHERE dataset_id = ?1", away.job.id);
    // A run whose key a failed row still holds, with objects that are not cleaned yet; then its rerun.
    const failed = await checkedJob(env, texts(2), wrong);
    expect((await directPass(env)).failed).toBe(1);
    await sql(
      env,
      "UPDATE compute_derivatives SET copied = 5 WHERE stamp_id = ?1",
      failed.job.stampId,
    );
    const rerun = await runJob(env, {
      id: failed.job.id,
      rerun: true,
      recipeVersion: CHECKED_VERSION,
      runnerFile: "{}",
      extra: texts(2),
    });
    expect(await directPass(env, FULL)).toMatchObject({ created: 1, restored: 0, stored: 1 });
    expect((await rowOf(env, long.job.stampId))?.state).toBe("stored");
    // The cleanup is done and the dataset is public again, days later.
    await sql(
      env,
      "UPDATE compute_derivatives SET copied = 0 WHERE stamp_id = ?1",
      failed.job.stampId,
    );
    await sql(env, "UPDATE datasets SET visibility = 'public' WHERE dataset_id = ?1", away.job.id);
    await old(away.job);
    await old(rerun.job);
    expect(await directPass(env)).toMatchObject({ examined: 0, stored: 0 });
    expect(await directPass(env, FULL)).toMatchObject({ created: 1, restored: 1, stored: 2 });
    expect((await rowOf(env, away.job.stampId))?.state).toBe("stored");
    expect((await rowOf(env, rerun.job.stampId))?.state).toBe("stored");
  }, 60_000);

  test("the row that has waited longest comes first, one given its turn back before every newer one (MUTATION: rows never worked on first)", async () => {
    const env = envOf();
    const made: number[] = [];
    for (const [created, last] of [
      [5, null],
      [90, 10],
      [120, 60],
      [40, null],
    ] as const) {
      const { job } = await checkedJob(env, texts(2));
      await sync(env, { max_objects: 3 });
      await sql(
        env,
        `UPDATE compute_derivatives SET created_at = datetime('now', '-${created} minutes'), last_attempt_at = ${
          last === null ? "NULL" : `datetime('now', '-${last} minutes')`
        } WHERE stamp_id = ?1`,
        job.stampId,
      );
      made.push(job.stampId);
    }
    const rows = await env.DB.prepare(derivativeSql(env).copyingOf("direct"))
      .bind(10, null)
      .all<{ stamp_id: number }>();
    expect(rows.results.map((row) => made.indexOf(row.stamp_id))).toEqual([2, 3, 1, 0]);
  }, 30_000);

  /** `env`'s database with every query counted as Cloudflare counts it: a statement that runs, or a batch, is one. */
  function countedD1(real: D1Database, during: (text: string) => Promise<void> | void = () => {}) {
    const seen = { d1: 0 };
    const inner = new WeakMap<object, D1PreparedStatement>();
    const wrap = (statement: D1PreparedStatement, text: string): D1PreparedStatement => {
      const ran =
        (how: "run" | "all" | "first" | "raw") =>
        async (...args: never[]) => {
          seen.d1++;
          await during(text);
          return (statement[how] as (...a: never[]) => Promise<unknown>)(...args);
        };
      const wrapped = {
        bind: (...values: unknown[]) => wrap(statement.bind(...values), text),
        run: ran("run"),
        all: ran("all"),
        first: ran("first"),
        raw: ran("raw"),
      } as unknown as D1PreparedStatement;
      inner.set(wrapped, statement);
      return wrapped;
    };
    const DB = {
      prepare: (text: string) => wrap(real.prepare(text), text),
      batch: async (statements: D1PreparedStatement[]) => {
        seen.d1++;
        await during("batch");
        return real.batch(statements.map((one) => inner.get(one) ?? one));
      },
    } as unknown as D1Database;
    return { DB, seen };
  }

  /** A direct pass with every subrequest and D1 query of it counted. */
  async function measuredPass(
    env: Bindings,
    options: DerivativeSyncOptions = {},
    during?: (text: string) => Promise<void> | void,
  ) {
    const counts = { all: 0 };
    const counting = <T extends object>(real: T, names: string[]): T =>
      new Proxy(real, {
        get(target, name) {
          const value = Reflect.get(target, name, target);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (names.includes(String(name))) counts.all++;
            return value.apply(target, args);
          };
        },
      });
    const { DB, seen } = countedD1(env.DB, during);
    const buckets = ["head", "get", "put", "list", "delete"];
    const asked = standin.log.length;
    const r = await syncDerivatives(
      {
        ...env,
        DB,
        COMPUTE_RESULTS: counting(env.COMPUTE_RESULTS as R2Bucket, buckets),
        COMPUTE_RECORDS: counting(env.COMPUTE_RECORDS as R2Bucket, buckets),
        COMPUTE_DERIVATIVES: counting(env.COMPUTE_DERIVATIVES as R2Bucket, buckets),
      },
      { scope: "direct", ...options },
    );
    if (!r.available) throw new Error("the store is dark");
    const all = counts.all + standin.log.length - asked + seen.d1;
    const worst = directPassWorstCase();
    expect([all <= worst.subrequests, seen.d1 <= worst.d1]).toEqual([true, true]);
    return { ...r, all, d1: seen.d1 };
  }

  test("a direct pass is counted at 5,037 subrequests and 247 D1 queries at most, inside its limits and an invocation's (MUTATION: raise a bound)", () => {
    const worst = directPassWorstCase();
    expect(worst).toEqual({ subrequests: 5_037, d1: 247 });
    expect(worst.subrequests).toBeLessThanOrEqual(5_200);
    expect(worst.d1).toBeLessThanOrEqual(340);
    expect(worst.subrequests).toBeLessThan(SUBREQUESTS_PER_INVOCATION);
    expect(worst.d1).toBeLessThan(D1_QUERIES_PER_INVOCATION);
    expect([
      DIRECT_PASS_FILES,
      DIRECT_PASS_ROWS,
      DIRECT_PASS_STAMPS,
      DIRECT_PASS_REQUESTS,
      DIRECT_PASS_RETRIES,
      DIRECT_PASS_GROUPS,
      DIRECT_PASS_WORK_MS,
    ]).toEqual([4_000, 20, 10, 4_200, 300, 40, 150_000]);
  });

  test("a pass with nothing to do asks D1 three times and nothing else, one with work stays inside its counts (MUTATION: count the waiting stamps; resolve checkpoints every time)", async () => {
    const env = envOf();
    const options = { recentStamps: true, countWaiting: false };
    expect(await measuredPass(env, options)).toMatchObject({ all: 3, d1: 3, examined: 0 });
    for (let n = 0; n < 12; n++) await checkedJob(env, texts(3));
    const first = await measuredPass(env, options);
    expect([first.created, first.stored, first.errored]).toEqual([10, 10, 0]);
    const second = await measuredPass(env, options);
    expect([second.created, second.stored]).toEqual([2, 2]);
    expect(await measuredPass(env, options)).toMatchObject({ all: 3, d1: 3 });
  }, 60_000);

  /** Give the runs of these jobs a `stored` checkpoint that waits for the store's decision. */
  const awaitsStored = (env: Bindings, jobs: Job[]) =>
    env.DB.batch(
      jobs.flatMap(({ stampId }) => [
        env.DB.prepare("UPDATE compute_pipeline_stamps SET reports = 1 WHERE id = ?1").bind(
          stampId,
        ),
        env.DB.prepare(
          `INSERT INTO compute_pipeline_progress (stamp_id, checkpoint, passed, failed, skipped, total, reported_at)
           VALUES (?1, 'stored', 0, 0, 0, 1, datetime('now'))
           ON CONFLICT DO UPDATE SET reconciled = 0`,
        ).bind(stampId),
      ]),
    );

  test("the cost of a row, of a checkpoint and of a stamp is what the count says, measured at the bounds of a pass (MUTATION: count any of them lower)", async () => {
    // Ten rows wait and ten stamps are keyed, and all twenty rows are stored: every row costs all it can in D1.
    const env = envOf();
    const jobs: Job[] = [];
    for (let n = 0; n < 20; n++) {
      jobs.push((await checkedJob(env, texts(1))).job);
      if (n === 9) await measuredPass(env, { maxObjects: 3, maxRows: 1 });
    }
    await sql(env, "UPDATE compute_derivatives SET created_at = datetime('now', '-1 hours')");
    await awaitsStored(env, jobs);
    const cost = (use: Partial<DirectPassUse>) =>
      directPassCost({
        ...{ stamps: 0, rows: 0, groups: 0, requests: 0, retries: 0, resolved: 0 },
        ...use,
      });
    const all = await measuredPass(env, { countWaiting: false });
    expect([all.examined, all.created, all.stored]).toEqual([10, 10, DIRECT_PASS_ROWS]);
    // A stamp that is keyed takes 3 of the 6, and the waiting count is a manual pass's.
    expect(all.d1).toBe(
      cost({ stamps: 10, rows: 20, groups: 20, resolved: 20 }).d1 - 3 * all.examined - 1,
    );
    const { requests, retries } = all.work as DirectPassWork;
    expect(all.all).toBeLessThanOrEqual(
      cost({ stamps: 10, rows: 20, groups: 20, requests, retries, resolved: 20 }).subrequests,
    );
    expect((await measuredPass(env)).examined).toBe(0);

    // The dearest stamps: their datasets are deleted between the scan and the insert.
    for (let n = 0; n < DIRECT_PASS_STAMPS; n++) await checkedJob(env, []);
    const gone = await measuredPass(env, { countWaiting: false }, async (text) => {
      if (text !== "batch") return;
      await env.DB.prepare("PRAGMA foreign_keys = OFF").run();
      await env.DB.prepare(
        "DELETE FROM datasets WHERE dataset_id NOT IN (SELECT dataset_id FROM compute_derivatives)",
      ).run();
    });
    expect(gone.derivative_unkeyable).toEqual({ dataset_gone: DIRECT_PASS_STAMPS });
    expect(gone.d1).toBe(cost({ stamps: DIRECT_PASS_STAMPS }).d1 - 1);
  }, 90_000);

  test("stamps that no pass can decide hold no other back: a scan meets each stamp once, in as many passes as it has pages (MUTATION: begin every scan at the first stamp)", async () => {
    const env = envOf();
    const stuck: Job[] = [];
    for (let n = 0; n < 23; n++) stuck.push((await checkedJob(env, [])).job);
    const good = (await checkedJob(env, [])).job;
    // The results bucket answers an error for every read of the stuck jobs, on every pass.
    const results = env.COMPUTE_RESULTS as R2Bucket;
    const broken = new Proxy(results, {
      get(target, name) {
        const value = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (name === "get" && stuck.some((job) => String(args[0]).includes(job.jobId))) {
            throw new Error("the bucket answers an error");
          }
          return value.apply(target, args);
        };
      },
    });
    const world = { ...env, COMPUTE_RESULTS: broken };
    const looks: number[][] = [];
    for (const at of [FULL, RECENT, RECENT]) {
      const r = await directPass(world, at);
      looks.push([r.examined, r.later, r.stored]);
    }
    expect(looks).toEqual([
      [10, 10, 0],
      [10, 10, 0],
      [4, 3, 1],
    ]);
    expect((await rowOf(env, good.stampId))?.state).toBe("stored");
    // The scan is over, and leaves nothing: the next begins with the next hour, at the first stamp again.
    const places = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'compute.derivative.direct_scan'",
    ).first();
    expect(places).toEqual({ n: 0 });
    expect(await directPass(env, FULL)).toMatchObject({ examined: 10, stored: 10 });
  }, 60_000);

  test("a place that cannot be read is no place: the pass is no failure, and the row is replaced by the next full page or gone with the scan (MUTATION: read it unchecked; leave it when the scan ends)", async () => {
    const places = async (env: Bindings) =>
      (
        await env.DB.prepare(
          "SELECT details FROM audit_log WHERE action = 'compute.derivative.direct_scan'",
        ).all<{ details: string | null }>()
      ).results.map((row) => row.details);
    const damaged = async (env: Bindings, details: string | null) => {
      await sql(env, "DELETE FROM audit_log WHERE action = 'compute.derivative.direct_scan'");
      await sql(
        env,
        `INSERT INTO audit_log (action, resource_type, resource_id, details)
         VALUES ('compute.derivative.direct_scan', 'compute_derivative', 'direct-scan', ?1)`,
        details,
      );
    };
    const env = envOf();
    for (const details of ['{"after":', "", null, "{}", "[]", '{"after":"x"}', '{"after":null}']) {
      // A recent pass works as if there were no place, and a scan that finds less than a page deletes the row.
      await checkedJob(env, []);
      await damaged(env, details);
      expect([details, (await directPass(env, RECENT)).stored]).toEqual([details, 1]);
      await directPass(env, FULL);
      expect([details, await places(env)]).toEqual([details, []]);
    }
    // One that finds a whole page puts its own place there.
    for (let n = 0; n < 11; n++) await checkedJob(env, []);
    await damaged(env, '{"after":');
    expect((await directPass(env, FULL)).stored).toBe(10);
    const kept = await places(env);
    expect(kept).toHaveLength(1);
    expect(JSON.parse(kept[0] as string)).toEqual({ after: expect.any(Number) });
    expect((await directPass(env, RECENT)).stored).toBe(1);
    expect(await places(env)).toEqual([]);
  }, 60_000);

  test("a backlog older than the window is worked off a page every pass and not a page an hour, by a manual pass too (MUTATION: forget the place of a scan)", async () => {
    const env = envOf();
    for (let n = 0; n < 35; n++) await checkedJob(env, []);
    await sql(env, "UPDATE compute_jobs SET ended_at = datetime('now', '-9 days')");
    const created: number[] = [];
    for (const at of [RECENT, FULL, RECENT]) created.push((await directPass(env, at)).created);
    created.push((await sync(env, { pass: "direct" })).created as number);
    for (const at of [RECENT, RECENT]) created.push((await directPass(env, at)).created);
    expect(created).toEqual([0, 10, 10, 10, 5, 0]);
    // A pass that runs out of time looks no further, and the next goes on from the stamp it had reached.
    const late = envOf();
    const made: Job[] = [];
    for (let n = 0; n < 3; n++) made.push((await checkedJob(late, texts(2))).job);
    await sql(late, "UPDATE compute_jobs SET ended_at = datetime('now', '-9 days')");
    const now = Date.now();
    const cut = await measuredPass(late, {}, (text) => {
      if (text === "batch") setSystemTime(new Date(now + DIRECT_PASS_WORK_MS));
    });
    setSystemTime();
    expect([cut.examined, cut.created]).toEqual([1, 1]);
    const next = await directPass(late, RECENT);
    expect([next.examined, next.created, next.stored]).toEqual([2, 2, 3]);
  }, 90_000);

  test("a pass that could not look at its work is recorded as failed, with a line of what it did; one that met a bad product is not (MUTATION: resolve all the same; drop the line)", async () => {
    const env = envOf();
    const runs: [
      name: string,
      over: Partial<Bindings>,
      breaks: RegExp | null,
      line: RegExp | null,
      said: string,
    ][] = [
      ["no records bucket", { COMPUTE_RECORDS: undefined }, null, null, "store_unconfigured"],
      [
        "no public store",
        { S3_BUCKET: undefined },
        null,
        /created=0 .* later=2 /,
        "store_unconfigured",
      ],
      ["the rows", {}, /AS list_sha256/, /created=3 .* stored=0 .*errored=1/, "rows"],
      [
        "the stamps",
        {},
        /\) j CROSS JOIN compute_pipeline_stamps s/,
        /examined=0 .* stored=3 .*errored=1/,
        "stamps",
      ],
      ["the place of the scan", {}, /direct-scan/, /stored=2 .*errored=1/, "scan_place"],
    ];
    const record = async (over: Partial<Bindings>, breaks: RegExp | null) => {
      await sql(env, "DELETE FROM job_heartbeats");
      const DB = new Proxy(env.DB, {
        get(target, name) {
          if (name !== "prepare") return Reflect.get(target, name, target).bind(target);
          return (text: string) => {
            if (breaks?.test(text)) throw new Error("D1 answers an error");
            return target.prepare(text);
          };
        },
      });
      const lines: string[] = [];
      const spies = [spyOn(console, "error"), spyOn(console, "log")].map((spy) =>
        spy.mockImplementation((...args: unknown[]) => void lines.push(args.join(" "))),
      );
      const work: Promise<unknown>[] = [];
      try {
        await worker.scheduled(
          { cron: DIRECT_STORE_CRON, scheduledTime: RECENT.getTime() } as ScheduledEvent,
          { ...env, ...PRODUCTION, DB, ...over },
          { waitUntil: (p: Promise<unknown>) => work.push(p) } as unknown as ExecutionContext,
        );
        await Promise.all(work);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const beat = await env.DB.prepare(
        "SELECT last_outcome, last_error FROM job_heartbeats WHERE job_id = 'compute-direct-store'",
      ).first();
      return { beat, lines };
    };
    productionNetwork();
    for (const [name, over, breaks, line, said] of runs) {
      await checkedJob(env, texts(1));
      const { beat, lines } = await record(over, breaks);
      expect([name, beat]).toEqual([
        name,
        { last_outcome: "failed", last_error: "DirectPassFailed" },
      ]);
      expect(lines.at(-1)).toBe(
        `[compute-direct-store] pass failed: DirectPassFailed: not done: ${said}`,
      );
      const done = lines.filter((l) => l.startsWith("[compute-derivatives] pass=direct "));
      expect([name, done.length]).toEqual([name, line === null ? 0 : 1]);
      if (line !== null) expect(done[0]).toMatch(line);
    }
    // A product that cannot be read is counted, and the pass is ok.
    await sql(env, "DELETE FROM compute_derivatives");
    standin.failWith({ op: "GetObject", keyIncludes: "t000.json", status: 503, times: 50 });
    await checkedJob(env, texts(1));
    const { beat, lines } = await record({}, null);
    expect(beat).toEqual({ last_outcome: "ok", last_error: null });
    expect(lines.some((l) => /pass=direct .* errored=[1-9]/.test(l))).toBe(true);
  }, 60_000);

  test("the window of recent jobs is exact for both forms of time, whatever the hour (MUTATION: compare the two forms as one text)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, []);
    await sql(
      env,
      "UPDATE compute_pipeline_stamps SET product_signed_until = '2020-01-01 00:00:00'",
    );
    const text = derivativeSql(env).recentDirectCandidates;
    const seen: [string, number, string][] = [];
    const wanted: [string, number, string][] = [];
    for (const now of ["2026-12-26 03:12:00", "2026-12-26 06:00:00", "2026-12-26 23:57:00"]) {
      const query = env.DB.prepare(text.replaceAll("'now'", `'${now}'`)).bind(
        10,
        null,
        PIPELINES_ACCOUNT_USERNAME,
      );
      for (const minutes of [1, 200, 359, 361, 500, 1_439, 2_000]) {
        const at = new Date(Date.parse(`${now.replace(" ", "T")}Z`) - minutes * 60_000);
        const iso = `${at.toISOString().slice(0, 19)}Z`;
        for (const ended of [iso, iso.replace("T", " ").replace("Z", "")]) {
          await sql(env, "UPDATE compute_jobs SET ended_at = ?1 WHERE id = ?2", ended, job.jobId);
          if ((await query.all()).results.length > 0) seen.push([now, minutes, ended]);
          if (minutes < 360) wanted.push([now, minutes, ended]);
        }
      }
    }
    expect(seen).toEqual(wanted);
  }, 30_000);

  test("a product of more than 4,000 files is verified in groups over two passes, each inside its counts, its failed requests sent again within the allowance (MUTATION: drop the bound on files; take retries from nowhere)", async () => {
    const env = envOf();
    const { job, files } = await checkedJob(env, texts(4_100));
    for (let i = 0; i < 40; i++) {
      const name = `t${String(i * 90).padStart(3, "0")}.json`;
      standin.failWith({ op: "GetObject", keyIncludes: name, status: 503 });
    }
    const flight = watchingRequests(0);
    const first = await measuredPass(env);
    globalThis.fetch = ORIGINAL_FETCH;
    expect(flight.most).toBeLessThanOrEqual(5);
    const units = Math.ceil((2 * Math.ceil(files.size / 1000)) / 4);
    expect([first.verified, first.stored, first.errored]).toEqual([
      DIRECT_PASS_FILES - units,
      0,
      0,
    ]);
    expect(first.work?.retries).toBeGreaterThan(30);
    // The files' own requests: one each, two for the binary and the runner file, and two listings
    // of each 1,000.
    expect(first.work?.requests).toBe(first.verified + 2 + 2 * Math.ceil(files.size / 1000));
    expect((await measuredPass(env)).stored).toBe(1);
    expect(await stateOf(env, job)).toMatchObject({ state: "stored", copied: files.size });
  }, 120_000);

  test("a pass stops at its requests, its groups and its time, and goes on from there in the next (MUTATION: drop any of the three)", async () => {
    // Files that take two requests each: no digest is signed, so each is asked for and read.
    const env = envOf();
    const extra = Array.from(
      { length: 2_200 },
      (_, i) => [`b${String(i).padStart(4, "0")}.bin`, enc(`${i}`)] as [string, Uint8Array],
    );
    const { job, files } = await runJob(env, { extra });
    standin.log.length = 0;
    const r = await measuredPass(env);
    expect(r.work?.requests).toBeLessThanOrEqual(DIRECT_PASS_REQUESTS);
    expect([r.verified, r.stored, r.errored]).toEqual([
      (DIRECT_PASS_REQUESTS - 2 * Math.ceil(files.size / 1000)) / 2,
      0,
      0,
    ]);
    expect((await measuredPass(env)).stored).toBe(1);
    expect((await rowOf(env, job.stampId))?.state).toBe("stored");

    for (const bound of ["groups", "time"]) {
      const jobs = [await checkedJob(env, texts(2)), await checkedJob(env, texts(2))];
      const now = Date.now();
      // One file of the first row takes the pass's whole working time.
      if (bound === "time") {
        watchingRequests(0, (key) => {
          if (key.endsWith("t001.json")) setSystemTime(new Date(now + DIRECT_PASS_WORK_MS));
        });
      }
      const some = await measuredPass(env, bound === "groups" ? { maxGroups: 1 } : {});
      globalThis.fetch = ORIGINAL_FETCH;
      setSystemTime();
      expect([bound, some.created, some.stored]).toEqual([bound, 2, 1]);
      await measuredPass(env);
      const done = await Promise.all(jobs.map((j) => rowOf(env, j.job.stampId)));
      expect(done.map((row) => row?.state)).toEqual(["stored", "stored"]);
    }
  }, 120_000);

  test("two passes at once make one row, count each file once and store the product once (MUTATION: advance without the count that was read)", async () => {
    const env = envOf();
    const { job, files } = await checkedJob(env, texts(600));
    watchingRequests(1);
    const both = await Promise.all([directPass(env), directPass(env), sync(env)]);
    globalThis.fetch = ORIGINAL_FETCH;
    expect(both.map((r) => r.errored)).toEqual([0, 0, 0]);
    expect(both.reduce((sum, r) => sum + (r.created ?? 0), 0)).toBe(1);
    for (let pass = 0; pass < 4; pass++) await directPass(env);
    expect(await states(env)).toEqual([
      { stamp_id: job.stampId, state: "stored", copied: files.size, direct: 1 },
    ]);
  }, 60_000);

  test("a dataset that stops being eligible after its product was keyed is not stored by the pass, and is once it qualifies again (MUTATION: drop the rule from the store)", async () => {
    const env = envOf();
    const { job, files } = await checkedJob(env, texts(4));
    expect((await directPass({ ...env })).stored).toBe(1);
    const other = await checkedJob(env, texts(4));
    await syncDerivatives(env, { scope: "direct", maxObjects: 3 });
    await sql(
      env,
      "UPDATE datasets SET visibility = 'private' WHERE dataset_id = ?1",
      other.job.id,
    );
    for (let pass = 0; pass < 2; pass++) expect((await directPass(env, FULL)).stored).toBe(0);
    expect(await stateOf(env, other.job)).toMatchObject({ state: "copying", copied: files.size });
    await sql(env, "UPDATE datasets SET visibility = 'public' WHERE dataset_id = ?1", other.job.id);
    expect((await directPass(env)).stored).toBe(1);
    expect((await rowOf(env, job.stampId))?.state).toBe("stored");
  }, 30_000);

  test("a manual direct pass answers what it took and never expires or sweeps; the log says it without a count it did not make (MUTATION: run the plain sync)", async () => {
    const env = envOf();
    const { files } = await checkedJob(env, texts(3));
    const copied = await runJob(envOf(OFF), { wait: true });
    const r = (await sync(env, { pass: "direct" })) as Record<string, number>;
    expect(r).toMatchObject({ stored: 1, verified: files.size, retries: 0, expired: 0 });
    expect(r.text_bytes).toBeGreaterThan(0);
    expect(r.read_bytes).toBeGreaterThan(r.text_bytes as number);
    expect(r.requests).toBe(files.size + 2 + 2);
    expect(r.elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(await rowOf(env, copied.job.stampId)).toBeNull();
    const plain = (await sync(env)) as Record<string, number>;
    expect(plain.elapsed_ms).toBeUndefined();
    const { job } = await checkedJob(env, texts(1));
    // A product whose addresses have not expired: a manual pass counts it, the trigger's does not look for it.
    await runJob(env, { wait: true });
    expect(await sync(env, { pass: "direct", max_objects: 3 })).toMatchObject({
      awaiting_addresses: 1,
    });
    expect((await directPass(env)).awaiting_addresses).toBe(0);
    await checkedJob(env, texts(1));
    const line = derivativesLogLine(await directPass(env), "direct");
    expect(line?.level).toBe("log");
    expect(line?.line).toMatch(
      /^\[compute-derivatives\] pass=direct .*stored=1 .* requests=\d+ retries=0 /,
    );
    expect(line?.line).not.toContain("awaiting_addresses");
    expect(line?.line).not.toContain(job.id);
  }, 30_000);

  // --- The age alarm (services/direct-store-age.ts) ---

  /** The look in exact production, with the lines it logged and the word it failed with. */
  async function ageLook(env: Bindings, over: Partial<Bindings> = {}) {
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((line: string) => void lines.push(line));
    try {
      const age = await runDirectStoreAgeCron({ ...env, ...PRODUCTION, ...over });
      return { age, failed: null, lines };
    } catch (err) {
      return { age: null, failed: (err as Error).name, lines };
    } finally {
      spy.mockRestore();
    }
  }
  const endedAgo = (job: Job, hours: number) =>
    sql(
      job.env,
      `UPDATE compute_jobs SET ended_at = datetime('now', '-${hours} hours') WHERE id = ?1`,
      job.jobId,
    );
  /** Make the runs of `job`'s image the policy's current release. */
  const releaseOf = async (job: Job) => {
    const { image_digest } = (await job.env.DB.prepare(
      "SELECT image_digest FROM compute_jobs WHERE id = ?1",
    )
      .bind(job.jobId)
      .first<{ image_digest: string }>()) as { image_digest: string };
    const pipelines = { release: { images: { cuda: { digest: image_digest } } } };
    await sql(
      job.env,
      "INSERT INTO compute_policy (policy_json, set_by) VALUES (?1, ?2)",
      JSON.stringify({ ...DEFAULT_COMPUTE_POLICY, pipelines }),
      users.owner,
    );
  };
  const image = (job: Job, digit: string) =>
    sql(
      job.env,
      "UPDATE compute_jobs SET image_digest = ?1 WHERE id = ?2",
      `sha256:${digit.repeat(64)}`,
      job.jobId,
    );
  const versionOf = (job: Job, version: string) =>
    sql(
      job.env,
      "UPDATE compute_pipeline_stamps SET recipe_version = ?1 WHERE id = ?2",
      version,
      job.stampId,
    );

  test("a direct product is said at 3 days and fails the look at 7, and with the storing switch off it is said and nothing fails (MUTATION: move either bound; fail whatever the switch)", async () => {
    const env = envOf();
    const { job } = await checkedJob(env, texts(1));
    for (const [hours, off, days, failed] of [
      [71, false, null, null],
      [73, false, 3, null],
      [167, false, 6, null],
      [169, false, 7, "DirectProductsWaiting"],
      [71, true, null, null],
      [73, true, 3, null],
      [24 * 40, true, 40, null],
    ] as const) {
      await endedAgo(job, hours);
      const look = await ageLook(env, off ? { COMPUTE_DERIVATIVES_CRON: undefined } : {});
      expect([hours, off, look.failed]).toEqual([hours, off, failed]);
      expect(look.lines).toEqual(
        days === null
          ? []
          : [
              `[direct-store-age] storing=${off ? "off" : "on"} unkeyed=1 copying=0 oldest_days=${days} oldest_dataset=${job.id} oldest_stamp=${job.stampId} ineligible=0 superseded=0 copied=0 lost=0`,
            ],
      );
      expect(look.age?.oldest_days ?? null).toBe(failed === null ? days : null);
    }
  }, 30_000);

  test("the look runs in exact production only, and elsewhere reads nothing (MUTATION: drop the fence)", async () => {
    const untouched = new Proxy({} as D1Database, {
      get() {
        throw new Error("the database was used");
      },
    });
    for (const ENVIRONMENT of ["development", "staging", undefined]) {
      const env = { ...envOf(), ...PRODUCTION, ENVIRONMENT, DB: untouched };
      expect(await runDirectStoreAgeCron(env)).toBeNull();
    }
  });

  test("the look sees what the storing passes pass over, and counts apart what may not be stored (MUTATION: drop any term)", async () => {
    const env = envOf();
    type Count = "unkeyed" | "copying" | "ineligible" | "superseded" | "copied" | null;
    const cases: [name: string, change: string | null, kind: Count][] = [
      ["a stamp nobody keyed", null, "unkeyed"],
      [
        "a job whose addresses never expired",
        "s.product_signed_until = '2999-01-01 00:00:00'",
        "unkeyed",
      ],
      ["a dataset that does not qualify", "d.visibility = 'private'", "ineligible"],
      ["a product that was not direct", "s.product_signed_until = NULL", "copied"],
      ["a skip", "s.derivative_skip = 'duplicate_key', derivative_skip_at = datetime('now')", null],
      ["a failed stamp", "s.state = 'failed', refusal_code = 'job_cancelled'", null],
      ["a failed job", "j.state = 'failed', failure_code = 'timeout'", null],
      ["a swept folder", "s.product_swept_at = datetime('now')", null],
      [
        "a runner's own clock",
        "j.ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-5 days')",
        "unkeyed",
      ],
      ["an end in the future, made today", "j.ended_at = '2999-01-01T00:00:00Z'", null],
      [
        "an end in the future, made long ago",
        "j.ended_at = '2999-01-01T00:00:00Z', created_at = datetime('now', '-9 days')",
        "unkeyed",
      ],
      [
        "an end a little ahead of this clock",
        "j.ended_at = datetime('now', '+30 minutes'), created_at = datetime('now', '-9 days')",
        null,
      ],
      [
        "a runner's own clock, two days ago",
        "j.ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-2 days')",
        null,
      ],
      // Last, because the stamp sync of another job would resolve it.
      ["a finished job whose stamp was never resolved", "s.state = 'dispatched'", "unkeyed"],
    ];
    const tables = {
      j: ["compute_jobs", "id = ?1"],
      s: ["compute_pipeline_stamps", "job_id = ?1"],
      d: [
        "datasets",
        "dataset_id = (SELECT dataset_id FROM compute_pipeline_stamps WHERE job_id = ?1)",
      ],
    } as const;
    const wanted = { unkeyed: 0, copying: 0, ineligible: 0, superseded: 0, copied: 0, lost: 0 };
    const check = async (name: string) => {
      const { age } = await ageLook(env, { COMPUTE_DERIVATIVES_CRON: undefined });
      const { unkeyed, copying, ineligible, superseded, copied, lost } = age as StoreAge;
      const counts = { unkeyed, copying, ineligible, superseded, copied, lost };
      expect([name, counts]).toEqual([name, wanted]);
    };
    // A row that is copying counts from the end of its job, whenever it was made; one dated to end does not wait.
    for (const [name, days, change, kind] of [
      ["a row without progress", 9, "created_at = datetime('now')", "copying"],
      ["a row of a job that ended today", 1, "created_at = datetime('now', '-9 days')", null],
      ["a row dated to expire", 9, "expires_at = datetime('now')", null],
    ] as const) {
      const { job } = await checkedJob(env, texts(4));
      await syncDerivatives(env, {
        scope: "direct",
        maxStamps: 1,
        maxObjects: 3,
        datasets: [job.id],
      });
      expect((await rowOf(env, job.stampId))?.state).toBe("copying");
      await endedAgo(job, 24 * days);
      await sql(env, `UPDATE compute_derivatives SET ${change} WHERE stamp_id = ?1`, job.stampId);
      if (kind !== null) wanted[kind]++;
      await check(name);
    }
    for (const [name, change, kind] of cases) {
      const { job } = await checkedJob(env, []);
      await endedAgo(job, 24 * 5);
      if (change !== null) {
        const [table, where] = tables[change[0] as keyof typeof tables];
        await sql(env, `UPDATE ${table} SET ${change.slice(2)} WHERE ${where}`, job.jobId);
      }
      if (kind !== null) wanted[kind]++;
      await check(name);
    }
  }, 60_000);

  test("a superseded version raises no alarm, the current one does, and a release with no run yet quiets nothing (MUTATION: drop the superseded kind; call every version superseded)", async () => {
    const env = envOf();
    const made: Job[] = [];
    for (const [version, digit] of [
      ["1.0.0-b8", "a"],
      ["1.0.0-b9", "b"],
    ] as const) {
      const { job } = await checkedJob(env, []);
      await versionOf(job, version);
      await image(job, digit);
      await endedAgo(job, 24 * 10);
      made.push(job);
    }
    const [older, newer] = made as [Job, Job];
    // No release in the policy, and then one from whose image no run was made: both still count.
    expect((await ageLook(env)).failed).toBe("DirectProductsWaiting");
    await image(newer, "c");
    await releaseOf(newer);
    await image(newer, "b");
    expect((await ageLook(env)).lines[0]).toContain("unkeyed=2 ");
    await releaseOf(newer);
    expect(await ageLook(env)).toMatchObject({
      failed: "DirectProductsWaiting",
      lines: [
        expect.stringContaining(
          `unkeyed=1 copying=0 oldest_days=10 oldest_dataset=${newer.id} oldest_stamp=${newer.stampId} ineligible=0 superseded=1`,
        ),
      ],
    });
    // The current one was stored: the older one alone is silent.
    await sql(
      env,
      "UPDATE compute_pipeline_stamps SET product_swept_at = datetime('now') WHERE id = ?1",
      newer.stampId,
    );
    expect(await ageLook(env)).toMatchObject({ failed: null, lines: [], age: { superseded: 1 } });
    expect(older.stampId).toBeLessThan(newer.stampId);
  }, 30_000);

  test("only a run of the release's own image supersedes a version: a canary's run never does, nor a policy with no release (MUTATION: let a candidate's run decide; count the candidate's own version as superseded)", async () => {
    const env = envOf();
    const made: Job[] = [];
    for (const [version, digit] of [
      ["1.0.0-b8", "a"],
      ["1.0.0-b9", "b"],
    ] as const) {
      const { job } = await checkedJob(env, []);
      await versionOf(job, version);
      await image(job, digit);
      await endedAgo(job, 24 * 10);
      made.push(job);
    }
    const digest = (digit: string) => ({ digest: `sha256:${digit.repeat(64)}` });
    const seen: [string, number, number][] = [];
    for (const [name, release, candidate] of [
      ["b8 rebuilt under an image with no run, one canary of b9", "c", "b"],
      ["no release, one canary of b9", null, "b"],
      ["b8 released, one canary of b9", "a", "b"],
      ["b8 released, no canary", "a", null],
    ] as const) {
      const pipelines = {
        ...(release === null ? {} : { release: { images: { cuda: digest(release) } } }),
        ...(candidate === null ? {} : { canary: { candidate: digest(candidate) } }),
      };
      await sql(
        env,
        "INSERT INTO compute_policy (policy_json, set_by) VALUES (?1, ?2)",
        JSON.stringify({ ...DEFAULT_COMPUTE_POLICY, pipelines }),
        users.owner,
      );
      const { age, failed } = await ageLook(env, { COMPUTE_DERIVATIVES_CRON: undefined });
      expect(failed).toBeNull();
      seen.push([name, age?.unkeyed ?? -1, age?.superseded ?? -1]);
    }
    expect(seen).toEqual([
      ["b8 rebuilt under an image with no run, one canary of b9", 2, 0],
      ["no release, one canary of b9", 2, 0],
      ["b8 released, one canary of b9", 2, 0],
      ["b8 released, no canary", 1, 1],
    ]);
  }, 30_000);

  test("the oldest is named, a row started again has the age of its new run, and storing is on only where it runs (MUTATION: name the newest; age by the row; say on by the switch alone)", async () => {
    const env = envOf();
    const [young, old] = [await checkedJob(env, []), await checkedJob(env, [])];
    await endedAgo(young.job, 24 * 4);
    await endedAgo(old.job, 24 * 5);
    expect((await ageLook(env)).age).toMatchObject({
      unkeyed: 2,
      oldest_days: 5,
      oldest_dataset: old.job.id,
      oldest_stamp: old.job.stampId,
    });
    const on = async (over: Partial<Bindings>) =>
      (await readStoreAge({ ...env, ...PRODUCTION, ...over })).storing;
    expect([
      await on({}),
      await on({ ENVIRONMENT: "development" }),
      await on({ MAINTENANCE_MODE: "read-only" }),
      await on({ COMPUTE_DERIVATIVES_CRON: undefined }),
    ]).toEqual([true, false, false, false]);

    // A row that failed long ago is started again by a rerun that ended a day ago: a new life, and a new age.
    const wrong = (path: string, bytes: Uint8Array) =>
      path.endsWith("t001.json") ? enc('{"i":9}') : bytes;
    const failed = await checkedJob(env, texts(2), wrong);
    await endedAgo(failed.job, 24 * 5);
    await syncDerivatives(env, { scope: "direct", datasets: [failed.job.id] });
    expect((await rowOf(env, failed.job.stampId))?.state).toBe("failed");
    const rerun = await runJob(env, {
      id: failed.job.id,
      rerun: true,
      recipeVersion: CHECKED_VERSION,
      runnerFile: "{}",
      extra: texts(2),
    });
    await syncDerivatives(env, { scope: "direct", maxObjects: 3, datasets: [failed.job.id] });
    expect((await rowOf(env, rerun.job.stampId))?.state).toBe("copying");
    for (const [hours, copying] of [
      [24, 0],
      [24 * 4, 1],
    ] as const) {
      await endedAgo(rerun.job, hours);
      expect((await ageLook(env)).age).toMatchObject({ unkeyed: 2, copying });
    }
  }, 30_000);

  test("a product whose results expired before it was stored is counted as lost, a stamp and a row alike, for 30 days (MUTATION: drop either part; count whatever the age)", async () => {
    const env = envOf();
    const lost = async () => (await readStoreAge(env)).lost;
    const emptied = async (job: Job) => {
      const keys = await keysOf(fx.harness.results, `jobs/${job.jobId}/`);
      await fx.harness.results.delete(keys);
    };
    const stamp = (await checkedJob(env, [])).job;
    await endedAgo(stamp, 24 * 31);
    expect((await ageLook(env)).failed).toBe("DirectProductsWaiting");
    await emptied(stamp);
    await syncDerivatives(env, { scope: "direct" });
    expect(await ageLook(env)).toMatchObject({ failed: null, lines: [], age: { lost: 1 } });
    // A copied row, half done when its results went.
    const copied = (await runJob(envOf(OFF), { wait: true })).job;
    await syncDerivatives(env, { scope: "copied", maxObjects: 3 });
    await endedAgo(copied, 24 * 31);
    await emptied(copied);
    await syncDerivatives(env, { scope: "copied" });
    expect((await rowOf(env, copied.stampId))?.failure).toBe("source_missing");
    expect(await lost()).toBe(2);
    // Files that are gone from a young job are a fault, not an expiry.
    await endedAgo(copied, 24 * 5);
    expect(await lost()).toBe(1);
    await sql(
      env,
      "UPDATE compute_pipeline_stamps SET derivative_skip_at = datetime('now', '-31 days') WHERE id = ?1",
      stamp.stampId,
    );
    await endedAgo(stamp, 24 * 70);
    expect(await lost()).toBe(0);
  }, 30_000);

  test("on the day the switch goes on over an old backlog the look fails until the passes have caught up (MUTATION: age by the row)", async () => {
    const env = envOf();
    for (let n = 0; n < 12; n++) await endedAgo((await checkedJob(env, [])).job, 24 * 12);
    const off = await ageLook(env, { COMPUTE_DERIVATIVES_CRON: undefined });
    expect([off.failed, off.age?.unkeyed]).toEqual([null, 12]);
    expect((await ageLook(env)).failed).toBe("DirectProductsWaiting");
    await directPass(env, FULL);
    expect((await ageLook(env)).failed).toBe("DirectProductsWaiting");
    await directPass(env, RECENT);
    expect(await ageLook(env)).toMatchObject({ failed: null, lines: [] });
  }, 30_000);

  test("a backlog of copied products, of the current version and an older one, raises nothing (MUTATION: count copied products as waiting)", async () => {
    const env = envOf(OFF);
    const made: Job[] = [];
    for (const [version, digit] of [
      ["1.0.0-b6", "a"],
      ["1.0.0-b6", "a"],
      ["1.0.0-b7", "b"],
    ] as const) {
      const { job } = await runJob(env, { wait: true });
      await versionOf(job, version);
      await image(job, digit);
      await endedAgo(job, 24 * 20);
      made.push(job);
    }
    await releaseOf(made[2] as Job);
    expect(await ageLook(env)).toEqual({
      failed: null,
      lines: [],
      age: {
        storing: true,
        unkeyed: 0,
        copying: 0,
        oldest_days: null,
        oldest_dataset: null,
        oldest_stamp: null,
        ineligible: 0,
        superseded: 2,
        copied: 1,
        lost: 0,
      },
    });
  }, 30_000);
});

describe("the three readers read a direct job where its product went (card D2 decision 22)", () => {
  test("readFinishedRecord: the stamp of a direct job succeeds from the public bucket, never outputs_missing", async () => {
    const env = envOf();
    const { job } = await runJob(env);
    const stamp = await env.DB.prepare("SELECT state FROM compute_pipeline_stamps WHERE id = ?1")
      .bind(job.stampId)
      .first<{ state: string }>();
    expect(stamp).toEqual({ state: "succeeded" });
    expect(await keysOf(fx.harness.results, `jobs/${job.jobId}/outputs/`)).toEqual([]);
  });

  test("readInputStores: a version 3 direct job's per-store file is read from the public bucket", async () => {
    const env = envOf();
    const { job, files } = await runJob(env, { v3: true });
    const record = JSON.parse(new TextDecoder().decode(files.get(WANTED.record) as Uint8Array));
    const block = record.extensions.nemar.input;
    const product = await readJobProduct(env, job.jobId);
    const read = await readInputStores(fx.harness.results, FLOOR, job.jobId, block, undefined, {
      product,
      stores: env,
    });
    expect(read.kind).toBe("ok");
    // Without the product the results bucket is asked, and holds nothing.
    expect((await readInputStores(fx.harness.results, FLOOR, job.jobId, block)).kind).toBe(
      "refused",
    );
    // And the store keys it.
    expect((await sync(env)).stored).toBe(1);
  });

  test("readOutput: the run's reconciliation reads a direct job's table from the public bucket", async () => {
    const env = envOf();
    const { job } = await runJob(env);
    const run = await env.DB.prepare("SELECT outcome FROM compute_pipeline_stamps WHERE id = ?1")
      .bind(job.stampId)
      .first<{ outcome: string | null }>();
    expect(run?.outcome).not.toBe("table_missing");
    expect(run?.outcome).not.toBeNull();
  });
});
