/**
 * A file whose transfer outlasts one credential lease (#2219). git-annex reads the credential
 * when a batch starts, so however often the lease is renewed, one file has to finish within one
 * lease. When the credential expires during a batch twice in a row with nothing delivered, the
 * upload names the largest file still pending, its size and the lease length; and the line
 * printed when credentials arrive states the lease the response carries.
 *
 * Upload steps 9 to 11 run in this process (`runDataSteps`, the production remote pointed at the
 * local S3 stand-in through `testEndpoint`), with real git and real git-annex. The backend is a
 * local Bun.serve stand-in, GitHub's `nemarDatasets` URLs are rewritten to local bare
 * repositories, and the ids name nothing real. An expired credential is the stand-in answering a
 * `PutObject` with `ExpiredToken`; a fault bound to the access key ids of chosen leases fails
 * those leases only, whatever git-annex's own retry count.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "bun";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import { isStepCompleted, readUploadProgress } from "../src/lib/upload-progress";
import { runDataSteps } from "../src/lib/upload/data-steps";
import type { UploadFileEntry } from "../src/lib/upload/transfer";
import type { DatasetInfo } from "../src/lib/upload/types";
import { makeScratch } from "./helpers/annex-repo";
import { type IsolatedCli, type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

const VERSION = new TextDecoder()
  .decode(Bun.spawnSync(["git", "annex", "version", "--raw"]).stdout)
  .trim();
console.log(`[upload-file-outlasts-lease] git-annex ${VERSION}`);

const REGION = "us-east-2";
const BUCKET = "nemar-dev";

/** Lease length, in seconds, the backend stand-in issues per dataset (default two hours). */
const LEASE_SECONDS = new Map<string, number>();
/** Access key ids issued per dataset, in order: lease n of a dataset is `leaseKeyId(id, n)`. */
const ISSUED = new Map<string, number>();
const leaseKeyId = (id: string, n: number) => `ASIATESTL1${id.toUpperCase()}N${n}`;

const scratch = makeScratch("upload-file-outlasts-lease");
let standin: S3Standin;
let cli: IsolatedCli;
let env: Record<string, string>;

function apiAnswer(req: RecordedRequest): Response {
  const match = /^\/datasets\/(nm\d{6})(\/.*)?$/.exec(req.path);
  const id = match?.[1];
  if (!id) return Response.json({ error: "not stood in" }, { status: 404 });
  const rest = match?.[2] ?? "";
  if (req.method === "GET" && rest === "") {
    return Response.json({
      dataset: {
        dataset_id: id,
        name: "A lease dataset",
        github_repo: `nemarDatasets/${id}`,
        visibility: "private",
        status: "active",
      },
    });
  }
  if (req.method === "POST" && rest === "/upload-credentials") {
    const n = (ISSUED.get(id) ?? 0) + 1;
    ISSUED.set(id, n);
    return Response.json({
      credentials: {
        access_key_id: leaseKeyId(id, n),
        secret_access_key: "dummySecretAccessKeyForLeaseTest",
        session_token: "dummy-session-token",
        expiration: new Date(Date.now() + (LEASE_SECONDS.get(id) ?? 7200) * 1000).toISOString(),
      },
      s3: { bucket: BUCKET, region: REGION, prefix: `${id}/objects` },
    });
  }
  return Response.json({ error: "not stood in" }, { status: 404 });
}

async function sh(cwd: string, args: string[]): Promise<string> {
  const p = spawn(args, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code !== 0) throw new Error(`${args.join(" ")}: ${stderr}`);
  return stdout.trim();
}

/**
 * Run `body` in this process with the test's environment and the isolated CLI's account, and
 * collect what it prints through console.log and to stderr (ora writes there).
 */
async function inProcess<T>(body: () => Promise<T>): Promise<{ value: T; text: string }> {
  const all = { ...env, NEMAR_CONFIG_DIR: cli.env().NEMAR_CONFIG_DIR as string };
  const saved = { ...process.env };
  Object.assign(process.env, all);
  const lines: string[] = [];
  const log = console.log;
  const write = process.stderr.write.bind(process.stderr);
  console.log = (...args: unknown[]) => {
    lines.push(args.join(" "));
  };
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    return { value: await body(), text: lines.join("\n") };
  } finally {
    console.log = log;
    process.stderr.write = write;
    for (const key of Object.keys(all)) {
      if (saved[key] === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = saved[key];
    }
  }
}

