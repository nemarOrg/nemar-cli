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
        const original = readJson<PatchesFileV2>(dir, "patches.json");
        const written = readJson<PatchesFileV2>(dir, "patches.json");
        const entry = written.patches[small.oldKey] as PatchesFileV2["patches"][string];
        (entry.ranges[0] as { sha256After: string }).sha256After = "0".repeat(64);
        writeJson(dir, "patches.json", written);
        rebindPatches(dir);
        const r = await runHashStage(standin, computeArgs(dir));
        expect(r.exitCode, r.all).toBe(3);
        expect(r.stderr).toContain("patches.json does not match the contract");
        expect(() => parsePatches(JSON.stringify(written))).toThrow();

        // A label that is not a BIDS subject label (a path, empty, an underscore, a number) is
        // refused by both, and a good one (letters and digits, or null) by neither.
        for (const [label, ok] of [
          ["sub-01/x", false],
          ["", false],
          ["A_05", false],
          [7, false],
          ["A0523", true],
          [null, true],
        ] as const) {
          const file = structuredClone(original);
          (file.patches[small.oldKey] as { label?: unknown }).label = label;
          writeJson(dir, "patches.json", file);
          rebindPatches(dir);
          const py = await runHashStage(standin, [...computeArgs(dir), "--limit", "1"]);
          const pyRefused = py.stderr.includes("patches.json does not match the contract");
          expect(pyRefused, `python ${String(label)}: ${py.all}`).toBe(!ok);
          let ts = true;
          try {
            parsePatches(JSON.stringify(file));
          } catch {
            ts = false;
          }
          expect(ts, `typescript ${String(label)}`).toBe(ok);
        }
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

// ---------------------------------------------------------------------------------------
// Built FIF files: every stop of the plan, and a patch deep in the file
// ---------------------------------------------------------------------------------------

/** A tag header (kind, type, size, next) and its data. */
const tagOf = (kind: number, type: number, data: Uint8Array, next = 0, size = data.length) =>
  new Uint8Array(Buffer.concat([int32(kind, type, size, next), data]));
const str = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
const FILE_ID = tagOf(100, 31, new Uint8Array(int32(1, 0, 0, 0, 0)));
const start = (b: number) => tagOf(104, 3, new Uint8Array(int32(b)));
const end = (b: number) => tagOf(105, 3, new Uint8Array(int32(b)));
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
/** File id, then the measurement, measurement info and subject blocks around `subject`. */
const fifWith = (...subject: Uint8Array[]) =>
  join(FILE_ID, start(100), start(101), start(106), ...subject, end(106), end(101), end(100));
/** Where the subject tags start in {@link fifWith}'s layout. */
const SUBJECT_AT = 36 + 3 * 20;

/** A fixture for the plan, at a path under `sub-<label>`. */
function built(label: string, bytes: Uint8Array, name: string, ext = ".fif"): Fixture {
  return {
    label,
    ext,
    filePath: `sub-${label}/meg/${name}${ext}`,
    bytes,
    oldKey: buildKey(bytes.length, sha256(bytes), ext),
    expected: null,
    newKey: null,
  };
}

describe("every FIF stop of the plan, on built files", () => {
  test(
    "overlap, header cover, a .fif.gz by name, a tag limit, a corrupt file, disagreeing labels and a too-wide span each stop the plan with their word",
    async () => {
      const standin = startS3Standin();
      try {
        const P = SUBJECT_AT;
        const name = tagOf(403, 10, str("Marlow"));
        // A last name whose `next` points into its own data, where another last name lies.
        const overlap = fifWith(
          tagOf(403, 10, join(int32(403, 10, 8, P + 48), str("Marlowxx"), str("zzzzzzzz")), P + 16),
        );
        // The same, with a sex tag there: the name's data covers that tag's header.
        const covers = fifWith(
          tagOf(403, 10, join(int32(405, 3, 4, P + 48), int32(2), str("Marlowzzzzzz")), P + 16),
        );
        // 20,001 empty tags before the measurement info closes: past the walk's tag bound.
        const many = join(
          FILE_ID,
          start(100),
          ...Array.from({ length: 20_001 }, () => tagOf(999, 3, new Uint8Array(0))),
          start(101),
          start(106),
          name,
          end(106),
          end(101),
          end(100),
        );
        // A subject block that never closes.
        const corrupt = join(FILE_ID, start(100), start(101), start(106), name);
        // Two names 130 MiB apart: wider than the 128 MiB one assembly uploads.
        const far = P + 130 * MIB;
        const wide = new Uint8Array(far + 200);
        wide.set(join(FILE_ID, start(100), start(101), start(106)));
        wide.set(tagOf(403, 10, str("Marlow"), far), P);
        wide.set(join(tagOf(401, 10, str("Quillfeather")), end(106), end(101), end(100)), far);
        const fixtures = [
          built("F1", overlap, "sub-F1_task-overlap_meg"),
          built("F2", covers, "sub-F2_task-covers_meg"),
          built("F3", fifWith(name), "sub-F3_task-named_meg", ".fif.gz"),
          built("F4", many, "sub-F4_task-many_meg"),
          built("F5", corrupt, "sub-F5_task-corrupt_meg"),
          built("F6", wide, "sub-F6_task-wide_meg"),
          // Under the 256 bytes an assembly lays out: refused as the key's own word.
          built("F8", fifWith(name), "sub-F8_task-tiny_meg"),
        ];
        // One FIF key named at two subjects: its patch differs by label.
        const twice = fifFixture("F7", SPLIT1, load(SPLIT1));
        const elsewhere = {
          ...twice,
          filePath: "sub-B07/meg/sub-B07_task-edited_split-01_meg.fif",
        };
        for (const f of [...fixtures, twice]) seedObject(standin, f);
        seedManifest(standin, "v1.0.0", [...fixtures, twice, elsewhere]);

        const dir = tempDir("fif-stops");
        const r = await run(standin, planArgs(dir));
        expect(r.exitCode, r.all).toBe(4);
        expect(r.stdout).toContain(
          "unreadable by reason: fif-corrupt=1, fif-gzip=1, fif-labels-disagree=1, fif-person-field-unread=1, fif-range-covers-tag-header=1, fif-tag-overlap=1, patch-span-too-large=1, size-too-small=1",
        );
        expect(leaksAName(`${r.all}\n${dirText(dir)}`)).toBeNull();
      } finally {
        standin.stop();
      }
    },
    SLOW,
  );
});

