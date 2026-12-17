/** CI TIER: integration. Spawns the CLI against real admin routes served on loopback. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putPolicy } from "../backend/src/services/compute-policy";
import {
  COMPUTE_KEYS,
  type ComputeWho,
  makeComputeApp,
  seedComputeUsers,
} from "../backend/test/helpers/compute-app";
import {
  COMPUTE_RESET_BUDGET_MS,
  type ComputeHarness,
  startComputeHarness,
} from "../backend/test/helpers/compute-harness";
import { DEFAULT_COMPUTE_POLICY } from "../shared/contract/compute";
import vectors from "../shared/contract/pipeline-manifest-vectors.v1.json";
import {
  FIRST_PARTY_IMAGE_REPOSITORY,
  releaseObjectKey,
} from "../shared/contract/pipeline-release";

const root = join(import.meta.dir, "..");
const print = join(import.meta.dir, "fixtures", "pipeline-release", "v0.1.12-cuda.print.txt");
const hex = "a".repeat(64);
const digest = `sha256:${hex}`;
const image = `${FIRST_PARTY_IMAGE_REPOSITORY}@${digest}`;
const admit = ["admit", "--image", image, "--print", print, "--release", "0.1.12"];
const dryRun = "Nothing was written; --apply writes it.";
const engine = "eegprep@0.6.0+67ee52f33b7566f96b15b3549a1a0949cf9f1e51";
const sif = `sha256:${"b".repeat(64)}`;
const sifRef = `oras://ghcr.io/nemarorg/nemar-python-sif@${sif}`;
const placement =
  "Place this image on every runner host and confirm the runner doctor shows its signature before a canary or a promote (owner step O7).";
let h: ComputeHarness;
let configDir: string;
const handle = makeComputeApp();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (req) => handle(req, h.env({ ENVIRONMENT: "test" })),
});

beforeAll(async () => {
  h = await startComputeHarness();
}, 120_000);
afterAll(async () => {
  server.stop(true);
  await h?.dispose();
}, 30_000);
beforeEach(async () => {
  await h.reset();
  await seedComputeUsers(h.db);
  configDir = mkdtempSync(join(tmpdir(), "release-cli-"));
}, COMPUTE_RESET_BUDGET_MS);
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

async function run(args: string[], who: ComputeWho = "owner") {
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      activeAccount: "release",
      accounts: { release: { apiKey: COMPUTE_KEYS[who] } },
    }),
  );
  const proc = Bun.spawn({
    cmd: [process.execPath, "run", join(root, "src", "index.ts"), "admin", "compute", ...args],
    cwd: root,
    env: {
      NEMAR_CONFIG_DIR: configDir,
      TEST_API_URL: `http://127.0.0.1:${server.port}`,
      NEMAR_NO_UPDATE_CHECK: "1",
      NO_COLOR: "1",
      TMPDIR: configDir,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

test("release CLI previews admission and promotion, then reports committed policy versions", async () => {
  const dry = await run(["release", ...admit]);
  expect(dry.exitCode, dry.stderr).toBe(0);
  for (const recipe of ["nemar-floor", "nemar-ica"]) {
    expect(dry.stdout).toContain(`${recipe} 1.0.0-b6 (${engine})`);
  }
  expect(dry.stdout).toContain(dryRun);
  expect(await h.records.head(releaseObjectKey(digest))).toBeNull();

  const created = await run(["release", ...admit, "--apply"]);
  expect(created.exitCode, created.stderr).toBe(0);
  expect(created.stdout).toContain(digest);
  expect(created.stdout).toContain("Release object created.");
  const preview = await run(["release", "promote", digest]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  const json = await run(["release", "promote", digest, "--json"]);
  expect(json.exitCode, json.stderr).toBe(0);
  expect(json.stderr).toContain(dryRun);
  const { diff } = JSON.parse(json.stdout);
  const printed = diff.classification.map(
    ({ recipe, change, class: kind }: { recipe: string; change: string; class: string }) =>
      `${recipe}: ${change} changed (${kind})`,
  );
  expect(printed).toContain("nemar-floor: version changed (provider)");
  expect(preview.stdout.split("\n").filter((line) => line.includes(" changed ("))).toEqual(printed);
  expect(preview.stdout).toContain(`${hex}.sif`);
  expect(preview.stdout).toContain(placement);
  expect(preview.stdout).toContain(dryRun);

  const promoted = await run(["release", "promote", digest, "--apply", "--accept"]);
  expect(promoted.exitCode, promoted.stderr).toBe(0);
  expect(promoted.stdout).toContain("Compute policy version 1 set.");

  const oldPolicy = join(configDir, "policy.json");
  const cleared = await run(["release", "clear", "--json"]);
  expect(cleared.exitCode, cleared.stderr).toBe(0);
  writeFileSync(oldPolicy, JSON.stringify(JSON.parse(cleared.stdout).policy));
  const refused = await run(["policy", "set", "--file", oldPolicy]);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toContain(
    "This file changes the pipeline release; move it with nemar admin compute release, and set the policy from a file that carries the current release (nemar admin compute policy show --json).",
  );

  const applied = await run(["release", "clear", "--apply"]);
  expect(applied.exitCode, applied.stderr).toBe(0);
  expect(applied.stdout).toContain("Compute policy version 2 set.");
  const again = await run(["release", "clear", "--apply"]);
  expect(again.exitCode).toBe(1);
  expect(again.stderr).toContain("The policy has no release pointer to clear.");
}, 30_000);

test("release show prints image placement and strips terminal escapes from bucket text", async () => {
  const path = join(configDir, "terminal.print.txt");
  const doc = JSON.parse(await Bun.file(print).text());
  for (const entries of [doc.recipes, doc.inputs, doc.checkpoints]) {
    entries["\u001b[31mclean"] = entries["nemar-floor"];
  }
  writeFileSync(path, JSON.stringify(doc));
  const admitted = await run([
    "release",
    "admit",
    "--image",
    image,
    "--print",
    path,
    "--release",
    "0.1.12",
    "--apply",
  ]);
  expect(admitted.exitCode, admitted.stderr).toBe(0);
  const shown = await run(["release", "show", digest], "admin");
  expect(shown.exitCode, shown.stderr).toBe(0);
  expect(shown.stdout).toContain("clean 1.0.0-b6");
  expect(shown.stdout).toContain("Verification: verified");
  expect(shown.stdout).not.toContain("[31m");
  expect(shown.stdout).toContain(`${hex}.sif`);
  expect(shown.stdout).toContain(placement);
}, 15_000);

test("release CLI prints the invalid manifest field on stderr", async () => {
  const path = join(configDir, "invalid.print.txt");
  writeFileSync(
    path,
    JSON.stringify({ ...JSON.parse(await Bun.file(print).text()), flavor: "gpu" }),
  );
  const result = await run(["release", ...admit, "--print", path, "--apply"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("The image's manifest is invalid.");
  expect(result.stderr).toContain("Field: flavor");
});

test("release CLI prints every incompatible release refusal on stderr", async () => {
  const path = join(configDir, "incompatible.print.txt");
  const doc = JSON.parse(await Bun.file(print).text());
  for (const entries of [doc.recipes, doc.inputs, doc.checkpoints]) {
    entries["nemar-x"] = entries["nemar-ica"];
    delete entries["nemar-ica"];
  }
  writeFileSync(path, JSON.stringify(doc));
  const created = await run(["release", ...admit, "--print", path, "--apply"]);
  expect(created.exitCode, created.stderr).toBe(0);
  const result = await run(["release", "promote", digest, "--apply"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("The release is incompatible with the compiled recipe offer.");
  expect(result.stderr.split("\n")).toEqual(
    expect.arrayContaining([
      "nemar-x: unknown_recipe (release)",
      "nemar-ica: pipeline_removed (owner)",
    ]),
  );
});

test("admit --sif prints the manifest release and show prints the signed SIF reference", async () => {
  const vector = vectors.valid.find(({ name }) => name === "v0.1.12_two_recipes");
  if (!vector) throw new Error("two-recipe vector missing");
  const path = join(configDir, "manifest-v1.json");
  writeFileSync(path, `${vector.text}\n`);
  const result = await run(
    ["release", "admit", "--image", image, "--print", path, "--sif", sif, "--apply"],
    "admin",
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain(`0.1.12 cuda ${digest}`);
  expect(result.stdout).toContain(`nemar-floor 1.0.0-b6 (${engine})`);
  const shown = await run(["release", "show", digest], "admin");
  expect(shown.exitCode, shown.stderr).toBe(0);
  expect(shown.stdout).toContain(sifRef);
  expect(shown.stdout).toContain(`${hex}.sif`);
  const preview = await run(["release", "promote", digest]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(preview.stdout).toContain(sifRef);
  expect(preview.stdout).toContain(`${hex}.sif`);
}, 15_000);

test("promote --accept --apply accepts the canary and owner-class changes", async () => {
  const vector = vectors.valid.find(({ name }) => name === "v0.1.12_two_recipes");
  if (!vector) throw new Error("two-recipe vector missing");
  const path = join(configDir, "floor-only.json");
  const doc = JSON.parse(vector.text);
  doc.pipelines = doc.pipelines.filter(({ id }: { id: string }) => id !== "nemar-ica");
  writeFileSync(path, JSON.stringify(doc));
  const created = await run([
    "release",
    "admit",
    "--image",
    image,
    "--print",
    path,
    "--sif",
    sif,
    "--apply",
  ]);
  expect(created.exitCode, created.stderr).toBe(0);
  const refused = await run(["release", "promote", digest, "--apply"]);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toContain(
    "The canary has not passed. Use --accept to promote this release anyway.",
  );
  expect(refused.stderr).toContain("nemar-ica: pipeline_removed (owner)");
  const accepted = await run(["release", "promote", digest, "--accept", "--apply"]);
  expect(accepted.exitCode, accepted.stderr).toBe(0);
  expect(accepted.stdout).toContain("Compute policy version 1 set.");
}, 15_000);

test("release clear in text mode saves only policy JSON to stdout", async () => {
  const created = await run(["release", ...admit, "--apply"]);
  expect(created.exitCode, created.stderr).toBe(0);
  const promoted = await run(["release", "promote", digest, "--apply", "--accept"]);
  expect(promoted.exitCode, promoted.stderr).toBe(0);
  const preview = await run(["release", "clear"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout)).toEqual(DEFAULT_COMPUTE_POLICY);
  expect(preview.stderr).toContain("No release pointer.");
  expect(preview.stderr).toContain(dryRun);
  const path = join(configDir, "policy.json");
  writeFileSync(path, preview.stdout);
  const cleared = await run(["release", "clear", "--apply"]);
  expect(cleared.exitCode, cleared.stderr).toBe(0);
  const set = await run(["policy", "set", "--file", path]);
  expect(set.exitCode, set.stderr).toBe(0);
  expect(set.stdout).toContain("version 3");
}, 30_000);

test("canary previews both pairs without writes and show explains a pending promotion", async () => {
  const created = await run(["release", ...admit, "--apply"]);
  expect(created.exitCode, created.stderr).toBe(0);
  const owner = h.db.query<{ id: number }, []>("SELECT id FROM users WHERE role = 'owner'").get();
  if (!owner) throw new Error("missing fixture owner");
  const datasets = ["nm000901", "nm000902"];
  const policy = {
    ...DEFAULT_COMPUTE_POLICY,
    pipelines: {
      ...DEFAULT_COMPUTE_POLICY.pipelines,
      canary: { datasets, recipes: ["nemar-floor"], input: "zarr" },
    },
  };
  expect((await putPolicy(h.env().DB, owner.id, policy)).ok).toBe(true);
  const bound = await run(["release", "candidate", digest, "--apply"]);
  expect(bound.exitCode, bound.stderr).toBe(0);
  const preview = await run(["release", "canary", digest], "admin");
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(preview.stdout).toContain(`${hex}.sif`);
  expect(preview.stdout).toContain(placement);
  expect(preview.stdout).toContain(dryRun);
  for (const id of datasets) expect(preview.stdout).toContain(`${id} nemar-floor`);
  expect(h.db.query("SELECT id FROM compute_pipeline_stamps").all()).toEqual([]);
  expect(h.db.query("SELECT id FROM compute_jobs").all()).toEqual([]);
  const shown = await run(["release", "show", digest], "admin");
  expect(shown.exitCode, shown.stderr).toBe(0);
  expect(shown.stdout).toContain("Canary: pending");
  for (const id of datasets) expect(shown.stdout).toContain(`${id} nemar-floor no stamp`);
  const refused = await run(["release", "promote", digest, "--apply"]);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toContain(
    "The canary has not passed. Use --accept to promote this release anyway.",
  );
  expect(h.db.query("SELECT version FROM compute_policy").all()).toEqual([
    { version: 1 },
    { version: 2 },
  ]);
}, 30_000);
