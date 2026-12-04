/**
 * The S3 stages on FIF recordings (ADR 0159), run as the real CLIs against the S3 stand-in: the
 * TypeScript plan finds FIF files (never a silent `needScrub=0`) and writes their range patches,
 * the REAL Python hash stage computes the new keys, the TypeScript assemble builds the objects
 * (a single put, and a multipart whose first part is the patched 8 MiB and whose rest is copied
 * server side), and verify proves them with the FIF reader. The FIF files are R1's split fixtures
 * (`test/fixtures/fif/README.md`), and what each new object must be is built here independently
 * of the patcher: each tag found by its own 16-byte header and written by hand.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type HashesFile,
  type PatchesFileV2,
  type PlanFile,
  buildKey,
  parsePatches,
} from "../../../scripts/scrub/contract";
import { type S3Standin, startS3Standin } from "../helpers/s3-standin";
import {
  BUCKET,
  DATASET,
  type Fixture,
  MIB,
  SLOW,
  assembleArgs,
  dirText,
  fixtureA,
  leaksAName,
  objectPath,
  planArgs,
  readJson,
  rebindPatches,
  removeTempDirs,
  runHashStage,
  runScrub,
  seedManifest,
  seedObject,
  sha256,
  tempDir,
  verifyArgs,
  writeJson,
} from "./support";

afterAll(removeTempDirs);

const FIXTURES = path.join(import.meta.dir, "..", "..", "fixtures", "fif");
const load = (name: string) => new Uint8Array(readFileSync(path.join(FIXTURES, name)));
const SPLIT1 = "sub-A0523_task-edited_split-01_meg.fif";
const SPLIT2 = "sub-A0523_task-edited_split-02_meg.fif";
const ANONYMIZED = "sub-A0523_edited-anonymized_meg.fif";

const int32 = (...values: number[]) => {
  const out = Buffer.alloc(4 * values.length);
  values.forEach((v, i) => out.writeInt32BE(v, 4 * i));
  return out;
};

/** Write `value` over the data of the one tag of `kind`, `type` and `value.length` found. */
function writeTag(bytes: Uint8Array, kind: number, type: number, old: Buffer, value: Buffer) {
  const head = Buffer.concat([int32(kind, type, old.length, 0), old]);
  const at = Buffer.from(bytes).indexOf(head);
  expect(at, `tag ${kind}`).toBeGreaterThan(0);
  expect(Buffer.from(bytes).indexOf(head, at + 1), `tag ${kind} twice`).toBe(-1);
  bytes.set(value, at + 16);
}

/**
 * The scrubbed copy of a split fixture, written by hand: each name and `his_id` holds the label
 * `A0523` cut or NUL-padded to its tag's size, and the birthday (Julian day 2446961, 1987-06-14)
 * is 1 January 1987 (2446797).
 */
function expectedSplit(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const latin1 = (s: string) => Buffer.from(s, "latin1");
  writeTag(out, 410, 10, latin1("Marlowee"), latin1("A0523\0\0\0"));
  writeTag(out, 401, 10, latin1("Quillfeather"), latin1("A0523\0\0\0\0\0\0\0"));
  writeTag(out, 402, 10, latin1("Ann"), latin1("A05"));
  writeTag(out, 403, 10, latin1("Marlow"), latin1("A0523\0"));
  writeTag(out, 404, 6, int32(2446961), int32(2446797));
  return out;
}

function fifFixture(label: string, name: string, bytes: Uint8Array, clean = false): Fixture {
  const expected = clean ? null : expectedSplit(bytes);
  return {
    label,
    ext: ".fif",
    filePath: `sub-A0523/meg/${name}`,
    bytes,
    oldKey: buildKey(bytes.length, sha256(bytes), ".fif"),
    expected,
    newKey: expected ? buildKey(bytes.length, sha256(expected), ".fif") : null,
  };
}

/** A FIF part padded past 13 MiB, so assembly is a multipart with a copied remainder. */
function padded(bytes: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  out.set(bytes);
  for (let i = bytes.length; i < size; i++) out[i] = (i * 31 + 7) % 251;
  return out;
}

const run = (s: S3Standin, args: string[]) => runScrub(s, args);

const computeArgs = (dir: string) => [
  "compute",
  "--plan",
  path.join(dir, "plan.json"),
  "--patches",
  path.join(dir, "patches.json"),
  "--out",
  path.join(dir, "hashes.json"),
  "--workers",
  "2",
];