beforeAll(() => {
  standin = startS3Standin({ region: REGION });
  cli = startIsolatedCli(apiAnswer);
  const home = join(scratch.root, "home");
  const bin = join(scratch.root, "bin");
  for (const dir of [home, bin, join(scratch.root, "tmp"), join(scratch.root, "gh")]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho 'gh version 2.80.0 (stand-in)'\n");
  chmodSync(join(bin, "gh"), 0o755);
  const dir = cli.env().NEMAR_CONFIG_DIR as string;
  const apiUrl = JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).accounts.root
    .apiUrl as string;
  env = {
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    HOME: home,
    TMPDIR: join(scratch.root, "tmp"),
    GIT_AUTHOR_NAME: "NEMAR Test",
    GIT_AUTHOR_EMAIL: "test@nemar.test",
    GIT_COMMITTER_NAME: "NEMAR Test",
    GIT_COMMITTER_EMAIL: "test@nemar.test",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: `url.${join(scratch.root, "gh")}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/nemarDatasets/",
    // git-annex refuses a loopback endpoint unless told otherwise; the stand-in is loopback.
    GIT_CONFIG_KEY_1: "annex.security.allowed-ip-addresses",
    GIT_CONFIG_VALUE_1: "127.0.0.1",
    // Any S3 request that is not NEMAR's own reaches the stand-in, never AWS.
    AWS_ENDPOINT_URL_S3: standin.url,
    NEMAR_TEST_S3_ENDPOINT: standin.url,
    AWS_EC2_METADATA_DISABLED: "true",
    [API_URL_OVERRIDE_ENV]: apiUrl,
  };
});

afterAll(() => {
  standin?.stop();
  cli?.stop();
  scratch.cleanup();
});

const info = (id: string): DatasetInfo => ({
  dataset_id: id,
  ssh_url: `git@github.com:nemarDatasets/${id}.git`,
  s3_prefix: id,
  github_url: `https://github.com/nemarDatasets/${id}`,
  upload_urls: {},
  s3_config: {
    bucket: BUCKET,
    region: REGION,
    public_url: `https://${BUCKET}.s3.${REGION}.amazonaws.com`,
  },
});

/** A new dataset repository with `origin` at its (rewritten) nemarDatasets URL, nothing annexed. */
async function newDataset(id: string): Promise<string> {
  const bare = join(scratch.root, "gh", `${id}.git`);
  await sh(scratch.root, ["git", "init", "-q", "--bare", "-b", "main", bare]);
  const dir = join(scratch.root, `work-${id}`);
  mkdirSync(dir, { recursive: true });
  await sh(dir, ["git", "init", "-q", "-b", "main"]);
  await sh(dir, ["git", "annex", "init", "-q", "work"]);
  await sh(dir, ["git", "remote", "add", "origin", `https://github.com/nemarDatasets/${id}.git`]);
  writeFileSync(
    join(dir, "dataset_description.json"),
    `${JSON.stringify({ Name: "A lease dataset", BIDSVersion: "1.9.0" })}\n`,
  );
  await sh(dir, ["git", "add", "dataset_description.json"]);
  await sh(dir, ["git", "commit", "-q", "-m", "description"]);
  return dir;
}

function writeData(dir: string, files: Record<string, number>): UploadFileEntry[] {
  return Object.entries(files).map(([path, size]) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), `${path}:`.padEnd(size, "x").slice(0, size));
    return { path, size, type: "data" as const, mtimeMs: statSync(join(dir, path)).mtimeMs };
  });
}

/** The object name a file's content will have at the remote, from the key git-annex computes. */
async function objectKey(dir: string, id: string, path: string): Promise<string> {
  return `${id}/objects/${await sh(dir, ["git", "annex", "calckey", path])}`;
}

/** Upload steps 9 to 11 over `dataFiles`, all of them new to this run. */
async function upload(dir: string, id: string, dataFiles: UploadFileEntry[]) {
  const { value, text } = await inProcess(() =>
    runDataSteps(
      {
        absolutePath: dir,
        options: { jobs: "2" },
        dataFiles,
        filesToUpload: dataFiles,
        uploadProgress: null,
        datasetInfo: info(id),
        coAuthorEnrichment: undefined,
        author: undefined,
      },
      { testEndpoint: standin.url },
    ),
  );
  return { status: value.status, text };
}

const stamped = (dir: string): boolean => {
  const progress = readUploadProgress(dir);
  return progress !== null && isStepCompleted(progress, "s3_upload");
};

/** PUTs of one object the stand-in answered with success. */
const putsDone = (key: string) =>
  standin.calls("PutObject").filter((c) => c.key === key && c.status < 300).length;

