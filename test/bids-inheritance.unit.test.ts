/**
 * BIDS file names, recordings and the inheritance principle over a git listing (shared/bids/, epic
 * #2524 phase 1a.1): entity parsing, the applicable chain root first, ambiguity, the nearest table,
 * multi-file and split recordings counted once, and derivatives ignored. Real listings, no stand-ins.
 */

import { describe, expect, test } from "bun:test";
import { entitiesApply, parseBidsName } from "../shared/bids/entities";
import {
  applicableFiles,
  foldersDown,
  indexFolders,
  mergeSidecars,
  nearestFiles,
} from "../shared/bids/inheritance";
import { listRecordings } from "../shared/bids/recordings";

describe("parseBidsName", () => {
  test("entities in order, the suffix and the whole extension", () => {
    expect(parseBidsName("sub-01_ses-1_task-rest_run-2_eeg.vhdr")).toEqual({
      entities: { sub: "01", ses: "1", task: "rest", run: "2" },
      suffix: "eeg",
      extension: ".vhdr",
    });
    expect(parseBidsName("sub-01_T1w.nii.gz")?.extension).toBe(".nii.gz");
    expect(parseBidsName("task-rest_eeg.json")).toEqual({
      entities: { task: "rest" },
      suffix: "eeg",
      extension: ".json",
    });
    expect(parseBidsName("participants.tsv")).toEqual({
      entities: {},
      suffix: "participants",
      extension: ".tsv",
    });
  });

  test("not a BIDS name: a bare part before the suffix, a repeated key, an empty suffix", () => {
    expect(parseBidsName("README")?.suffix).toBe("README");
    expect(parseBidsName("sub-01_extra_eeg.edf")).toBeNull();
    expect(parseBidsName("sub-01_sub-02_eeg.edf")).toBeNull();
    expect(parseBidsName("sub-01_.edf")).toBeNull();
    expect(parseBidsName(".bidsignore")).toBeNull();
  });

  test("entitiesApply: every entity of the file is the recording's, with ignored keys skipped", () => {
    const rec = { sub: "01", task: "rest", run: "1" };
    expect(entitiesApply({ task: "rest" }, rec)).toBe(true);
    expect(entitiesApply({}, rec)).toBe(true);
    expect(entitiesApply({ task: "other" }, rec)).toBe(false);
    expect(entitiesApply({ acq: "x" }, rec)).toBe(false);
    expect(entitiesApply({ sub: "01", space: "CapTrak" }, rec, ["space"])).toBe(true);
  });
});

describe("listRecordings", () => {
  const paths = [
    "sub-01/eeg/sub-01_task-rest_eeg.vhdr",
    "sub-01/eeg/sub-01_task-rest_eeg.eeg",
    "sub-01/eeg/sub-01_task-rest_eeg.vmrk",
    "sub-01/eeg/sub-01_task-rest_eeg.json",
    "sub-01/eeg/sub-01_task-rest_channels.tsv",
    "sub-02/ses-1/eeg/sub-02_ses-1_task-rest_eeg.set",
    "sub-02/ses-1/eeg/sub-02_ses-1_task-rest_eeg.fdt",
    "sub-03/meg/sub-03_task-rest_split-02_meg.fif",
    "sub-03/meg/sub-03_task-rest_split-01_meg.fif",
    "sub-04/meg/sub-04_task-rest_meg.ds/sub-04_task-rest_meg.meg4",
    "sub-04/meg/sub-04_task-rest_meg.ds/sub-04_task-rest_meg.res4",
    "sub-05/ieeg/sub-05_task-rest_ieeg.mefd/chan1.timd/x.tdat",
    "sub-06/motion/sub-06_task-walk_tracksys-imu_motion.tsv",
    "sub-06/nirs/sub-06_task-rest_nirs.snirf",
    "sub-07/meg/sub-07_task-rest_meg.sqd",
    "derivatives/clean/sub-01/eeg/sub-01_task-rest_eeg.edf",
    "sourcedata/sub-01/eeg/sub-01_task-rest_eeg.bdf",
    "code/sub-01/eeg/sub-01_task-rest_eeg.edf",
    "sub-01/anat/sub-01_T1w.nii.gz",
    "sub-08/eeg/sub-08_task-rest_events.tsv",
    "sub-08/eeg/notes_eeg.edf",
  ];

  test("each recording once, by its primary path, sorted by key; derivatives and companions ignored", () => {
    const recs = listRecordings(paths.map((path) => ({ path })));
    expect(recs.map((r) => [r.dataPath, r.datatype])).toEqual([
      ["sub-01/eeg/sub-01_task-rest_eeg.vhdr", "eeg"],
      ["sub-02/ses-1/eeg/sub-02_ses-1_task-rest_eeg.set", "eeg"],
      ["sub-03/meg/sub-03_task-rest_split-01_meg.fif", "meg"],
      ["sub-04/meg/sub-04_task-rest_meg.ds", "meg"],
      ["sub-05/ieeg/sub-05_task-rest_ieeg.mefd", "ieeg"],
      ["sub-06/motion/sub-06_task-walk_tracksys-imu_motion.tsv", "motion"],
      ["sub-06/nirs/sub-06_task-rest_nirs.snirf", "nirs"],
      ["sub-07/meg/sub-07_task-rest_meg.sqd", "meg"],
    ]);
  });

  test("a split recording lists its parts and drops split from its entities; sessions are read", () => {
    const recs = listRecordings(paths.map((path) => ({ path })));
    const split = recs.find((r) => r.datatype === "meg" && r.subject === "03");
    expect(split?.members).toEqual([
      "sub-03/meg/sub-03_task-rest_split-01_meg.fif",
      "sub-03/meg/sub-03_task-rest_split-02_meg.fif",
    ]);
    expect(split?.entities).toEqual({ sub: "03", task: "rest" });
    expect(split?.key).toBe("sub-03/meg/sub-03_task-rest_meg");
    const session = recs.find((r) => r.subject === "02");
    expect(session?.session).toBe("1");
    expect(session?.directory).toBe("sub-02/ses-1/eeg");
  });
});

