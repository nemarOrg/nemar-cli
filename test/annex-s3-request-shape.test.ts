/**
 * What git-annex asks of S3 for each operation NEMAR runs against `nemar-s3`, pinned request by
 * request (#941).
 *
 * The session policies in `backend/src/services/sts.ts` grant `s3:ListBucket` on the whole bucket
 * because git-annex was believed to send HeadBucket. It does not. This file records what it does
 * send, so a policy that lists only the dataset's own prefix is designed against a measurement and
 * a git-annex upgrade that changes a request fails here first:
 *
 *  - Only `initremote` on a prefix with no marker sends a bucket-level request: a version 1 list
 *    with no prefix and no parameters, and CreateBucket when that list is not answered.
 *  - `enableremote`, every copy, `fsck --fast --from` and `get` send object-level requests only.
 *  - `copy --to` asks `HEAD` for the key first; `copy --fast --to` does not.
 *
 * Real git and git-annex in real repositories, the remote configured with exactly the parameters
 * `configureS3RemoteArgs` produces, against the repository's S3 stand-in on loopback with dummy
 * credentials. Each child process gets an environment built from nothing.
 *
 * The lists were observed on git-annex 10.20261113 and must hold on 10.20251029 (the ordinary CI
 * runners). Where a version differs, `EXPECTED_BY_VERSION` holds its list.
 *
 * CI TIER: unit-pure. It runs git-annex against a loopback S3 stand-in; no live backend, no
 * database and no network beyond loopback.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, which } from "bun";
import { configureS3RemoteArgs } from "../src/lib/git-annex/s3-remote";
import { makeScratch } from "./helpers/annex-repo";
import { toolOrFail } from "./scrub/helpers/require-tools";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

setDefaultTimeout(240_000);

const annexInstalled = toolOrFail("git-annex", which("git-annex") !== null);
if (!annexInstalled) console.log("[annex-s3-request-shape] skipped: git-annex is not installed");

const MIB = 1024 * 1024;
const REMOTE = "nemar-s3";
const PREFIX = "nm099999/objects";
const REGION = "us-east-2";
/** The header the list-answering front adds to what it forwards, so a request is counted once. */
const FORWARDED = "x-shape-test-forwarded";

type Operation =
  | "initremote on a new prefix"
  | "initremote on a new prefix, the list answered"
  | "enableremote in a clone"
  | "copy --to of an unrecorded key"
  | "copy --fast --to of an unrecorded key"
  | "copy --to of a recorded key"
  | "copy --fast --to of a recorded key"
  | "fsck --fast --from"
  | "get"
  | "multipart copy --fast --to"
  | "initremote against another bucket"
  | "enableremote bucket= the real bucket"
  | "copy --fast --to after the re-point"
  | "get after the re-point"
  | "initremote, the list refused and CreateBucket answering 409"
  | "initremote, the list refused and CreateBucket answering 403"
  | "copy --to, HEAD answering 403"
  | "copy --fast --to, HEAD answering 403";

/**
 * One request as `<bucket>: <METHOD> <level>[ ?<query parameter names>]`. The level is `bucket`
 * for a request on the bucket itself, `marker` for the prefix's `annex-uuid` object and `key` for
 * any other object.
 */
const EXPECTED: Record<Operation, string[]> = {
  "initremote on a new prefix": [
    "main: GET marker",
    "main: GET bucket",
    "main: PUT bucket",
    "main: GET marker",
    "main: PUT marker",
  ],
  "initremote on a new prefix, the list answered": [
    "listed: GET marker",
    "listed: GET bucket",
    "listed: GET marker",
    "listed: PUT marker",
  ],
  "enableremote in a clone": [],
  "copy --to of an unrecorded key": ["main: HEAD key", "main: PUT key"],
  "copy --fast --to of an unrecorded key": ["main: PUT key"],
  "copy --to of a recorded key": ["main: HEAD key"],
  "copy --fast --to of a recorded key": [],
  "fsck --fast --from": ["main: HEAD key"],
  get: ["main: GET key"],
  "multipart copy --fast --to": [
    "parts: POST key ?uploads",
    "parts: PUT key ?partNumber&uploadId",
    "parts: PUT key ?partNumber&uploadId",
    "parts: PUT key ?partNumber&uploadId",
    "parts: POST key ?uploadId",
  ],
  "initremote against another bucket": [
    "empty: GET marker",
    "empty: GET bucket",
    "empty: PUT bucket",
    "empty: GET marker",
    "empty: PUT marker",
  ],
  "enableremote bucket= the real bucket": [],
  "copy --fast --to after the re-point": ["real: PUT key"],
  "get after the re-point": ["real: GET key"],
  "initremote, the list refused and CreateBucket answering 409": [
    "owned: GET marker",
    "owned: GET bucket",
    "owned: PUT bucket",
  ],
  "initremote, the list refused and CreateBucket answering 403": [
    "denied: GET marker",
    "denied: GET bucket",
    "denied: PUT bucket",
  ],
  "copy --to, HEAD answering 403": ["main: HEAD key"],
  "copy --fast --to, HEAD answering 403": ["main: PUT key"],
};

