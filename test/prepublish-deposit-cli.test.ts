/**
 * A staged deposit from end to end (ADR 0194, #3321): the real CLI in subprocesses, the real Worker
 * with the switch on, real git-annex, and local stand-ins for everything outside.
 *
 * What is real: `nemar dataset upload`, `download`, `push` and `sandbox` through their entry point; the
 * Worker's router with every migration applied; git-annex; git, whose GitHub URLs resolve to bare local
 * repositories. What stands in: S3 (which keeps real bytes) behind a front that enforces the session
 * policy each credential was minted with and the bucket policy for a stranger; the GitHub API and the
 * `gh` command; and one canned HTTP answer for AWS STS, which has no endpoint override.
 *
 * So a request the narrowed session policy does not cover fails here as the policy says it must. What
 * Amazon answers is the canary's to show.
 *
 * CI TIER: process. No request leaves the machine.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import worker from "../backend/src/index";
import { buildPublicAccessPolicy } from "../backend/src/services/bucket-policy";
import { hashApiKey } from "../backend/src/services/token";
import type { Bindings } from "../backend/src/types/bindings";
import { freshDb, realD1 } from "../backend/test/helpers/d1";
import { makeScratch, run, writeFile } from "./helpers/annex-repo";
import { gitAnnexGate } from "./helpers/git-annex-gate";
import { stripAnsi } from "./helpers/isolated-cli";
import { type S3PolicyFront, startS3PolicyFront } from "./helpers/s3-policy-front";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

setDefaultTimeout(300_000);

const HAVE_GIT_ANNEX = gitAnnexGate("test/prepublish-deposit-cli.test.ts");
const REPO_ROOT = join(import.meta.dir, "..");
const BUCKET = "nemar";
const REGION = "us-east-2";
const WORKER_KEY_ID = "AKIASTANDINWORKER001";
const KEY = "prepub-cli-key-0123456789abcdef0123456789abcdef0123";
const EDF = "sub-01/eeg/sub-01_task-rest_eeg.edf";
const ATTEST = ["--deposit-type", "owner", "--key-status", "destroyed", "--confirm-deidentified"];

const scratch = makeScratch("nemar-prepublish-cli");
const realFetch = globalThis.fetch;
let db: Database;
let s3: S3Standin;
let front: S3PolicyFront;
let github: ReturnType<typeof Bun.serve>;
let api: ReturnType<typeof Bun.serve>;
let tools: string;
let configDir: string;
let origins: string;
const background: Promise<unknown>[] = [];

function env(): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "test",
    SANDBOX_ID_FLOOR: "90001",
    PREPUBLISH_DEPOSITS_ENABLED: "1",
    S3_BUCKET: BUCKET,
    AWS_REGION: REGION,
    AWS_ACCESS_KEY_ID: WORKER_KEY_ID,
    AWS_SECRET_ACCESS_KEY: "standin-secret-never-real",
    S3_ENDPOINT_URL: front.bucketUrl,
    GITHUB_ADMIN_PAT: "ghp_standin_only_never_real",
  } as Bindings;
}

/** A config directory signed in to the local Worker. */
function account(name: string, sandboxCompleted: boolean): string {
  const dir = join(scratch.root, name);
  mkdirSync(dir);
  const uploader = {
    apiKey: KEY,
    apiUrl: `http://127.0.0.1:${api.port}`,
    username: "prepub-cli",
    email: "prepub-cli@example.org",
    githubUsername: "prepub-gh",
    sandboxCompleted,
  };
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ activeAccount: "uploader", accounts: { uploader } }),
  );
  return dir;
}

