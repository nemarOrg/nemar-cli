/**
 * Pushes survive git-annex's unverified-remote gate (#2675).
 *
 * git-annex 10.20261113 and later leaves a special remote that another repository set up
 * unverified when this repository enables it, and its pre-push hook then refuses every `git push`
 * ("Push prevented due to an unverified special remote") until `git annex verifyremote` vouches
 * for it. `pushToGitHub` vouches only for a remote that is exactly the one its caller expects
 * (`verifyExpectedRemotes`), and refuses otherwise without vouching; `cloneDataset` autoenables
 * the source's remotes for a user's clone and none for a pipeline's (`autoenable: false`).
 *
 * Real throughout: real git and git-annex, bare repositories standing in for GitHub, `directory`
 * and `rsync` special remotes on local paths, and for the S3 marker the local S3 stand-in reached by
 * the real `aws` CLI with dummy credentials (never a real bucket). The gate's tests are skipped,
 * with the reason printed, on a git-annex without the gate (CI's 10.20251029); the clone test runs
 * on both.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { which } from "bun";
import { cloneDataset, pushToGitHub } from "../src/lib/git-annex/clone-push";
import {
  type ExpectedRemotes,
  remoteLogFields,
  unverifiedSpecialRemotes,
} from "../src/lib/git-annex/remote-verify";
import { uuidsNamedInRemoteLog } from "../src/lib/git-annex/s3-remote";
import { makeScratch, run } from "./helpers/annex-repo";
import { useTestGitIdentity } from "./helpers/git-identity";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

/** Whether this git-annex has the gate: it knows `verifyremote`. */
const GATED = Bun.spawnSync(["git", "annex", "verifyremote", "--help"], {
  stdout: "ignore",
  stderr: "ignore",
}).success;
const GATE_REASON = "needs git-annex 10.20261113 or later (the unverified-remote gate)";
if (!GATED) console.log(`[git-annex-unverified-remote] gate tests skipped: ${GATE_REASON}`);
const awsInstalled = which("aws") !== null;

const DIRECTORY: ExpectedRemotes = {
  "nemar-s3": { fields: { type: "directory", encryption: "none" } },
};

const scratch = makeScratch("annex-unverified-remote");
let restoreIdentity: () => void;
let n = 0;

beforeAll(() => {
  restoreIdentity = useTestGitIdentity();
});

afterAll(() => {
  restoreIdentity();
  scratch.cleanup();
});

/** A new directory, for a `directory` special remote's store; an absolute path is kept. */
function dir(name: string): string {
  const path = name.startsWith("/") ? name : join(scratch.root, name);
  mkdirSync(path, { recursive: true });
  return path;
}

