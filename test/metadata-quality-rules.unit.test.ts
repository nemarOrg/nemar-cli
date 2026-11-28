/**
 * The metadata checker's rules (shared/metadata-quality/, epic #2524 phase 1a.1): the placeholder
 * table, each branch of the dataset rule on a minimal listing, the inventory binding, the reason
 * words, the input digest, the files it asks for, and the size of a 25,000-recording document. Real
 * listings and texts, built in memory; no stand-in for any part of the checker.
 */

import { describe, expect, test } from "bun:test";
import {
  QUALITY_COPY,
  QUALITY_INVENTORY,
  type QualityInventory,
} from "../shared/contract/quality-inventory";
import {
  type CheckerInput,
  type FileText,
  METADATA_CHECKER,
  METADATA_REASON_WORDS,
  METADATA_RULE_IDS,
  type MetadataItemResult,
  SMALL_CELL_MIN,
  type TreeEntry,
  checkMetadata,
  inputSha256,
  metadataElements,
  requiredTexts,
} from "../shared/metadata-quality";
import {
  JSON_PLACEHOLDER_STRINGS,
  isPlaceholderCell,
  isPlaceholderValue,
} from "../shared/metadata-quality/placeholders";
import { readmeStatesEthics } from "../shared/submission-minimums";
import { inputFromFiles } from "./helpers/metadata-quality-fixture";

const DIGEST = "0".repeat(64);

async function check(files: Record<string, string>, options = {}) {
  const input = await inputFromFiles(files, options);
  return checkMetadata(input, await inputSha256(input));
}

function item(result: { document: { items: MetadataItemResult[] } }, id: string) {
  const found = result.document.items.find((i) => i.id === `metadata.${id}`);
  if (found === undefined) throw new Error(`no row ${id}`);
  return found;
}

/** `n` EEG recordings of subjects sub-01..sub-<n>, each with the given per-subject files. */
function eeg(n: number, perSubject: (s: string, i: number) => Record<string, string> = () => ({})) {
  const files: Record<string, string> = {};
  for (let i = 1; i <= n; i++) {
    const s = `sub-${String(i).padStart(2, "0")}`;
    files[`${s}/eeg/${s}_task-rest_eeg.edf`] = "";
    Object.assign(files, perSubject(s, i));
  }
  return files;
}

const participantsTsv = (n: number, header = "participant_id\tage\tsex", row = "30\tF") =>
  `${header}\n${Array.from({ length: n }, (_, i) => `sub-${String(i + 1).padStart(2, "0")}\t${row}`).join("\n")}\n`;

describe("placeholders", () => {
  test("a JSON value: null, blank, the listed strings, Unspecified, empty or all-placeholder containers", () => {
    for (const v of [
      null,
      "",
      "   ",
      "n/a",
      "N/A",
      " NA ",
      "tbd",
      "TODO",
      "[Unspecified1]",
      "unspecified",
      [],
      {},
      ["n/a", ""],
    ]) {
      expect(isPlaceholderValue(v), JSON.stringify(v)).toBe(true);
    }
    for (const v of [
      0,
      60,
      false,
      "Cz",
      "none",
      ["n/a", "IRB 1"],
      { a: 1 },
      "Unspecified reference",
    ]) {
      expect(isPlaceholderValue(v), JSON.stringify(v)).toBe(false);
    }
    expect(JSON_PLACEHOLDER_STRINGS).toEqual(["n/a", "na", "tbd", "todo"]);
  });

  test("a table cell: BIDS' missing values after trimming, nothing else", () => {
    for (const c of ["", " ", "n/a", "N/A", "NA"]) expect(isPlaceholderCell(c), c).toBe(true);
    for (const c of ["na", "0", "EEG", "unknown"]) expect(isPlaceholderCell(c), c).toBe(false);
  });
});