beforeAll(async () => {
  if (!HAVE_GIT_ANNEX) return;
  db = freshDb();
  const { id } = db
    .query(
      `INSERT INTO users (username, email, password_hash, github_username, status, role, email_verified, service_access, sandbox_completed)
       VALUES ('prepub-cli', 'prepub-cli@example.org', 'x', 'prepub-gh', 'approved', 'member', 1, 1, 1) RETURNING id`,
    )
    .get() as { id: number };
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    id,
    await hashApiKey(KEY),
    KEY.slice(0, 8),
  );
  s3 = startS3Standin({ region: REGION });
  front = startS3PolicyFront({ bucket: BUCKET, upstream: s3.url, workerKeyId: WORKER_KEY_ID });
  front.setBucketPolicy(buildPublicAccessPolicy(BUCKET, []));

  origins = join(scratch.root, "origins");
  mkdirSync(origins);
  github = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/orgs/nemarDatasets/repos") {
        const { name } = (await req.json()) as { name: string };
        await run(["git", "init", "-q", "--bare", "-b", "main", join(origins, `${name}.git`)]);
        return Response.json(
          {
            name,
            full_name: `nemarDatasets/${name}`,
            html_url: `https://github.com/nemarDatasets/${name}`,
            ssh_url: `git@github.com:nemarDatasets/${name}.git`,
            private: true,
          },
          { status: 201 },
        );
      }
      return Response.json(
        { default_branch: "main", private: true },
        { status: req.method === "GET" ? 200 : 201 },
      );
    },
  });
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL =
    `http://127.0.0.1:${github.port}`;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!/^sts\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname)) return realFetch(input, init);
    const keyId = front.session(url.searchParams.get("Policy") ?? "");
    const expires = new Date(Date.now() + 2 * 3600_000).toISOString();
    return new Response(
      `<Credentials><AccessKeyId>${keyId}</AccessKeyId><SecretAccessKey>dummy</SecretAccessKey><SessionToken>dummy-session</SessionToken><Expiration>${expires}</Expiration></Credentials>`,
    );
  }) as typeof fetch;
  api = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/notices") return Response.json({ notices: [] });
      return worker.fetch(
        new Request(`https://api.nemar.org${url.pathname}${url.search}`, req),
        env(),
        {
          waitUntil: (p: Promise<unknown>) => background.push(p.catch(() => {})),
          passThroughOnException: () => {},
        } as unknown as ExecutionContext,
      );
    },
  });

  configDir = account("config", true);

  // Ahead of the system's own on PATH: `gh` answers what the CLI asks it, `ssh` refuses so that no
  // check leaves the machine, and `aws` and `deno` only say they are there. Outside the scratch tree,
  // whose cleanup follows links with chmod.
  tools = mkdtempSync(join(tmpdir(), "nemar-prepublish-tools-"));
  const shim = (name: string, body: string) => {
    writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(tools, name), 0o755);
  };
  shim(
    "gh",
    'case "$*" in\n  "auth token"*) echo gho_standin ;;\n  "api user --jq .login") echo prepub-gh ;;\n  "api /user/repository_invitations") echo "[]" ;;\n  *) exit 0 ;;\nesac',
  );
  shim("ssh", "exit 255");
  shim("aws", 'echo "aws-cli/2.0.0"');
  shim("deno", 'echo "deno 2.0.0"');
  for (const tool of ["git", "git-annex", "bun"]) {
    symlinkSync(Bun.which(tool) as string, join(tools, tool));
  }
});

afterAll(async () => {
  await Promise.all(background);
  globalThis.fetch = realFetch;
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = undefined;
  api?.stop(true);
  github?.stop(true);
  front?.stop();
  s3?.stop();
  db?.close(false);
  if (tools) rmSync(tools, { recursive: true, force: true });
  scratch.cleanup();
});

const cliEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  PATH: `${tools}:/usr/bin:/bin`,
  HOME: scratch.root,
  TMPDIR: scratch.root,
  NEMAR_CONFIG_DIR: configDir,
  NEMAR_NO_UPDATE_CHECK: "1",
  NEMAR_NO_BROWSER: "1",
  NEMAR_TEST_S3_ENDPOINT: front.url,
  NO_COLOR: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ALLOW_PROTOCOL: "file",
  GIT_CONFIG_COUNT: "4",
  GIT_CONFIG_KEY_0: `url.${origins}/.insteadOf`,
  GIT_CONFIG_VALUE_0: "https://github.com/nemarDatasets/",
  GIT_CONFIG_KEY_1: "annex.security.allowed-ip-addresses",
  GIT_CONFIG_VALUE_1: "127.0.0.1",
  GIT_CONFIG_KEY_2: "user.name",
  GIT_CONFIG_VALUE_2: "Prepublish Test",
  GIT_CONFIG_KEY_3: "user.email",
  GIT_CONFIG_VALUE_3: "prepub-cli@example.org",
  ...extra,
});