async function must(cmd: string[], cwd: string): Promise<string> {
  const r = await run(cmd, cwd);
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * Another repository's dataset: one commit, the special remote `initremote` sets up from
 * `params`, and its main and git-annex branches in a bare repository, as on GitHub.
 */
async function publishedWithRemote(
  name: string,
  params: string[],
): Promise<{ bare: string; uuid: string; root: string }> {
  n += 1;
  const root = join(scratch.root, `world-${n}`);
  const source = join(root, "source");
  mkdirSync(source, { recursive: true });
  await must(["git", "init", "-q", "-b", "main"], source);
  await must(["git", "annex", "init", "-q", "source"], source);
  await must(["git", "annex", "initremote", name, ...params], source);
  writeFileSync(join(source, "README.md"), "dataset\n");
  await must(["git", "add", "README.md"], source);
  await must(["git", "commit", "-q", "-m", "first"], source);
  const bare = join(root, "origin.git");
  await must(["git", "init", "-q", "--bare", "-b", "main", bare], root);
  await must(["git", "push", "-q", bare, "main", "git-annex"], source);
  return { bare, uuid: await must(["git", "config", `remote.${name}.annex-uuid`], source), root };
}

/** A pipeline clone of `bare` (nothing autoenabled) with one new commit, ready to push back. */
async function cloneWithChange(bare: string, root: string): Promise<string> {
  const clone = join(root, "clone");
  const cloned = await cloneDataset(bare, clone, { autoenable: false });
  if (!cloned.success) throw new Error(`clone: ${cloned.error}`);
  writeFileSync(join(clone, "CHANGES"), "1.0.1\n");
  await must(["git", "add", "CHANGES"], clone);
  await must(["git", "commit", "-q", "-m", "change"], clone);
  return clone;
}

async function verifiedState(repo: string, name: string): Promise<string> {
  return (
    await run(["git", "config", "--get", `remote.${name}.annex-verified`], repo)
  ).stdout.trim();
}

/**
 * Run `body` with a `git-annex` first on PATH that logs each call's arguments, then runs the real
 * one: the record of what git-annex was asked to do. Only the new script is made executable.
 */
async function withGitAnnexLog<T>(root: string, body: (log: () => string[]) => Promise<T>) {
  const real = which("git-annex");
  if (!real) throw new Error("git-annex is not on PATH");
  const bin = join(root, "shim-bin");
  mkdirSync(bin, { recursive: true });
  const logFile = join(root, "git-annex-calls.log");
  writeFileSync(logFile, "");
  const shim = join(bin, "git-annex");
  writeFileSync(shim, `#!/bin/sh\necho "$*" >> '${logFile}'\nexec '${real}' "$@"\n`);
  chmodSync(shim, 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved ?? ""}`;
  try {
    return await body(() => readFileSync(logFile, "utf8").split("\n").filter(Boolean));
  } finally {
    process.env.PATH = saved;
  }
}

test.if(process.env.CI === "true")("git-annex is present in CI", () => {
  expect(which("git-annex")).not.toBeNull();
});

describe("cloneDataset", () => {
  test("a user's clone autoenables the source's remotes; a pipeline clone does not", async () => {
    const { bare, root } = await publishedWithRemote("s3-PUBLIC", [
      "type=rsync",
      `rsyncurl=${join(scratch.root, "rsync-store")}`,
      "encryption=none",
      "autoenable=true",
    ]);
    // A user's clone (the default): s3-PUBLIC is enabled, as downloads rely on.
    const user = join(root, "user-clone");
    const cloned = await cloneDataset(bare, user);
    expect(cloned.success, cloned.error).toBe(true);
    expect(await run(["git", "config", "remote.s3-PUBLIC.annex-uuid"], user)).toMatchObject({
      exitCode: 0,
    });

    // A pipeline clone (import, exemplar): nothing enabled by itself.
    const pipeline = join(root, "pipeline-clone");
    const piped = await cloneDataset(bare, pipeline, { autoenable: false });
    expect(piped.success, piped.error).toBe(true);
    const enabled = await run(
      ["git", "config", "--get-regexp", "^remote\\..*\\.annex-uuid$"],
      pipeline,
    );
    expect(enabled.stdout.trim()).toBe("");
    // Still recorded in the git-annex branch, for a caller that enables it explicitly.
    const log = await must(["git", "cat-file", "blob", "git-annex:remote.log"], pipeline);
    expect(uuidsNamedInRemoteLog(log, "s3-PUBLIC")).toHaveLength(1);
  }, 60_000);
});

describe.skipIf(!GATED)(`pushToGitHub past the unverified-remote gate (${GATE_REASON})`, () => {
  test("the gate is real here: enabling another repository's remote leaves it unverified", async () => {
    const { bare, root } = await publishedWithRemote("nemar-s3", [
      "type=directory",
      `directory=${dir("store-gate")}`,
      "encryption=none",
    ]);
    const clone = await cloneWithChange(bare, root);
    await must(
      ["git", "annex", "enableremote", "nemar-s3", `directory=${dir(`${root}-store`)}`],
      clone,
    );
    expect(await verifiedState(clone, "nemar-s3")).toBe("manual");
    // A plain push is refused by git-annex's own hook: what NEMAR's pushes hit before #2675.
    const plain = await run(["git", "push", "origin", "main"], clone);
    expect(plain.exitCode).not.toBe(0);
    expect(plain.stderr).toContain("Push prevented due to an unverified special remote");
  }, 60_000);

  test("a push after enabling a matching remote another repository created succeeds", async () => {
    const { bare, root, uuid } = await publishedWithRemote("nemar-s3", [
      "type=directory",
      `directory=${dir("store-match")}`,
      "encryption=none",
    ]);
    const clone = await cloneWithChange(bare, root);
    await must(
      ["git", "annex", "enableremote", "nemar-s3", `directory=${dir(`${root}-store`)}`],
      clone,
    );
    expect(await verifiedState(clone, "nemar-s3")).toBe("manual");

    const pushed = await pushToGitHub(clone, "origin", undefined, { expectedRemotes: DIRECTORY });
    expect(pushed.success, pushed.error).toBe(true);
    expect(pushed.warning).toBeUndefined();
    expect(await verifiedState(clone, "nemar-s3")).toBe("verified");
    expect(await must(["git", "rev-parse", "main"], bare)).toBe(
      await must(["git", "rev-parse", "main"], clone),
    );
    // The same remote, under the same uuid: nothing was re-initialized.
    const log = await must(["git", "cat-file", "blob", "git-annex:remote.log"], bare);
    expect(uuidsNamedInRemoteLog(log, "nemar-s3")).toEqual([uuid]);
  }, 60_000);

  test("a mismatched remote refuses the push with the named mismatch, and no verifyremote runs", async () => {
    const { bare, root } = await publishedWithRemote("nemar-s3", [
      "type=directory",
      `directory=${dir("store-chunk")}`,
      "encryption=none",
      "chunk=1MiB",
    ]);
    const clone = await cloneWithChange(bare, root);
    await must(
      ["git", "annex", "enableremote", "nemar-s3", `directory=${dir(`${root}-store`)}`],
      clone,
    );
    const before = await must(["git", "rev-parse", "main"], bare);

    const { pushed, calls, control } = await withGitAnnexLog(root, async (log) => {
      const result = await pushToGitHub(clone, "origin", undefined, {
        expectedRemotes: DIRECTORY,
      });
      const during = log();
      // The control: a git-annex call made the same way is logged, so an empty log is not a
      // shim nothing went through.
      await must(["git", "annex", "verifyremote", "--help"], clone);
      return { pushed: result, calls: during, control: log() };
    });
    expect(pushed.success).toBe(false);
    expect(pushed.error).toContain(
      "git-annex has not verified the special remote nemar-s3 (manual), and NEMAR did not vouch for it",
    );
    expect(pushed.error).toContain("chunk=1MiB is not expected");
    expect(pushed.error).toContain("nothing was pushed");
    expect(calls.filter((c) => c.startsWith("verifyremote"))).toEqual([]);
    expect(control.filter((c) => c.startsWith("verifyremote"))).toEqual(["verifyremote --help"]);
    expect(await verifiedState(clone, "nemar-s3")).toBe("manual");
    expect(await must(["git", "rev-parse", "main"], bare)).toBe(before);
  }, 60_000);

  test("a remote NEMAR has no expectation for is refused, not vouched for", async () => {
    const { bare, root } = await publishedWithRemote("s3-PUBLIC", [
      "type=rsync",
      `rsyncurl=${join(scratch.root, "rsync-unexpected")}`,
      "encryption=none",
    ]);
    const clone = await cloneWithChange(bare, root);
    await must(["git", "annex", "enableremote", "s3-PUBLIC"], clone);
    const pushed = await pushToGitHub(clone, "origin", undefined, { expectedRemotes: DIRECTORY });
    expect(pushed.success).toBe(false);
    expect(pushed.error).toContain("the special remote s3-PUBLIC (manual)");
    expect(pushed.error).toContain("NEMAR expects no special remote of that name here");
    expect(await verifiedState(clone, "s3-PUBLIC")).toBe("manual");
  }, 60_000);

  test("what the source recorded is checked, not only what enableremote rewrote here", async () => {
    const expect3: ExpectedRemotes = {
      "s3-PUBLIC": { fields: { type: "rsync", encryption: "none", autoenable: "false" } },
    };
    const store = join(scratch.root, "rsync-rewrite");
    const { bare, root } = await publishedWithRemote("s3-PUBLIC", [
      "type=rsync",
      `rsyncurl=${store}`,
      "encryption=none",
      "autoenable=true",
    ]);
    const clone = await cloneWithChange(bare, root);
    // Enabling with a parameter rewrites this clone's line to the expected value...
    await must(["git", "annex", "enableremote", "s3-PUBLIC", "autoenable=false"], clone);
    const uuid = uuidsNamedInRemoteLog(
      await must(["git", "cat-file", "blob", "git-annex:remote.log"], clone),
      "s3-PUBLIC",
    )[0] as string;
    const here = await must(["git", "cat-file", "blob", "git-annex:remote.log"], clone);
    expect(remoteLogFields(here, uuid)?.get("autoenable")).toBe("false");
    // ...but origin's records the remote as it was set up, which is another remote.
    const exp = expect3["s3-PUBLIC"] as { fields: Record<string, string> };
    exp.fields.rsyncurl = store;
    const pushed = await pushToGitHub(clone, "origin", undefined, { expectedRemotes: expect3 });
    expect(pushed.success).toBe(false);
    expect(pushed.error).toContain(
      `origin's git-annex branch records s3-PUBLIC (${uuid}) as another remote: autoenable is true, expected false`,
    );
    expect(await verifiedState(clone, "s3-PUBLIC")).toBe("manual");
  }, 60_000);

  describe.skipIf(!awsInstalled)("an S3 remote's bucket marker", () => {
    let standin: S3Standin;
    let awsEnv: Record<string, string>;

    beforeAll(() => {
      standin = startS3Standin({ region: "us-east-2" });
      const home = join(scratch.root, "aws-home");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "config"), "[profile unverified-remote]\nregion = us-east-2\n");
      writeFileSync(join(home, "credentials"), "");
      awsEnv = {
        AWS_ACCESS_KEY_ID: "ASIATESTDUMMY000001",
        AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForUnverifiedRemote",
        AWS_CONFIG_FILE: join(home, "config"),
        AWS_SHARED_CREDENTIALS_FILE: join(home, "credentials"),
        AWS_PROFILE: "unverified-remote",
        AWS_EC2_METADATA_DISABLED: "true",
        AWS_MAX_ATTEMPTS: "1",
        AWS_ENDPOINT_URL_S3: standin.url,
      };
    });

    afterAll(() => standin.stop());

    /**
     * An S3 `nemar-s3` at the stand-in, set up by another repository (which writes the bucket's
     * annex-uuid marker), then enabled in a NEMAR clone; and what NEMAR expects of it.
     */
    async function enabledS3(prefix: string) {
      const port = new URL(standin.url).port;
      const fields = {
        type: "S3",
        encryption: "none",
        bucket: "nemar",
        fileprefix: `${prefix}/`,
        datacenter: "us-east-2",
        signature: "v4",
        protocol: "http",
        host: "127.0.0.1",
        port,
        requeststyle: "path",
      };
      // git-annex refuses a loopback endpoint unless told otherwise; the stand-in is loopback.
      const allow = ["-c", "annex.security.allowed-ip-addresses=127.0.0.1"];
      const saved = { ...process.env };
      Object.assign(process.env, awsEnv);
      try {
        n += 1;
        const root = join(scratch.root, `s3-world-${n}`);
        const source = join(root, "source");
        mkdirSync(source, { recursive: true });
        await must(["git", "init", "-q", "-b", "main"], source);
        await must(["git", "annex", "init", "-q", "source"], source);
        await must(
          [
            "git",
            ...allow,
            "annex",
            "initremote",
            "nemar-s3",
            ...Object.entries(fields).map(([k, v]) => `${k}=${v}`),
          ],
          source,
        );
        writeFileSync(join(source, "README.md"), "dataset\n");
        await must(["git", "add", "README.md"], source);
        await must(["git", "commit", "-q", "-m", "first"], source);
        const bare = join(root, "origin.git");
        await must(["git", "init", "-q", "--bare", "-b", "main", bare], root);
        await must(["git", "push", "-q", bare, "main", "git-annex"], source);
        const uuid = await must(["git", "config", "remote.nemar-s3.annex-uuid"], source);
        const clone = await cloneWithChange(bare, root);
        await must(["git", ...allow, "annex", "enableremote", "nemar-s3"], clone);
        return { clone, bare, uuid, fields };
      } finally {
        for (const key of Object.keys(awsEnv)) {
          if (saved[key] === undefined) Reflect.deleteProperty(process.env, key);
          else process.env[key] = saved[key];
        }
      }
    }

    function s3Expect(fields: Record<string, string>, prefix: string): ExpectedRemotes {
      return {
        "nemar-s3": {
          // What a real initremote records beside the parameters (see remote-verify.ts).
          fields,
          bucket: { bucket: "nemar", prefix, region: "us-east-2", env: awsEnv },
        },
      };
    }

    test("the marker naming the enabled uuid lets the push through", async () => {
      const prefix = "nm099900/objects";
      const { clone, bare, uuid, fields } = await enabledS3(prefix);
      expect(await verifiedState(clone, "nemar-s3")).toBe("manual");
      const marker = standin.current("nemar", `${prefix}/annex-uuid`);
      expect(new TextDecoder().decode(marker?.data).trim()).toBe(uuid);
      const pushed = await pushToGitHub(clone, "origin", undefined, {
        expectedRemotes: s3Expect(fields, prefix),
      });
      expect(pushed.success, pushed.error).toBe(true);
      expect(await verifiedState(clone, "nemar-s3")).toBe("verified");
      expect(await must(["git", "rev-parse", "main"], bare)).toBe(
        await must(["git", "rev-parse", "main"], clone),
      );
    }, 120_000);

    test("a marker naming another uuid refuses the push", async () => {
      const prefix = "nm099901/objects";
      const { clone, uuid, fields } = await enabledS3(prefix);
      const other = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
      standin.putObject("nemar", `${prefix}/annex-uuid`, new TextEncoder().encode(other));
      const pushed = await pushToGitHub(clone, "origin", undefined, {
        expectedRemotes: s3Expect(fields, prefix),
      });
      expect(pushed.success).toBe(false);
      expect(pushed.error).toContain(`s3://nemar/${prefix}/annex-uuid names ${other}, not ${uuid}`);
      expect(await verifiedState(clone, "nemar-s3")).toBe("manual");
    }, 120_000);
  });

  test("unverifiedSpecialRemotes lists manual and automatic, never verified", async () => {
    const store = join(scratch.root, "rsync-states");
    const { bare, root } = await publishedWithRemote("s3-PUBLIC", [
      "type=rsync",
      `rsyncurl=${store}`,
      "encryption=none",
      "autoenable=true",
    ]);
    const plain = join(root, "auto");
    await must(["git", "clone", "-q", bare, plain], root);
    await must(["git", "annex", "init", "auto"], plain);
    expect(await unverifiedSpecialRemotes(plain)).toEqual([
      { name: "s3-PUBLIC", state: "automatic" },
    ]);
    await must(
      [
        "git",
        "annex",
        "initremote",
        "own",
        "type=directory",
        `directory=${root}`,
        "encryption=none",
      ],
      plain,
    );
    expect(await verifiedState(plain, "own")).toBe("verified");
    expect(await unverifiedSpecialRemotes(plain)).toEqual([
      { name: "s3-PUBLIC", state: "automatic" },
    ]);
  }, 60_000);
});