describe("the inventory binding", () => {
  test("the rule table and the inventory's metadata elements name the same ids", () => {
    const ids = metadataElements().map((e) => e.id);
    expect([...METADATA_RULE_IDS].sort()).toEqual([...ids].sort());
    // Every metadata element is the checker's: the document has one row per metadata element.
    expect(ids).toEqual(
      QUALITY_INVENTORY.elements.filter((e) => e.axis === "metadata").map((e) => e.id),
    );
  });

  test("the rows come in inventory order, one per element", async () => {
    const result = await check(eeg(6));
    expect(result.document.items.map((i) => i.id)).toEqual(metadataElements().map((e) => e.id));
  });

  test("an inventory element with no rule throws, so a new element cannot ship unmeasured", async () => {
    const inventory = structuredClone(QUALITY_INVENTORY) as QualityInventory;
    const extra = structuredClone(inventory.elements.find((e) => e.id === "metadata.readme"));
    if (extra === undefined) throw new Error("no readme element");
    extra.id = "metadata.not_built";
    inventory.elements.push(extra);
    const input = await inputFromFiles(eeg(6));
    expect(() => checkMetadata(input, DIGEST, inventory)).toThrow(/metadata.not_built has no rule/);
  });

  test("the checker's name and version are the inventory producer's", () => {
    expect(QUALITY_INVENTORY.producers[METADATA_CHECKER.name]?.current_version).toBe(
      METADATA_CHECKER.version,
    );
  });
});

describe("reason words", () => {
  test("each word the checker writes is declared in the inventory with a sentence in copy.json", () => {
    const byWord = new Map(QUALITY_INVENTORY.reasons.map((r) => [r.word, r]));
    for (const word of METADATA_REASON_WORDS) {
      const declared = byWord.get(word);
      expect(declared, word).toBeDefined();
      expect(Object.hasOwn(QUALITY_COPY, declared?.copy ?? ""), word).toBe(true);
    }
    for (const e of metadataElements()) {
      if (e.not_applicable_reason !== null) {
        expect(byWord.get(e.not_applicable_reason)?.states, e.id).toContain("not_applicable");
      }
    }
  });

  test("every reason in every golden-like result is a declared word for its state", async () => {
    const byWord = new Map(QUALITY_INVENTORY.reasons.map((r) => [r.word, r]));
    const results = [
      await check({}),
      await check(eeg(3)),
      await check({ "sub-01/nirs/sub-01_task-rest_nirs.snirf": "" }),
    ];
    for (const r of results) {
      for (const row of r.document.items) {
        if (row.reason !== null)
          expect(byWord.get(row.reason)?.states, row.id).toContain(row.state);
      }
    }
  });
});