async function spawned(
  cmd: string[],
  cwd: string,
  extra?: Record<string, string>,
): Promise<{ exitCode: number; output: string }> {
  const proc = Bun.spawn({
    cmd,
    cwd,
    env: cliEnv(extra),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, output: stripAnsi(`${stdout}\n${stderr}`) };
}

const nemar = (cwd: string, args: string[], extra?: Record<string, string>) =>
  spawned([process.execPath, "run", join(REPO_ROOT, "src/index.ts"), ...args], cwd, extra);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await spawned(["git", ...args], cwd);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.output}`);
  return r.output.trim();
}

function deposit(name: string): string {
  const dir = join(scratch.root, name);
  cpSync(join(REPO_ROOT, "test/fixtures/bids-minimal"), dir, { recursive: true });
  return dir;
}

const upload = (dir: string, name: string) =>
  nemar(scratch.root, [
    "dataset",
    "upload",
    dir,
    "--yes",
    "--skip-validation",
    "--skip-orcid",
    "--name",
    name,
    ...ATTEST,
  ]);

const keys = () => s3.keys(BUCKET, "");
const newest = () =>
  db.query("SELECT dataset_id, storage_location FROM datasets ORDER BY id DESC LIMIT 1").get() as {
    dataset_id: string;
    storage_location: string;
  };

/** Everything a session asked for stayed under the dataset's own objects, and was allowed. */
function expectSessionsConfined(id: string): void {
  const objects = `prepublish/${id}/objects/`;
  const sessions = front.log.filter((r) => r.who === "session");
  expect(sessions.length).toBeGreaterThan(0);
  expect(sessions.filter((r) => !(r.key || r.prefix || "").startsWith(objects))).toEqual([]);
  expect(sessions.filter((r) => r.status === 403)).toEqual([]);
}

/** Nothing is stored outside `prepublish/`, and a stranger can read none of it. */
async function expectAllStaged(): Promise<void> {
  expect(keys().length).toBeGreaterThan(0);
  expect(keys().filter((k) => !k.startsWith("prepublish/"))).toEqual([]);
  for (const key of keys()) {
    expect((await realFetch(`${front.bucketUrl}/${key}`)).status).toBe(403);
  }
}

describe.skipIf(!HAVE_GIT_ANNEX)("a deposit with the switch on, through the CLI", () => {
  let id: string;
  let annexKey: string;
  let clone: string;
  let depositDir: string;

  test("an upload that fails at S3 leaves the dataset staged, and the re-run finishes it there", async () => {
    depositDir = deposit("deposit");
    const policyBefore = front.bucketPolicy();
    front.failSessionWrites(/SHA256E/);
    const first = await upload(depositDir, "Staged deposit");
    front.failSessionWrites(null);
    expect(first.exitCode, first.output).toBe(1);
    ({ dataset_id: id } = newest());
    expect(newest().storage_location).toBe("prepublish");
    expect(keys().filter((k) => k.includes("SHA256E"))).toEqual([]);

    const again = await upload(depositDir, "Staged deposit");
    expect(again.exitCode, again.output).toBe(0);
    expect(again.output).toContain(`Resuming upload: ${id}`);
    expect(newest().dataset_id).toBe(id);
    annexKey = await git(depositDir, "annex", "lookupkey", EDF);
    expect(keys().sort()).toEqual(
      [
        "prepublish/access-probe.txt",
        `prepublish/${id}/objects/annex-uuid`,
        `prepublish/${id}/objects/${annexKey}`,
      ].sort(),
    );
    // git-annex took the uuid the server wrote, and records the staged place for every clone.
    const uuid = await git(depositDir, "config", "remote.nemar-s3.annex-uuid");
    const marker = s3.current(BUCKET, `prepublish/${id}/objects/annex-uuid`);
    expect(new TextDecoder().decode(marker?.data)).toBe(uuid);
    expect(s3.versions(BUCKET, `prepublish/${id}/objects/annex-uuid`)).toHaveLength(1);
    const log = await git(join(origins, `${id}.git`), "show", "git-annex:remote.log");
    expect(log).toContain(`fileprefix=prepublish/${id}/objects/`);
    expectSessionsConfined(id);
    await expectAllStaged();
    expect(front.bucketPolicy()).toBe(policyBefore);
  });

  test("a download gets the data from the staged place", async () => {
    front.log.length = 0;
    clone = join(scratch.root, "clone");
    const r = await nemar(scratch.root, ["dataset", "download", id, "--output", clone]);
    expect(r.exitCode, r.output).toBe(0);
    expect(readFileSync(join(clone, EDF))).toEqual(
      readFileSync(join(REPO_ROOT, "test/fixtures/bids-minimal", EDF)),
    );
    expect(
      front.log.some((l) => l.who === "session" && l.key.endsWith(annexKey) && l.status === 200),
    ).toBe(true);
    expectSessionsConfined(id);
  });

  test("a push from the clone sends new data to the staged place", async () => {
    writeFile(clone, "sub-02/eeg/sub-02_task-rest_eeg.edf", "second recording ".repeat(500));
    await git(clone, "annex", "add", "sub-02");
    await git(clone, "commit", "-qm", "Add sub-02");
    front.log.length = 0;
    const r = await nemar(clone, ["dataset", "push"]);
    expect(r.exitCode, r.output).toBe(0);
    const key = await git(clone, "annex", "lookupkey", "sub-02/eeg/sub-02_task-rest_eeg.edf");
    expect(keys()).toContain(`prepublish/${id}/objects/${key}`);
    expectSessionsConfined(id);
    await expectAllStaged();
  });

  test("a git-only push from a new clone asks the server where the data is, and goes through", async () => {
    // git-annex 10.20261113 and later holds the remote unverified; the push has no credentials whose
    // answer names the place, so the server is asked. On an older git-annex nothing is asked.
    const fresh = join(scratch.root, "metadata-only");
    const got = await nemar(scratch.root, ["dataset", "clone", id, "--output", fresh]);
    expect(got.exitCode, got.output).toBe(0);
    writeFile(fresh, "CHANGES", "1.0.1 A note\n");
    await git(fresh, "add", "CHANGES");
    await git(fresh, "commit", "-qm", "Add CHANGES");
    const gated = await spawned(["git", "config", "remote.nemar-s3.annex-verified"], fresh);
    if (gated.exitCode === 0 && gated.output.trim() !== "verified") {
      // The clone names the staged place and the server the public one: the clone does not decide.
      db.query("UPDATE datasets SET storage_location = 'public' WHERE dataset_id = ?").run(id);
      const refused = await nemar(fresh, ["dataset", "push", "--no-s3"]);
      db.query("UPDATE datasets SET storage_location = 'prepublish' WHERE dataset_id = ?").run(id);
      expect(refused.exitCode, refused.output).toBe(1);
      expect(refused.output).toContain("NEMAR did not vouch for it");
    } else {
      console.log("[prepublish-deposit-cli] no unverified remote here; its refusal is not asked");
    }
    const r = await nemar(fresh, ["dataset", "push", "--no-s3"]);
    expect(r.exitCode, r.output).toBe(0);
  });

  test("a folder set up for another dataset is stopped before anything is sent, and both ways out work", async () => {
    // A first upload fails at S3, its .nemar folder is deleted, and the next upload, under another
    // name, creates another dataset.
    const dir = deposit("two data'sets");
    front.failSessionWrites(/SHA256E/);
    expect((await upload(dir, "Attempt one")).exitCode).toBe(1);
    front.failSessionWrites(null);
    const one = newest().dataset_id;
    rmSync(join(dir, ".nemar"), { recursive: true });
    const before = keys();
    const stopped = await upload(dir, "Attempt two");
    const two = newest().dataset_id;
    expect(two).not.toBe(one);
    expect(stopped.exitCode, stopped.output).toBe(1);
    expect(stopped.output).toContain(`is the storage of another dataset, ${one}`);
    expect(stopped.output).toContain("Nothing was sent.");
    expect(stopped.output).not.toContain("Re-run the command to retry");
    // The server prepared the second dataset's marker; nothing else is new.
    expect(keys().filter((k) => !before.includes(k))).toEqual([
      `prepublish/${two}/objects/annex-uuid`,
    ]);

    // The copy, made with the command as printed, goes to the second dataset.
    const printed = /^ +(rsync .+)$/m.exec(stopped.output)?.[1] as string;
    const copied = await spawned(["sh", "-c", printed], dir);
    expect(copied.exitCode, `${printed}\n${copied.output}`).toBe(0);
    const fresh = await upload(`${dir}-copy`, "Attempt two");
    expect(fresh.exitCode, fresh.output).toBe(0);
    expect(keys().filter((k) => k.startsWith(`prepublish/${two}/objects/`))).toHaveLength(2);

    // And the folder itself, without .nemar and under the first name, goes on with the first.
    rmSync(join(dir, ".nemar"), { recursive: true });
    const resumed = await upload(dir, "Attempt one");
    expect(resumed.exitCode, resumed.output).toBe(0);
    expect(keys().filter((k) => k.startsWith(`prepublish/${one}/objects/`))).toHaveLength(2);
    await expectAllStaged();
  });

  test("the sandbox training goes to the staged place as well", async () => {
    front.log.length = 0;
    const r = await nemar(scratch.root, ["sandbox"], {
      NEMAR_CONFIG_DIR: account("untrained", false),
    });
    const { dataset_id, storage_location } = newest();
    expect(r.exitCode, r.output).toBe(0);
    expect(dataset_id).not.toBe(id);
    expect(storage_location).toBe("prepublish");
    expect(keys().filter((k) => k.startsWith(`prepublish/${dataset_id}/objects/`)).length).toBe(2);
    expectSessionsConfined(dataset_id);
    await expectAllStaged();
  });
});
