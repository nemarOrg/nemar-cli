/**
 * The size-check stamp, the only thing that lets an upload skip listing the remote (#941,
 * #1934): a run with nothing to copy, within six hours of a listing that showed the same files,
 * keys and destination at their declared sizes, reads no listing.
 *
 * The stamp is read only through `isSizeCheckFresh`. Its time, count and fingerprint all have to
 * match; anything missing, damaged, stale or dated in the future means "list". The pure cases pin
 * each term; the repository cases drive `copyAnnexedToRemote` with `skipSizeCheck` wired to
 * `isSizeCheckFresh`, as the upload wires it, against real git-annex and a real `directory`
 * special remote named `nemar-s3`, and `transferAnnexedData` for what the run then says.
 *
 * CI TIER: unit-pure. Real git and git-annex in temporary repositories; no network.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SIZE_CHECK_VALID_MS,
  type UploadProgress,
  initUploadProgress,
  isSizeCheckFresh,
  markSizeChecked,
  readUploadProgress,
  retainTrackingAfterSuccess,
  writeUploadProgress,
} from "../src/lib/upload-progress";
import {
  copyAnnexedToRemote,
  trackDataFiles,
  transferAnnexedData,
} from "../src/lib/upload/transfer";
import { ok } from "../src/lib/upload/types";
import {
  chmodTreeWritable,
  directoryInventory,
  directoryPlace,
  initDirectoryRemote,
  makeScratch,
  newDatasetRepo,
  run,
  writeFile,
} from "./helpers/annex-repo";

// Each repository case runs git-annex a few times; CI machines are slower than the 5 s default.
setDefaultTimeout(60_000);

const REMOTE = "nemar-s3";
const HOUR = 60 * 60 * 1000;
const scratch = makeScratch("nemar-size-check-stamp");

beforeAll(async () => {
  const probe = await run(["git", "annex", "version"]);
  if (probe.exitCode !== 0) throw new Error("git-annex is required for this test file");
});
afterAll(() => scratch.cleanup());

describe("an older CLI's recorded-check stamp", () => {
  test("is dropped from the file with the size-check stamp", async () => {
    const dir = await newDatasetRepo(scratch.root, "retired-stamp");
    // What 0.10.76 wrote: its recorded-check stamp beside the steps, no size-check stamp.
    const file = join(dir, ".nemar", "upload-progress.json");
    mkdirSync(join(dir, ".nemar"), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        dataset_id: "nm099927",
        started_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
        files: {},
        completed_steps: ["tracking", "s3_upload"],
        remote_checked_at: "2026-12-01T00:00:00.000Z",
        remote_checked_count: 3,
        remote_checked_fingerprint: "abc",
      }),
    );
    expect(readUploadProgress(dir)).not.toBeNull();
    expect(retainTrackingAfterSuccess(dir)).toBe(true);
    const raw = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(raw).filter((k) => k.startsWith("remote_checked"))).toEqual([]);
    expect(Object.keys(raw).filter((k) => k.startsWith("size_checked"))).toEqual([]);
    expect(raw.completed_steps).toEqual(["tracking"]);
  });
});

describe("isSizeCheckFresh trusts only a recent stamp for the same files and destination", () => {
  const FP = "listed-path-key-set";
  const progressWith = (stamp: unknown, count: unknown = 3, fingerprint: unknown = FP) =>
    ({
      dataset_id: "nm099919",
      started_at: "",
      updated_at: "",
      files: {},
      completed_steps: [],
      size_checked_at: stamp,
      size_checked_count: count,
      size_checked_fingerprint: fingerprint,
    }) as unknown as UploadProgress;
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();

  test("inside the six-hour window it is fresh; at six hours and after, it is not", () => {
    expect(isSizeCheckFresh(progressWith(at(0)), 3, FP, now)).toBe(true);
    expect(isSizeCheckFresh(progressWith(at(SIZE_CHECK_VALID_MS - 1)), 3, FP, now)).toBe(true);
    // Six hours exactly is already stale, and so is anything older.
    expect(isSizeCheckFresh(progressWith(at(SIZE_CHECK_VALID_MS)), 3, FP, now)).toBe(false);
    expect(isSizeCheckFresh(progressWith(at(7 * HOUR)), 3, FP, now)).toBe(false);
  });

  test("a stamp dated in the future is a clock that moved back, not a recent listing", () => {
    expect(isSizeCheckFresh(progressWith(new Date(now + 60_000).toISOString()), 3, FP, now)).toBe(
      false,
    );
  });

  test("a missing or damaged stamp never spares the listing", () => {
    for (const stamp of [undefined, "yesterday", "", now, null, {}]) {
      expect({ stamp, fresh: isSizeCheckFresh(progressWith(stamp), 3, FP, now) }).toEqual({
        stamp,
        fresh: false,
      });
    }
  });

  test("a different, missing or damaged count never spares the listing", () => {
    // The count is checked on its own, beside the fingerprint that names the same files.
    expect(isSizeCheckFresh(progressWith(at(HOUR), 3), 3, FP, now)).toBe(true);
    expect(isSizeCheckFresh(progressWith(at(HOUR), 3), 4, FP, now)).toBe(false);
    expect(isSizeCheckFresh(progressWith(at(HOUR), 3), 2, FP, now)).toBe(false);
    expect(isSizeCheckFresh(progressWith(at(HOUR), "3"), 3, FP, now)).toBe(false);
    expect(isSizeCheckFresh(progressWith(at(HOUR), null), 3, FP, now)).toBe(false);
    const noCount = progressWith(at(HOUR));
    Reflect.deleteProperty(noCount, "size_checked_count");
    expect(isSizeCheckFresh(noCount, 3, FP, now)).toBe(false);
  });

  test("another destination or path/key set, or a damaged fingerprint, never spares the listing", () => {
    // The fingerprint binds the stamp to the destination and to every path and key: a remote
    // reconfigured to another target, or one key replaced by another, has another fingerprint.
    expect(isSizeCheckFresh(progressWith(at(HOUR)), 3, "another-destination", now)).toBe(false);
    expect(isSizeCheckFresh(progressWith(at(HOUR), 3, []), 3, FP, now)).toBe(false);
    const noFingerprint = progressWith(at(HOUR));
    Reflect.deleteProperty(noFingerprint, "size_checked_fingerprint");
    expect(isSizeCheckFresh(noFingerprint, 3, FP, now)).toBe(false);
  });

  test("markSizeChecked writes an ISO time, the count and the fingerprint, which it then accepts", () => {
    const progress = progressWith(undefined, undefined, undefined);
    markSizeChecked(progress, 3, FP, now - HOUR);
    expect(progress.size_checked_at).toBe(at(HOUR));
    expect(progress.size_checked_count).toBe(3);
    expect(progress.size_checked_fingerprint).toBe(FP);
    expect(isSizeCheckFresh(progress, 3, FP, now)).toBe(true);
  });

  test("a progress file with a damaged stamp is still a progress file", () => {
    // The stamp is deliberately unchecked by the progress schema: a damaged value costs one
    // listing, not the whole resume record.
    const dir = join(scratch.root, "damaged-stamp");
    const progress = initUploadProgress(dir, "nm099919", []);
    const raw = progress as unknown as Record<string, unknown>;
    raw.size_checked_at = { not: "a time" };
    raw.size_checked_count = "many";
    raw.size_checked_fingerprint = [];
    expect(writeUploadProgress(dir, progress)).toBe(true);
    const read = readUploadProgress(dir);
    expect(read).not.toBeNull();
    expect(isSizeCheckFresh(read as UploadProgress, 3, FP)).toBe(false);
  });
});

describe("the upload lists the remote unless a fresh stamp covers the same files and destination", () => {
  interface Target {
    path: string;
    size: number;
    type: "data";
  }

  /**
   * Three files at a directory remote, a progress file, and a stamp from that run's listing with
   * its time set `stamp` milliseconds before now, or a raw value written as its time.
   */
  async function stampedDataset(name: string, stamp: number | string) {
    const dir = await newDatasetRepo(scratch.root, name);
    const targets: Target[] = [];
    for (const path of ["a.edf", "b.edf", "c.edf"]) {
      writeFile(dir, path, `${path}:`.padEnd(3_000, "x"));
      targets.push({ path, size: 3_000, type: "data" });
    }
    const store = await initDirectoryRemote(scratch.root, dir, REMOTE);
    expect((await trackDataFiles(dir, ["a.edf", "b.edf", "c.edf"])).success).toBe(true);
    const progress = initUploadProgress(dir, "nm099919", targets);
    const identity = JSON.stringify(["directory", store]);
    const first = await step(dir, progress, targets, identity);
    expect(first.outcome).toMatchObject({ status: "ok", sizeCheck: { state: "listed" } });
    if (first.outcome.status !== "ok" || first.outcome.sizeCheckFingerprint === null) {
      throw new Error("the first run did not list");
    }
    if (typeof stamp === "number") {
      markSizeChecked(progress, 3, first.outcome.sizeCheckFingerprint, Date.now() - stamp);
    } else {
      markSizeChecked(progress, 3, first.outcome.sizeCheckFingerprint);
      progress.size_checked_at = stamp;
    }
    return { dir, store, targets, progress, identity };
  }

  /** `copyAnnexedToRemote` with the upload's wiring of the stamp, and how often it listed. */
  async function step(dir: string, progress: UploadProgress, targets: Target[], identity: string) {
    const inventory = directoryInventory(dir, REMOTE);
    const outcome = await copyAnnexedToRemote({
      absolutePath: dir,
      remote: REMOTE,
      remoteIdentity: identity,
      inventory,
      checkPlace: directoryPlace(dir, REMOTE),
      addTargets: [],
      dataFiles: targets,
      jobs: 2,
      skipSizeCheck: (count, fingerprint) => isSizeCheckFresh(progress, count, fingerprint),
    });
    return { outcome, listings: inventory.calls };
  }

  /** Empty the store behind git-annex's back, so only a listing can see the loss. */
  const emptyStore = (store: string) => {
    chmodTreeWritable(store);
    for (const entry of readdirSync(store)) rmSync(join(store, entry), { recursive: true });
  };

  test("within six hours, with nothing pending, nothing is listed: the stamp is the answer", async () => {
    const r = await stampedDataset("fresh", HOUR);
    emptyStore(r.store);
    const { outcome, listings } = await step(r.dir, r.progress, r.targets, r.identity);
    expect(listings).toBe(0);
    expect(outcome).toMatchObject({ status: "ok", attempted: 0, sizeCheck: { state: "fresh" } });
    // The run did not look, so it did not see the loss.
    expect(readdirSync(r.store)).toEqual([]);
  });

  test("a stamp older than six hours is listed again, and what the listing lacks is sent", async () => {
    const r = await stampedDataset("stale", 7 * HOUR);
    emptyStore(r.store);
    const { outcome, listings } = await step(r.dir, r.progress, r.targets, r.identity);
    expect(listings).toBe(2);
    expect(outcome).toMatchObject({
      status: "ok",
      attempted: 3,
      sizeCheck: { state: "listed" },
      reconciled: { wrongSize: 0, absent: 3, registered: 0 },
    });
  });

  test("a stamp that cannot be read is listed again", async () => {
    for (const [i, bad] of ["not a time", ""].entries()) {
      const r = await stampedDataset(`unreadable-${i}`, bad);
      const { outcome, listings } = await step(r.dir, r.progress, r.targets, r.identity);
      expect({ bad, listings }).toEqual({ bad, listings: 1 });
      expect(outcome).toMatchObject({ status: "ok", sizeCheck: { state: "listed" } });
    }
  });

  test("a fourth file recorded since (a merged location log) is listed again, whatever the stamp says", async () => {
    const r = await stampedDataset("count-changes", HOUR);
    writeFile(r.dir, "d.edf", "d.edf:".padEnd(3_000, "x"));
    expect((await trackDataFiles(r.dir, ["d.edf"])).success).toBe(true);
    expect(
      (await run(["git", "annex", "copy", "--to", REMOTE, "--", "d.edf"], r.dir)).exitCode,
    ).toBe(0);
    emptyStore(r.store);
    const withD = [...r.targets, { path: "d.edf", size: 3_000, type: "data" as const }];
    const { outcome, listings } = await step(r.dir, r.progress, withD, r.identity);
    expect(listings).toBe(2);
    expect(outcome).toMatchObject({
      status: "ok",
      reconciled: { wrongSize: 0, absent: 4, registered: 0 },
    });
  });

  test("the same count and paths with another annex key is listed again", async () => {
    // A collaborator can replace one recorded key with another without changing the count or
    // the paths: only the keys in the fingerprint tell the two sets apart. The new key is sent
    // and recorded here, so nothing is pending and a stamp of paths alone would spare the listing.
    const r = await stampedDataset("same-count-other-key", HOUR);
    const keyOf = async (path: string) =>
      (await run(["git", "annex", "lookupkey", "--", path], r.dir)).stdout.trim();
    const before = await keyOf("c.edf");
    writeFile(r.dir, "c.edf", "c.edf:".padEnd(3_000, "y"));
    expect((await trackDataFiles(r.dir, ["c.edf"])).success).toBe(true);
    expect(await keyOf("c.edf")).not.toBe(before);
    expect(
      (await run(["git", "annex", "copy", "--to", REMOTE, "--", "c.edf"], r.dir)).exitCode,
    ).toBe(0);
    // The record of the copy goes from the journal into the git-annex branch.
    expect((await run(["git", "annex", "merge"], r.dir)).exitCode).toBe(0);
    expect(
      (await run(["git", "annex", "find", "--not", "--in", REMOTE], r.dir)).stdout.trim(),
    ).toBe("");
    const { outcome, listings } = await step(r.dir, r.progress, r.targets, r.identity);
    expect(listings).toBeGreaterThan(0);
    expect(outcome).toMatchObject({ status: "ok", attempted: 0, sizeCheck: { state: "listed" } });
  });

  test("the same remote reconfigured to another target is listed again", async () => {
    const r = await stampedDataset("target-changes", HOUR);
    const newStore = join(scratch.root, "target-changes-second-store");
    expect((await run(["mkdir", "-p", newStore])).exitCode).toBe(0);
    expect(
      (await run(["git", "annex", "enableremote", REMOTE, `directory=${newStore}`], r.dir))
        .exitCode,
    ).toBe(0);
    const { outcome, listings } = await step(
      r.dir,
      r.progress,
      r.targets,
      JSON.stringify(["directory", newStore]),
    );
    expect(listings).toBe(2);
    // The new destination shows none of the recorded files, and their content is here.
    expect(outcome).toMatchObject({
      status: "ok",
      reconciled: { wrongSize: 0, absent: 3, registered: 0 },
    });
    expect(readdirSync(newStore, { recursive: true }).length).toBeGreaterThan(0);
  });

  test("a run spared by the stamp says the files are recorded and not checked again", async () => {
    const r = await stampedDataset("fresh-summary", HOUR);
    const lines: string[] = [];
    const log = console.log;
    const write = process.stderr.write.bind(process.stderr);
    console.log = (...args: unknown[]) => {
      lines.push(args.join(" "));
    };
    process.stderr.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let status: string;
    try {
      const transferred = await transferAnnexedData({
        absolutePath: r.dir,
        progress: r.progress,
        addTargets: [],
        dataFiles: r.targets,
        jobs: 2,
        openRemote: async () =>
          ok({
            remoteIdentity: r.identity,
            inventory: directoryInventory(r.dir, REMOTE),
            checkPlace: directoryPlace(r.dir, REMOTE),
          }),
      });
      status = transferred.status;
    } finally {
      console.log = log;
      process.stderr.write = write;
    }
    const text = lines.join("\n");
    expect(status).toBe("ok");
    // One sentence, the stamp's reason in it, said once.
    expect(text).toContain(
      "All 3 data files are recorded at the S3 remote and were not checked again, because these files and their annex keys passed the size check at this destination within the last 6 hours",
    );
    expect(text.split("not checked again").length - 1).toBe(1);
    expect(text).not.toContain("not listed again");
    expect(text).not.toContain("already at the remote");
    expect(text).not.toContain("already at the S3 remote");
  });
});
