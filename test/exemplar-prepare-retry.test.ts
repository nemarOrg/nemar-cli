/**
 * `exemplar create` is retry-safe after a partial failure (#955).
 *
 * A run that dies after prepare pushed (during the copy, or in finalize) leaves the exemplar's
 * repository with a scrubbed `main` and a git-annex branch that records its dev-bucket remote. A
 * second `prepareExemplar` must find each stage already done and skip it: build on that `main`
 * (never scrub a second time), and enable the recorded remote (never mint a second uuid, which
 * on S3 fails "Cannot reuse this bucket" and on any remote leaves two of one name).
 *
 * Each run is a real `prepareExemplar` in its own process (test/helpers/exemplar-prepare-runner.ts)
 * with real git and git-annex, against stand-ins only: the backend is a local Bun.serve, git may
 * use the file protocol and nothing else (`GIT_ALLOW_PROTOCOL=file`, checked before the first run),
 * GitHub's `nemarDatasets` URLs are rewritten to local bare repositories, and the dev bucket is a
 * directory special remote set up by the same init-or-enable call as the S3 one. The ids are ones
 * nothing real holds: `xx099907` is retired with no repository (.rules/datasets-and-fixtures.md),
 * `nm099900` is the declared absent id, and `on099900` mirrors no OpenNeuro dataset.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, which } from "bun";
import { INHERITED_REMOTE, checkRecordedDevRemote } from "../src/lib/exemplar-clone";
import { s3RemoteFields } from "../src/lib/git-annex/remote-verify";
import { buildS3RemoteArgs, uuidsNamedInRemoteLog } from "../src/lib/git-annex/s3-remote";
import { type IsolatedCli, type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

const RUNNER = join(import.meta.dir, "helpers", "exemplar-prepare-runner.ts");
const XX = "xx099907";
const IDENTITY = {
  GIT_AUTHOR_NAME: "NEMAR Test",
  GIT_AUTHOR_EMAIL: "test@nemar.test",
  GIT_COMMITTER_NAME: "NEMAR Test",
  GIT_COMMITTER_EMAIL: "test@nemar.test",
};

let root: string;
let cli: IsolatedCli;
let gitEnv: Record<string, string>;

/** Run a command in `cwd` with the test's git environment; throws on a non-zero exit. */
function git(cwd: string, args: string[]): string {
  const r = Bun.spawnSync(args, { cwd, env: gitEnv });
  if (r.exitCode !== 0) throw new Error(`${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

/**
 * The stand-in for `POST /admin/datasets/exemplar`: the first call creates the repository (an
 * empty bare one) and the row, as the route does; a later call finds the row, as the route does.
 */
function exemplarRoute(): (req: RecordedRequest) => Response {
  let created = false;
  return (req) => {
    if (req.method === "POST" && req.path === "/admin/datasets/exemplar") {
      if (created) {
        return Response.json({ error: `Dataset ${XX} already exists` }, { status: 409 });
      }
      created = true;
      const bare = join(root, "gh", `${XX}.git`);
      git(root, ["git", "init", "-q", "--bare", "--initial-branch", "main", bare]);
      return Response.json(
        {
          dataset_id: XX,
          name: req.body?.name,
          github_repo: `nemarDatasets/${XX}`,
          source: "nemar",
          source_id: req.body?.source_id,
          cloned_from: req.body?.source_id,
        },
        { status: 201 },
      );
    }
    return Response.json({ error: "not stood in" }, { status: 500 });
  };
}

/**
 * A source dataset at `nemarDatasets/<sourceId>`: a scrub-worthy description, one annexed file,
 * and its production `nemar-s3` (a directory remote here) that clones enable.
 */
function publishSource(sourceId: string): void {
  const work = join(root, "source-work");
  const store = join(root, "production-store");
  mkdirSync(work);
  mkdirSync(store);
  git(work, ["git", "init", "-q", "--initial-branch", "main"]);
  git(work, ["git", "annex", "init", "-q", "source"]);
  git(work, [
    "git",
    "annex",
    "initremote",
    "nemar-s3",
    "type=directory",
    `directory=${store}`,
    "encryption=none",
    "autoenable=true",
  ]);
  writeFileSync(
    join(work, "dataset_description.json"),
    `${JSON.stringify({ Name: "Source", BIDSVersion: "1.9.0", DatasetDOI: "doi:10.82901/x" })}\n`,
  );
  writeFileSync(join(work, "data.edf"), "recording bytes\n");
  git(work, ["git", "add", "dataset_description.json"]);
  git(work, ["git", "annex", "add", "data.edf"]);
  git(work, ["git", "commit", "-qm", "source"]);
  const bare = join(root, "gh", `${sourceId}.git`);
  git(root, ["git", "init", "-q", "--bare", "--initial-branch", "main", bare]);
  git(work, ["git", "push", "-q", bare, "main", "git-annex"]);
}

async function prepare(
  attempt: number,
  sourceId: string,
  mirror?: string,
  expect?: Record<string, string>,
  s3?: { env: Record<string, string> },
): Promise<{ ok: boolean; result?: { nemarS3DevUuid: string }; error?: string; log: string }> {
  const proc = spawn({
    cmd: [
      "bun",
      RUNNER,
      JSON.stringify({
        xxId: XX,
        sourceId,
        workDir: join(root, `attempt-${attempt}`),
        devStore: join(root, "dev-store"),
        ...(mirror !== undefined ? { mirror } : {}),
        ...(expect !== undefined ? { expect } : {}),
        ...(s3 !== undefined ? { s3: true } : {}),
      }),
    ],
    env: cli.env({ ...gitEnv, ...(s3?.env ?? {}) }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const last = stdout.trim().split("\n").at(-1) ?? "";
  try {
    return { ...JSON.parse(last), log: `${stdout}\n${stderr}` };
  } catch {
    return { ok: false, error: "no result line", log: `${stdout}\n${stderr}` };
  }
}

/** What the exemplar's own repository (the bare stand-in) records. */
function exemplarRepo() {
  const bare = join(root, "gh", `${XX}.git`);
  return {
    remoteLog: () => git(bare, ["git", "cat-file", "blob", "git-annex:remote.log"]),
    description: () =>
      JSON.parse(git(bare, ["git", "show", "main:dataset_description.json"])) as Record<
        string,
        unknown
      >,
    scrubCommits: () =>
      git(bare, ["git", "log", "--format=%s", "main"])
        .split("\n")
        .filter((s) => s.startsWith("Scrub dataset_description.json")).length,
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nemar-exemplar-retry-"));
  const home = join(root, "home");
  mkdirSync(home);
  mkdirSync(join(root, "gh"));
  mkdirSync(join(root, "dev-store"));
  cli = startIsolatedCli(exemplarRoute());
  gitEnv = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    ...IDENTITY,
    // No transport but the local one: a URL the rewrite below misses is refused before any
    // connection is made.
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: `url.${join(root, "gh")}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/nemarDatasets/",
    GIT_CONFIG_KEY_1: `url.${join(root, "gh")}/.insteadOf`,
    GIT_CONFIG_VALUE_1: "git@github.com:nemarDatasets/",
    // configureGitHubRemote's CI branch: an https URL (rewritten above) with no gh or ssh call.
    // The token is never sent: the file transport asks for no credentials.
    GH_TOKEN: "stand-in-token-never-sent",
    // The backend override, as every CLI run against a stand-in sets it.
    TEST_API_URL: standInUrl(),
  };
});

