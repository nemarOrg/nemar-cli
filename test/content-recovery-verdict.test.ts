/**
 * What an applied content recovery calls `unrecoverable`, and what the report it records then
 * covers (ADR 0164, #2868), driven through `recoverDatasetContent`, the command's own caller of
 * `recoverKey`, to `recoveryReportBody` and the import tree gate.
 *
 * Real throughout: the dataset is a real git-annex repository cloned from a local bare origin, and
 * every S3 call is the real `aws` against the S3 stand-in, which holds both buckets (`openneuro.org`
 * as the source, `nemar` as the destination). The recovery strips an endpoint override from its
 * environment by design, so the stand-in is named by `endpoint_url` in an AWS config file of this
 * test's own, with a dummy key. Nothing reaches AWS, GitHub or a NEMAR API.
 *
 * The four keys of the tree, all missing from the destination:
 *  - `denied`: the source serves it, and the DESTINATION refuses the write with AccessDenied, the
 *    code CopyObject also gives for a source it may not read. An anonymous read of the source is
 *    refused too, as for the datasets that list their objects and serve them only to a signed
 *    reader. This is our fault, not the source's: `failed`.
 *  - `refused`: the source refuses the signed read and the anonymous one: `unrecoverable`.
 *  - `gone`: the source has no object for it: `unrecoverable`.
 *  - `fine`: the source serves it and the destination takes it: `recovered`.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { which } from "bun";
import type { ContentRecoveryReport } from "../shared/content-recovery-report";
import { COPY_OBJECT_LIMIT, planKeyRecovery, recoverKey } from "../src/lib/content-recovery";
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
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

const ID = "on099970";
const UPSTREAM = "openneuro.org";
const DEST_PREFIX = `${ID}/objects/`;
const REGION = "us-east-2";
const NAMES = ["denied", "refused", "gone", "fine"] as const;
type Name = (typeof NAMES)[number];

const awsInstalled = toolOrFail("aws", which("aws") !== null);

async function ok(cmd: string[], cwd: string): Promise<string> {
  const r = await run(cmd, cwd);
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

describe.skipIf(!awsInstalled)("an applied recovery's verdicts and the report they make", () => {
  let scratch: { root: string; cleanup: () => void };
  let restoreIdentity: () => void;
  let stand: S3Standin;
  let origin: string;
  let keys: Record<Name, string>;
  let treeKeys: Set<string>;
  let saved: Array<readonly [string, string | undefined]> = [];
  const bytes = (name: Name) => Buffer.alloc(200 + NAMES.indexOf(name) * 50, name);
  const sourceKey = (name: Name) => `ds${ID.slice(2)}/sub-01/eeg/${name}.edf`;

  beforeAll(async () => {
    restoreIdentity = useTestGitIdentity();
    scratch = makeScratch("recovery-verdict");
    stand = startS3Standin({ region: REGION });
    const home = join(scratch.root, "aws-home");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config"),
      `[profile recovery-verdict]\nregion = ${REGION}\nendpoint_url = ${stand.url}\n`,
    );
    writeFileSync(join(home, "credentials"), "");
    const awsEnv: Record<string, string> = {
      HOME: home,
      AWS_ACCESS_KEY_ID: "ASIATESTDUMMY000001",
      AWS_SECRET_ACCESS_KEY: "dummySecretAccessKeyForRecoveryVerdict",
      AWS_CONFIG_FILE: join(home, "config"),
      AWS_SHARED_CREDENTIALS_FILE: join(home, "credentials"),
      AWS_EC2_METADATA_DISABLED: "true",
      AWS_MAX_ATTEMPTS: "1",
      AWS_PROFILE: "recovery-verdict",
      AWS_DEFAULT_REGION: REGION,
    };
    // The recovery's upstream listing reads the process environment, so it is set for the file.
    saved = Object.keys(awsEnv).map((k) => [k, process.env[k]] as const);
    Object.assign(process.env, awsEnv);

    // The dataset as an import left it: four annexed recordings, MD5E so S3's ETag proves a copy.
    const work = join(scratch.root, "work");
    mkdirSync(join(work, "sub-01", "eeg"), { recursive: true });
    await ok(["git", "init", "-q", "-b", "main"], work);
    await ok(["git", "annex", "init", "-q", "import"], work);
    for (const name of NAMES) writeFileSync(join(work, `sub-01/eeg/${name}.edf`), bytes(name));
    await ok(
      [
        "git",
        "-c",
        "annex.backend=MD5E",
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
        `MD5E-s${bytes(name).length}--${createHash("md5").update(bytes(name)).digest("hex")}.edf`,
      );
    }
    treeKeys = new Set(Object.values(keys));
    origin = join(scratch.root, `${ID}.git`);
    await ok(["git", "init", "-q", "--bare", "-b", "main", origin], scratch.root);
    await ok(["git", "push", "-q", origin, "main", "git-annex"], work);

    // Upstream holds every recording but `gone`.
    for (const name of NAMES) {
      if (name !== "gone") stand.putObject(UPSTREAM, sourceKey(name), new Uint8Array(bytes(name)));
    }
    // `refused`: the source answers 403 to every read of it, and to the copy that reads it.
    stand.inject("HeadObject", { code: "AccessDenied", status: 403, key: sourceKey("refused") });
    stand.inject("CopyObject", {
      code: "AccessDenied",
      status: 403,
      key: `${DEST_PREFIX}${keys.refused}`,
    });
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

  const destination = () => listExistingObjects("nemar", DEST_PREFIX, REGION);
  const recover = (): Promise<DatasetRecoveryOutcome> =>
    recoverDatasetContent(ID, destination, {
      workRoot: join(scratch.root, "recovery-work"),
      apply: true,
      originUrl: origin,
      concurrency: 1,
    });
  const verdicts = (o: DatasetRecoveryOutcome) =>
    Object.fromEntries(
      o.keys.map((k) => [NAMES.find((n) => keys[n] === k.key) ?? k.key, k.action]),
    );
  /** The report as the server stores the body an applied run posts. */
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
      { bucket: "nemar", datasetId: ID, manifestItems: 4 },
      report,
    );

  test("a destination that denies the write is `failed`, and the report does not cover that key", async () => {
    // The destination refuses the write of `denied`; every read of its source after this run's
    // own signed one is refused, so an anonymous probe of the source sees a refusal.
    stand.inject("CopyObject", {
      code: "AccessDenied",
      status: 403,
      key: `${DEST_PREFIX}${keys.denied}`,
    });
    stand.inject("HeadObject", {
      code: "AccessDenied",
      status: 403,
      key: sourceKey("denied"),
      after: 1,
    });

    const outcome = await recover();
    expect(outcome.error).toBeUndefined();
    expect(outcome.measured).toBe(true);
    expect(verdicts(outcome)).toEqual({
      denied: "failed",
      refused: "unrecoverable",
      gone: "unrecoverable",
      fine: "recovered",
    });
    const denied = outcome.keys.find((k) => k.key === keys.denied);
    expect(denied?.detail).toContain("a source this run could read was not copied");
    expect(outcome.tree).toEqual({ count: 4, digest: keySetDigest(treeKeys) });
    // The source was read, signed, before the copy that the destination refused.
    const reads = stand.log.filter((e) => e.key === sourceKey("denied") && e.op === "HeadObject");
    expect(reads[0]?.status).toBe(200);
    expect(reads[0]?.keyId).toBe("ASIATESTDUMMY000001");

    // The report names the two keys the source cannot give, and never the one we failed to write.
    const report = reportOf(outcome);
    expect(report).toMatchObject({
      missing: 4,
      recovered: 1,
      unrecoverable: 2,
      failed: 1,
      unrecoverable_digest: keySetDigest([keys.refused, keys.gone]),
      tree_keys: 4,
    });
    // The bucket lacks three keys, the report covers two: the mirror does not pass the gate.
    const refused = await gate(report);
    expect(refused.ok).toBe(false);
    expect([...refused.unbacked].sort()).toEqual([keys.denied, keys.refused, keys.gone].sort());
    expect(refused.message).toContain(
      "reported 2 key(s) unrecoverable in a tree of 4, which is not this set of 3",
    );
  }, 240_000);

  test("once the destination takes the write, the same recovery lands the key and the report covers the rest", async () => {
    stand.clearFaults();
    stand.inject("HeadObject", { code: "AccessDenied", status: 403, key: sourceKey("refused") });
    stand.inject("CopyObject", {
      code: "AccessDenied",
      status: 403,
      key: `${DEST_PREFIX}${keys.refused}`,
    });
    const outcome = await recover();
    expect(verdicts(outcome)).toEqual({
      denied: "recovered",
      refused: "unrecoverable",
      gone: "unrecoverable",
    });
    const passed = await gate(reportOf(outcome));
    if (!passed.ok) throw new Error(passed.message);
    expect([...passed.unbacked].sort()).toEqual([keys.refused, keys.gone].sort());
    expect(passed.available).toBe(0.5);
  }, 240_000);
  // Since #2900 a key above 5 GB is copied by parts and proven by hashing the copy, so this is
  // the one case left: a key whose backend carries no hash the copy could be compared with.
  test("an unpinned object above 5 GB whose key carries no SHA-256 or MD5 is the source's to give: unrecoverable to us, and never in the report's set", async () => {
    const big = `SHA1E-s${COPY_OBJECT_LIMIT + 1}--${"a".repeat(40)}.edf`;
    const entry = planKeyRecovery({
      key: big,
      paths: ["sub-01/eeg/big.edf"],
      pins: [],
      upstream: {
        bucket: UPSTREAM,
        prefix: `ds${ID.slice(2)}/`,
        index: new Map([
          [
            `ds${ID.slice(2)}/sub-01/eeg/big.edf`,
            [
              {
                object: `ds${ID.slice(2)}/sub-01/eeg/big.edf`,
                version: "v1",
                size: COPY_OBJECT_LIMIT + 1,
                etag: "e1",
              },
            ],
          ],
        ]),
      },
    });
    expect(entry.source?.origin).toBe("version-match");
    const outcome = await recoverKey({
      entry,
      destBucket: "nemar",
      destKey: `${DEST_PREFIX}${big}`,
      apply: true,
    });
    expect(outcome).toMatchObject({ action: "unrecoverable", sourceHoldsUnproven: true });
    expect(outcome.detail).toContain("could only be taken on its size");
    // The same object under a key that carries a SHA-256 is not set aside: its source is asked
    // like any other key's (here it has none in the stand-in, so both HEADs answer 404).
    const hashed = `SHA256E-s${COPY_OBJECT_LIMIT + 1}--${"a".repeat(64)}.edf`;
    const asked = await recoverKey({
      entry: { ...entry, key: hashed },
      destBucket: "nemar",
      destKey: `${DEST_PREFIX}${hashed}`,
      apply: true,
    });
    expect(asked.action).toBe("unrecoverable");
    expect(asked.sourceHoldsUnproven).toBeUndefined();
    expect(asked.detail).toContain("will not serve any recorded source");
    // Beside a key the source truly lacks, only that one is in the recorded set.
    const body = recoveryReportBody(
      {
        datasetId: ID,
        action: "unrecoverable",
        measured: true,
        missing: 2,
        missingBytes: outcome.size + 300,
        recovered: 0,
        recoveredBytes: 0,
        recoveredSizeOnly: 0,
        unrecoverable: 2,
        unrecoverableBytes: outcome.size + 300,
        failed: 0,
        tree: { count: 2, digest: keySetDigest([big, keys.gone]) },
        keys: [outcome, { key: keys.gone, size: 300, action: "unrecoverable" }],
      },
      true,
    );
    expect(body).toMatchObject({
      unrecoverable: 1,
      unrecoverable_bytes: 300,
      unrecoverable_digest: keySetDigest([keys.gone]),
    });
  }, 60_000);
  /**
   * The verdict rule, one key per pair of answers the source gives this run's signed HEAD and an
   * anonymous HEAD. Every key has an upstream object of its size (so each has a candidate) and a
   * copy the stand-in answers `AccessDenied` (404 for the absent pair), so the loop reaches the
   * rule. The signed answer is a fault for the first HEAD of the source only; the answer
   * after it is what the next reader, the anonymous probe, gets.
   */
  test("unrecoverable needs the signed read refused AND the anonymous read refused: 403 or 404, never a 5xx", async () => {
    const RULE_ID = "on099969";
    const RULE = ["signed5xx", "anon5xx", "anonReadable", "both403", "both404"] as const;
    type Rule = (typeof RULE)[number];
    const SIGNED = "ASIATESTDUMMY000001";
    const data = (name: Rule) => Buffer.alloc(120 + RULE.indexOf(name) * 30, name);
    const src = (name: Rule) => `ds${RULE_ID.slice(2)}/sub-01/eeg/${name}.edf`;

    const work = join(scratch.root, "rule-work");
    mkdirSync(join(work, "sub-01", "eeg"), { recursive: true });
    await ok(["git", "init", "-q", "-b", "main"], work);
    await ok(["git", "annex", "init", "-q", "import"], work);
    for (const name of RULE) writeFileSync(join(work, `sub-01/eeg/${name}.edf`), data(name));
    await ok(
      [
        "git",
        "-c",
        "annex.backend=MD5E",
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
    const key = (name: Rule) => byPath.get(`sub-01/eeg/${name}.edf`) as string;
    const ruleOrigin = join(scratch.root, `${RULE_ID}.git`);
    await ok(["git", "init", "-q", "--bare", "-b", "main", ruleOrigin], scratch.root);
    await ok(["git", "push", "-q", ruleOrigin, "main", "git-annex"], work);

    stand.clearFaults();
    for (const name of RULE) {
      stand.putObject(UPSTREAM, src(name), new Uint8Array(data(name)));
      stand.inject("CopyObject", {
        code: name === "both404" ? "NoSuchKey" : "AccessDenied",
        status: name === "both404" ? 404 : 403,
        key: `${RULE_ID}/objects/${key(name)}`,
      });
    }
    // `first` answers the first HEAD of the source only, which is this run's signed one (the
    // log is asserted below); a fault without it answers every later reader.
    const head = (name: Rule, status: number, code: string, first = false) =>
      stand.inject("HeadObject", { code, status, key: src(name), ...(first ? { times: 1 } : {}) });
    // signed 5xx, anonymous 403
    head("signed5xx", 500, "InternalError", true);
    head("signed5xx", 403, "AccessDenied");
    // signed 403, anonymous 5xx
    head("anon5xx", 403, "AccessDenied", true);
    head("anon5xx", 500, "InternalError");
    // signed 403, anonymous readable (no fault for a later reader)
    head("anonReadable", 403, "AccessDenied", true);
    // 403 to everyone, 404 to everyone
    head("both403", 403, "AccessDenied");
    head("both404", 404, "NotFound");

    const outcome = await recoverDatasetContent(
      RULE_ID,
      () => listExistingObjects("nemar", `${RULE_ID}/objects/`, REGION),
      {
        workRoot: join(scratch.root, "rule-recovery-work"),
        apply: true,
        originUrl: ruleOrigin,
        concurrency: 1,
      },
    );
    expect(outcome.error).toBeUndefined();
    const by = Object.fromEntries(
      outcome.keys.map((k) => [RULE.find((n) => key(n) === k.key) ?? k.key, k]),
    ) as Record<Rule, (typeof outcome.keys)[number]>;
    expect(Object.fromEntries(RULE.map((n) => [n, by[n].action]))).toEqual({
      signed5xx: "failed",
      anon5xx: "failed",
      anonReadable: "failed",
      both403: "unrecoverable",
      both404: "unrecoverable",
    });
    expect(by.signed5xx.detail).toContain("could not be probed");
    expect(by.anon5xx.detail).toContain("could not be probed");
    expect(by.anonReadable.detail).toContain(
      "serves a recorded source for this key to an anonymous reader",
    );
    expect(by.both403.detail).toContain("will not serve any recorded source");
    expect(by.both404.detail).toContain("will not serve any recorded source");
    // Each pair was really asked as described: the first HEAD of a source is this run's signed
    // one, and an anonymous one followed only where the signed read was refused.
    const heads = (name: Rule) =>
      stand.log
        .filter((e) => e.op === "HeadObject" && e.key === src(name))
        .map((e) => `${e.keyId === SIGNED ? "signed" : "anonymous"} ${e.status}`);
    expect(heads("signed5xx")).toEqual(["signed 500"]);
    expect(heads("anon5xx")).toEqual(["signed 403", "anonymous 500"]);
    expect(heads("anonReadable")).toEqual(["signed 403", "anonymous 200"]);
    expect(heads("both403")).toEqual(["signed 403", "anonymous 403"]);
    expect(heads("both404")).toEqual(["signed 404", "anonymous 404"]);
    // Only the two the source refuses to everyone are in the report's set.
    expect(recoveryReportBody(outcome, true)).toMatchObject({
      unrecoverable: 2,
      failed: 3,
      unrecoverable_digest: keySetDigest([key("both403"), key("both404")]),
    });
  }, 240_000);
});