/**
 * A git-annex version whose list for an operation differs from `EXPECTED`. Empty: the two versions
 * in use (10.20251029 and 10.20261113) send the same requests for every operation above.
 */
const EXPECTED_BY_VERSION: Record<string, Partial<Record<Operation, string[]>>> = {};

interface Observed {
  requests: string[];
  exitCode: number;
  stderr: string;
}

const scratch = makeScratch("annex-s3-request-shape");
const observed = new Map<Operation, Observed>();
const seen: string[] = [];
let s3: S3Standin;
let front: ReturnType<typeof Bun.serve>;
let version = "";
let env: Record<string, string>;

function record(req: Request): void {
  if (req.headers.has(FORWARDED)) return;
  const url = new URL(req.url);
  const [bucket = "", ...rest] = url.pathname.slice(1).split("/");
  const key = decodeURIComponent(rest.join("/"));
  const level = key === "" ? "bucket" : key.endsWith("/annex-uuid") ? "marker" : "key";
  const names = [...new Set(url.searchParams.keys())].sort();
  seen.push(`${bucket}: ${req.method} ${level}${names.length ? ` ?${names.join("&")}` : ""}`);
}

async function sh(cmd: string[], cwd: string): Promise<Observed> {
  const proc = spawn({ cmd, cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { requests: [], exitCode, stderr };
}

async function must(cmd: string[], cwd: string): Promise<void> {
  const r = await sh(cmd, cwd);
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr.slice(-2000)}`);
}

/** Run one git-annex command and keep what it sent, under the operation's name. */
async function observe(operation: Operation, cmd: string[], cwd: string): Promise<Observed> {
  seen.length = 0;
  const r = await sh(cmd, cwd);
  const result = { ...r, requests: [...seen] };
  observed.set(operation, result);
  return result;
}

/** The parameters the CLI passes for `bucket`, pointed at `endpoint` (the stand-in by default). */
function remoteArgs(bucket: string, opts: { partsize?: string; endpoint?: string } = {}): string[] {
  return configureS3RemoteArgs({
    name: REMOTE,
    bucket,
    prefix: PREFIX,
    region: REGION,
    testEndpoint: opts.endpoint ?? s3.url,
    ...(opts.partsize ? { partsize: opts.partsize } : {}),
  });
}

async function newRepo(name: string): Promise<string> {
  const dir = join(scratch.root, name);
  mkdirSync(dir, { recursive: true });
  await must(["git", "init", "-q", "-b", "main"], dir);
  await must(["git", "annex", "init", "-q", name], dir);
  return dir;
}

async function addFiles(dir: string, files: Record<string, Uint8Array | string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  await must(["git", "annex", "add", "-q", ...Object.keys(files)], dir);
  await must(["git", "commit", "-q", "-m", `add ${Object.keys(files).join(" ")}`], dir);
}

const annex = (...args: string[]) => ["git", "annex", ...args];

beforeAll(async () => {
  if (!annexInstalled) return;
  s3 = startS3Standin({ region: REGION, onRequest: record });
  // The stand-in answers a version 1 list with 501, which is how the CreateBucket of `initremote`
  // is seen at all. This front answers that one request as an empty bucket would and passes
  // everything else to the stand-in, to show what `initremote` sends when the list is answered.
  front = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      record(req);
      const url = new URL(req.url);
      const segments = url.pathname.split("/").filter(Boolean);
      if (req.method === "GET" && segments.length === 1 && url.search === "") {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${segments[0]}</Name><Prefix></Prefix><Marker></Marker><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated></ListBucketResult>`,
          { headers: { "content-type": "application/xml" } },
        );
      }
      const headers = new Headers(req.headers);
      headers.set(FORWARDED, "1");
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.bytes();
      return fetch(`${s3.url.replace(/\/+$/, "")}${url.pathname}${url.search}`, {
        method: req.method,
        headers,
        body,
      });
    },
  });
  const home = join(scratch.root, "home");
  mkdirSync(home, { recursive: true });
  env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "NEMAR Test",
    GIT_AUTHOR_EMAIL: "test@nemar.test",
    GIT_COMMITTER_NAME: "NEMAR Test",
    GIT_COMMITTER_EMAIL: "test@nemar.test",
    // git-annex refuses loopback addresses unless told otherwise.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "annex.security.allowed-ip-addresses",
    GIT_CONFIG_VALUE_0: "127.0.0.1",
    AWS_ACCESS_KEY_ID: "ASIATESTDUMMY000001",
    AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForShapeTest",
    AWS_SESSION_TOKEN: "dummy-session-token-for-shape-test",
  };
  const raw = spawn({ cmd: annex("version", "--raw"), env, stdout: "pipe", stderr: "ignore" });
  version = (await new Response(raw.stdout).text()).trim();
  await raw.exited;
  console.log(`[annex-s3-request-shape] git-annex ${version}`);

  // ---- the ordinary life of one remote: bucket "main" ----
  const main = await newRepo("main");
  await observe(
    "initremote on a new prefix",
    annex("initremote", REMOTE, ...remoteArgs("main")),
    main,
  );
  await addFiles(main, {
    "a.bin": "a".repeat(4096),
    "b.bin": "b".repeat(4096),
    "c.bin": "c".repeat(4096),
    "d.bin": "d".repeat(4096),
  });
  await observe("copy --to of an unrecorded key", annex("copy", "--to", REMOTE, "a.bin"), main);
  await observe(
    "copy --fast --to of an unrecorded key",
    annex("copy", "--fast", "--to", REMOTE, "b.bin"),
    main,
  );
  await observe("copy --to of a recorded key", annex("copy", "--to", REMOTE, "a.bin"), main);
  await observe(
    "copy --fast --to of a recorded key",
    annex("copy", "--fast", "--to", REMOTE, "a.bin"),
    main,
  );
  await observe("fsck --fast --from", annex("fsck", "--fast", "--from", REMOTE, "a.bin"), main);

  // ---- a clone enables the remote and downloads ----
  const bare = join(scratch.root, "origin.git");
  await must(["git", "init", "-q", "--bare", "-b", "main", bare], scratch.root);
  await must(["git", "push", "-q", bare, "main", "git-annex"], main);
  const clone = join(scratch.root, "clone");
  await must(["git", "clone", "-q", bare, clone], scratch.root);
  await must(annex("init", "-q", "clone"), clone);
  await observe(
    "enableremote in a clone",
    annex("enableremote", REMOTE, ...remoteArgs("main")),
    clone,
  );
  await observe("get", annex("get", "a.bin"), clone);

  // ---- HEAD refused, as a session that may not list might see it for a key that is not there ----
  s3.inject("HeadObject", { code: "AccessDenied", status: 403 });
  await observe("copy --to, HEAD answering 403", annex("copy", "--to", REMOTE, "c.bin"), main);
  await observe(
    "copy --fast --to, HEAD answering 403",
    annex("copy", "--fast", "--to", REMOTE, "d.bin"),
    main,
  );
  s3.clearFaults();

  // ---- the list answered: bucket "listed", through the front ----
  const listed = await newRepo("listed");
  await observe(
    "initremote on a new prefix, the list answered",
    annex(
      "initremote",
      REMOTE,
      ...remoteArgs("listed", { endpoint: `http://127.0.0.1:${front.port}` }),
    ),
    listed,
  );

  // ---- multipart: bucket "parts", 6 MiB parts, a 13 MiB file ----
  const parts = await newRepo("parts");
  await must(annex("initremote", REMOTE, ...remoteArgs("parts", { partsize: "6MiB" })), parts);
  await addFiles(parts, { "big.bin": new Uint8Array(13 * MIB).fill(7) });
  await observe(
    "multipart copy --fast --to",
    annex("copy", "--fast", "--to", REMOTE, "big.bin"),
    parts,
  );

  // ---- initialized against bucket "empty", then pointed at bucket "real" ----
  const repoint = await newRepo("repoint");
  await observe(
    "initremote against another bucket",
    annex("initremote", REMOTE, ...remoteArgs("empty")),
    repoint,
  );
  await observe(
    "enableremote bucket= the real bucket",
    annex("enableremote", REMOTE, "bucket=real"),
    repoint,
  );
  await addFiles(repoint, { "e.bin": "e".repeat(4096) });
  await observe(
    "copy --fast --to after the re-point",
    annex("copy", "--fast", "--to", REMOTE, "e.bin"),
    repoint,
  );
  await must(annex("drop", "--force", "-q", "e.bin"), repoint);
  await observe("get after the re-point", annex("get", "e.bin"), repoint);

  // ---- initremote where the bucket can be neither listed nor created ----
  for (const [operation, bucket, fault] of [
    [
      "initremote, the list refused and CreateBucket answering 409",
      "owned",
      { code: "BucketAlreadyOwnedByYou", status: 409 },
    ],
    [
      "initremote, the list refused and CreateBucket answering 403",
      "denied",
      { code: "AccessDenied", status: 403 },
    ],
  ] as const) {
    const repo = await newRepo(bucket);
    s3.inject("CreateBucket", fault);
    await observe(operation, annex("initremote", REMOTE, ...remoteArgs(bucket)), repo);
    s3.clearFaults();
  }
});

