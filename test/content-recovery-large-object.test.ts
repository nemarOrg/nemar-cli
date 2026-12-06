/**
 * A missing key above the single-copy limit whose only source is unpinned (#2900, ADR 0164), driven
 * through `recoverDatasetContent` to `recoveryReportBody` and the import tree gate.
 *
 * Real throughout, as in `content-recovery-verdict.test.ts`: a real git-annex repository cloned
 * from a local bare origin, and every S3 call the real `aws` against the S3 stand-in, which holds
 * both buckets. The limits are injected so the multipart path runs on megabytes: a copy is
 * multipart above 8 MiB, its parts are 5 MiB (S3's minimum, which the stand-in enforces), and the
 * read-back hashes 4 MiB at a time. The production defaults are asserted, not exercised.
 *
 * The two keys of the tree, both above the limit, unpinned, and missing from the destination:
 *  - `big`: the source serves it. Recovered by a multipart copy held to one version, and proven by
 *    reading the copy back and hashing it against the key's own SHA-256.
 *  - `refused`: the source refuses the signed HEAD and the anonymous one: `unrecoverable`, the
 *    same rule as for a key of any size, and the report covers it.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { which } from "bun";
import type { ContentRecoveryReport } from "../shared/content-recovery-report";
import {
  COPY_OBJECT_LIMIT,
  HASH_RANGE_SIZE,
  MULTIPART_PART_SIZE,
  type RecoveryLimits,
} from "../src/lib/content-recovery";
import { keySetDigest, recoveryReportBody } from "../src/lib/content-recovery-report";
import {
  type DatasetRecoveryOutcome,
  recoverDatasetContent,
} from "../src/lib/fleet-content-recovery";
import { listAnnexedKeys } from "../src/lib/git-annex/transfer";
import { treeGate } from "../src/lib/import-finalize-gate";
import { listExistingObjects } from "../src/lib/s3-server-copy";
import { makeScratch, run } from "./helpers/annex-repo";
import { useTestGitIdentity } from "./helpers/git-identity";
import { toolOrFail } from "./scrub/helpers/require-tools";
import { type S3Standin, type Snapshot, startS3Standin } from "./scrub/helpers/s3-standin";

const ID = "on099968";
const UPSTREAM = "openneuro.org";
const DEST_PREFIX = `${ID}/objects/`;
const REGION = "us-east-2";
const MIB = 1024 ** 2;
const LIMITS: RecoveryLimits = {
  copyObjectLimit: 8 * MIB,
  partSize: 5 * MIB,
  hashRangeSize: 4 * MIB,
};
const NAMES = ["big", "refused"] as const;
type Name = (typeof NAMES)[number];
const SIZES: Record<Name, number> = { big: 11 * MIB + 123, refused: 9 * MIB + 7 };
const SIGNED = "ASIATESTDUMMY000002";

const awsInstalled = toolOrFail("aws", which("aws") !== null);

/** `size` bytes that differ from part to part and from seed to seed. */
function content(size: number, seed: number): Buffer {
  const out = Buffer.alloc(size);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

async function ok(cmd: string[], cwd: string): Promise<string> {
  const r = await run(cmd, cwd);
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

test("the production limits: one copy up to 5 GiB, 1 GiB parts, 256 MiB read back at a time", () => {
  expect(COPY_OBJECT_LIMIT).toBe(5 * 1024 ** 3);
  expect(MULTIPART_PART_SIZE).toBe(1024 ** 3);
  expect(HASH_RANGE_SIZE).toBe(256 * 1024 ** 2);
});

describe.skipIf(!awsInstalled)("an unpinned key above the single-copy limit", () => {
  let scratch: { root: string; cleanup: () => void };
  let restoreIdentity: () => void;
  let stand: S3Standin;
  let origin: string;
  let keys: Record<Name, string>;
  let treeKeys: Set<string>;
  let clean: Snapshot;
  let runs = 0;
  let saved: Array<readonly [string, string | undefined]> = [];
  const bytes = (name: Name) => content(SIZES[name], NAMES.indexOf(name) + 11);
  const sourceKey = (name: Name) => `ds${ID.slice(2)}/sub-01/eeg/${name}.edf`;
  const destKey = (name: Name) => `${DEST_PREFIX}${keys[name]}`;

  beforeAll(async () => {
    restoreIdentity = useTestGitIdentity();
    scratch = makeScratch("recovery-large");
    stand = startS3Standin({ region: REGION });
    const home = join(scratch.root, "aws-home");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config"),
      `[profile recovery-large]\nregion = ${REGION}\nendpoint_url = ${stand.url}\n`,
    );
    writeFileSync(join(home, "credentials"), "");
    const awsEnv: Record<string, string> = {
      HOME: home,
      AWS_ACCESS_KEY_ID: SIGNED,
      AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForRecoveryLarge",
      AWS_CONFIG_FILE: join(home, "config"),
      AWS_SHARED_CREDENTIALS_FILE: join(home, "credentials"),
      AWS_EC2_METADATA_DISABLED: "true",
      AWS_MAX_ATTEMPTS: "1",
      AWS_PROFILE: "recovery-large",
      AWS_DEFAULT_REGION: REGION,
    };
    // The recovery's upstream listing reads the process environment, so it is set for the file.
    saved = Object.keys(awsEnv).map((k) => [k, process.env[k]] as const);
    Object.assign(process.env, awsEnv);

    const work = join(scratch.root, "work");
    mkdirSync(join(work, "sub-01", "eeg"), { recursive: true });
    await ok(["git", "init", "-q", "-b", "main"], work);
    await ok(["git", "annex", "init", "-q", "import"], work);
    for (const name of NAMES) writeFileSync(join(work, `sub-01/eeg/${name}.edf`), bytes(name));
    await ok(
      [
        "git",
        "-c",
        "annex.backend=SHA256E",
        "-c",
        "annex.largefiles=anything",
        "annex",
        "add",
        "-q",
        ".",
      ],
      work,
    );
    await ok(["git", "commit", "-qm", "imported"], work);
    const byPath = await listAnnexedKeys(work);
    keys = Object.fromEntries(
      NAMES.map((name) => [name, byPath.get(`sub-01/eeg/${name}.edf`) as string]),
    ) as Record<Name, string>;
    for (const name of NAMES) {
      expect(keys[name]).toBe(
        `SHA256E-s${SIZES[name]}--${createHash("sha256").update(bytes(name)).digest("hex")}.edf`,
      );
      // Both are above the injected limit, so neither can be one CopyObject.
      expect(SIZES[name]).toBeGreaterThan(LIMITS.copyObjectLimit as number);
    }
    treeKeys = new Set(Object.values(keys));
    origin = join(scratch.root, `${ID}.git`);
    await ok(["git", "init", "-q", "--bare", "-b", "main", origin], scratch.root);
    await ok(["git", "push", "-q", origin, "main", "git-annex"], work);

    for (const name of NAMES)
      stand.putObject(UPSTREAM, sourceKey(name), new Uint8Array(bytes(name)));
    clean = stand.snapshot();
  }, 120_000);

  afterAll(() => {
    for (const [k, v] of saved) {
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    }
    stand?.stop();
    restoreIdentity?.();
    scratch?.cleanup();
  });

  /** The state every test starts from: the source as imported, nothing at the destination. */
  function reset(): number {
    stand.restore(clean);
    stand.clearFaults();
    stand.setCopySourceVersionMode("honor");
    stand.setIgnoreIfMatch(false);
    // `refused`: the source answers 403 to every HEAD of it, signed or not.
    stand.inject("HeadObject", { code: "AccessDenied", status: 403, key: sourceKey("refused") });
    return stand.log.length;
  }
  const destination = () => listExistingObjects("nemar", DEST_PREFIX, REGION);
  const recover = (): Promise<DatasetRecoveryOutcome> =>
    recoverDatasetContent(ID, destination, {
      workRoot: join(scratch.root, `recovery-work-${++runs}`),
      apply: true,
      originUrl: origin,
      concurrency: 1,
      limits: LIMITS,
    });
  const of = (o: DatasetRecoveryOutcome, name: Name) => {
    const found = o.keys.find((k) => k.key === keys[name]);
    if (!found) throw new Error(`no outcome for ${name}: ${o.error ?? "not acted on"}`);
    return found;
  };
  function reportOf(o: DatasetRecoveryOutcome): ContentRecoveryReport {
    const body = recoveryReportBody(o, true);
    if (body === null) throw new Error("the applied, measured run recorded no report");
    const { applied: _applied, ...stored } = body;
    return { dataset_id: ID, reported_at: "2026-12-05 12:00:00", ...stored };
  }
  const gate = async (report: ContentRecoveryReport) =>
    treeGate(
      treeKeys,
      await destination(),
      { bucket: "nemar", datasetId: ID, manifestItems: 2 },
      report,
    );
  const since = (mark: number, op: string, key: string) =>
    stand.log.slice(mark).filter((e) => e.op === op && e.key === key);
  /** Nothing of `big` is at the destination: no version, no delete marker, no open upload. */
  const expectNothingLanded = (mark: number) => {
    expect(since(mark, "CompleteMultipartUpload", destKey("big"))).toEqual([]);
    expect(stand.versions("nemar", destKey("big"))).toEqual([]);
    expect(stand.openUploads()).toBe(0);
  };

  test("a part that answers 5xx is `failed` with the upload aborted, and a rerun recovers the key and passes the gate", async () => {
    const mark = reset();
    stand.inject("UploadPartCopy", { code: "InternalError", status: 500, key: destKey("big") });

    const first = await recover();
    expect(first.error).toBeUndefined();
    const failed = of(first, "big");
    expect(failed.action).toBe("failed");
    // The transfer's own fault, reported as it happened: never read as the source refusing.
    expect(failed.detail).toMatch(/^upload-part-copy \d+ failed: .*\(InternalError\)/);
    expect(failed.sourceHoldsUnproven).toBeUndefined();
    expect(since(mark, "AbortMultipartUpload", destKey("big")).map((e) => e.status)).toEqual([204]);
    expectNothingLanded(mark);
    // A failed key is not in the report's set, so the mirror does not pass.
    const refusedGate = await gate(reportOf(first));
    expect(refusedGate.ok).toBe(false);

    // The rerun, with what a killed run would have left: an open upload for this key, and one for
    // another key that merely starts with this one's name, which is not this run's to abort.
    stand.clearFaults();
    stand.inject("HeadObject", { code: "AccessDenied", status: 403, key: sourceKey("refused") });
    for (const key of [destKey("big"), `${destKey("big")}.other`]) {
      const res = await fetch(`${stand.url}/nemar/${key}?uploads`, { method: "POST" });
      expect(res.status).toBe(200);
    }
    expect(stand.openUploads()).toBe(2);
    const rerun = stand.log.length;

    const second = await recover();
    expect(second.error).toBeUndefined();
    expect(of(second, "big")).toMatchObject({
      action: "recovered",
      origin: "version-match",
      verification: "streamed-hash",
    });
    // The bytes the bucket holds are the key's.
    const landed = stand.current("nemar", destKey("big"));
    expect(landed?.data.length).toBe(SIZES.big);
    expect(
      createHash("sha256")
        .update(landed?.data ?? new Uint8Array())
        .digest("hex"),
    ).toBe(createHash("sha256").update(bytes("big")).digest("hex"));
    // The stale upload was aborted before the copy, and only that one.
    expect(stand.openUploads()).toBe(1);
    // Every part named the source's version and was held to its ETag.
    const source = stand.current(UPSTREAM, sourceKey("big"));
    const parts = since(rerun, "UploadPartCopy", destKey("big"));
    expect(parts.map((p) => p.partNumber).sort()).toEqual([1, 2, 3]);
    for (const part of parts) {
      expect(part.status).toBe(200);
      expect(part.ifMatch).toBe(source?.etag);
      expect(part.copySource).toContain(`versionId=${source?.versionId}`);
    }
    // The copy was read back in ranges, from the version that was assembled, and counted.
    const reads = since(rerun, "GetObject", destKey("big"));
    expect(reads.map((r) => r.range)).toEqual([
      `bytes=0-${4 * MIB - 1}`,
      `bytes=${4 * MIB}-${8 * MIB - 1}`,
      `bytes=${8 * MIB}-${SIZES.big - 1}`,
    ]);
    expect(new Set(reads.map((r) => r.versionId))).toEqual(new Set([landed?.versionId]));

    // `refused` follows the rule of any key: the signed HEAD and the anonymous one both refused,
    // and no copy was started from a source that would not answer.
    const refused = of(second, "refused");
    expect(refused.action).toBe("unrecoverable");
    expect(refused.sourceHoldsUnproven).toBeUndefined();
    expect(refused.detail).toContain("will not serve any recorded source");
    expect(
      since(rerun, "HeadObject", sourceKey("refused")).map(
        (e) => `${e.keyId === SIGNED ? "signed" : "anonymous"} ${e.status}`,
      ),
    ).toEqual(["signed 403", "anonymous 403"]);
    expect(since(mark, "CreateMultipartUpload", destKey("refused"))).toEqual([]);

    // The report covers exactly the key the source refuses, and the mirror passes the gate.
    const report = reportOf(second);
    expect(report).toMatchObject({
      missing: 2,
      recovered: 1,
      unrecoverable: 1,
      failed: 0,
      unrecoverable_digest: keySetDigest([keys.refused]),
      tree_keys: 2,
    });
    const passed = await gate(report);
    if (!passed.ok) throw new Error(passed.message);
    expect([...passed.unbacked]).toEqual([keys.refused]);
    expect(passed.available).toBe(0.5);
  }, 300_000);

  test("a source that changes between parts fails the copy, and leaves no object and no open upload", async () => {
    const mark = reset();
    // An endpoint on which the version id does not hold the source still (it reads whatever is
    // current, and says it read the version asked for): only the ETag condition can.
    stand.setCopySourceVersionMode("lie");
    stand.beforeOp(
      "UploadPartCopy",
      () => {
        stand.putObject(UPSTREAM, sourceKey("big"), new Uint8Array(content(SIZES.big, 99)));
      },
      stand.opCount("UploadPartCopy") + 2,
    );

    const outcome = await recover();
    expect(outcome.error).toBeUndefined();
    const big = of(outcome, "big");
    expect(big.action).toBe("failed");
    expect(big.detail).toContain("PreconditionFailed");
    expect(since(mark, "UploadPartCopy", destKey("big")).map((p) => p.status)).toContain(412);
    expect(since(mark, "AbortMultipartUpload", destKey("big")).map((e) => e.status)).toEqual([204]);
    expectNothingLanded(mark);
    expect(recoveryReportBody(outcome, true)).toMatchObject({ unrecoverable: 1, failed: 1 });
  }, 240_000);

  test("an assembled object shorter than the key is `failed` on its size and removed, without being read back", async () => {
    const mark = reset();
    // A source that answers every part 200 and serves less than it was asked for: the endpoint
    // honors neither the version id nor the ETag condition, and the object now there is short.
    stand.setCopySourceVersionMode("lie");
    stand.setIgnoreIfMatch(true);
    const short = SIZES.big - MIB / 2;
    stand.beforeOp(
      "UploadPartCopy",
      () => {
        stand.putObject(
          UPSTREAM,
          sourceKey("big"),
          new Uint8Array(bytes("big").subarray(0, short)),
        );
      },
      stand.opCount("UploadPartCopy") + 1,
    );

    const outcome = await recover();
    expect(outcome.error).toBeUndefined();
    const big = of(outcome, "big");
    expect(big.action).toBe("failed");
    expect(big.detail).toContain(
      `refused by size: the object is ${short} bytes, the key says ${SIZES.big}`,
    );
    expect(big.detail).toContain("the object was deleted");
    expect(big.leftInBucket).toBe(false);
    expect(since(mark, "UploadPartCopy", destKey("big")).map((p) => p.status)).toEqual([
      200, 200, 200,
    ]);
    // Removed: the key has no current object, and the gate's listing does not see one.
    expect(stand.current("nemar", destKey("big"))).toBeUndefined();
    expect((await destination()).has(keys.big)).toBe(false);
    expect(stand.openUploads()).toBe(0);
    // The size settled it: nothing was downloaded to hash.
    expect(since(mark, "GetObject", destKey("big"))).toEqual([]);
    expect((await gate(reportOf(outcome))).ok).toBe(false);
  }, 240_000);

  test("an object of the key's size holding other bytes is `failed` on its hash and removed", async () => {
    const mark = reset();
    // What the source holds at the key's path is the right length and is not the key's content
    // (the only version there, or two of one size would be an ambiguity and never copied).
    for (const v of stand.versions(UPSTREAM, sourceKey("big"))) {
      stand.dropVersion(UPSTREAM, sourceKey("big"), v.versionId);
    }
    stand.putObject(UPSTREAM, sourceKey("big"), new Uint8Array(content(SIZES.big, 99)));

    const outcome = await recover();
    expect(outcome.error).toBeUndefined();
    const big = of(outcome, "big");
    expect(big.action).toBe("failed");
    expect(big.detail).toContain("refused by streamed-hash: the copy read back hashes to");
    expect(big.detail).toContain("the object was deleted");
    expect(since(mark, "GetObject", destKey("big"))).toHaveLength(3);
    expect(stand.current("nemar", destKey("big"))).toBeUndefined();
    expect(stand.openUploads()).toBe(0);
    expect((await gate(reportOf(outcome))).ok).toBe(false);
  }, 240_000);
});