describe("a FIF patch deep in the file", () => {
  test(
    "a measurement info after 70 MiB of data: copied parts first, then the patch window, and every stage agrees",
    async () => {
      const standin = startS3Standin();
      try {
        const filler = 70 * MIB;
        const head = join(FILE_ID, int32(999, 0, filler, 0));
        const subject = join(
          start(100),
          start(101),
          start(106),
          tagOf(401, 10, str("Quillfeather")),
          tagOf(403, 10, str("Marlow")),
          end(106),
          end(101),
          end(100),
        );
        const bytes = new Uint8Array(head.length + filler + subject.length);
        bytes.set(head);
        for (let i = head.length; i < head.length + filler; i += 4096) bytes[i] = (i / 4096) % 251;
        bytes.set(subject, head.length + filler);
        const expected = bytes.slice();
        writeTag(
          expected,
          401,
          10,
          Buffer.from("Quillfeather", "latin1"),
          Buffer.from("A0523\0\0\0\0\0\0\0", "latin1"),
        );
        writeTag(
          expected,
          403,
          10,
          Buffer.from("Marlow", "latin1"),
          Buffer.from("A0523\0", "latin1"),
        );
        const deep: Fixture = {
          label: "D",
          ext: ".fif",
          filePath: "sub-A0523/meg/sub-A0523_task-deep_meg.fif",
          bytes,
          oldKey: buildKey(bytes.length, sha256(bytes), ".fif"),
          expected,
          newKey: buildKey(bytes.length, sha256(expected), ".fif"),
        };
        seedObject(standin, deep);
        seedManifest(standin, "v1.0.0", [deep]);
        const dir = tempDir("fif-deep");
        const plan = await run(standin, planArgs(dir));
        expect(plan.exitCode, plan.all).toBe(0);
        const computed = await runHashStage(standin, computeArgs(dir));
        expect(computed.exitCode, computed.all).toBe(0);
        expect(readJson<HashesFile>(dir, "hashes.json").entries[deep.oldKey]?.newKey).toBe(
          deep.newKey as string,
        );
        standin.log.length = 0;
        const assembled = await run(standin, assembleArgs(dir));
        expect(assembled.exitCode, assembled.all).toBe(0);
        // The 70 MiB before the patch are copied server side; only the window holding it is uploaded.
        expect(standin.calls("UploadPartCopy").map((c) => [c.partNumber, c.range])).toEqual([
          [1, `bytes=0-${filler - 1}`],
        ]);
        expect(standin.calls("UploadPart").map((c) => [c.partNumber, c.size])).toEqual([
          [2, bytes.length - filler],
        ]);
        const made = standin.current(BUCKET, objectPath(deep.newKey as string));
        expect(sha256(made?.data as Uint8Array)).toBe(sha256(expected));
        const verified = await run(standin, verifyArgs(dir));
        expect(verified.exitCode, verified.all).toBe(0);
        const reread = await runHashStage(standin, [
          "verify-new",
          "--assembled",
          path.join(dir, "assembled.json"),
          "--out",
          path.join(dir, "new-hash-verified.json"),
        ]);
        expect(reread.exitCode, reread.all).toBe(0);
      } finally {
        standin.stop();
      }
    },
    SLOW,
  );
});

describe("the FIF read's time bound at the plan", () => {
  test(
    "a FIF read that hangs past --fif-read-ms is unreadable (fif-time)",
    async () => {
      const standin = startS3Standin();
      try {
        const small = fifFixture("F1", SPLIT1, load(SPLIT1));
        seedObject(standin, small);
        seedManifest(standin, "v1.0.0", [small]);
        standin.stallBodyNext({ keyPrefix: `${DATASET}/objects/`, bytes: 0, ms: 4_000 });
        const dir = tempDir("fif-time");
        const r = await run(standin, planArgs(dir, ["--fif-read-ms", "500"]));
        expect(r.exitCode, r.all).toBe(4);
        expect(r.stdout).toContain("unreadable by reason: fif-time=1");
      } finally {
        standin.stop();
      }
    },
    SLOW,
  );
});
