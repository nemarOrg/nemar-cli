/**
 * An upload or a push says the data is at the remote only after one listing of the dataset's own
 * prefix showed every annexed key there at the size its key declares (#1934).
 *
 * git-annex's presence check is one HEAD per key and accepts any 200, so an object shorter or
 * longer than its key passes `git annex copy` and `git annex fsck --fast --from` alike. These
 * tests replace a stored object behind git-annex and require the next run to name the file with
 * both sizes, stamp nothing and (for a push) exit 1 before git is pushed. A listing that cannot
 * be read in full is "could not verify", never a verdict.
 *
 * Upload steps 9 to 11 run in this process (`runDataSteps`, the production remote pointed at the
 * local S3 stand-in through `testEndpoint`); `nemar dataset push` runs as the real CLI entry
 * point in a child whose environment is built from nothing. The backend is a local Bun.serve
 * stand-in, GitHub's `nemarDatasets` URLs are rewritten to local bare repositories, and the ids
 * name nothing real.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "bun";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import {
  type UploadProgress,
  isStepCompleted,
  readUploadProgress,
  retainTrackingAfterSuccess,
  writeUploadProgress,
} from "../src/lib/upload-progress";
import { runDataSteps } from "../src/lib/upload/data-steps";
import type { UploadFileEntry } from "../src/lib/upload/transfer";
import type { DatasetInfo } from "../src/lib/upload/types";
import { makeScratch } from "./helpers/annex-repo";
import { type IsolatedCli, type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

const VERSION = new TextDecoder()
  .decode(Bun.spawnSync(["git", "annex", "version", "--raw"]).stdout)
  .trim();
console.log(`[upload-size-check] git-annex ${VERSION}`);

const REGION = "us-east-2";
const BUCKET = "nemar-dev";
const DUMMY_AWS = {
  AWS_ACCESS_KEY_ID: "ASIATESTDUMMY000003",
  AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForSizeCheck",
};

/** Datasets whose upload-credentials request the backend stand-in answers 500. */
const NO_UPLOAD_CREDENTIALS = new Set<string>();