describe("a file that outlasts one credential lease", () => {
  test("a one-file batch that expires twice names the file, its size and the lease", async () => {
    const id = "nm099931";
    const path = "sub-01/eeg/long.edf";
    const dir = await newDataset(id);
    const dataFiles = writeData(dir, { [path]: 5_000 });
    const key = await objectKey(dir, id, path);
    standin.inject("PutObject", { status: 400, code: "ExpiredToken", key });
    try {
      const run = await upload(dir, id, dataFiles);
      console.log(`[upload-file-outlasts-lease] one-file run:\n${run.text}`);
      expect(run.status, run.text).toBe("fail");
      expect(run.text).toContain("Upload credentials received (expires in 2 h)");
      expect(run.text).toContain(
        "The upload credential expired during the copy twice in a row with no file delivered.",
      );
      expect(run.text).toContain(
        `The largest file still pending in this batch is ${path} (4.9 KiB), and each credential lease is 2 h long.`,
      );
      expect(run.text).toContain(
        "One file has to finish within one lease, so the connection is too slow for this file or the transfer is stalling.",
      );
      expect(run.text).toContain("Re-running the command is safe and sends only what is missing.");
      expect(run.text).toContain("support@nemar.org with the dataset id");
      expect(putsDone(key)).toBe(0);
      expect(stamped(dir)).toBe(false);
    } finally {
      standin.clearFaults();
    }
  }, 180_000);

  test("a smaller file delivered on the first try resets the count, and the batch completes", async () => {
    const id = "nm099932";
    const big = "sub-01/eeg/big.edf";
    const small = "sub-01/eeg/small.edf";
    const dir = await newDataset(id);
    const dataFiles = writeData(dir, { [big]: 9_000, [small]: 3_000 });
    const key = await objectKey(dir, id, big);
    // The big file fails under the first two leases. The first attempt delivers the small one,
    // so only the second counts as fruitless: without that reset the run would stop there.
    for (const n of [1, 2]) {
      standin.inject("PutObject", {
        status: 400,
        code: "ExpiredToken",
        key,
        keyId: leaseKeyId(id, n),
      });
    }
    try {
      const run = await upload(dir, id, dataFiles);
      expect(run.status, run.text).toBe("ok");
      expect(run.text).not.toContain("twice in a row");
      expect(run.text).toContain("Renewed upload credentials (expired during copy; renewal 2)");
      expect(ISSUED.get(id)).toBe(3);
      expect(putsDone(key)).toBe(1);
      expect(stamped(dir)).toBe(true);
    } finally {
      standin.clearFaults();
    }
  }, 180_000);

  test("a 900-second lease is reported as 15 minutes, when issued and in the failure", async () => {
    const id = "nm099933";
    LEASE_SECONDS.set(id, 900);
    const path = "sub-01/eeg/short.edf";
    const dir = await newDataset(id);
    const dataFiles = writeData(dir, { [path]: 2_048 });
    const key = await objectKey(dir, id, path);
    standin.inject("PutObject", { status: 400, code: "ExpiredToken", key });
    try {
      const run = await upload(dir, id, dataFiles);
      expect(run.status, run.text).toBe("fail");
      expect(run.text).toContain("Upload credentials received (expires in 15 min)");
      expect(run.text).toContain(
        `The largest file still pending in this batch is ${path} (2.0 KiB), and each credential lease is 15 min long.`,
      );
      expect(stamped(dir)).toBe(false);
    } finally {
      standin.clearFaults();
    }
  }, 180_000);

  test("a file of unknown size is named without a size, never as 0", async () => {
    const id = "nm099934";
    const legacy = "sub-01/eeg/legacy.edf";
    const known = "sub-02/eeg/known.edf";
    const dir = await newDataset(id);
    // Annexed by an earlier run and absent from today's data-file inventory: its size is unknown.
    writeData(dir, { [legacy]: 6_000 });
    await sh(dir, ["git", "annex", "add", "--force-large", legacy]);
    await sh(dir, ["git", "commit", "-q", "-m", "legacy"]);
    const dataFiles = writeData(dir, { [known]: 3_000 });
    const key = await objectKey(dir, id, legacy);
    standin.inject("PutObject", { status: 400, code: "ExpiredToken", key });
    try {
      const run = await upload(dir, id, dataFiles);
      expect(run.status, run.text).toBe("fail");
      expect(run.text).toContain(
        `The largest file still pending in this batch is ${legacy}, and each credential lease is 2 h long.`,
      );
      expect(run.text).not.toMatch(/legacy\.edf \(/);
      expect(stamped(dir)).toBe(false);
    } finally {
      standin.clearFaults();
    }
  }, 180_000);
});