describe("the dataset rule", () => {
  test("no recording: recording and participant rows are unknown, no_recordings; dataset rows still measured", async () => {
    const r = await check({ README: "text\n" });
    expect(item(r, "task_description")).toEqual({
      id: "metadata.task_description",
      state: "unknown",
      value: null,
      with: null,
      of: null,
      reason: "no_recordings",
    });
    expect(item(r, "participant_age_sex").reason).toBe("no_recordings");
    expect(item(r, "readme")).toMatchObject({
      state: "measured",
      value: "present",
      with: 1,
      of: 1,
    });
    expect(r.profiles).toEqual({});
  });

  test("NIRS only: not_applicable with the inventory's word, not_supported where no producer exists", async () => {
    const files: Record<string, string> = {};
    for (let i = 1; i <= 6; i++) files[`sub-0${i}/nirs/sub-0${i}_task-rest_nirs.snirf`] = "";
    const r = await check(files);
    expect(item(r, "electrode_positions")).toMatchObject({
      state: "not_applicable",
      reason: "no_electrode_positions",
    });
    expect(item(r, "subject_artifact_description").reason).toBe("no_artifact_field");
    expect(item(r, "readability")).toMatchObject({ state: "not_supported", reason: null });
    expect(item(r, "channel_consistency")).toMatchObject({ state: "not_supported", reason: null });
    expect(item(r, "power_line_frequency")).toMatchObject({
      state: "measured",
      value: "absent",
      with: 6,
      of: 6,
    });
  });

  test("small cells: fewer than five participants is withheld, five is measured", async () => {
    expect(SMALL_CELL_MIN).toBe(5);
    const four = await check({ ...eeg(4), "participants.tsv": participantsTsv(4) });
    expect(item(four, "participant_age_sex")).toEqual({
      id: "metadata.participant_age_sex",
      state: "withheld",
      value: null,
      with: null,
      of: null,
      reason: "small_cell",
    });
    const five = await check({ ...eeg(5), "participants.tsv": participantsTsv(5) });
    expect(item(five, "participant_age_sex")).toMatchObject({ state: "measured", with: 5, of: 5 });
  });

  test("small cells count participants with a recording, not participants.tsv rows", async () => {
    const r = await check({ ...eeg(4), "participants.tsv": participantsTsv(8) });
    expect(item(r, "participant_age_sex")).toMatchObject({
      state: "withheld",
      reason: "small_cell",
    });
  });

  test("a mixed dataset: unsupported datatypes stay out of of for the reader rows", async () => {
    const files: Record<string, string> = { ...eeg(6) };
    for (let i = 1; i <= 6; i++) files[`sub-0${i}/nirs/sub-0${i}_task-rest_nirs.snirf`] = "";
    const eegPath = "sub-01/eeg/sub-01_task-rest_eeg.edf";
    const r = await check(files, {
      readerIndex: {
        format: "nemar-zarr-index",
        format_version: 3,
        dataset_id: "xx099990",
        contract_base: "https://data.example.org/x/",
        data_base: "https://data.example.org/x/",
        data_base_kind: "s3-public",
        s3_uri: "s3://example/x/",
        s3_region: "us-east-2",
        s3_anonymous: true,
        source_commit: "0123456789abcdef0123456789abcdef01234567",
        engine_version: "3",
        updated_utc: "2026-11-30T00:00:00Z",
        discovered_count: 6,
        store_count: 1,
        n_recordings: 1,
        errors: 0,
        failure_count: 0,
        pending_count: 0,
        stores: [
          {
            path: eegPath,
            zarr: "sub-01/eeg/sub-01_task-rest_eeg.zarr",
            source_tree: "raw",
            derived: false,
            groups: [{ name: "eeg_250hz", n_channels: 8 }],
          },
        ],
        failures: [],
        pending: [],
        layout: {
          level0: "<zarr>/<group>/0",
          view: "<zarr>/<group>/view/<L>",
          view_levels: "1..n_view_levels from the group attrs",
          scale_offset:
            "level-0 array attrs scale[] and offset[]; physical = digital * scale + offset",
        },
      },
    });
    // Twelve recordings apply to power line frequency; only the six EEG ones to the reader rows.
    expect(item(r, "power_line_frequency")).toMatchObject({ of: 12 });
    expect(item(r, "readability")).toMatchObject({
      state: "measured",
      value: "present",
      with: 1,
      of: 6,
    });
    expect(item(r, "channel_consistency")).toMatchObject({ value: "present", with: 1, of: 1 });
  });

  test("participants: root file only, gender stands in for sex, a missing row or column is absent", async () => {
    const files = {
      ...eeg(6),
      "participants.tsv": `${participantsTsv(5, "participant_id\tAGE\tGender").trim()}\n`,
      "sub-06/participants.tsv": participantsTsv(6),
    };
    const r = await check(files);
    expect(item(r, "participant_age_sex")).toMatchObject({
      state: "measured",
      value: "present",
      with: 5,
      of: 6,
      counts: { present: 5, placeholder: 0, absent: 1, unknown: 0 },
    });
    const noSex = await check({
      ...eeg(6),
      "participants.tsv": participantsTsv(6, "participant_id\tage", "30"),
    });
    expect(item(noSex, "participant_age_sex")).toMatchObject({ value: "absent", with: 6, of: 6 });
    const ragged = await check({
      ...eeg(6),
      "participants.tsv": "participant_id\tage\nsub-01\t1\t2\n",
    });
    expect(item(ragged, "participant_age_sex")).toMatchObject({
      state: "unknown",
      reason: "invalid_tsv",
    });
  });

  test("value is the first non-zero class of present, placeholder, absent; with is its count", async () => {
    const some = await check(
      eeg(6, (s, i) =>
        i === 1 ? { [`${s}/eeg/${s}_task-rest_eeg.json`]: '{"PowerLineFrequency": 50}' } : {},
      ),
    );
    expect(item(some, "power_line_frequency")).toMatchObject({
      value: "present",
      with: 1,
      of: 6,
      counts: { present: 1, placeholder: 0, absent: 5, unknown: 0 },
    });
    const declared = await check(
      eeg(6, (s, i) =>
        i <= 2 ? { [`${s}/eeg/${s}_task-rest_eeg.json`]: '{"PowerLineFrequency": "n/a"}' } : {},
      ),
    );
    expect(item(declared, "power_line_frequency")).toMatchObject({
      value: "placeholder",
      with: 2,
      of: 6,
    });
    const none = await check(eeg(6));
    expect(item(none, "power_line_frequency")).toMatchObject({ value: "absent", with: 6, of: 6 });
  });

  test("all unknown: the most frequent reason, ties alphabetical; unknown is never folded into absent", async () => {
    const sidecar = (s: string) => `${s}/eeg/${s}_task-rest_eeg.json`;
    const tied = await check(
      eeg(6, (s) => ({ [sidecar(s)]: "{" })),
      {
        annexed: ["sub-01", "sub-02", "sub-03"].map(sidecar),
      },
    );
    expect(item(tied, "task_description")).toMatchObject({
      state: "unknown",
      reason: "file_unreadable",
    });
    const mostly = await check(
      eeg(6, (s) => ({ [sidecar(s)]: "[1]" })),
      {
        annexed: [sidecar("sub-01")],
      },
    );
    expect(item(mostly, "task_description")).toMatchObject({
      state: "unknown",
      reason: "invalid_json",
    });
    const mixed = await check(eeg(6, (s, i) => (i === 1 ? { [sidecar(s)]: "{" } : {})));
    expect(item(mixed, "task_description")).toMatchObject({
      state: "measured",
      value: "absent",
      with: 5,
      of: 6,
      counts: { present: 0, placeholder: 0, absent: 5, unknown: 1 },
    });
  });

  test("a text the runner could not give is unknown, file_unreadable, whatever the word", async () => {
    const files = eeg(6, (s) => ({
      [`${s}/eeg/${s}_task-rest_channels.tsv`]: "name\ttype\nCz\tEEG\n",
    }));
    const unreadable: Record<string, "too_large" | "not_utf8"> = {};
    for (let i = 1; i <= 6; i++) {
      unreadable[`sub-0${i}/eeg/sub-0${i}_task-rest_channels.tsv`] =
        i % 2 ? "too_large" : "not_utf8";
    }
    const r = await check(files, { unreadable });
    expect(item(r, "channel_types")).toMatchObject({ state: "unknown", reason: "file_unreadable" });
  });

  test("all not computable: the prerequisite is absent (10-20 labels without channel types)", async () => {
    const r = await check(eeg(6));
    expect(item(r, "labels_1020")).toEqual({
      id: "metadata.labels_1020",
      state: "not_computable",
      value: null,
      with: null,
      of: null,
      reason: "prerequisite_absent",
    });
    const noReadme = await check(eeg(6));
    expect(item(noReadme, "ethics_statement")).toMatchObject({
      state: "not_computable",
      reason: "prerequisite_absent",
    });
    expect(item(noReadme, "readme")).toMatchObject({ value: "absent", with: 1, of: 1 });
  });

  test("10-20 labels: not computable when no channel has a real type, absent when none is EEG", async () => {
    const channels = (rows: string) =>
      eeg(6, (s) => ({ [`${s}/eeg/${s}_task-rest_channels.tsv`]: `name\ttype\n${rows}` }));
    const untyped = await check(channels("Fz\tn/a\nCz\tn/a\n"));
    expect(item(untyped, "labels_1020")).toMatchObject({
      state: "not_computable",
      reason: "prerequisite_absent",
    });
    expect(item(untyped, "channel_types")).toMatchObject({ value: "placeholder", with: 6, of: 6 });
    const notEeg = await check(channels("Fz\tEOG\nCz\tn/a\n"));
    expect(item(notEeg, "labels_1020")).toMatchObject({ value: "absent", with: 6, of: 6 });
  });

  test("a JSON sidecar that starts with a byte order mark is read, not invalid_json", async () => {
    const r = await check(
      eeg(6, (s) => ({ [`${s}/eeg/${s}_task-rest_eeg.json`]: '\uFEFF{"PowerLineFrequency": 50}' })),
    );
    expect(item(r, "power_line_frequency")).toMatchObject({ value: "present", with: 6, of: 6 });
    const desc = await check({
      ...eeg(6),
      "dataset_description.json": '\uFEFF{"EthicsApprovals": ["B"]}',
    });
    expect(item(desc, "ethics_approval_field").value).toBe("present");
  });

  test("ethics: a listed approval is present, n/a is a placeholder, a README statement is pattern evidence", async () => {
    const desc = (v: unknown) => JSON.stringify({ Name: "x", EthicsApprovals: v });
    const field = async (v: unknown) =>
      item(await check({ ...eeg(6), "dataset_description.json": desc(v) }), "ethics_approval_field")
        .value;
    expect(await field(["Board 1"])).toBe("present");
    expect(await field(["n/a"])).toBe("placeholder");
    expect(await field([])).toBe("placeholder");
    expect(await field("Approved by IRB 2020-01")).toBe("present");
    expect(await field("n/a")).toBe("placeholder");
    expect(await field(12)).toBe("placeholder");
    expect(await field({ board: "x" })).toBe("placeholder");
    // Negations state no approval, as a string or a list, whatever the case, spaces or punctuation.
    for (const v of [
      "none",
      " None. ",
      "not applicable",
      "Not Applicable",
      "unknown",
      "-",
      "n.a.",
    ]) {
      expect(await field(v), JSON.stringify(v)).toBe("placeholder");
      expect(await field([v]), JSON.stringify([v])).toBe("placeholder");
    }
    expect(await field(["none", "not applicable"])).toBe("placeholder");
    expect(await field(["none", "Board 1"])).toBe("present");
    expect(await field("Approved; no adverse events")).toBe("present");
    const bad = await check({ ...eeg(6), "dataset_description.json": "{" });
    expect(item(bad, "ethics_approval_field")).toMatchObject({
      state: "unknown",
      reason: "invalid_json",
    });
    expect(readmeStatesEthics("Approved by the IRB.")).toBe(true);
    expect(readmeStatesEthics("A dataset.")).toBe(false);
    const stated = await check({ ...eeg(6), README: "Informed consent was obtained.\n" });
    expect(item(stated, "ethics_statement").value).toBe("present");
  });

  test("electrical reference uses the datatype's own key", async () => {
    const files = {
      ...eeg(6),
      "task-rest_eeg.json": '{"iEEGReference": "x"}',
    };
    expect(item(await check(files), "electrical_reference").value).toBe("absent");
    files["task-rest_eeg.json"] = '{"EEGReference": "x"}';
    expect(item(await check(files), "electrical_reference").value).toBe("present");
  });
});

