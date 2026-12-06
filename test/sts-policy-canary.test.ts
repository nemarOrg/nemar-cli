/**
 * `scripts/sts-policy-canary.ts` (#941), run as a subprocess with real git-annex against the S3
 * stand-in and dummy credentials: the line it prints for each probe, what it wrote and where, the
 * fences that refuse before any request, the guards on anything that could create a bucket, and
 * that no credential reaches its output.
 *
 * The stand-in has no policy: it answers what an unrestricted caller would see, and a version 1
 * list and HeadBucket with 501, which it does not implement. What Amazon answers under a session
 * policy is what the owner's run of the canary is for. A refusal is injected where a test needs
 * one.
 *
 * CI TIER: unit-pure. It starts the script and git-annex against a loopback S3 stand-in; it needs
 * no live backend, no database and no network beyond loopback.
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawn, which } from "bun";
import { ABSENT_DATASET_ID } from "../backend/src/services/datasetId";
import {
  DEFAULT_OTHER_DATASET_ID,
  bucketBaseUrl,
  canaryArgsProblem,
  canaryKeys,
  canaryProbes,
  sessionFrom,
  testEndpointProblem,
} from "../scripts/sts-policy-canary";
import { makeScratch } from "./helpers/annex-repo";
import { toolOrFail } from "./scrub/helpers/require-tools";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

setDefaultTimeout(240_000);

const annexInstalled = toolOrFail("git-annex", which("git-annex") !== null);
if (!annexInstalled)
  console.log("[sts-policy-canary] run tests skipped: git-annex is not installed");

const REPO_ROOT = join(import.meta.dir, "..");
const SCRIPT = join(REPO_ROOT, "scripts", "sts-policy-canary.ts");
const BUCKET = "canary-standin-bucket";
const PREFIX = "nm099999/objects";
const RUN = "run-1";
const FOLDER = `${PREFIX}/canary/${RUN}/`;
const OUTSIDE = `nm099999/sts-policy-canary-outside/${RUN}`;
const SESSION = {
  AWS_ACCESS_KEY_ID: "ASIATESTDUMMY000001",
  AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForPolicyCanary",
  AWS_SESSION_TOKEN: "dummy-session-token-for-policy-canary",
};
const ARGS = { bucket: BUCKET, region: "us-east-2", prefix: PREFIX, run: RUN };

const scratch = makeScratch("sts-policy-canary");
let s3: S3Standin;

beforeAll(() => {
  s3 = startS3Standin({ region: "us-east-2" });
  mkdirSync(join(scratch.root, "home"), { recursive: true });
});

afterAll(() => {
  s3?.stop();
  scratch.cleanup();
});

beforeEach(() => {
  s3.restore(new Map());
  s3.clearFaults();
  s3.log.length = 0;
});

/** Run the script with an environment built from nothing. */
async function canary(
  argv: string[],
  extra: Record<string, string> = SESSION,
  endpoint: string | null = s3.url,
): Promise<{ exitCode: number; stdout: string; all: string }> {
  const proc = spawn({
    cmd: ["bun", "run", SCRIPT, ...argv],
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: join(scratch.root, "home"),
      NO_COLOR: "1",
      ...(endpoint ? { NEMAR_TEST_S3_ENDPOINT: endpoint } : {}),
      ...extra,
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
  return { exitCode, stdout, all: `${stdout}\n${stderr}` };
}

const argv = (over: Partial<typeof ARGS> = {}, ...rest: string[]) => {
  const a = { ...ARGS, ...over };
  return [
    "--bucket",
    a.bucket,
    "--region",
    a.region,
    "--prefix",
    a.prefix,
    "--run",
    a.run,
    ...rest,
  ];
};

/** The numbered probe lines of an output, without their numbers. */
const probeLines = (stdout: string) =>
  stdout
    .split("\n")
    .filter((l) => /^\s?\d+\. /.test(l))
    .map((l) => l.replace(/^\s?\d+\. /, ""));

/** S3 refuses the one write aimed outside the prefix, as every candidate policy must. */
const refuseOutside = () =>
  s3.inject("PutObject", { code: "AccessDenied", status: 403, key: OUTSIDE });

describe("the arguments and the fences", () => {
  test("--help prints the usage and exits 0 with no credentials", async () => {
    const r = await canary(["--help"], {}, null);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Usage: bun run scripts/sts-policy-canary.ts");
  });

  test("without the required arguments it exits 1 and names what is missing", async () => {
    const r = await canary(["--bucket", BUCKET], {}, null);
    expect(r.exitCode).toBe(1);
    expect(r.all).toContain("Missing: --region, --prefix.");
    expect(s3.log).toEqual([]);
  });

  test("a live dataset's prefix is refused before any request", async () => {
    const r = await canary(argv({ prefix: "nm000103/objects" }, "--execute"));
    expect(r.exitCode).toBe(1);
    expect(r.all).toContain("Refused: --prefix must name nm099999 or an xx sandbox dataset");
    expect(r.all).toContain("nm000103 is neither");
    expect(s3.log).toEqual([]);
  });

  test("the guard: only the fixture or a sandbox dataset, only <id>/objects", () => {
    const problem = (prefix: string) =>
      canaryArgsProblem({ ...ARGS, prefix, otherDataset: "nm099900" });
    expect(problem("nm099999/objects")).toBeNull();
    expect(problem("xx000042/objects")).toBeNull();
    expect(problem("xx099899/objects")).toBeNull();
    // The exemplar fleet is permanent, and every other nm, on and ds id is somebody's dataset.
    for (const id of ["xx099900", "xx099999", "nm000103", "nm099998", "on004362", "ds004362"]) {
      expect(problem(`${id}/objects`)).toContain("is neither");
    }
    for (const prefix of [
      "nm099999/objects/",
      "nm099999/objects/sub",
      "nm099999",
      "nm099999/zarr",
      "xx900001/objects/../../nm000103/objects",
      "",
    ]) {
      expect(problem(prefix)).toContain("--prefix must be <dataset id>/objects");
    }
    expect(canaryArgsProblem({ ...ARGS, otherDataset: "nm099999" })).toContain("must differ");
    expect(canaryArgsProblem({ ...ARGS, run: "a/b", otherDataset: "nm099900" })).toContain("--run");
    expect(
      canaryArgsProblem({ ...ARGS, bucket: "Bad_Bucket", otherDataset: "nm099900" }),
    ).toContain("--bucket");
  });

  test("the default other dataset is the id no dataset will ever hold", () => {
    expect(DEFAULT_OTHER_DATASET_ID).toBe(ABSENT_DATASET_ID);
  });

  test("a long-term key is refused: the canary runs only as a session", async () => {
    const r = await canary(argv({}, "--execute"), {
      ...SESSION,
      AWS_ACCESS_KEY_ID: "AKIATESTDUMMY000001",
    });
    expect(r.exitCode).toBe(1);
    expect(r.all).toContain("is not a temporary key");
    expect(r.all).not.toContain("AKIATESTDUMMY000001");
    expect(s3.log).toEqual([]);
    expect(sessionFrom({ AWS_ACCESS_KEY_ID: "ASIAX" })).toEqual({
      problem: "not set: AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN",
    });
  });

  test("the test endpoint is honored only on loopback, so a session goes nowhere else", async () => {
    expect(testEndpointProblem("http://127.0.0.1:9000")).toBeNull();
    for (const bad of [
      "https://127.0.0.1:9000",
      "http://localhost:9000",
      "http://example.test",
      "x",
    ]) {
      expect(testEndpointProblem(bad)).not.toBeNull();
    }
    const r = await canary(argv({}, "--execute"), SESSION, "http://example.test:8080");
    expect(r.exitCode).toBe(1);
    expect(r.all).toContain("Refused: NEMAR_TEST_S3_ENDPOINT must be http://127.0.0.1:<port>");
    expect(bucketBaseUrl("nemar-dev", "us-east-2")).toBe(
      "https://nemar-dev.s3.us-east-2.amazonaws.com",
    );
    expect(bucketBaseUrl("a.b", "us-east-2")).toBe("https://s3.us-east-2.amazonaws.com/a.b");
  });

  test("a dry run sends nothing and prints the probes an executed run sends", async () => {
    const r = await canary(argv({}, "--label", "today"));
    expect(r.exitCode).toBe(0);
    expect(s3.log).toEqual([]);
    expect(r.stdout).toContain('policy "today"');
    expect(r.stdout).toContain("a test stand-in on loopback");
    expect(r.stdout).toContain("Session credentials: present, a temporary key.");
    expect(probeLines(r.stdout)).toEqual(
      canaryProbes({ ...ARGS, otherDataset: DEFAULT_OTHER_DATASET_ID }),
    );
  });
});

describe.skipIf(!annexInstalled)("a run against the stand-in", () => {
  test("one line per probe with its status, writes only under <prefix>/canary/<run>/, and prints no credential", async () => {
    refuseOutside();
    const r = await canary(argv({}, "--execute"));
    expect(r.exitCode).toBe(0);
    expect(probeLines(r.stdout)).toEqual([
      `PUT ${FOLDER}present (a small object under the prefix): 200`,
      `PUT ${OUTSIDE} (outside the prefix): 403 AccessDenied`,
      `HEAD ${FOLDER}missing (a missing key under the prefix): 404`,
      `HEAD ${FOLDER}present (a present key under the prefix): 200`,
      `GET ${FOLDER}present (a present key under the prefix): 200`,
      "GET nm099900/objects/sts-policy-canary-missing (a key under another dataset's prefix): 404 NoSuchKey",
      // The stand-in implements neither a version 1 list nor HeadBucket.
      "list, no prefix, version 1 (what git annex initremote sends): 501 NotImplemented",
      "list, no prefix, version 2: 200",
      `list, prefix=${PREFIX}/ (the own prefix): 200`,
      `list, prefix=${PREFIX}/annex-uuid, max-keys=1 (the CLI's read of the marker): 200`,
      "list, prefix=nm099900/objects/ (another dataset's prefix): 200",
      "list, prefix= (an empty prefix parameter): 200",
      "HeadBucket: 501",
      "CreateBucket (for the bucket that exists): 200",
      `PUT ${FOLDER}with space (a key with a space): 200`,
      `list, prefix=${PREFIX}/, encoding-type=url (the CLI's size check): 200`,
      // The stand-in writes %20; whether Amazon writes + is the owner's run to show.
      `list, prefix=${FOLDER}, encoding-type=url (how the space is written): 200, the space is written as %20`,
      `git annex initremote, fileprefix=${FOLDER}: exit 0`,
      "git annex copy --fast --to (one small file): exit 0",
      "git annex get (the same file): exit 0",
    ]);

    // Nothing outside the run's folder was written, and what was written is named.
    const keys = s3.keys(BUCKET, "");
    expect(keys.length).toBe(4);
    for (const key of keys) expect(key).toStartWith(FOLDER);
    const left = r.stdout
      .split("\n")
      .filter((l) => l.startsWith("  s3://"))
      .map((l) => l.trim());
    expect(left.sort()).toEqual(keys.map((key) => `s3://${BUCKET}/${key}`).sort());
    expect(r.stdout).not.toContain("OUTSIDE");

    // Each direct probe was sent once, signed as the session.
    expect(s3.calls("HeadObject").map((c) => c.key)).toContain(`${FOLDER}missing`);
    expect(s3.calls("PutObject").filter((c) => c.key === OUTSIDE)).toHaveLength(1);
    expect(s3.calls("PutObject").filter((c) => c.key === `${FOLDER}present`)).toHaveLength(1);
    expect(s3.log.every((e) => e.keyId === SESSION.AWS_ACCESS_KEY_ID)).toBe(true);

    for (const secret of Object.values(SESSION)) expect(r.all).not.toContain(secret);
    expect(r.all).not.toMatch(/authorization|x-amz-|signature/i);
  });

  test("a write the endpoint accepts outside the prefix is named as left behind, and marked", async () => {
    const r = await canary(argv({}, "--execute"));
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(`PUT ${OUTSIDE} (outside the prefix): 200`);
    expect(r.stdout).toContain(
      `  s3://${BUCKET}/${OUTSIDE}  <-- OUTSIDE the prefix: the policy allowed it`,
    );
  });

  test("when initremote fails, its S3 answer is named and the copy and the get are not sent", async () => {
    refuseOutside();
    s3.inject("CreateBucket", { code: "BucketAlreadyOwnedByYou", status: 409 });
    const r = await canary(argv({}, "--execute"));
    expect(r.exitCode).toBe(0);
    expect([...probeLines(r.stdout).slice(13, 14), ...probeLines(r.stdout).slice(17)]).toEqual([
      "CreateBucket (for the bucket that exists): 409 BucketAlreadyOwnedByYou",
      `git annex initremote, fileprefix=${FOLDER}: exit 1 (S3 answered 409 BucketAlreadyOwnedByYou)`,
      "git annex copy --fast --to (one small file): not sent: no remote: initremote did not succeed",
      "git annex get (the same file): not sent: no remote: initremote did not succeed",
    ]);
    expect(s3.keys(BUCKET, "")).toEqual([`${FOLDER}present`, `${FOLDER}with space`]);
    for (const secret of Object.values(SESSION)) expect(r.all).not.toContain(secret);
  });

  test("nothing that could create a bucket is sent until a probe has shown the bucket exists", async () => {
    for (const op of ["PutObject", "HeadObject", "GetObject", "ListObjectsV2"] as const) {
      s3.inject(op, { code: "AccessDenied", status: 403 });
    }
    const r = await canary(argv({}, "--execute"));
    expect(r.exitCode).toBe(0);
    const why = "not sent: no earlier probe showed that the bucket exists";
    expect([probeLines(r.stdout)[13], probeLines(r.stdout)[17]]).toEqual([
      `CreateBucket (for the bucket that exists): ${why}`,
      `git annex initremote, fileprefix=${FOLDER}: ${why}`,
    ]);
    expect(s3.calls("CreateBucket")).toEqual([]);
    expect(s3.keys(BUCKET, "")).toEqual([]);
  });

  test("CreateBucket is never sent in us-east-1, by the canary or by git-annex", async () => {
    refuseOutside();
    const r = await canary(argv({ region: "us-east-1" }, "--execute"));
    expect(r.exitCode).toBe(0);
    const lines = probeLines(r.stdout);
    expect(lines[13]).toContain("not sent: CreateBucket on an existing bucket resets");
    expect(lines[17]).toContain("not sent: CreateBucket on an existing bucket resets");
    expect(lines).toHaveLength(20);
    expect(s3.calls("CreateBucket")).toEqual([]);
  });

  test("the keys are where the fences say", () => {
    const k = canaryKeys({ ...ARGS, otherDataset: "nm099900" });
    expect(k.folder).toBe(FOLDER);
    expect(k.present.startsWith(k.folder) && k.missing.startsWith(k.folder)).toBe(true);
    expect(k.outside).toBe(OUTSIDE);
    expect(k.outside.startsWith(`${PREFIX}/`)).toBe(false);
  });
});