describe("the stages on FIF recordings", () => {
  test(
    "plan finds the FIF files, writes range patches, and the chain builds and proves the new objects",
    async () => {
      const standin = startS3Standin();
      try {
        const small = fifFixture("F1", SPLIT1, load(SPLIT1));
        const big = fifFixture("F2", SPLIT2, padded(load(SPLIT2), 14 * MIB));
        const anon = fifFixture("F3", ANONYMIZED, load(ANONYMIZED), true);
        const edf = fixtureA();
        for (const f of [small, big, anon, edf]) seedObject(standin, f);
        seedManifest(standin, "v1.0.0", [small, big, anon, edf]);

        const dir = tempDir("fif-chain");
        const plan = await run(standin, planArgs(dir));
        expect(plan.exitCode, plan.all).toBe(0);
        const p = readJson<PlanFile>(dir, "plan.json");
        // The FIF files are planned: not a silent needScrub=0.
        expect(p.totals.needScrub).toBe(3);
        const byKey = Object.fromEntries(p.keys.map((k) => [k.oldKey, k]));
        for (const f of [small, big]) {
          expect(byKey[f.oldKey]?.needsScrub, f.label).toBe(true);
          expect(byKey[f.oldKey]?.reasons, f.label).toEqual([
            "fif-birthday",
            "fif-subject-id",
            "fif-subject-name",
          ]);
        }
        expect(byKey[anon.oldKey]?.needsScrub).toBe(false);
        expect(byKey[anon.oldKey]?.status).toBe("read");

        // Version 2 patches: one range per tag, each the tag's own size, and the label.
        const written = readJson<PatchesFileV2>(dir, "patches.json");
        expect(written.version).toBe(2);
        const fifEntry = written.patches[small.oldKey];
        expect(fifEntry?.format).toBe("fif");
        expect(fifEntry && "label" in fifEntry ? fifEntry.label : undefined).toBe("A0523");
        expect(fifEntry?.ranges.map((r) => r.length)).toEqual([8, 6, 12, 3, 4]);
        const patches = parsePatches(JSON.stringify(written));
        expect(patches[edf.oldKey]?.format).toBe("edf");

        // The Python hash stage gives the keys the expected bytes have.
        const computed = await runHashStage(standin, computeArgs(dir));
        expect(computed.exitCode, computed.all).toBe(0);
        const hashes = readJson<HashesFile>(dir, "hashes.json");
        for (const f of [small, big, edf]) {
          expect(hashes.entries[f.oldKey]?.newKey, f.label).toBe(f.newKey as string);
          expect(hashes.entries[f.oldKey]?.patchSha256, f.label).toBe(
            patches[f.oldKey]?.digest as string,
          );
        }

        standin.log.length = 0;
        const assembled = await run(standin, assembleArgs(dir));
        expect(assembled.exitCode, assembled.all).toBe(0);
        expect(assembled.stdout).toContain("put=2 multipart=1 skipped=0");
        // The multipart's first part is uploaded (8 MiB, over the 5 MiB minimum) and holds every
        // patched tag; the rest is copied server side.
        const uploads = standin.calls("UploadPart").filter((c) => c.key.endsWith(".fif"));
        expect(uploads.map((c) => [c.partNumber, c.size])).toEqual([[1, 8 * MIB]]);
        const copies = standin.calls("UploadPartCopy");
        expect(copies.map((c) => c.range)).toEqual([`bytes=${8 * MIB}-${14 * MIB - 1}`]);
        for (const f of [small, big, edf]) {
          const made = standin.current(BUCKET, objectPath(f.newKey as string));
          expect(Buffer.compare(made?.data as Uint8Array, f.expected as Uint8Array), f.label).toBe(
            0,
          );
        }

        const verified = await run(standin, verifyArgs(dir));
        expect(verified.exitCode, verified.all).toBe(0);
        expect(verified.stdout).toContain("verify: ok keys=3");
        const reread = await runHashStage(standin, [
          "verify-new",
          "--assembled",
          path.join(dir, "assembled.json"),
          "--out",
          path.join(dir, "new-hash-verified.json"),
        ]);
        expect(reread.exitCode, reread.all).toBe(0);

        // No made-up name anywhere a stage printed or wrote.
        expect(leaksAName(`${plan.all}\n${assembled.all}\n${verified.all}\n${dirText(dir)}`)).toBe(
          null,
        );
        expect(`${dirText(dir)}`).not.toContain("Marlow");
      } finally {
        standin.stop();
      }
    },
    SLOW,
  );

  test(
    "verify catches a new object whose bytes next to a patched tag are not the original's",
    async () => {
      const standin = startS3Standin();
      try {
        const small = fifFixture("F1", SPLIT1, load(SPLIT1));
        seedObject(standin, small);
        seedManifest(standin, "v1.0.0", [small]);
        const dir = tempDir("fif-verify");
        expect((await run(standin, planArgs(dir))).exitCode).toBe(0);
        expect((await runHashStage(standin, computeArgs(dir))).exitCode).toBe(0);
        expect((await run(standin, assembleArgs(dir))).exitCode).toBe(0);
        // One byte of the tag header after the last patched range, changed in the new object.
        const patch = parsePatches(JSON.stringify(readJson(dir, "patches.json")))[small.oldKey];
        const last = patch?.ranges[patch.ranges.length - 1] as {
          offset: number;
          bytes: Uint8Array;
        };
        const made = standin.current(BUCKET, objectPath(small.newKey as string));
        const data = made?.data as Uint8Array;
        data[last.offset + last.bytes.length + 2] ^= 0xff;
        const r = await run(standin, verifyArgs(dir));
        expect(r.exitCode, r.all).toBe(1);
        expect(r.stdout).toContain("range-mismatch");
      } finally {
        standin.stop();
      }
    },
    SLOW,
  );

  test(
    "the hash stage refuses a version 2 range whose bytes are not what it says, as TypeScript does",
    async () => {
      const standin = startS3Standin();
      try {
        const small = fifFixture("F1", SPLIT1, load(SPLIT1));
        seedObject(standin, small);
        seedManifest(standin, "v1.0.0", [small]);
        const dir = tempDir("fif-hash-refuse");
        expect((await run(standin, planArgs(dir))).exitCode).toBe(0);
        const written = readJson<PatchesFileV2>(dir, "patches.json");
        const entry = written.patches[small.oldKey] as PatchesFileV2["patches"][string];
        (entry.ranges[0] as { sha256After: string }).sha256After = "0".repeat(64);
        writeJson(dir, "patches.json", written);
        rebindPatches(dir);
        const r = await runHashStage(standin, computeArgs(dir));
        expect(r.exitCode, r.all).toBe(3);
        expect(r.stderr).toContain("patches.json does not match the contract");
        expect(() => parsePatches(JSON.stringify(written))).toThrow();
      } finally {
        standin.stop();
      }
    },
    SLOW,
  );

  test(
    "a .fif.gz that needs a scrub stops the plan with a named reason; one that is clean does not",
    async () => {
      const standin = startS3Standin();
      try {
        const gzBytes = new Uint8Array(Bun.gzipSync(load(SPLIT1)));
        const gz: Fixture = {
          label: "G",
          ext: ".fif.gz",
          filePath: "sub-A0523/meg/sub-A0523_proc-x_meg.fif.gz",
          bytes: gzBytes,
          oldKey: buildKey(gzBytes.length, sha256(gzBytes), ".fif.gz"),
          expected: null,
          newKey: null,
        };
        const cleanGz = new Uint8Array(Bun.gzipSync(load(ANONYMIZED)));
        const clean: Fixture = {
          ...gz,
          label: "H",
          filePath: "sub-A0523/meg/sub-A0523_proc-y_meg.fif.gz",
          bytes: cleanGz,
          oldKey: buildKey(cleanGz.length, sha256(cleanGz), ".fif.gz"),
        };
        for (const f of [gz, clean]) seedObject(standin, f);
        seedManifest(standin, "v1.0.0", [gz, clean]);
        const dir = tempDir("fif-gz");
        const r = await run(standin, planArgs(dir));
        expect(r.exitCode, r.all).toBe(4);
        expect(r.stdout).toContain("unreadable by reason: fif-gzip=1");
        const p = readJson<PlanFile>(dir, "plan.json");
        const byKey = Object.fromEntries(p.keys.map((k) => [k.oldKey, k]));
        expect(byKey[gz.oldKey]?.status).toBe("unreadable");
        expect(byKey[clean.oldKey]?.status).toBe("read");
        expect(byKey[clean.oldKey]?.needsScrub).toBe(false);
      } finally {
        standin.stop();
      }
    },
    SLOW,
  );
});