describe("the reader's facts", () => {
  const index = (commit: string) => ({
    format: "nemar-zarr-index",
    format_version: 3,
    dataset_id: "xx099990",
    contract_base: "https://data.example.org/x/",
    data_base: "https://data.example.org/x/",
    data_base_kind: "s3-public",
    s3_uri: "s3://example/x/",
    s3_region: "us-east-2",
    s3_anonymous: true,
    source_commit: commit,
    engine_version: "3",
    updated_utc: "2026-11-30T00:00:00Z",
    discovered_count: 6,
    store_count: 0,
    n_recordings: 0,
    errors: 0,
    failure_count: 0,
    pending_count: 6,
    stores: [],
    failures: [],
    pending: [],
    layout: {
      level0: "<zarr>/<group>/0",
      view: "<zarr>/<group>/view/<L>",
      view_levels: "1..n_view_levels from the group attrs",
      scale_offset: "level-0 array attrs scale[] and offset[]; physical = digital * scale + offset",
    },
  });

  test("an index of this commit with nothing stored: readability unknown, consistency not computable", async () => {
    const r = await check(eeg(6), {
      readerIndex: index("0123456789abcdef0123456789abcdef01234567"),
    });
    expect(item(r, "readability")).toMatchObject({ state: "unknown", reason: "reader_pending" });
    expect(item(r, "channel_consistency")).toMatchObject({
      state: "not_computable",
      reason: "prerequisite_absent",
    });
    expect(r.reader).toEqual({
      engine: "biosigio",
      version: "3",
      source_commit: "0123456789abcdef0123456789abcdef01234567",
      index_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(r.profiles["eeg-bids-metadata-stats-2024"]).toMatchObject({
      ReadableByReader: false,
      ChannelConsistency: null,
    });
  });

  test("the digest names the reader index only when it is of this commit", async () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const none = await inputSha256(await inputFromFiles(eeg(6)));
    const other = await inputSha256(
      await inputFromFiles(eeg(6), { readerIndex: index("f".repeat(40)) }),
    );
    const same = await inputSha256(await inputFromFiles(eeg(6), { readerIndex: index(commit) }));
    expect(other).toBe(none);
    expect(same).not.toBe(none);
  });
});

describe("the files the checker asks for", () => {
  test("sorted; applicable sidecars, tables and events sidecars; never events tables, data, symlinks or derivatives", async () => {
    const files = {
      ...eeg(2, (s) => ({
        [`${s}/eeg/${s}_task-rest_channels.tsv`]: "name\ttype\nCz\tEEG\n",
        [`${s}/eeg/${s}_task-rest_events.tsv`]: "onset\n1\n",
        [`${s}/eeg/${s}_task-rest_events.json`]: "{}",
      })),
      "dataset_description.json": "{}",
      README: "x",
      "README.md": "y",
      "participants.tsv": participantsTsv(2),
      "participants.json": "{}",
      "task-rest_eeg.json": "{}",
      "task-other_eeg.json": "{}",
      "derivatives/x/sub-01/eeg/sub-01_task-rest_eeg.json": "{}",
      "sub-01/sub-01_task-rest_eeg.json": "{}",
    };
    const input = await inputFromFiles(files, { annexed: ["sub-01/sub-01_task-rest_eeg.json"] });
    expect(requiredTexts(input.tree)).toEqual([
      "README.md",
      "dataset_description.json",
      "participants.tsv",
      "sub-01/eeg/sub-01_task-rest_channels.tsv",
      "sub-01/eeg/sub-01_task-rest_events.json",
      "sub-02/eeg/sub-02_task-rest_channels.tsv",
      "sub-02/eeg/sub-02_task-rest_events.json",
      "task-rest_eeg.json",
    ]);
  });
});

describe("the input digest", () => {
  const files = eeg(6, (s) => ({
    [`${s}/eeg/${s}_task-rest_eeg.json`]: '{"PowerLineFrequency": 50}',
  }));

  test("64 hex digits; the same for a reordered listing; ignores a file the checker never reads", async () => {
    const input = await inputFromFiles(files);
    const digest = await inputSha256(input);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await inputSha256({ ...input, tree: [...input.tree].reverse() })).toBe(digest);
    const withEvents = await inputFromFiles({
      ...files,
      "sub-01/eeg/sub-01_task-rest_events.tsv": "onset\n",
    });
    expect(await inputSha256(withEvents)).toBe(digest);
  });

  test("changes with a read file's content, a new recording and a failed fetch", async () => {
    const input = await inputFromFiles(files);
    const digest = await inputSha256(input);
    const edited = await inputFromFiles({ ...files, "sub-01/eeg/sub-01_task-rest_eeg.json": "{}" });
    expect(await inputSha256(edited)).not.toBe(digest);
    const more = await inputFromFiles({ ...files, "sub-07/eeg/sub-07_task-rest_eeg.edf": "" });
    expect(await inputSha256(more)).not.toBe(digest);
    const failed = await inputFromFiles(files, {
      unreadable: { "sub-01/eeg/sub-01_task-rest_eeg.json": "fetch_failed" },
    });
    expect(await inputSha256(failed)).not.toBe(digest);
    // A text left out of the map reads as fetch_failed, for the digest as for the checker.
    const texts = new Map(input.texts);
    texts.delete("sub-01/eeg/sub-01_task-rest_eeg.json");
    expect(await inputSha256({ ...input, texts })).toBe(await inputSha256(failed));
  });
});