const scratch = makeScratch("upload-size-check");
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
        name: "A size-check dataset",
        github_repo: `nemarDatasets/${id}`,
        visibility: "private",
        status: "active",
      },
    });
  }
  if (req.method === "POST" && rest === "/upload-credentials") {
    // A backend that cannot issue credentials: the push falls back to the environment's.
    if (NO_UPLOAD_CREDENTIALS.has(id)) return Response.json({ error: "down" }, { status: 500 });
    return Response.json({
      credentials: {
        access_key_id: DUMMY_AWS.AWS_ACCESS_KEY_ID,
        secret_access_key: DUMMY_AWS.AWS_SECRET_ACCESS_KEY,
        session_token: "dummy-session-token",
        expiration: new Date(Date.now() + 2 * 3600_000).toISOString(),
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

/** The real CLI, in `cwd`. */
async function nemar(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const p = spawn(["bun", "run", cli.entry, ...args], {
    cwd,
    env: cli.env({ ...env, ...extra }) as Record<string, string>,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, log: `${stdout}\n${stderr}` };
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
async function newDataset(id: string): Promise<{ dir: string; bare: string }> {
  const bare = join(scratch.root, "gh", `${id}.git`);
  await sh(scratch.root, ["git", "init", "-q", "--bare", "-b", "main", bare]);
  const dir = join(scratch.root, `work-${id}`);
  mkdirSync(dir, { recursive: true });
  await sh(dir, ["git", "init", "-q", "-b", "main"]);
  await sh(dir, ["git", "annex", "init", "-q", "work"]);
  await sh(dir, ["git", "remote", "add", "origin", `https://github.com/nemarDatasets/${id}.git`]);
  writeFileSync(
    join(dir, "dataset_description.json"),
    `${JSON.stringify({ Name: "A size-check dataset", BIDSVersion: "1.9.0" })}\n`,
  );
  await sh(dir, ["git", "add", "dataset_description.json"]);
  await sh(dir, ["git", "commit", "-q", "-m", "description"]);
  return { dir, bare };
}

function writeData(dir: string, files: Record<string, number>): UploadFileEntry[] {
  return Object.entries(files).map(([path, size]) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), `${path}:`.padEnd(size, "x").slice(0, size));
    return { path, size, type: "data" as const, mtimeMs: statSync(join(dir, path)).mtimeMs };
  });
}

/** Upload steps 9 to 11 over `dataFiles`, of which `filesToUpload` are new to this run. */
async function upload(
  dir: string,
  id: string,
  dataFiles: UploadFileEntry[],
  filesToUpload: UploadFileEntry[],
  uploadProgress: UploadProgress | null,
) {
  const { value, text } = await inProcess(() =>
    runDataSteps(
      {
        absolutePath: dir,
        options: { jobs: "2" },
        dataFiles,
        filesToUpload,
        uploadProgress,
        datasetInfo: info(id),
        coAuthorEnrichment: undefined,
        author: undefined,
      },
      { testEndpoint: standin.url },
    ),
  );
  return { status: value.status, text };
}

/** The first upload of `files`, which must complete; then the state a finished upload leaves. */
async function uploaded(id: string, files: Record<string, number>) {
  const { dir, bare } = await newDataset(id);
  const dataFiles = writeData(dir, files);
  const first = await upload(dir, id, dataFiles, dataFiles, null);
  expect(first.status, first.text).toBe("ok");
  return { dir, bare, dataFiles, first };
}

const objectKey = async (dir: string, id: string, path: string): Promise<string> =>
  `${id}/objects/${await sh(dir, ["git", "annex", "lookupkey", path])}`;

/** Whole-prefix listings of the dataset's objects the stand-in was asked for. */
const inventoryCalls = (id: string) =>
  standin.calls("ListObjectsV2").filter((c) => c.key === `${id}/objects/`);

const stamped = (dir: string): boolean => {
  const progress = readUploadProgress(dir);
  return progress !== null && isStepCompleted(progress, "s3_upload");
};

describe(`upload steps 9 to 11 check sizes at the remote, on git-annex ${VERSION}`, () => {
  test("the environment reaches no real host", () => {
    expect(env[API_URL_OVERRIDE_ENV]).toStartWith("http://localhost:");
    expect(standin.url).toStartWith("http://127.0.0.1:");
  });

  test("a clean upload completes, stamps, and lists the dataset's prefix", async () => {
    const id = "nm099940";
    const { dir, first } = await uploaded(id, {
      "sub-01/eeg/a.edf": 4096,
      "sub-01/eeg/b.edf": 3000,
    });
    expect(stamped(dir)).toBe(true);
    expect(standin.current(BUCKET, await objectKey(dir, id, "sub-01/eeg/a.edf"))?.data.length).toBe(
      4096,
    );
    const calls = inventoryCalls(id);
    console.log(`[upload-size-check] clean run: ${calls.length} ListObjectsV2 request(s)`);
    expect(calls.length).toBe(1);
    expect(first.text).toMatch(/2 .*size-checked/);
  }, 180_000);

  test("an object replaced by a shorter one fails the next run, named with both sizes, unstamped", async () => {
    const id = "nm099941";
    const path = "sub-01/eeg/a.edf";
    const { dir, dataFiles } = await uploaded(id, { [path]: 4096, "sub-01/eeg/b.edf": 3000 });
    standin.putObject(BUCKET, await objectKey(dir, id, path), new Uint8Array(1000));
    // What a finished upload leaves behind: the tracking stamp alone.
    expect(retainTrackingAfterSuccess(dir)).toBe(true);
    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain(path);
    expect(second.text).toContain("4096");
    expect(second.text).toContain("1000");
    expect(second.text).toMatch(/1 of 2 /);
    expect(second.text).toContain("(1 at another size)");
    expect(second.text).toContain("Nothing was marked uploaded.");
    expect(second.text).toContain(
      "An object at another size has to be sent again, and this version of the CLI cannot do that: re-running the command will report the same wrong sizes.",
    );
    expect(second.text).not.toContain("is sent again by re-running");
    expect(second.text).not.toContain("sub-01/eeg/b.edf");
    expect(stamped(dir)).toBe(false);
  }, 180_000);

  test("an object longer than its key declares fails the same way, with a new file pending", async () => {
    const id = "nm099942";
    const path = "sub-01/eeg/a.edf";
    const { dir, dataFiles } = await uploaded(id, { [path]: 4096 });
    standin.putObject(BUCKET, await objectKey(dir, id, path), new Uint8Array(5000));
    expect(retainTrackingAfterSuccess(dir)).toBe(true);
    const added = writeData(dir, { "sub-02/eeg/c.edf": 2048 });
    const second = await upload(dir, id, [...dataFiles, ...added], added, readUploadProgress(dir));
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain(path);
    expect(second.text).toContain("4096");
    expect(second.text).toContain("5000");
    expect(stamped(dir)).toBe(false);
    // Nothing is marked uploaded by a run that failed the size check.
    expect(readUploadProgress(dir)?.files["sub-02/eeg/c.edf"]?.status).not.toBe("uploaded");
  }, 180_000);

  test("a zero-byte file whose key declares 0 passes; an emptied object under a sized key fails", async () => {
    const id = "nm099943";
    const { dir, dataFiles } = await uploaded(id, {
      "sub-01/eeg/empty.edf": 0,
      "sub-01/eeg/a.edf": 4096,
    });
    expect(await sh(dir, ["git", "annex", "lookupkey", "sub-01/eeg/empty.edf"])).toContain("-s0--");
    expect(stamped(dir)).toBe(true);
    standin.putObject(BUCKET, await objectKey(dir, id, "sub-01/eeg/a.edf"), new Uint8Array(0));
    expect(retainTrackingAfterSuccess(dir)).toBe(true);
    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain("sub-01/eeg/a.edf");
    expect(second.text).not.toContain("empty.edf");
    expect(stamped(dir)).toBe(false);
  }, 180_000);

  for (const fault of [
    { status: 403, code: "AccessDenied" },
    { status: 500, code: "InternalError" },
  ]) {
    test(`a listing that answers ${fault.status} ends in "could not verify" and stamps nothing`, async () => {
      const id = `nm09995${fault.status === 403 ? 0 : 1}`;
      const { dir } = await newDataset(id);
      const dataFiles = writeData(dir, { "sub-01/eeg/a.edf": 4096 });
      standin.inject("ListObjectsV2", { ...fault, key: `${id}/objects/` });
      const refusedBefore = standin
        .calls("ListObjectsV2")
        .filter((c) => c.status === fault.status).length;
      try {
        const run = await upload(dir, id, dataFiles, dataFiles, null);
        expect(run.status, run.text).toBe("fail");
        expect(run.text).toMatch(/could not verify/i);
        expect(run.text).toContain(String(fault.status));
        // Not a verdict about the data: no file is called missing or wrong.
        expect(run.text).not.toMatch(/another size|not at the remote|not there/i);
        // A 403 says the same thing however often it is asked; a 500 can pass, so it is tried
        // three times before the listing is given up.
        const refused = standin.calls("ListObjectsV2").filter((c) => c.status === fault.status);
        expect(refused.length - refusedBefore).toBe(fault.status === 403 ? 1 : 3);
        expect(run.text).toContain("Nothing was marked uploaded");
        expect(stamped(dir)).toBe(false);
        expect(readUploadProgress(dir)?.files["sub-01/eeg/a.edf"]?.status).not.toBe("uploaded");
        // The location log is left alone: the copy it recorded is not retracted.
        expect(await sh(dir, ["git", "annex", "find", "--in", "nemar-s3"])).toBe(
          "sub-01/eeg/a.edf",
        );
      } finally {
        standin.clearFaults();
      }
    }, 180_000);
  }

  test("a key recorded at the remote whose content is not in this repository is checked like any other", async () => {
    const id = "nm099949";
    const path = "sub-01/eeg/a.edf";
    const { dir, dataFiles } = await uploaded(id, { [path]: 4096, "sub-01/eeg/b.edf": 3000 });
    const key = await objectKey(dir, id, path);
    await sh(dir, ["git", "annex", "drop", "--force", "--", path]);
    expect(await sh(dir, ["git", "annex", "find", "--not", "--in", "here"])).toBe(path);
    standin.putObject(BUCKET, key, new Uint8Array(1000));
    expect(retainTrackingAfterSuccess(dir)).toBe(true);
    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain(`${path}: 1000 bytes at the remote, 4096 bytes declared`);
    expect(stamped(dir)).toBe(false);
  }, 180_000);

  /** The remote's uuid, as the location log names it. */
  const remoteUuid = (dir: string) => sh(dir, ["git", "config", "remote.nemar-s3.annex-uuid"]);
  const sizeStampOf = (dir: string) => readUploadProgress(dir)?.size_checked_at;
  const deleteObject = async (key: string) => {
    const gone = await fetch(`${standin.url}/${BUCKET}/${key}`, { method: "DELETE" });
    expect(gone.status).toBeLessThan(300);
    expect(standin.current(BUCKET, key)).toBeUndefined();
  };

  test("a key this run recorded again is listed whatever the stamp says, and the failed run leaves no stamp to ride", async () => {
    // The #1934 mechanism under a fresh stamp: the log is told the key is not at the remote,
    // a short object sits under it, and git-annex's presence check (any 200) records it
    // present again. Run 2 had a pending file, so the stamp does not cover it; run 3 has
    // nothing pending, and must not find a stamp from before run 2.
    const id = "nm099952";
    const path = "sub-01/eeg/a.edf";
    const { dir, dataFiles } = await uploaded(id, { [path]: 4096 });
    expect(typeof sizeStampOf(dir)).toBe("string");
    const key = await sh(dir, ["git", "annex", "lookupkey", path]);
    await sh(dir, ["git", "annex", "setpresentkey", key, await remoteUuid(dir), "0"]);
    expect(await sh(dir, ["git", "annex", "find", "--not", "--in", "nemar-s3"])).toBe(path);
    standin.putObject(BUCKET, `${id}/objects/${key}`, new Uint8Array(1000));
    const listedBefore = inventoryCalls(id).length;

    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain(`${path}: 1000 bytes at the remote, 4096 bytes declared`);
    expect(inventoryCalls(id).length - listedBefore).toBe(1);
    expect(stamped(dir)).toBe(false);
    expect(sizeStampOf(dir)).toBeUndefined();
    // git-annex did record it present again: the log alone would call this upload complete.
    expect(await sh(dir, ["git", "annex", "find", "--not", "--in", "nemar-s3"])).toBe("");

    const third = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(third.status, third.text).toBe("fail");
    expect(third.text).toContain(`${path}: 1000 bytes at the remote, 4096 bytes declared`);
    expect(inventoryCalls(id).length - listedBefore).toBe(2);
    expect(stamped(dir)).toBe(false);
    expect(standin.current(BUCKET, `${id}/objects/${key}`)?.data.length).toBe(1000);
  }, 240_000);

  test("a file sent again by the recorded check means the remote is listed, fresh stamp or not", async () => {
    const id = "nm099953";
    const lost = "sub-01/eeg/a.edf";
    const short = "sub-01/eeg/b.edf";
    const { dir, dataFiles } = await uploaded(id, { [lost]: 4096, [short]: 3000 });
    const lostKey = await objectKey(dir, id, lost);
    await deleteObject(lostKey);
    standin.putObject(BUCKET, await objectKey(dir, id, short), new Uint8Array(1000));
    // The size-check stamp stays fresh; only the recorded check's stamp is gone, so that check
    // runs, finds one object missing and sends it again.
    const progress = readUploadProgress(dir) as UploadProgress;
    const sizeStamp = progress.size_checked_at;
    expect(typeof sizeStamp).toBe("string");
    progress.remote_checked_at = undefined;
    progress.remote_checked_count = undefined;
    progress.remote_checked_fingerprint = undefined;
    expect(writeUploadProgress(dir, progress)).toBe(true);
    expect(readUploadProgress(dir)?.size_checked_at).toBe(sizeStamp);
    const listedBefore = inventoryCalls(id).length;

    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(standin.current(BUCKET, lostKey)?.data.length).toBe(4096);
    expect(inventoryCalls(id).length - listedBefore).toBe(1);
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain(`${short}: 1000 bytes at the remote, 3000 bytes declared`);
    expect(second.text).not.toContain(`${lost}:`);
    expect(sizeStampOf(dir)).toBeUndefined();

    const third = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(third.status, third.text).toBe("fail");
    expect(inventoryCalls(id).length - listedBefore).toBe(2);
  }, 240_000);

  test("the size-check stamp is off the disk before the first byte of a run is sent", async () => {
    // A run killed after sending must not leave a stamp that predates what it sent.
    const id = "nm099954";
    const { dir, dataFiles } = await uploaded(id, { "sub-01/eeg/a.edf": 4096 });
    expect(typeof sizeStampOf(dir)).toBe("string");
    const added = writeData(dir, { "sub-02/eeg/c.edf": 2048 });
    let atFirstPut: unknown = "no object was put";
    standin.beforeOp(
      "PutObject",
      () => {
        atFirstPut = sizeStampOf(dir);
      },
      standin.opCount("PutObject") + 1,
    );
    const second = await upload(dir, id, [...dataFiles, ...added], added, readUploadProgress(dir));
    expect(second.status, second.text).toBe("ok");
    expect(atFirstPut).toBeUndefined();
    // And the run that listed after its last byte stamps again.
    expect(typeof sizeStampOf(dir)).toBe("string");
  }, 180_000);

  test("an object missing from the listing is its own verdict, and the re-run it promises sends it again", async () => {
    const id = "nm099955";
    const path = "sub-01/eeg/a.edf";
    const { dir, dataFiles } = await uploaded(id, { [path]: 4096, "sub-01/eeg/b.edf": 3000 });
    const key = await objectKey(dir, id, path);
    await deleteObject(key);
    // The recorded check passed minutes ago and is not repeated; the size-check stamp is for
    // another set, so the remote is listed.
    const progress = readUploadProgress(dir) as UploadProgress;
    progress.size_checked_fingerprint = "another-set";
    expect(typeof progress.remote_checked_at).toBe("string");
    expect(writeUploadProgress(dir, progress)).toBe(true);

    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain("(1 not there at all)");
    expect(second.text).toContain(
      `${path}: not at the remote, though the location log records it there`,
    );
    expect(second.text).toContain(
      "An object that is not at the remote is sent again by re-running the command, when its content is in this repository.",
    );
    expect(second.text).not.toContain("at another size has to be sent again");
    expect(second.text).not.toContain("bytes at the remote");
    // The listing disproved the recorded check, so its stamp is gone and the next run asks.
    expect(readUploadProgress(dir)?.remote_checked_at).toBeUndefined();

    const third = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(third.status, third.text).toBe("ok");
    expect(standin.current(BUCKET, key)?.data.length).toBe(4096);
    expect(stamped(dir)).toBe(true);
  }, 240_000);

  test("a run that could not verify leaves no size-check stamp, and says what is true of the log", async () => {
    const id = "nm099956";
    const { dir, dataFiles } = await uploaded(id, { "sub-01/eeg/a.edf": 4096 });
    // Nothing pending and the recorded check fresh, so this run sends nothing; the size-check
    // stamp is for another set, so the remote is listed, and the listing is refused.
    const progress = readUploadProgress(dir) as UploadProgress;
    progress.size_checked_fingerprint = "another-set";
    expect(writeUploadProgress(dir, progress)).toBe(true);
    expect(typeof sizeStampOf(dir)).toBe("string");
    standin.inject("ListObjectsV2", { status: 403, code: "AccessDenied", key: `${id}/objects/` });
    try {
      const run = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
      expect(run.status, run.text).toBe("fail");
      expect(run.text).toMatch(/could not verify/i);
      expect(run.text).toContain(
        "Nothing was retracted: the location log records what git-annex recorded, including any file this run copied.",
      );
      expect(run.text).not.toContain("nothing recorded about the remote was changed");
      expect(sizeStampOf(dir)).toBeUndefined();
      expect(stamped(dir)).toBe(false);
    } finally {
      standin.clearFaults();
    }
  }, 180_000);

  test("credentials that expired before the listing are renewed once and the listing asked again", async () => {
    const id = "nm099957";
    const { dir } = await newDataset(id);
    const dataFiles = writeData(dir, { "sub-01/eeg/a.edf": 4096 });
    const credentialRequests = () =>
      cli.requests.filter((r) => r.path === `/datasets/${id}/upload-credentials`).length;
    standin.inject("ListObjectsV2", {
      status: 400,
      code: "ExpiredToken",
      key: `${id}/objects/`,
      times: 1,
    });
    try {
      const run = await upload(dir, id, dataFiles, dataFiles, null);
      expect(run.status, run.text).toBe("ok");
      expect(run.text).toContain("Renewed upload credentials (expired before the size check");
      // One request to open the remote, one to renew; the second listing is the one read.
      expect(credentialRequests()).toBe(2);
      expect(inventoryCalls(id).length).toBe(1);
      expect(run.text).toMatch(/1 file size-checked/);
      expect(stamped(dir)).toBe(true);
    } finally {
      standin.clearFaults();
    }
  }, 180_000);

  test("credentials still refused as expired after the one renewal: could not verify", async () => {
    const id = "nm099958";
    const { dir } = await newDataset(id);
    const dataFiles = writeData(dir, { "sub-01/eeg/a.edf": 4096 });
    standin.inject("ListObjectsV2", { status: 400, code: "ExpiredToken", key: `${id}/objects/` });
    const refusedBefore = standin.calls("ListObjectsV2").filter((c) => c.status === 400).length;
    try {
      const run = await upload(dir, id, dataFiles, dataFiles, null);
      expect(run.status, run.text).toBe("fail");
      expect(run.text).toMatch(/could not verify/i);
      expect(run.text).toContain("ExpiredToken");
      expect(
        standin.calls("ListObjectsV2").filter((c) => c.status === 400).length - refusedBefore,
      ).toBe(2);
      expect(stamped(dir)).toBe(false);
    } finally {
      standin.clearFaults();
    }
  }, 180_000);

  test("a file name with a space, +, &, %, a non-ASCII letter and a newline is named whole, on one line", async () => {
    const id = "nm099959";
    const odd = "sub-01/eeg/odd +&%\u00e9\nname.edf";
    const { dir, dataFiles, first } = await uploaded(id, { [odd]: 4096, "sub-01/eeg/b.edf": 3000 });
    expect(first.text).toMatch(/2 files size-checked/);
    // `git annex lookupkey` does not take a name with a newline, so the object is found by
    // its size: the name's non-ASCII letter makes the file 4097 bytes, and its key says so.
    const oddKey = standin.keys(BUCKET, `${id}/objects/`).filter((k) => k.includes("-s4097--"));
    expect(oddKey).toHaveLength(1);
    standin.putObject(BUCKET, oddKey[0] as string, new Uint8Array(10));
    expect(retainTrackingAfterSuccess(dir)).toBe(true);
    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toMatch(/1 of 2 /);
    const named = second.text.split("\n").filter((line) => line.includes("bytes at the remote"));
    expect(named).toHaveLength(1);
    // The newline is written out as two characters, so the message stays one line.
    expect(named[0]).toContain(
      "sub-01/eeg/odd +&%\u00e9\\nname.edf: 10 bytes at the remote, 4097 bytes declared",
    );
  }, 180_000);

  test("a progress file stamped by an older CLI is checked again", async () => {
    const id = "nm099944";
    const path = "sub-01/eeg/a.edf";
    const { dir, dataFiles } = await uploaded(id, { [path]: 4096 });
    standin.putObject(BUCKET, await objectKey(dir, id, path), new Uint8Array(1000));
    // The older CLI's file: `s3_upload` stamped, and no size-check stamp of any kind.
    const before = readUploadProgress(dir) as UploadProgress;
    const old: UploadProgress = {
      dataset_id: before.dataset_id,
      started_at: before.started_at,
      updated_at: before.updated_at,
      files: before.files,
      completed_steps: ["tracking", "s3_upload"],
    };
    expect(writeUploadProgress(dir, old)).toBe(true);
    const listedBefore = inventoryCalls(id).length;
    const second = await upload(dir, id, dataFiles, [], readUploadProgress(dir));
    expect(inventoryCalls(id).length).toBeGreaterThan(listedBefore);
    expect(second.status, second.text).toBe("fail");
    expect(second.text).toContain(path);
    expect(second.text).not.toContain("S3 upload already completed (skipping)");
    expect(stamped(dir)).toBe(false);
  }, 180_000);
});

describe(`nemar dataset push checks sizes before it pushes git, on git-annex ${VERSION}`, () => {
  /** An uploaded dataset pushed to its bare repository, then one more annexed file committed. */
  async function pushable(id: string) {
    const made = await uploaded(id, { "sub-01/eeg/a.edf": 4096 });
    await sh(made.dir, ["git", "push", "-q", "origin", "main", "git-annex"]);
    writeData(made.dir, { "sub-02/eeg/c.edf": 2048 });
    await sh(made.dir, ["git", "annex", "add", "sub-02/eeg/c.edf"]);
    await sh(made.dir, ["git", "commit", "-q", "-m", "Add sub-02"]);
    return made;
  }
  const mainOf = (repo: string) => sh(repo, ["git", "rev-parse", "main"]);

  test("a clean push copies, checks sizes and pushes git", async () => {
    const id = "nm099945";
    const { dir, bare } = await pushable(id);
    const listedBefore = inventoryCalls(id).length;
    const r = await nemar(dir, ["dataset", "push"]);
    expect(r.code, r.log).toBe(0);
    expect(inventoryCalls(id).length).toBe(listedBefore + 1);
    expect(r.log).toMatch(/2 .*size-checked/);
    expect(await mainOf(bare)).toBe(await mainOf(dir));
  }, 240_000);

  test("a shorter object at the remote: exit 1, the file named with both sizes, git not pushed", async () => {
    const id = "nm099946";
    const path = "sub-01/eeg/a.edf";
    const { dir, bare } = await pushable(id);
    const before = await mainOf(bare);
    standin.putObject(BUCKET, await objectKey(dir, id, path), new Uint8Array(1000));
    const r = await nemar(dir, ["dataset", "push"]);
    expect(r.code, r.log).toBe(1);
    expect(r.log).toContain(path);
    expect(r.log).toContain("4096");
    expect(r.log).toContain("1000");
    expect(r.log).toContain("Nothing was pushed to GitHub");
    // Pushing git alone would publish a git-annex branch that records the short object present.
    expect(r.log).not.toContain("--no-s3");
    expect(r.log).toContain("git must not be pushed on its own");
    expect(await mainOf(bare)).toBe(before);
  }, 240_000);

  test("a listing that answers 403: exit 1, could not verify, git not pushed", async () => {
    const id = "nm099947";
    const { dir, bare } = await pushable(id);
    const before = await mainOf(bare);
    standin.inject("ListObjectsV2", { status: 403, code: "AccessDenied", key: `${id}/objects/` });
    try {
      const r = await nemar(dir, ["dataset", "push"]);
      expect(r.code, r.log).toBe(1);
      expect(r.log).toMatch(/could not verify/i);
      expect(r.log).not.toMatch(/another size|not at the remote|not there/i);
      expect(r.log).not.toContain("--no-s3");
      expect(r.log).toContain("git must not be pushed on its own");
      expect(r.log).toContain("Nothing was retracted");
      expect(await mainOf(bare)).toBe(before);
    } finally {
      standin.clearFaults();
    }
  }, 240_000);

  test("with AWS keys from the environment the push says sizes were not checked, and lists nothing", async () => {
    const id = "nm099948";
    const { dir, bare } = await pushable(id);
    NO_UPLOAD_CREDENTIALS.add(id);
    const listedBefore = inventoryCalls(id).length;
    const r = await nemar(dir, ["dataset", "push"], DUMMY_AWS);
    expect(r.code, r.log).toBe(0);
    expect(r.log).toContain("Falling back to environment credentials");
    expect(r.log).toContain("object sizes at the remote were NOT checked");
    expect(r.log).toContain("AWS credentials from the environment");
    // The account is signed in and the credentials request failed: no advice to sign in.
    expect(r.log).toContain("NEMAR's upload credentials could not be obtained");
    expect(r.log).not.toContain("nemar auth login");
    expect(r.log).not.toContain("size-checked");
    // No listing is taken with the environment's keys.
    expect(inventoryCalls(id).length).toBe(listedBefore);
    expect(await mainOf(bare)).toBe(await mainOf(dir));
  }, 240_000);
});
