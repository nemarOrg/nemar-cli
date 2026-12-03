/**
 * `nemar download` and `nemar dataset get` keep working on git-annex 10.20261113 and later (#2675).
 *
 * That git-annex leaves a special remote another repository set up unverified when a clone
 * enables it. It refuses to get from a `manual` one (after `enableremote`) until it is verified;
 * an `automatic` one (autoenabled by `git annex init`) still allows a get, and only a write or a
 * push waits on `verifyremote` (measured on 10.20261113). A clone of an `on` dataset
 * autoenables `nemar-s3` and OpenNeuro's `s3-PUBLIC`; the download enables `nemar-s3` again.
 * `getDatasetData` vouches for the ones NEMAR expects of the dataset (`defaultExpectedRemotes`),
 * so the files still arrive; on 10.20251029 (no gate) nothing changes.
 *
 * The real CLI entry point runs in a child with an environment built from nothing: the backend is
 * a local Bun.serve stand-in (the API URL override, `API_URL_OVERRIDE_ENV`, and an isolated
 * NEMAR_CONFIG_DIR), GitHub's
 * `nemarDatasets` URLs are rewritten to a local bare repository and git may use the file protocol
 * only, `gh` is a stub that answers its version, and both S3 remotes point at the local S3
 * stand-in: git-annex reads it from the remotes' own recorded host, and NEMAR's verification from `NEMAR_TEST_S3_ENDPOINT` (never a real bucket).
 * The dataset is shaped like production: `s3-PUBLIC` is OpenNeuro's export of `ds099900` with the
 * fields its real remote records (see `expectedOpenNeuroPublicRemote`), `autoenable=true`, and
 * `nemar-s3` is the import's remote at `on099900/objects/`, holding a copy of every key. The ids
 * name nothing real (`on099900` mirrors no OpenNeuro dataset). No AWS credentials are given, as
 * for a public download.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import { cloneDataset, pushToGitHub } from "../src/lib/git-annex/clone-push";
import { getDatasetData } from "../src/lib/git-annex/transfer";
import { makeScratch } from "./helpers/annex-repo";
import { type IsolatedCli, type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

const ID = "on099900";
const DS = "ds099900";
const GATED = Bun.spawnSync(["git", "annex", "verifyremote", "--help"], {
  stdout: "ignore",
  stderr: "ignore",
}).success;
const VERSION = new TextDecoder()
  .decode(Bun.spawnSync(["git", "annex", "version", "--raw"]).stdout)
  .trim();
console.log(
  `[download-unverified-remote] git-annex ${VERSION}, gate ${GATED ? "present" : "absent"}`,
);

const FILES: Record<string, string> = {
  "sub-01/eeg/sub-01_task-rest_eeg.edf": "recording one bytes\n",
  "sub-02/eeg/sub-02_task-rest_eeg.edf": "recording two, other bytes\n",
};

const scratch = makeScratch("download-unverified-remote");
let standin: S3Standin;
let cli: IsolatedCli;
let env: Record<string, string>;
let port: string;

function apiAnswer(req: RecordedRequest): Response {
  if (req.method === "GET" && req.path === `/datasets/${ID}`) {
    return Response.json({
      dataset: {
        dataset_id: ID,
        name: "A production-shaped import",
        github_repo: `nemarDatasets/${ID}`,
        source: "openneuro",
        source_id: DS,
        visibility: "public",
        status: "active",
      },
    });
  }
  return Response.json({ error: "not stood in" }, { status: 404 });
}

/** Run a command with the test's environment; throws on a non-zero exit. */
async function sh(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const p = spawn(args, { cwd, env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code !== 0) throw new Error(`${args.join(" ")}: ${stderr}`);
  return stdout.trim();
}

/** The CLI, in `cwd`. */
async function nemar(cwd: string, args: string[]) {
  const p = spawn(["bun", "run", cli.entry, ...args], {
    cwd,
    env: cli.env(env) as Record<string, string>,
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

/** Run `body` with the test's environment in this process, for an in-process call. */
async function inEnv<T>(body: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    return await body();
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = saved[key];
    }
  }
}

const DUMMY_AWS = {
  AWS_ACCESS_KEY_ID: "ASIATESTDUMMY000001",
  AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForDownloadTest",
};

beforeAll(async () => {
  standin = startS3Standin({ region: "us-east-2" });
  port = new URL(standin.url).port;
  cli = startIsolatedCli(apiAnswer);
  const home = join(scratch.root, "home");
  const bin = join(scratch.root, "bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(scratch.root, "gh"), { recursive: true });
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho 'gh version 2.80.0 (stand-in)'\n");
  chmodSync(join(bin, "gh"), 0o755);
  const apiUrl = standInUrl();
  env = {
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    HOME: home,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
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
    AWS_ENDPOINT_URL_S3: standin.url,
    NEMAR_TEST_S3_ENDPOINT: standin.url,
    AWS_EC2_METADATA_DISABLED: "true",
    [API_URL_OVERRIDE_ENV]: apiUrl,
  };
  await publishDataset();
}, 120_000);

afterAll(() => {
  standin?.stop();
  cli?.stop();
  scratch.cleanup();
});

function standInUrl(): string {
  const dir = cli.env().NEMAR_CONFIG_DIR as string;
  const config = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
  return config.accounts.root.apiUrl as string;
}

/** The `s3-PUBLIC` parameters OpenNeuro's mirror records, at the stand-in. */
function s3PublicParams(ds: string, overrides: Record<string, string> = {}): string[] {
  const fields: Record<string, string> = {
    type: "S3",
    bucket: "openneuro.org",
    fileprefix: `${ds}/`,
    exporttree: "yes",
    versioning: "yes",
    encryption: "none",
    autoenable: "true",
    datacenter: "US",
    partsize: "1GiB",
    public: "no",
    publicurl: `${standin.url}/openneuro.org`,
    host: "127.0.0.1",
    port,
    protocol: "http",
    requeststyle: "path",
    ...overrides,
  };
  return Object.entries(fields).map(([k, v]) => `${k}=${v}`);
}

/**
 * OpenNeuro's mirror, exported to `s3-PUBLIC`; then NEMAR's import: `nemar-s3` holding every key,
 * the metadata commit the port check looks for, and the branches pushed to the dataset's
 * repository.
 */
async function publishDataset(
  id = ID,
  ds = DS,
  overrides: Record<string, string> = {},
): Promise<void> {
  const work = join(scratch.root, `upstream-${id}`);
  mkdirSync(work, { recursive: true });
  await sh(work, ["git", "init", "-q", "-b", "main"]);
  await sh(work, ["git", "annex", "init", "-q", "upstream"], DUMMY_AWS);
  await sh(
    work,
    ["git", "annex", "initremote", "s3-PUBLIC", ...s3PublicParams(ds, overrides)],
    DUMMY_AWS,
  );
  writeFileSync(
    join(work, "dataset_description.json"),
    `${JSON.stringify({ Name: "A production-shaped import", BIDSVersion: "1.9.0" })}\n`,
  );
  await sh(work, ["git", "add", "dataset_description.json"]);
  for (const [path, content] of Object.entries(FILES)) {
    mkdirSync(join(work, path, ".."), { recursive: true });
    writeFileSync(join(work, path), content);
    await sh(work, ["git", "annex", "add", path]);
  }
  await sh(work, ["git", "commit", "-q", "-m", "snapshot 1.0.0"]);
  await sh(work, ["git", "annex", "export", "main", "--to", "s3-PUBLIC"], DUMMY_AWS);
  await sh(
    work,
    [
      "git",
      "annex",
      "initremote",
      "nemar-s3",
      "type=S3",
      "encryption=none",
      "bucket=nemar",
      `fileprefix=${id}/objects/`,
      "datacenter=us-east-2",
      "signature=v4",
      "autoenable=true",
      "protocol=http",
      "partsize=1GiB",
      "host=127.0.0.1",
      `port=${port}`,
      "requeststyle=path",
    ],
    DUMMY_AWS,
  );
  await sh(work, ["git", "annex", "copy", "--to", "nemar-s3", "."], DUMMY_AWS);
  mkdirSync(join(work, ".nemar"), { recursive: true });
  writeFileSync(join(work, ".nemar", "metadata.json"), '{"version":"2.0"}\n');
  await sh(work, ["git", "add", ".nemar/metadata.json"]);
  await sh(work, [
    "git",
    "commit",
    "-q",
    "-m",
    `Add NEMAR metadata (imported from OpenNeuro ${ds})`,
  ]);
  const bare = join(scratch.root, "gh", `${id}.git`);
  await sh(scratch.root, ["git", "init", "-q", "--bare", "-b", "main", bare]);
  await sh(work, ["git", "push", "-q", bare, "main", "git-annex"]);
}

/** The buckets the stand-in served object GETs from since `from`. */
function bucketsReadSince(from: number): string[] {
  return [
    ...new Set(
      standin.log
        .slice(from)
        .filter((e) => e.op === "GetObject")
        .map((e) => e.bucket),
    ),
  ].sort();
}

function expectFiles(dir: string, paths: string[]): void {
  for (const path of paths) expect(readFileSync(join(dir, path), "utf8")).toBe(FILES[path]);
}

describe(`nemar download on git-annex ${VERSION}`, () => {
  test("the environment reaches no real host", () => {
    expect(env[API_URL_OVERRIDE_ENV]).toStartWith("http://localhost:");
    expect(env.AWS_ENDPOINT_URL_S3).toStartWith("http://");
    const r = Bun.spawnSync(["git", "ls-remote", "https://github.com/nemarOrg/no-such-repo.git"], {
      env,
    });
    expect(r.exitCode).not.toBe(0);
  });

  test("a full download clones, autoenables s3-PUBLIC, and every file arrives", async () => {
    const out = join(scratch.root, "full");
    const seen = standin.log.length;
    const r = await nemar(scratch.root, ["dataset", "download", ID, "-o", out]);
    expect(r.code, r.log).toBe(0);
    expectFiles(out, Object.keys(FILES));
    // The clone autoenabled s3-PUBLIC, as a user's clone always has.
    expect(await sh(out, ["git", "config", "remote.s3-PUBLIC.annex-uuid"])).not.toBe("");
    if (GATED) {
      expect(await sh(out, ["git", "config", "remote.s3-PUBLIC.annex-verified"])).toBe("verified");
      expect(await sh(out, ["git", "config", "remote.nemar-s3.annex-verified"])).toBe("verified");
    }
    console.log(`[download-unverified-remote] full download read from: ${bucketsReadSince(seen)}`);
    expect(bucketsReadSince(seen).length).toBeGreaterThan(0);

    // The same clone pushes: the remotes it vouched for (or, without the gate, none) let it.
    writeFileSync(join(out, "CHANGES"), "1.0.1\n");
    await sh(out, ["git", "add", "CHANGES"]);
    await sh(out, ["git", "commit", "-q", "-m", "change"]);
    const pushed = await inEnv(() => pushToGitHub(out, "origin"));
    expect(pushed.success, pushed.error).toBe(true);
    expect(await sh(join(scratch.root, "gh", `${ID}.git`), ["git", "rev-parse", "main"])).toBe(
      await sh(out, ["git", "rev-parse", "main"]),
    );
  }, 180_000);

  test("a partial download (--subjects) gets only that subject", async () => {
    const out = join(scratch.root, "partial");
    const r = await nemar(scratch.root, ["dataset", "download", ID, "-o", out, "--subjects", "01"]);
    expect(r.code, r.log).toBe(0);
    expectFiles(out, ["sub-01/eeg/sub-01_task-rest_eeg.edf"]);
    expect(() => readFileSync(join(out, "sub-02/eeg/sub-02_task-rest_eeg.edf"))).toThrow();
  }, 180_000);

  test("a metadata-only download, then `dataset get <file>` and --resume", async () => {
    const out = join(scratch.root, "specific");
    const meta = await nemar(scratch.root, ["dataset", "download", ID, "-o", out, "--no-data"]);
    expect(meta.code, meta.log).toBe(0);
    // Nothing was got, so nothing was vouched for yet: the push itself vouches for the remotes the
    // dataset is expected to have (s3-PUBLIC autoenabled, nemar-s3 enabled by the download).
    writeFileSync(join(out, "NOTES"), "metadata only\n");
    await sh(out, ["git", "add", "NOTES"]);
    await sh(out, ["git", "commit", "-q", "-m", "notes"]);
    const pushed = await inEnv(() => pushToGitHub(out, "origin"));
    expect(pushed.success, pushed.error).toBe(true);
    const one = await nemar(out, ["dataset", "get", "sub-02/eeg/sub-02_task-rest_eeg.edf"]);
    expect(one.code, one.log).toBe(0);
    expectFiles(out, ["sub-02/eeg/sub-02_task-rest_eeg.edf"]);
    const resumed = await nemar(scratch.root, ["dataset", "download", ID, "-o", out, "--resume"]);
    expect(resumed.code, resumed.log).toBe(0);
    expectFiles(out, Object.keys(FILES));
  }, 180_000);
});

describe.skipIf(!GATED)(
  "an s3-PUBLIC that is not OpenNeuro's export of the dataset (needs the gate, 10.20261113 or later)",
  () => {
    async function clonedChange(id: string): Promise<string> {
      const out = join(scratch.root, `clone-${id}`);
      const cloned = await inEnv(() =>
        cloneDataset(`https://github.com/nemarDatasets/${id}.git`, out),
      );
      expect(cloned.success, cloned.error).toBe(true);
      expect(await sh(out, ["git", "config", "remote.s3-PUBLIC.annex-verified"])).toBe("automatic");
      writeFileSync(join(out, "CHANGES"), "1.0.1\n");
      await sh(out, ["git", "add", "CHANGES"]);
      await sh(out, ["git", "commit", "-q", "-m", "change"]);
      return out;
    }

    test("another bucket: the push is refused by name, and s3-PUBLIC is never vouched for", async () => {
      await publishDataset("on099901", "ds099901", { bucket: "elsewhere.example" });
      const out = await clonedChange("on099901");
      const pushed = await inEnv(() => pushToGitHub(out, "origin"));
      expect(pushed.success).toBe(false);
      expect(pushed.error).toContain(
        "git-annex has not verified the special remote s3-PUBLIC (automatic), and NEMAR did not vouch for it",
      );
      expect(pushed.error).toContain("bucket is elsewhere.example, expected openneuro.org");
      expect(await sh(out, ["git", "config", "remote.s3-PUBLIC.annex-verified"])).toBe("automatic");
    }, 120_000);

    test("another public URL: the push is refused by name, and s3-PUBLIC is never vouched for", async () => {
      const other = `${standin.url}/not-openneuro`;
      await publishDataset("on099902", "ds099902", { publicurl: other });
      const out = await clonedChange("on099902");
      const pushed = await inEnv(() => pushToGitHub(out, "origin"));
      expect(pushed.success).toBe(false);
      expect(pushed.error).toContain(`publicurl=${other} is not an accepted value`);
      expect(await sh(out, ["git", "config", "remote.s3-PUBLIC.annex-verified"])).toBe("automatic");
      // A download is never stopped by it: s3-PUBLIC is left as it is, nemar-s3 (which matches)
      // is vouched for, and with credentials (a private dataset's) every file comes from it.
      const got = await inEnv(() =>
        getDatasetData(out, {
          credentials: {
            accessKeyId: DUMMY_AWS.AWS_ACCESS_KEY_ID,
            secretAccessKey: DUMMY_AWS.AWS_SECRET_ACCESS_KEY,
          },
        }),
      );
      expect(got.success, got.error).toBe(true);
      expectFiles(out, Object.keys(FILES));
      expect(await sh(out, ["git", "config", "remote.s3-PUBLIC.annex-verified"])).toBe("automatic");
      expect(await sh(out, ["git", "config", "remote.nemar-s3.annex-verified"])).toBe("verified");
    }, 120_000);
  },
);