/** The stand-in's URL, read back from the account the isolated config stores. */
function standInUrl(): string {
  const dir = cli.env().NEMAR_CONFIG_DIR as string;
  const config = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
  return config.accounts.root.apiUrl as string;
}

afterEach(() => {
  cli.stop();
  Bun.spawnSync(["chmod", "-R", "u+w", root]);
  rmSync(root, { recursive: true, force: true });
});

describe("exemplar prepare after a partial failure (#955)", () => {
  test("the environment reaches no real host: a GitHub URL outside the rewrite is refused locally", () => {
    const r = Bun.spawnSync(["git", "ls-remote", "https://github.com/nemarOrg/no-such-repo.git"], {
      cwd: root,
      env: gitEnv,
    });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.toString()).toContain("transport 'https' not allowed");
    expect(gitEnv.TEST_API_URL).toStartWith("http://localhost:");
  });

  test("a retry reuses the recorded dev remote and the scrubbed main, and records one of each", async () => {
    publishSource("nm099900");
    const first = await prepare(1, "nm099900");
    expect(first.ok, first.log).toBe(true);
    const uuid = first.result?.nemarS3DevUuid as string;
    expect(uuidsNamedInRemoteLog(exemplarRepo().remoteLog(), "nemar-s3-dev")).toEqual([uuid]);

    // The copy or finalize then failed; the operator re-runs create, which prepares again.
    const second = await prepare(2, "nm099900");
    expect(second.ok, second.log).toBe(true);
    expect(second.result?.nemarS3DevUuid).toBe(uuid);

    const repo = exemplarRepo();
    expect(uuidsNamedInRemoteLog(repo.remoteLog(), "nemar-s3-dev")).toEqual([uuid]);
    expect(repo.description().Name).toBe("[TEST COPY] Source");
    expect(repo.description().DatasetDOI).toBeUndefined();
    expect(repo.scrubCommits()).toBe(1);

    // And again: a third run changes nothing either.
    const third = await prepare(3, "nm099900");
    expect(third.ok, third.log).toBe(true);
    expect(uuidsNamedInRemoteLog(exemplarRepo().remoteLog(), "nemar-s3-dev")).toEqual([uuid]);
    expect(exemplarRepo().scrubCommits()).toBe(1);
  }, 120_000);

  test("a mirror fixture's retry keeps its own nemar-s3, never renaming it as the inherited one", async () => {
    publishSource("on099900");
    const first = await prepare(1, "on099900", "ds099900");
    expect(first.ok, first.log).toBe(true);
    const uuid = first.result?.nemarS3DevUuid as string;
    const before = exemplarRepo().remoteLog();
    expect(uuidsNamedInRemoteLog(before, "nemar-s3")).toEqual([uuid]);
    const production = uuidsNamedInRemoteLog(before, INHERITED_REMOTE);
    expect(production).toHaveLength(1);

    const second = await prepare(2, "on099900", "ds099900");
    expect(second.ok, second.log).toBe(true);
    expect(second.result?.nemarS3DevUuid).toBe(uuid);
    const after = exemplarRepo().remoteLog();
    expect(uuidsNamedInRemoteLog(after, "nemar-s3")).toEqual([uuid]);
    expect(uuidsNamedInRemoteLog(after, INHERITED_REMOTE)).toEqual(production);
  }, 120_000);

  test("a recorded remote that is not this exemplar's dev remote is refused, and nothing is pushed", async () => {
    publishSource("nm099900");
    const first = await prepare(1, "nm099900");
    expect(first.ok, first.log).toBe(true);
    const bare = join(root, "gh", `${XX}.git`);
    const refs = () => git(bare, ["git", "for-each-ref", "--format=%(refname) %(objectname)"]);
    const before = refs();

    // The branch records a directory remote; this run expects an S3 one at the dev bucket.
    const second = await prepare(2, "nm099900", undefined, { type: "S3", bucket: "nemar-dev" });
    expect(second.ok).toBe(false);
    expect(second.error).toContain("is not resumed as this exemplar's dev remote");
    expect(second.error).toContain("type is directory, expected S3");
    expect(refs()).toBe(before);
  }, 120_000);

  /**
   * Record `line` in the exemplar repository's git-annex `remote.log`, as a later writer to it
   * would: through a plain clone, a commit on the branch, and a push to the bare stand-in.
   */
  function recordInExemplarRemoteLog(line: string): void {
    const edit = join(root, "edit");
    git(root, ["git", "clone", "-q", join(root, "gh", `${XX}.git`), edit]);
    git(edit, ["git", "checkout", "-q", "-b", "git-annex", "origin/git-annex"]);
    const log = git(edit, ["git", "show", "HEAD:remote.log"]);
    writeFileSync(join(edit, "remote.log"), `${log}\n${line}\n`);
    git(edit, ["git", "commit", "-qam", "update remote.log"]);
    git(edit, ["git", "push", "-q", "origin", "git-annex"]);
    rmSync(edit, { recursive: true, force: true });
  }

  /** A first prepare, then `line` recorded for its dev remote; returns the refs to compare with. */
  async function firstThenRecord(line: (uuid: string) => string) {
    publishSource("nm099900");
    const first = await prepare(1, "nm099900");
    expect(first.ok, first.log).toBe(true);
    recordInExemplarRemoteLog(line(first.result?.nemarS3DevUuid as string));
    const bare = join(root, "gh", `${XX}.git`);
    const refs = () => git(bare, ["git", "for-each-ref", "--format=%(refname) %(objectname)"]);
    return { refs, before: refs() };
  }

  // The line enableremote would write after the check, were the check made after it: the latest
  // timestamp wins, so each of these is the remote's current configuration.
  const LATER = "timestamp=9999999999s";

  test("a recorded dev remote with another configuration value is refused before it is enabled", async () => {
    const { refs, before } = await firstThenRecord(
      (uuid) => `${uuid} encryption=shared name=nemar-s3-dev type=directory ${LATER}`,
    );
    const second = await prepare(2, "nm099900");
    expect(second.ok).toBe(false);
    expect(second.error).toContain("encryption is shared, expected none");
    expect(second.error).toContain("nothing was configured or pushed");
    expect(refs()).toBe(before);
  }, 120_000);

  test("a recorded dev remote with an extra chunk= value is refused before it is enabled", async () => {
    const { refs, before } = await firstThenRecord(
      (uuid) => `${uuid} chunk=1MiB encryption=none name=nemar-s3-dev type=directory ${LATER}`,
    );
    const second = await prepare(2, "nm099900");
    expect(second.ok).toBe(false);
    expect(second.error).toContain("chunk=1MiB is not expected");
    expect(refs()).toBe(before);
  }, 120_000);

  test("two remotes named nemar-s3-dev are refused", async () => {
    const other = "0b6f3f7e-5d1c-4c8a-9e2b-8a1f2c3d4e5f";
    const { refs, before } = await firstThenRecord(
      () => `${other} encryption=none name=nemar-s3-dev type=directory ${LATER}`,
    );
    const second = await prepare(2, "nm099900");
    expect(second.ok).toBe(false);
    expect(second.error).toContain("names 2 remotes nemar-s3-dev");
    expect(second.error).toContain(other);
    expect(refs()).toBe(before);
  }, 120_000);

  test("a retry after the source moved resumes the exemplar's own main, never re-scrubbing over it", async () => {
    publishSource("nm099900");
    const first = await prepare(1, "nm099900");
    expect(first.ok, first.log).toBe(true);

    // The source releases a renamed description between the attempts.
    const work = join(root, "source-work");
    writeFileSync(
      join(work, "dataset_description.json"),
      `${JSON.stringify({ Name: "Source renamed", BIDSVersion: "1.9.0" })}\n`,
    );
    git(work, ["git", "commit", "-qam", "rename"]);
    git(work, ["git", "push", "-q", join(root, "gh", "nm099900.git"), "main"]);

    const second = await prepare(2, "nm099900");
    expect(second.ok, second.log).toBe(true);
    expect(exemplarRepo().description().Name).toBe("[TEST COPY] Source");
    expect(exemplarRepo().scrubCommits()).toBe(1);
  }, 120_000);

  // -------------------------------------------------------------------------------------------
  // The S3 dev remote, as git-annex really records it. Its line comes from a real `git annex
  // initremote type=S3` with buildS3RemoteArgs' parameters, against the local S3 stand-in (never a
  // real bucket); reaching the stand-in takes host, port, protocol=http and requeststyle=path,
  // which the test then normalizes back to what prepare passes.
  // -------------------------------------------------------------------------------------------

  const S3_CONFIG = {
    name: "nemar-s3-dev",
    bucket: "nemar-dev",
    prefix: `${XX}/objects`,
    region: "us-east-2",
  };

  /** Dummy credentials and an AWS home of the test's own: nothing of the developer's is read. */
  function awsEnvFor(standin: S3Standin): Record<string, string> {
    const home = join(root, "aws-home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config"), "[profile exemplar-retry]\nregion = us-east-2\n");
    writeFileSync(join(home, "credentials"), "");
    return {
      AWS_ACCESS_KEY_ID: "ASIATESTDUMMY000001",
      AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForExemplarRetry",
      AWS_CONFIG_FILE: join(home, "config"),
      AWS_SHARED_CREDENTIALS_FILE: join(home, "credentials"),
      AWS_PROFILE: "exemplar-retry",
      AWS_EC2_METADATA_DISABLED: "true",
      AWS_MAX_ATTEMPTS: "1",
      AWS_ENDPOINT_URL_S3: standin.url,
      NEMAR_TEST_S3_ENDPOINT: standin.url,
    };
  }

  /** Run a command without blocking the event loop the stand-in answers on. */
  async function runAsync(cwd: string, args: string[], env: Record<string, string>) {
    const p = spawn(args, { cwd, env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    if (code !== 0) throw new Error(`${args.join(" ")}: ${stderr}`);
    return stdout.trim();
  }

  /** The remote.log line a real initremote of the S3 dev remote records, and its uuid. */
  async function realS3Line(standin: S3Standin): Promise<{ raw: string; uuid: string }> {
    const repo = join(root, "s3-initremote");
    mkdirSync(repo);
    const env = { ...gitEnv, ...awsEnvFor(standin) };
    await runAsync(repo, ["git", "init", "-q"], env);
    await runAsync(repo, ["git", "annex", "init", "-q", "probe"], env);
    // git-annex refuses loopback addresses unless told otherwise; the stand-in is loopback.
    await runAsync(
      repo,
      ["git", "config", "annex.security.allowed-ip-addresses", "127.0.0.1"],
      env,
    );
    const port = new URL(standin.url).port;
    const params = buildS3RemoteArgs(S3_CONFIG).map((a) =>
      a === "protocol=https" ? "protocol=http" : a,
    );
    await runAsync(
      repo,
      [
        "git",
        "annex",
        "initremote",
        S3_CONFIG.name,
        ...params,
        "host=127.0.0.1",
        `port=${port}`,
        "requeststyle=path",
      ],
      env,
    );
    const raw = await runAsync(repo, ["git", "cat-file", "blob", "git-annex:remote.log"], env);
    const uuid = uuidsNamedInRemoteLog(raw, S3_CONFIG.name)[0] as string;
    return { raw: raw.split("\n").find((l) => l.startsWith(uuid)) as string, uuid };
  }

  /** The line with what only the stand-in needed put back to what prepare passes. */
  const normalized = (line: string) =>
    line
      .split(" ")
      .filter((t) => !/^(host|port|requeststyle)=/.test(t))
      .map((t) => (t === "protocol=http" ? "protocol=https" : t))
      .join(" ");

  const awsInstalled = which("aws") !== null;

  test("a real initremote's S3 line is resumed, git-annex's defaults only at their defaults", async () => {
    const standin = startS3Standin({ region: "us-east-2" });
    try {
      const { raw, uuid } = await realS3Line(standin);
      const expected = s3RemoteFields(S3_CONFIG);
      // Measured: git-annex records storageclass=STANDARD, which prepare never passes.
      expect(raw).toContain("storageclass=STANDARD");
      const line = normalized(raw);
      expect(checkRecordedDevRemote(line, S3_CONFIG.name, expected)).toBe(uuid);
      expect(
        checkRecordedDevRemote(`${line} host=s3.amazonaws.com port=443`, S3_CONFIG.name, expected),
      ).toBe(uuid);
      // Another location, or another storage, is another remote.
      expect(() =>
        checkRecordedDevRemote(`${line} host=evil.example`, S3_CONFIG.name, expected),
      ).toThrow("host=evil.example is not expected");
      expect(() => checkRecordedDevRemote(`${line} port=8080`, S3_CONFIG.name, expected)).toThrow(
        "port=8080 is not expected",
      );
      expect(() => checkRecordedDevRemote(raw, S3_CONFIG.name, expected)).toThrow(
        "host=127.0.0.1 is not expected",
      );
      expect(() =>
        checkRecordedDevRemote(
          line.replace("storageclass=STANDARD", "storageclass=GLACIER"),
          S3_CONFIG.name,
          expected,
        ),
      ).toThrow("storageclass=GLACIER is not expected");
      expect(() =>
        checkRecordedDevRemote(
          line.replace(`fileprefix=${XX}/objects/`, "fileprefix=xx099906/objects/"),
          S3_CONFIG.name,
          expected,
        ),
      ).toThrow(`fileprefix is xx099906/objects/, expected ${XX}/objects/`);
    } finally {
      standin.stop();
    }
  }, 120_000);

  test.skipIf(!awsInstalled)(
    "a resumed S3 dev remote whose bucket marker names another uuid is refused before it is enabled",
    async () => {
      const standin = startS3Standin({ region: "us-east-2" });
      try {
        const { raw, uuid: probeUuid } = await realS3Line(standin);
        const { refs, before } = await firstThenRecord((uuid) =>
          normalized(raw)
            .replace(probeUuid, uuid)
            .replace(/timestamp=\S+/, "timestamp=9999999999s"),
        );
        const other = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
        standin.putObject("nemar-dev", `${XX}/objects/annex-uuid`, new TextEncoder().encode(other));
        const seen = standin.log.length;

        // prepare's own S3 path: no injected configure or expectation.
        const second = await prepare(2, "nm099900", undefined, undefined, {
          env: awsEnvFor(standin),
        });
        expect(second.ok, second.log).toBe(false);
        expect(second.error).toContain("does not name nemar-s3-dev");
        expect(second.error).toContain(other);
        expect(second.error).toContain("nothing was configured or pushed");
        // The marker was read from the stand-in, and nothing was written to it.
        const asked = standin.log.slice(seen);
        expect(asked.some((e) => e.key === `${XX}/objects/annex-uuid`)).toBe(true);
        expect(asked.filter((e) => /Put|Copy|Delete|Create|Upload/.test(e.op))).toEqual([]);
        expect(refs()).toBe(before);
      } finally {
        standin.stop();
      }
    },
    120_000,
  );
});
