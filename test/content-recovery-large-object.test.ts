/**
 * A missing key above the single-copy limit whose only source is unpinned (#2900, ADR 0164), driven
 * through `recoverDatasetContent` to `recoveryReportBody` and the import tree gate.
 *
 * Real throughout, as in `content-recovery-verdict.test.ts`: a real git-annex repository cloned
 * from a local bare origin, and every S3 call the real `aws` against the S3 stand-in, which holds
 * both buckets. The limits are injected so the multipart path runs on megabytes: a copy is
 * multipart above 8 MiB, its parts are 5 MiB (S3's minimum, which the stand-in enforces), and the
 * source is hashed 4 MiB at a time. The production defaults are asserted, not exercised.
 *
 * The property every test holds the recovery to: an object is never current under the real key
 * before its content is proven. So each failure is checked on the key's VERSIONS at the
 * destination (not only its current object), on the open multipart uploads, and on the lock.
 *
 * The three keys of the tree, all above the limit, unpinned, and missing from the destination:
 *  - `big` (SHA256E) and `md5big` (MD5E): the source serves them. The source version is read and
 *    hashed against the key before anything is copied, and the multipart copy is completed under
 *    the CRC64NVME of the bytes that were hashed.
 *  - `refused`: the source refuses the signed HEAD and the anonymous one: `unrecoverable`, the
 *    same rule as for a key of any size, and the report covers it.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, which } from "bun";
import { Hono } from "hono";
import { adminRoutes } from "../backend/src/routes/admin";
import { hashApiKey } from "../backend/src/services/token";
import { freshDb, realD1 } from "../backend/test/helpers/d1";
import {
  type ContentRecoveryReport,
  validateRecoveryReportBody,
} from "../shared/content-recovery-report";
import {
  COPY_OBJECT_LIMIT,
  HASH_RANGE_SIZE,
  MULTIPART_PART_SIZE,
  RANGE_READ_ATTEMPTS,
  type RecoveryLimits,
  isSizeOnlyRecovery,
  planKeyRecovery,
  recoverKey,
  recoveryLockKey,
} from "../src/lib/content-recovery";
import { type InFlightReaders, datasetWorkInFlight } from "../src/lib/content-recovery-in-flight";
import { keySetDigest, recoveryReportBody } from "../src/lib/content-recovery-report";
import { Crc64Nvme } from "../src/lib/crc64nvme";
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
// Outside the dataset's prefix: see `recoveryLockKey`.
const LOCK_KEY = `staging/content-recovery-locks/${ID}.lock`;
const REGION = "us-east-2";
const MIB = 1024 ** 2;
const LIMITS: RecoveryLimits = {
  copyObjectLimit: 8 * MIB,
  partSize: 5 * MIB,
  hashRangeSize: 4 * MIB,
  rangeRetryPauseMs: 20,
};
// Recovery works smallest first, so `md5big` is the key in flight when a run is killed early.
const NAMES = ["md5big", "refused", "big"] as const;
type Name = (typeof NAMES)[number];
const SIZES: Record<Name, number> = {
  md5big: 9 * MIB + 3,
  refused: 9 * MIB + 7,
  big: 11 * MIB + 123,
};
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

test("the production limits: one copy up to 5 GiB, 1 GiB parts, 256 MiB hashed at a time, three reads of a range", () => {
  expect(COPY_OBJECT_LIMIT).toBe(5 * 1024 ** 3);
  expect(MULTIPART_PART_SIZE).toBe(1024 ** 3);
  expect(HASH_RANGE_SIZE).toBe(256 * 1024 ** 2);
  expect(RANGE_READ_ATTEMPTS).toBe(3);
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
  const data = {} as Record<Name, Buffer>;
  const bytes = (name: Name) => data[name];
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

    for (const name of NAMES) data[name] = content(SIZES[name], NAMES.indexOf(name) + 11);
    const work = join(scratch.root, "work");
    mkdirSync(join(work, "sub-01", "eeg"), { recursive: true });
    await ok(["git", "init", "-q", "-b", "main"], work);
    await ok(["git", "annex", "init", "-q", "import"], work);
    const backend = (name: Name) => (name === "md5big" ? "MD5E" : "SHA256E");
    for (const name of NAMES) {
      const path = `sub-01/eeg/${name}.edf`;
      writeFileSync(join(work, path), bytes(name));
      await ok(
        [
          "git",
          "-c",
          `annex.backend=${backend(name)}`,
          "-c",
          "annex.largefiles=anything",
          "annex",
          "add",
          "-q",
          path,
        ],
        work,
      );
    }
    await ok(["git", "commit", "-qm", "imported"], work);
    const byPath = await listAnnexedKeys(work);
    keys = Object.fromEntries(
      NAMES.map((name) => [name, byPath.get(`sub-01/eeg/${name}.edf`) as string]),
    ) as Record<Name, string>;
    for (const name of NAMES) {
      const algorithm = name === "md5big" ? "md5" : "sha256";
      expect(keys[name]).toBe(
        `${backend(name)}-s${SIZES[name]}--${createHash(algorithm).update(bytes(name)).digest("hex")}.edf`,
      );
      // All are above the injected limit, so none can be one CopyObject.
      expect(SIZES[name]).toBeGreaterThan(LIMITS.copyObjectLimit as number);
    }
    treeKeys = new Set(Object.values(keys));
    origin = join(scratch.root, `${ID}.git`);
    await ok(["git", "init", "-q", "--bare", "-b", "main", origin], scratch.root);
    await ok(["git", "push", "-q", origin, "main", "git-annex"], work);

    for (const name of NAMES) {
      stand.putObject(UPSTREAM, sourceKey(name), new Uint8Array(bytes(name)));
    }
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

  /** The faults every state has: `refused` answers 403 to every HEAD of it, signed or not. */
  function baseFaults(): void {
    stand.clearFaults();
    stand.inject("HeadObject", { code: "AccessDenied", status: 403, key: sourceKey("refused") });
  }
  /** The state every test starts from: the source as imported, nothing at the destination. */
  function reset(): number {
    stand.releaseHolds();
    stand.restore(clean);
    baseFaults();
    stand.setCopySourceVersionMode("honor");
    stand.setIgnoreIfMatch(false);
    stand.setIgnoreCompletionConditions(false);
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
    const { applied: _applied, recovered_size_only: _sizeOnly, ...stored } = body;
    return { dataset_id: ID, reported_at: "2026-12-05 12:00:00", ...stored };
  }
  const gate = async (report: ContentRecoveryReport) =>
    treeGate(
      treeKeys,
      await destination(),
      { bucket: "nemar", datasetId: ID, manifestItems: 3 },
      report,
    );
  const since = (mark: number, op: string, key: string) =>
    stand.log.slice(mark).filter((e) => e.op === op && e.key === key);
  const crcOf = (name: Name) => new Crc64Nvme().update(bytes(name)).base64();
  /** Not one version of the key at the destination (no object, no delete marker), no open upload. */
  const expectNothingLanded = (name: Name) => {
    expect(stand.versions("nemar", destKey(name))).toEqual([]);
    expect(stand.openUploads()).toBe(0);
  };
  /** The key's one version at the destination holds exactly the key's bytes. */
  const expectLanded = (name: Name) => {
    const versions = stand.versions("nemar", destKey(name));
    expect(versions).toHaveLength(1);
    expect(versions[0]?.deleteMarker).toBe(false);
    expect(Buffer.from(versions[0]?.data ?? new Uint8Array()).equals(bytes(name))).toBe(true);
  };
  const expectLockReleased = () => expect(stand.versions("nemar", LOCK_KEY)).toEqual([]);
  /** Replace the source object outright with `replacement`, as its only version. */
  const replaceSource = (name: Name, replacement: Uint8Array) => {
    for (const v of stand.versions(UPSTREAM, sourceKey(name))) {
      stand.dropVersion(UPSTREAM, sourceKey(name), v.versionId);
    }
    stand.putObject(UPSTREAM, sourceKey(name), replacement);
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
    expect(since(mark, "CompleteMultipartUpload", destKey("big"))).toEqual([]);
    expectNothingLanded("big");
    expectLockReleased();
    // The MD5E key beside it was recovered in the same run, proven by its own MD5.
    expect(of(first, "md5big")).toMatchObject({
      action: "recovered",
      origin: "version-match",
      verification: "streamed-hash",
    });
    expectLanded("md5big");
    // A failed key is not in the report's set, so the mirror does not pass.
    expect((await gate(reportOf(first))).ok).toBe(false);

    // The rerun, with what a killed run would have left: an open upload for this key, and one for
    // another key that merely starts with this one's name, which is not this run's to abort.
    baseFaults();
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
    expectLanded("big");
    // The stale upload was aborted before the copy, and only that one.
    expect(stand.openUploads()).toBe(1);
    expectLockReleased();

    // The source version was read before anything was created at the destination: signed, by
    // version id, conditional on its ETag, in ranges, and never from the destination.
    const source = stand.current(UPSTREAM, sourceKey("big"));
    const reads = since(rerun, "GetObject", sourceKey("big"));
    expect(reads.map((r) => r.range)).toEqual([
      `bytes=0-${4 * MIB - 1}`,
      `bytes=${4 * MIB}-${8 * MIB - 1}`,
      `bytes=${8 * MIB}-${SIZES.big - 1}`,
    ]);
    for (const read of reads) {
      expect(read.keyId).toBe(SIGNED);
      expect(read.versionId).toBe(source?.versionId);
      expect(read.ifMatch).toBe(source?.etag);
    }
    const lastRead = stand.log.lastIndexOf(reads[2] as (typeof reads)[number]);
    const created = stand.log.findIndex(
      (e, i) => i >= rerun && e.op === "CreateMultipartUpload" && e.key === destKey("big"),
    );
    expect(created).toBeGreaterThan(lastRead);
    expect(since(rerun, "GetObject", destKey("big"))).toEqual([]);
    // Every part named the source's version and was held to its ETag.
    const parts = since(rerun, "UploadPartCopy", destKey("big"));
    expect(parts.map((p) => p.partNumber).sort()).toEqual([1, 2, 3]);
    for (const part of parts) {
      expect(part.status).toBe(200);
      expect(part.ifMatch).toBe(source?.etag);
      expect(part.copySource).toContain(`versionId=${source?.versionId}`);
    }
    // The completion carried the CRC64NVME of the bytes that were hashed, and the key's size.
    expect(since(rerun, "CompleteMultipartUpload", destKey("big"))).toMatchObject([
      { status: 200, expectedCrc64: crcOf("big"), expectedSize: String(SIZES.big) },
    ]);
    // The destination was read back as the version the completion made, not as "current".
    const landed = stand.current("nemar", destKey("big"));
    expect(since(rerun, "HeadObject", destKey("big")).map((e) => e.versionId)).toEqual([
      landed?.versionId,
    ]);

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
    expect(since(mark, "GetObject", sourceKey("refused"))).toEqual([]);
    expect(since(mark, "CreateMultipartUpload", destKey("refused"))).toEqual([]);

    // The report covers exactly the key the source refuses, and the mirror passes the gate.
    expect(second.recoveredSizeOnly).toBe(0);
    expect(recoveryReportBody(second, true)).toMatchObject({ recovered_size_only: 0 });
    const report = reportOf(second);
    expect(report).toMatchObject({
      missing: 2,
      recovered: 1,
      unrecoverable: 1,
      failed: 0,
      unrecoverable_digest: keySetDigest([keys.refused]),
      tree_keys: 3,
    });
    const passed = await gate(report);
    if (!passed.ok) throw new Error(passed.message);
    expect([...passed.unbacked]).toEqual([keys.refused]);
    expect(passed.available).toBeCloseTo(2 / 3, 10);
  }, 300_000);

  test("a source that changes between parts fails the copy, and leaves no version and no open upload", async () => {
    const mark = reset();
    // An endpoint on which the version id does not hold the source still for a copy (it copies
    // whatever is current, and says it copied the version asked for): only the ETag condition can.
    stand.setCopySourceVersionMode("lie");
    stand.beforeOp(
      "UploadPartCopy",
      () => {
        stand.putObject(UPSTREAM, sourceKey("md5big"), new Uint8Array(content(SIZES.md5big, 99)));
      },
      stand.opCount("UploadPartCopy") + 2,
    );

    const outcome = await recover();
    expect(outcome.error).toBeUndefined();
    const key = of(outcome, "md5big");
    expect(key.action).toBe("failed");
    expect(key.detail).toContain("PreconditionFailed");
    expect(since(mark, "UploadPartCopy", destKey("md5big")).map((p) => p.status)).toContain(412);
    expect(since(mark, "AbortMultipartUpload", destKey("md5big")).map((e) => e.status)).toEqual([
      204,
    ]);
    expect(since(mark, "CompleteMultipartUpload", destKey("md5big"))).toEqual([]);
    expectNothingLanded("md5big");
    expectLockReleased();
    expect(recoveryReportBody(outcome, true)).toMatchObject({ unrecoverable: 1, failed: 1 });
  }, 240_000);

  test("parts that assemble to another size are refused at completion by S3, and nothing becomes an object", async () => {
    const mark = reset();
    // A source that answers every part 200 and serves less than it was asked for: the endpoint
    // honors neither the version id nor the ETag condition of a copy, and the object now there
    // is short. The bytes hashed beforehand were the right ones.
    stand.setCopySourceVersionMode("lie");
    stand.setIgnoreIfMatch(true);
    const short = SIZES.md5big - MIB / 2;
    stand.beforeOp(
      "UploadPartCopy",
      () => {
        stand.putObject(
          UPSTREAM,
          sourceKey("md5big"),
          new Uint8Array(bytes("md5big").subarray(0, short)),
        );
      },
      stand.opCount("UploadPartCopy") + 1,
    );

    const outcome = await recover();
    expect(outcome.error).toBeUndefined();
    const key = of(outcome, "md5big");
    expect(key.action).toBe("failed");
    expect(key.detail).toMatch(/^complete-multipart-upload failed: .*\(InvalidRequest\)/);
    expect(since(mark, "UploadPartCopy", destKey("md5big")).map((p) => p.status)).toEqual([
      200, 200,
    ]);
    expect(since(mark, "CompleteMultipartUpload", destKey("md5big"))).toMatchObject([
      { status: 400, expectedSize: String(SIZES.md5big) },
    ]);
    expect(since(mark, "AbortMultipartUpload", destKey("md5big")).map((e) => e.status)).toEqual([
      204,
    ]);
    expectNothingLanded("md5big");
    expect((await destination()).has(keys.md5big)).toBe(false);
    expect((await gate(reportOf(outcome))).ok).toBe(false);
  }, 240_000);

  test("a source of the key's size holding other bytes is `failed` on its hash, and nothing is copied", async () => {
    const mark = reset();
    // What the source holds at the key's path is the right length and is not the key's content
    // (the only version there, or two of one size would be an ambiguity and never copied).
    replaceSource("md5big", new Uint8Array(content(SIZES.md5big, 99)));

    const outcome = await recover();
    expect(outcome.error).toBeUndefined();
    const key = of(outcome, "md5big");
    expect(key.action).toBe("failed");
    expect(key.detail).toContain("refused by streamed-hash: the source version hashes to");
    expect(key.detail).toContain("nothing was copied");
    expect(since(mark, "GetObject", sourceKey("md5big"))).toHaveLength(3);
    expect(since(mark, "CreateMultipartUpload", destKey("md5big"))).toEqual([]);
    expectNothingLanded("md5big");
    expect((await gate(reportOf(outcome))).ok).toBe(false);
  }, 240_000);

  test("parts that assemble to other bytes than were hashed are refused at completion by S3", async () => {
    const mark = reset();
    // The bytes hashed were the key's. Then the endpoint copies its parts from an object of the
    // same size and other bytes (it honors neither the version id nor the ETag condition).
    stand.setCopySourceVersionMode("lie");
    stand.setIgnoreIfMatch(true);
    stand.beforeOp(
      "UploadPartCopy",
      () => {
        stand.putObject(UPSTREAM, sourceKey("md5big"), new Uint8Array(content(SIZES.md5big, 99)));
      },
      stand.opCount("UploadPartCopy") + 1,
    );

    const outcome = await recover();
    const key = of(outcome, "md5big");
    expect(key.action).toBe("failed");
    expect(key.detail).toMatch(/^complete-multipart-upload failed: .*\(BadDigest\)/);
    expect(since(mark, "CompleteMultipartUpload", destKey("md5big"))).toMatchObject([
      { status: 400, expectedCrc64: crcOf("md5big") },
    ]);
    expectNothingLanded("md5big");
  }, 240_000);

  test("on an endpoint that ignores the completion's conditions, the wrong object is deleted by its version, or reported left behind", async () => {
    // The same wrong assembly, on an endpoint that completes it anyway. The recovery's own
    // comparison of the CRC64 the completion reports is then the only thing between the object
    // and the gate, and what it removes is the version it wrote, not a delete marker over it.
    const arm = () => {
      const mark = reset();
      stand.setCopySourceVersionMode("lie");
      stand.setIgnoreIfMatch(true);
      stand.setIgnoreCompletionConditions(true);
      stand.beforeOp(
        "UploadPartCopy",
        () => {
          stand.putObject(UPSTREAM, sourceKey("md5big"), new Uint8Array(content(SIZES.md5big, 99)));
        },
        stand.opCount("UploadPartCopy") + 1,
      );
      return mark;
    };

    let mark = arm();
    const removed = of(await recover(), "md5big");
    expect(removed.action).toBe("failed");
    expect(removed.detail).toContain("refused by streamed-hash: the copy's full-object CRC64 is");
    expect(removed.detail).toContain("the object was deleted");
    expect(removed.leftInBucket).toBe(false);
    const deletes = since(mark, "DeleteObject", destKey("md5big"));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.versionId).toMatch(/^standin-v/);
    expect(deletes[0]?.bypass).toBe(false);
    expectNothingLanded("md5big");

    // The bucket refuses the delete, as an object lock does: said loudly, never as "deleted".
    mark = arm();
    stand.inject("DeleteObject", { code: "AccessDenied", status: 403, key: destKey("md5big") });
    const left = of(await recover(), "md5big");
    expect(left.action).toBe("failed");
    expect(left.leftInBucket).toBe(true);
    expect(left.detail).toContain("LEFT IN THE BUCKET");
    expect(left.detail).toContain("AccessDenied");
    expect(stand.versions("nemar", destKey("md5big"))).toHaveLength(1);
    expect(since(mark, "DeleteObject", destKey("md5big")).map((e) => e.status)).toEqual([403]);
  }, 300_000);

  test("a source that answers HEAD and refuses the read of its bytes is `failed`, never unrecoverable, and nothing is copied", async () => {
    const mark = reset();
    stand.inject("GetObject", { code: "AccessDenied", status: 403, key: sourceKey("md5big") });

    const outcome = await recover();
    const key = of(outcome, "md5big");
    expect(key.action).toBe("failed");
    expect(key.detail).toContain("a source this run could read was not copied");
    expect(key.detail).toContain("its bytes could not be read to prove the copy");
    // A refusal is an answer: asked once, not three times.
    expect(since(mark, "GetObject", sourceKey("md5big")).map((e) => e.status)).toEqual([403]);
    expect(since(mark, "CreateMultipartUpload", destKey("md5big"))).toEqual([]);
    expectNothingLanded("md5big");
    expect(recoveryReportBody(outcome, true)).toMatchObject({
      unrecoverable: 1,
      unrecoverable_digest: keySetDigest([keys.refused]),
    });
  }, 240_000);

  test("a range whose read fails is asked for again, and the key is recovered", async () => {
    const mark = reset();
    // Five failures exhaust the first attempt's own retries of a 5xx; the second attempt of the
    // range is then answered.
    stand.inject("GetObject", {
      code: "InternalError",
      status: 500,
      key: sourceKey("md5big"),
      times: 5,
    });

    const outcome = await recover();
    expect(of(outcome, "md5big")).toMatchObject({
      action: "recovered",
      verification: "streamed-hash",
    });
    const reads = since(mark, "GetObject", sourceKey("md5big"));
    expect(reads.filter((r) => r.status === 500)).toHaveLength(5);
    expect(reads.filter((r) => r.status === 206)).toHaveLength(3);
    expectLanded("md5big");
  }, 300_000);

  test("a denied listing of multipart uploads does not stop the copy, and a create whose answer is lost is cleared by the rerun", async () => {
    reset();
    stand.inject("ListMultipartUploads", { code: "AccessDenied", status: 403 });
    // The upload is created and the answer never arrives: this run cannot abort what it was
    // never told the id of.
    stand.inject("CreateMultipartUpload", {
      code: "InternalError",
      status: 500,
      key: destKey("md5big"),
      applied: true,
      times: 1,
    });
    const first = await recover();
    // The create is retried as a 5xx, so this run itself goes on to recover the key.
    expect(of(first, "md5big").action).toBe("recovered");
    expect(of(first, "big").action).toBe("recovered");
    expectLanded("md5big");
    expectLanded("big");
    // The upload whose id was lost is still open: the listing was denied, so nothing cleared it.
    expect(stand.openUploads()).toBe(1);

    // Once the listing is allowed, the next copy of that key clears it.
    reset();
    const res = await fetch(`${stand.url}/nemar/${destKey("md5big")}?uploads`, { method: "POST" });
    expect(res.status).toBe(200);
    const second = await recover();
    expect(of(second, "md5big").action).toBe("recovered");
    expect(stand.openUploads()).toBe(0);
  }, 300_000);

  test("two recoveries of one dataset at once: one holds the lock and recovers, the other refuses and copies nothing", async () => {
    const mark = reset();
    // Held long enough for the two runs to overlap whichever reaches the bucket first.
    stand.holdNext("UploadPartCopy", 3_000, 1);
    const both = await Promise.all([recover(), recover()]);
    const refused = both.filter((o) => o.error !== undefined);
    const ran = both.filter((o) => o.error === undefined);
    expect(refused).toHaveLength(1);
    expect(ran).toHaveLength(1);
    expect(recoveryLockKey(ID)).toBe(LOCK_KEY);
    expect(refused[0]?.error).toContain(
      `another content recovery of ${ID} holds s3://nemar/${LOCK_KEY}`,
    );
    // Who holds it: this very process, since both runs are in it, and a run id.
    expect(refused[0]?.error).toMatch(
      new RegExp(
        `held for \\d+ minute\\(s\\) by process ${process.pid} on host [A-Za-z0-9._-]+, run [0-9a-f-]{36}`,
      ),
    );
    expect(refused[0]?.error).toContain("it is stale if the process is gone");
    expect(refused[0]?.error).toMatch(
      new RegExp(
        `aws s3api delete-object --bucket nemar --key ${LOCK_KEY} --version-id standin-v\\d+`,
      ),
    );
    // The refused run recorded nothing: it is not a measurement, and no report is made of it.
    expect(refused[0]?.measured).toBe(false);
    expect(recoveryReportBody(refused[0] as DatasetRecoveryOutcome, true)).toBeNull();
    const winner = ran[0] as DatasetRecoveryOutcome;
    expect(of(winner, "md5big").action).toBe("recovered");
    expect(of(winner, "big").action).toBe("recovered");
    // One upload per key, so the refused run created none and aborted none.
    expect(since(mark, "CreateMultipartUpload", destKey("md5big"))).toHaveLength(1);
    expect(since(mark, "CreateMultipartUpload", destKey("big"))).toHaveLength(1);
    expect(stand.log.slice(mark).filter((e) => e.op === "AbortMultipartUpload")).toEqual([]);
    expectLanded("md5big");
    expectLanded("big");
    expectLockReleased();

    // A lock left by a run that was killed outright refuses the next run until it is removed.
    reset();
    const started = new Date(Date.now() - 30 * 60_000).toISOString();
    const seeded = await fetch(`${stand.url}/nemar/${LOCK_KEY}`, {
      method: "PUT",
      headers: {
        "x-amz-meta-host": "deadhost",
        "x-amz-meta-pid": "4242",
        "x-amz-meta-run": "run-of-a-dead-process",
        "x-amz-meta-started": started,
      },
    });
    expect(seeded.status).toBe(200);
    const stale = stand.current("nemar", LOCK_KEY)?.versionId;
    const blocked = await recover();
    expect(blocked.error).toContain(
      "held for 30 minute(s) by process 4242 on host deadhost, run run-of-a-dead-process",
    );
    expect(blocked.error).toContain(
      `Only if it is stale, remove it with: aws s3api delete-object --bucket nemar --key ${LOCK_KEY} --version-id ${stale}`,
    );
    expect(stand.log.filter((e) => e.op === "CreateMultipartUpload")).toEqual([]);
    expect(stand.versions("nemar", LOCK_KEY)).toHaveLength(1);

    // A lock the bucket will not let this run remove (a default retention): the keys are
    // recovered, and the outcome names the lock, its version and the command, for the end of the
    // run.
    reset();
    stand.inject("DeleteObject", { code: "AccessDenied", status: 403, key: LOCK_KEY });
    const kept = await recover();
    expect(kept.error).toBeUndefined();
    expect(of(kept, "big").action).toBe("recovered");
    const left = stand.current("nemar", LOCK_KEY)?.versionId;
    expect(left).toMatch(/^standin-v/);
    expect(kept.lockLeft).toMatchObject({
      key: LOCK_KEY,
      versionId: left,
      remove: `aws s3api delete-object --bucket nemar --key ${LOCK_KEY} --version-id ${left}`,
    });
    expect(kept.lockLeft?.detail).toContain("AccessDenied");
  }, 300_000);

  test("an applied run refuses a dataset whose import or re-pull is in flight, and leaves the upload that work has open", async () => {
    // The Worker's own routes over bun:sqlite answer the two reads; only the transport is local.
    const ADMIN_KEY = "recovery-in-flight-admin-key-0123456789abcdef0123456789";
    const db = freshDb();
    db.run(
      `INSERT INTO users (username, email, password_hash, status, role, email_verified)
       VALUES ('nemaradmin', 'nemaradmin@example.org', 'x', 'approved', 'admin', 1)`,
    );
    db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (1, ?, ?)").run(
      await hashApiKey(ADMIN_KEY),
      ADMIN_KEY.slice(0, 8),
    );
    db.run(
      `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status)
       VALUES (?, 'openneuro', ?, 'copy', 'copying'), ('on099967', 'openneuro', 'ds099967', 'copy', 'copying')`,
      [ID, `ds${ID.slice(2)}`],
    );
    const worker = new Hono();
    worker.route("/admin", adminRoutes);
    let key = ADMIN_KEY;
    const read = async <T>(path: string, body?: unknown): Promise<T> => {
      const res = await worker.request(
        path,
        {
          method: body === undefined ? "GET" : "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        { DB: realD1(db), ENVIRONMENT: "test" } as never,
        { waitUntil() {}, passThroughOnException() {} } as never,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as T;
    };
    const readers: InFlightReaders = {
      imports: (id) => read(`/admin/imports?dataset=${id}`),
      repulls: (q) => read(`/admin/repulls?dataset=${q.dataset}&open=1`),
    };
    const attempt = (apply: boolean): Promise<DatasetRecoveryOutcome> =>
      recoverDatasetContent(ID, destination, {
        workRoot: join(scratch.root, `recovery-work-${++runs}`),
        apply,
        originUrl: origin,
        concurrency: 1,
        limits: LIMITS,
        inFlight: (id) => datasetWorkInFlight(id, readers),
      });

    const mark = reset();
    // The import's copy shard has a multipart upload open for a key this recovery would copy.
    const opened = await fetch(`${stand.url}/nemar/${destKey("md5big")}?uploads`, {
      method: "POST",
    });
    expect(opened.status).toBe(200);
    const s3Calls = () => stand.log.slice(mark).filter((e) => e.op !== "CreateMultipartUpload");
    const expectRefused = (o: DatasetRecoveryOutcome, words: string) => {
      expect(o.error).toContain(words);
      expect(o.measured).toBe(false);
      expect(o.action).toBe("failed");
      expect(recoveryReportBody(o, true)).toBeNull();
      // Nothing was asked of the bucket, and the import's upload is still open.
      expect(s3Calls()).toEqual([]);
      expect(stand.openUploads()).toBe(1);
      expectLockReleased();
    };

    for (const status of ["preparing", "copying", "finalizing"]) {
      db.run("UPDATE import_jobs SET status = ? WHERE dataset_id = ?", [status, ID]);
      expectRefused(await attempt(true), `refused: an import of ${ID} is in flight (${status})`);
    }
    // Another dataset's import, still copying, does not hold this one.
    db.run("UPDATE import_jobs SET status = 'quarantined' WHERE dataset_id = ?", [ID]);
    expect(await datasetWorkInFlight(ID, readers)).toBeNull();
    expect(await datasetWorkInFlight("on099967", readers)).toContain("in flight (copying)");

    // A retried run: the claim left the job `failed` with its old failure, the dispatch stamped a
    // new attempt, and the workflow posts no `preparing`.
    const job = (set: string) => db.run(`UPDATE import_jobs SET ${set} WHERE dataset_id = ?`, [ID]);
    job(
      "status = 'failed', completed_at = datetime('now', '-2 hours'), attempt_started_at = datetime('now', '-5 minutes')",
    );
    expectRefused(
      await attempt(true),
      `refused: an import of ${ID} is failed, but its attempt started less than six hours ago`,
    );
    // One shard failed and recovery quarantined the job; the other shards still copy.
    job(
      "status = 'quarantined', completed_at = datetime('now'), attempt_started_at = datetime('now', '-1 hours')",
    );
    expectRefused(
      await attempt(true),
      `refused: an import of ${ID} is quarantined, but its attempt started less than six hours ago`,
    );
    // Past the stuck sweep's horizon no run of that attempt is alive; a job that completed is
    // not held by its attempt's age either.
    job("attempt_started_at = datetime('now', '-7 hours')");
    expect(await datasetWorkInFlight(ID, readers)).toBeNull();
    job("status = 'complete', attempt_started_at = datetime('now', '-5 minutes')");
    expect(await datasetWorkInFlight(ID, readers)).toBeNull();

    // A dispatch that has not called back: the lease the operator's CLI and the engine write.
    job("status = 'failed', attempt_started_at = datetime('now', '-7 hours')");
    await read("/admin/imports/dispatch-lease", { source_ids: [`ds${ID.slice(2)}`] });
    expectRefused(
      await attempt(true),
      `refused: an import of ${ID} was dispatched and has not called back (failed, under a dispatch lease)`,
    );
    // The run's first callback ends the lease, as it does for the retry lanes.
    job(
      "workflow_run_url = 'https://example.org/run/1', updated_at = datetime('now', '+1 minutes')",
    );
    expect(await datasetWorkInFlight(ID, readers)).toBeNull();
    // A backend that predates the two fields cannot say, so the run refuses.
    const older: InFlightReaders = {
      ...readers,
      imports: async (id) => ({
        imports: (await readers.imports(id)).imports.map((j) => ({
          dataset_id: j.dataset_id,
          status: j.status,
        })),
      }),
    };
    expect(await datasetWorkInFlight(ID, older)).toContain("it predates release 0.10.72");
    job("status = 'quarantined', attempt_started_at = NULL");

    // A re-pull whose copy is not recorded yet.
    db.run(
      `INSERT INTO upstream_repulls (dataset_id, upstream_ds, from_tag, to_tag, from_version,
                                     to_version, plan_digest, planner, origin, actor_user_id,
                                     status, base_sha)
       VALUES (?, ?, '1.0.0', '1.0.1', '1.0.0', '2.0.0', ?, 4, 'administrator', 1, 'planned', ?)`,
      [ID, `ds${ID.slice(2)}`, `sha256:${"a".repeat(64)}`, "b".repeat(40)],
    );
    const repullId = (db.query("SELECT id FROM upstream_repulls").get() as { id: number }).id;
    expectRefused(
      await attempt(true),
      `refused: re-pull #${repullId} of ${ID} is in flight (planned)`,
    );

    // A read that fails is a refusal, never "nothing in flight".
    db.run("UPDATE upstream_repulls SET status = 'abandoned', terminal_at = datetime('now')");
    key = "not-a-key";
    expectRefused(await attempt(true), `could not read whether an import or a re-pull of ${ID}`);
    key = ADMIN_KEY;

    // The same state read-only is not asked: it measures, and writes nothing.
    db.run("UPDATE import_jobs SET status = 'copying' WHERE dataset_id = ?", [ID]);
    const dry = await attempt(false);
    expect(dry.error).toBeUndefined();
    expect(of(dry, "md5big").action).toBe("would-recover");
    expect(stand.openUploads()).toBe(1);

    // The import ended: the same run starts, and the upload it left is cleared as a stale one.
    db.run("UPDATE import_jobs SET status = 'failed' WHERE dataset_id = ?", [ID]);
    const ran = await attempt(true);
    expect(ran.error).toBeUndefined();
    expect(of(ran, "md5big").action).toBe("recovered");
    expectLanded("md5big");
    expect(stand.openUploads()).toBe(0);
  }, 300_000);

  test("a run killed at any stage leaves no version of the key, no open upload, no lock and no temporary file, and a rerun recovers it", async () => {
    const stages = ["hashing the source", "copying a part", "completing"] as const;
    for (const stage of stages) {
      const mark = reset();
      let reached: () => boolean;
      if (stage === "hashing the source") {
        stand.stallBodyNext({ keyPrefix: sourceKey("md5big"), bytes: 1000, ms: 4_000 });
        reached = () => since(mark, "GetObject", sourceKey("md5big")).length > 0;
      } else {
        stand.holdNext(
          stage === "copying a part" ? "UploadPartCopy" : "CompleteMultipartUpload",
          60_000,
          1,
        );
        reached = () => stand.holding() > 0;
      }
      const tmp = join(scratch.root, `tmp-${stages.indexOf(stage)}`);
      mkdirSync(tmp, { recursive: true });
      const child = spawn(
        [
          process.execPath,
          "run",
          join(import.meta.dir, "helpers", "content-recovery-child.ts"),
          JSON.stringify({
            id: ID,
            origin,
            workRoot: join(scratch.root, `recovery-work-${++runs}`),
            region: REGION,
            limits: LIMITS,
          }),
        ],
        { env: { ...process.env, TMPDIR: tmp }, stdout: "pipe", stderr: "pipe" },
      );
      const deadline = Date.now() + 60_000;
      while (!reached()) {
        if (Date.now() > deadline || child.exitCode !== null) {
          child.kill("SIGKILL");
          throw new Error(
            `the run never reached "${stage}": ${await new Response(child.stderr).text()}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      child.kill("SIGTERM");
      expect(await child.exited).toBe(143);
      // The calls that were in flight when the run died are let go; they find the upload aborted.
      stand.releaseHolds();
      await new Promise((resolve) => setTimeout(resolve, 500));

      for (const name of NAMES) expect(stand.versions("nemar", destKey(name))).toEqual([]);
      expect(stand.openUploads()).toBe(0);
      expectLockReleased();
      expect(readdirSync(tmp).filter((f) => f.startsWith("nemar-recovery-hash-"))).toEqual([]);
      if (stage !== "hashing the source") {
        expect(since(mark, "AbortMultipartUpload", destKey("md5big")).map((e) => e.status)).toEqual(
          [204],
        );
      }

      const rerun = await recover();
      expect(rerun.error).toBeUndefined();
      expect(of(rerun, "md5big").action).toBe("recovered");
      expect(of(rerun, "big").action).toBe("recovered");
      expectLanded("md5big");
      expectLanded("big");
      expect(stand.openUploads()).toBe(0);
    }
  }, 600_000);

  test("a key with two candidates: the pin unanswered (5xx) and the other refused is `failed`; a pin that answers is recovered and proven the same way", async () => {
    const mark = reset();
    const alt = `ds${ID.slice(2)}/sub-01/eeg/big-moved.edf`;
    const altVersion = stand.putObject(UPSTREAM, alt, new Uint8Array(bytes("big")));
    const pinned = stand.current(UPSTREAM, sourceKey("big"));
    const entry = planKeyRecovery({
      key: keys.big,
      paths: ["sub-01/eeg/big-moved.edf"],
      pins: [
        {
          bucket: UPSTREAM,
          object: sourceKey("big"),
          version: pinned?.versionId as string,
          remoteName: "s3-PUBLIC",
        },
      ],
      upstream: {
        bucket: UPSTREAM,
        prefix: `ds${ID.slice(2)}/`,
        index: new Map([
          [
            alt,
            [
              {
                object: alt,
                version: altVersion,
                size: SIZES.big,
                etag: (stand.current(UPSTREAM, alt)?.etag ?? "").replace(/"/g, ""),
              },
            ],
          ],
        ]),
      },
    });
    expect(entry.source?.origin).toBe("pinned");
    expect(entry.alternatives?.map((a) => a.origin)).toEqual(["version-match"]);
    const attempt = () =>
      recoverKey({
        entry,
        destBucket: "nemar",
        destKey: destKey("big"),
        apply: true,
        limits: LIMITS,
      });

    // The pin's signed HEAD answers 5xx; the alternative is refused to everyone.
    stand.inject("HeadObject", { code: "InternalError", status: 500, key: sourceKey("big") });
    stand.inject("HeadObject", { code: "AccessDenied", status: 403, key: alt });
    const unanswered = await attempt();
    expect(unanswered.action).toBe("failed");
    expect(unanswered.detail).toContain("could not be probed");
    expect(since(mark, "CreateMultipartUpload", destKey("big"))).toEqual([]);
    expect(since(mark, "GetObject", sourceKey("big"))).toEqual([]);
    expectNothingLanded("big");

    // With the pin answering, the copy is made from it and proven by the key's own hash, since
    // the pinned object carries no CRC64 of its own.
    baseFaults();
    const recovered = await attempt();
    expect(recovered).toMatchObject({
      action: "recovered",
      origin: "pinned",
      verification: "streamed-hash",
    });
    expectLanded("big");
    expect(since(mark, "GetObject", alt)).toEqual([]);
    // A copy proven by a hash is not a size-only one, in the outcome or in the report.
    expect(isSizeOnlyRecovery(recovered)).toBe(false);
  }, 240_000);

  test("a pinned source under a key with no hash: a CRC64 question that FAILS is `failed`; a source that carries none is copied on size and pin, and counted apart", async () => {
    const mark = reset();
    // The same bytes under a key whose backend this module cannot hash.
    const sha1Key = `SHA1E-s${SIZES.big}--${createHash("sha1").update(bytes("big")).digest("hex")}.edf`;
    const dest = `${DEST_PREFIX}${sha1Key}`;
    const pinned = stand.current(UPSTREAM, sourceKey("big"));
    const entry = planKeyRecovery({
      key: sha1Key,
      paths: [],
      pins: [
        {
          bucket: UPSTREAM,
          object: sourceKey("big"),
          version: pinned?.versionId as string,
          remoteName: "s3-PUBLIC",
        },
      ],
    });
    expect(entry.source?.origin).toBe("pinned");
    const attempt = () =>
      recoverKey({ entry, destBucket: "nemar", destKey: dest, apply: true, limits: LIMITS });

    // The run's signed HEAD of the pin answers; the HEAD that asks for its CRC64 answers 5xx.
    stand.inject("HeadObject", {
      code: "InternalError",
      status: 500,
      key: sourceKey("big"),
      after: 1,
      times: 1,
    });
    const unanswered = await attempt();
    expect(unanswered.action).toBe("failed");
    expect(unanswered.detail).toContain("could not read the pinned source's CRC64");
    expect(since(mark, "HeadObject", sourceKey("big")).map((e) => e.status)).toEqual([200, 500]);
    expect(since(mark, "CreateMultipartUpload", dest)).toEqual([]);
    expect(stand.versions("nemar", dest)).toEqual([]);

    // The pin answers that it carries no CRC64: the one copy still made on size and pin alone.
    baseFaults();
    const sizeOnly = await attempt();
    expect(sizeOnly).toMatchObject({
      action: "recovered",
      origin: "pinned",
      verification: "size-and-pin",
    });
    expect(stand.versions("nemar", dest)).toHaveLength(1);
    expect(isSizeOnlyRecovery(sizeOnly)).toBe(true);
    // The report of a run that held it says so, beside a key that was proven.
    const proven = {
      key: keys.big,
      size: SIZES.big,
      action: "recovered",
      verification: "streamed-hash",
    } as const;
    const body = recoveryReportBody(
      {
        datasetId: ID,
        action: "recovered",
        measured: true,
        missing: 2,
        missingBytes: 2 * SIZES.big,
        recovered: 2,
        recoveredBytes: 2 * SIZES.big,
        recoveredSizeOnly: 1,
        unrecoverable: 0,
        unrecoverableBytes: 0,
        failed: 0,
        tree: { count: 2, digest: keySetDigest([sha1Key, keys.big]) },
        keys: [sizeOnly, proven],
      },
      true,
    );
    expect(body).toMatchObject({ recovered: 2, recovered_size_only: 1 });
    expect(validateRecoveryReportBody(body)).toBeNull();
    expect(validateRecoveryReportBody({ ...body, recovered_size_only: 3 })).toBe(
      "recovered_size_only cannot be more than recovered",
    );
    expect(validateRecoveryReportBody({ ...body, recovered_size_only: undefined })).toBeNull();
  }, 240_000);
});