afterAll(() => {
  s3?.stop();
  front?.stop(true);
  scratch.cleanup();
});

test.if(process.env.CI === "true")("git-annex is present in CI", () => {
  expect(which("git-annex")).not.toBeNull();
});

describe.skipIf(!annexInstalled)("what git-annex sends to S3", () => {
  const expectedFor = (operation: Operation) =>
    EXPECTED_BY_VERSION[version]?.[operation] ?? EXPECTED[operation];
  const result = (operation: Operation): Observed => {
    const r = observed.get(operation);
    if (!r) throw new Error(`"${operation}" was never run`);
    return r;
  };

  for (const operation of Object.keys(EXPECTED) as Operation[]) {
    test(`${operation}: the requests, in order`, () => {
      expect({ operation, requests: result(operation).requests }).toEqual({
        operation,
        requests: expectedFor(operation),
      });
    });
  }

  test("no operation but initremote sends a bucket-level request", () => {
    for (const [operation, r] of observed) {
      if (operation.startsWith("initremote")) continue;
      expect({ operation, bucketLevel: r.requests.filter((s) => / bucket( |$)/.test(s)) }).toEqual({
        operation,
        bucketLevel: [],
      });
    }
  });

  test("git-annex never sends HeadBucket", () => {
    const all = [...observed.values()].flatMap((r) => r.requests);
    expect(all.length).toBeGreaterThan(20);
    expect(all.filter((s) => /: HEAD bucket/.test(s))).toEqual([]);
  });

  test("every operation that is meant to work exits 0", () => {
    const failing = [...observed]
      .filter(([, r]) => r.exitCode !== 0)
      .map(([operation]) => operation);
    expect(failing.sort()).toEqual([
      "copy --to, HEAD answering 403",
      "initremote, the list refused and CreateBucket answering 403",
      "initremote, the list refused and CreateBucket answering 409",
    ]);
  });

  test("HEAD answering 403 fails a copy without --fast and sends nothing; --fast uploads without asking", () => {
    expect(result("copy --to, HEAD answering 403").exitCode).not.toBe(0);
    expect(s3.keys("main", `${PREFIX}/`).filter((k) => !k.endsWith("/annex-uuid"))).toHaveLength(3);
    expect(result("copy --fast --to, HEAD answering 403").exitCode).toBe(0);
    expect(s3.calls("HeadObject").filter((c) => c.status === 403)).toHaveLength(1);
  });

  test("initremote fails when the list is refused and CreateBucket answers 409 or 403, and writes no marker", () => {
    for (const bucket of ["owned", "denied"]) expect(s3.keys(bucket, "")).toEqual([]);
    expect(result("initremote, the list refused and CreateBucket answering 409").stderr).toContain(
      "BucketAlreadyOwnedByYou",
    );
    expect(result("initremote, the list refused and CreateBucket answering 403").stderr).toContain(
      "AccessDenied",
    );
  });

  test("an answered list means no CreateBucket, and the marker is written", () => {
    expect(s3.keys("listed", "")).toEqual([`${PREFIX}/annex-uuid`]);
    expect(s3.calls("CreateBucket").filter((c) => c.bucket === "listed")).toEqual([]);
  });

  test("the multipart upload is three parts and the object is whole", () => {
    const keys = s3.keys("parts", `${PREFIX}/`).filter((k) => !k.endsWith("/annex-uuid"));
    expect(keys).toHaveLength(1);
    expect(s3.current("parts", keys[0] as string)?.data.length).toBe(13 * MIB);
    expect(s3.openUploads()).toBe(0);
  });

  test("a remote initialized against another bucket and re-pointed never touches the real bucket in setup", async () => {
    // The marker stays where initremote wrote it; the real bucket holds only the copied key.
    expect(s3.keys("empty", "")).toEqual([`${PREFIX}/annex-uuid`]);
    const real = s3.keys("real", "");
    expect(real).toHaveLength(1);
    expect(real[0]).toStartWith(`${PREFIX}/SHA256E-s4096--`);
    // One remote.log line, and it names the real bucket.
    const repo = join(scratch.root, "repoint");
    const log = spawn({
      cmd: ["git", "cat-file", "-p", "git-annex:remote.log"],
      cwd: repo,
      env,
      stdout: "pipe",
      stderr: "ignore",
    });
    const lines = (await new Response(log.stdout).text()).split("\n").filter(Boolean);
    await log.exited;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(" bucket=real ");
    expect(lines[0]).not.toContain("bucket=empty");
    expect(statSync(join(repo, "e.bin")).size).toBe(4096);
  });
});