describe("size", () => {
  test("a document for 25,000 recordings stays under 16 KiB: it carries counts, not rows", () => {
    const tree: TreeEntry[] = [
      { path: "task-rest_eeg.json", mode: "100644", oid: "a".repeat(40), size: 30 },
    ];
    for (let i = 0; i < 25_000; i++) {
      const s = `sub-${String(i).padStart(5, "0")}`;
      tree.push({
        path: `${s}/eeg/${s}_task-rest_eeg.edf`,
        mode: "120000",
        oid: "b".repeat(40),
        size: null,
      });
    }
    const texts = new Map<string, FileText>([
      ["task-rest_eeg.json", { kind: "text", text: '{"PowerLineFrequency": 60}' }],
    ]);
    const input: CheckerInput = {
      datasetId: "xx099990",
      datasetVersion: "1.0.0",
      sourceCommit: "0123456789abcdef0123456789abcdef01234567",
      tree,
      texts,
      reader: null,
      computedAt: "2026-12-01T00:00:00Z",
    };
    const result = checkMetadata(input, DIGEST);
    expect(result.recordings.total).toBe(25_000);
    expect(item(result, "power_line_frequency")).toMatchObject({ with: 25_000, of: 25_000 });
    expect(JSON.stringify(result.document).length).toBeLessThan(16_384);
    expect(JSON.stringify(result).length).toBeLessThan(16_384);
  });
});