describe("inheritance", () => {
  const index = indexFolders([
    "task-rest_eeg.json",
    "sub-01/sub-01_task-rest_eeg.json",
    "sub-01/ses-1/sub-01_ses-1_eeg.json",
    "sub-01/ses-1/eeg/sub-01_ses-1_task-rest_run-1_eeg.json",
    "sub-01/ses-1/eeg/sub-01_ses-1_task-other_eeg.json",
    "task-rest_channels.tsv",
    "sub-01/ses-1/eeg/sub-01_ses-1_task-rest_run-1_channels.tsv",
    "sub-02/eeg/sub-02_task-rest_eeg.json",
    "sub-02/eeg/sub-02_task-rest_run-1_eeg.json",
    "sub-02/eeg/sub-02_space-A_electrodes.tsv",
    "sub-02/eeg/sub-02_space-B_electrodes.tsv",
  ]);
  const rec1 = {
    folder: "sub-01/ses-1/eeg",
    entities: { sub: "01", ses: "1", task: "rest", run: "1" },
  };

  test("foldersDown: the root first, then each folder down", () => {
    expect(foldersDown("sub-01/ses-1/eeg")).toEqual([
      "",
      "sub-01",
      "sub-01/ses-1",
      "sub-01/ses-1/eeg",
    ]);
    expect(foldersDown("")).toEqual([""]);
  });

  test("the applicable chain is root first and skips files with another entity value", () => {
    expect(applicableFiles(index, { ...rec1, suffix: "eeg", extension: ".json" })).toEqual({
      ok: true,
      chain: [
        "task-rest_eeg.json",
        "sub-01/sub-01_task-rest_eeg.json",
        "sub-01/ses-1/sub-01_ses-1_eeg.json",
        "sub-01/ses-1/eeg/sub-01_ses-1_task-rest_run-1_eeg.json",
      ],
    });
  });

  test("two applicable files in one folder are ambiguous", () => {
    const rec2 = { folder: "sub-02/eeg", entities: { sub: "02", task: "rest", run: "1" } };
    expect(applicableFiles(index, { ...rec2, suffix: "eeg", extension: ".json" })).toEqual({
      ok: false,
      reason: "ambiguous_inheritance",
    });
    expect(nearestFiles(index, { ...rec2, suffix: "eeg", extension: ".json" })).toEqual({
      ok: false,
      reason: "ambiguous_inheritance",
    });
  });

  test("a table: the nearest applicable file wins, folders above it are not read", () => {
    expect(nearestFiles(index, { ...rec1, suffix: "channels", extension: ".tsv" })).toEqual({
      ok: true,
      paths: ["sub-01/ses-1/eeg/sub-01_ses-1_task-rest_run-1_channels.tsv"],
    });
    const other = { folder: "sub-03/eeg", entities: { sub: "03", task: "rest" } };
    expect(nearestFiles(index, { ...other, suffix: "channels", extension: ".tsv" })).toEqual({
      ok: true,
      paths: ["task-rest_channels.tsv"],
    });
    expect(nearestFiles(index, { ...other, suffix: "electrodes", extension: ".tsv" })).toEqual({
      ok: true,
      paths: [],
    });
  });

  test("electrodes in two spaces: with space ignored and several allowed, both apply", () => {
    const rec2 = { folder: "sub-02/eeg", entities: { sub: "02", task: "rest" } };
    const q = { ...rec2, suffix: "electrodes", extension: ".tsv", ignore: ["space"] };
    expect(nearestFiles(index, q, true)).toEqual({
      ok: true,
      paths: [
        "sub-02/eeg/sub-02_space-A_electrodes.tsv",
        "sub-02/eeg/sub-02_space-B_electrodes.tsv",
      ],
    });
    expect(nearestFiles(index, q).ok).toBe(false);
    expect(nearestFiles(index, { ...q, ignore: [] }, true)).toEqual({ ok: true, paths: [] });
  });

  test("mergeSidecars: the nearest value wins per key, and __proto__ is an ordinary key", () => {
    const merged = mergeSidecars([
      { PowerLineFrequency: 60, TaskName: "rest" },
      JSON.parse('{"PowerLineFrequency": "n/a", "__proto__": {"polluted": true}}'),
    ]);
    expect(merged.PowerLineFrequency).toBe("n/a");
    expect(merged.TaskName).toBe("rest");
    expect(Object.hasOwn(merged, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
  });
});
