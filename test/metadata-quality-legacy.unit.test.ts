/**
 * The legacy profile `eeg-bids-metadata-stats-2024` (shared/metadata-quality/legacy-profile.ts, epic
 * #2524 phase 1a.1): the 13 booleans of NEMAR's renewal proposal reproduce sccn/EEG-BIDS
 * `bids_metadata_stats.m` on test/fixtures/metadata-quality/legacy-profile/, a tree built so each line
 * has a known answer and the legacy rule's traps show; and the same facts give the NEMAR items, which
 * disagree with the profile exactly where the legacy rule is loose (one fact set, two aggregations).
 */

import { describe, expect, test } from "bun:test";
import {
  LEGACY_PROFILE_ID,
  type LegacyProfile,
  checkMetadata,
  inputSha256,
} from "../shared/metadata-quality";
import { LEGACY_STANDARD_LABELS } from "../shared/metadata-quality/legacy-standard-labels";
import { inputFromFiles, inputFromFixture } from "./helpers/metadata-quality-fixture";

async function run(name: string) {
  const input = await inputFromFixture(name);
  return checkMetadata(input, await inputSha256(input));
}

describe("the legacy profile reproduces bids_metadata_stats.m", () => {
  test("the 13 booleans on the trap fixture", async () => {
    const result = await run("legacy-profile");
    const expected: LegacyProfile = {
      // `if ~isempty(bids.README)`: a README of only blanks is not empty.
      README: true,
      // `isfield(bids.dataset_description, 'EthicsApprovals')`: the key holds ["n/a"], and exists.
      EthicsApprovals: true,
      // `checkBIDSfield(bids, 'TaskDescription')`: one recording's sidecar says "n/a", which is not empty.
      TaskDescription: true,
      // `checkBIDSfield(bids, 'EEGReference')`: no sidecar has the key.
      EEGReference: false,
      // `checkBIDSfield(bids, 'PowerLineFrequency')`: the root sidecar's 50 reaches every recording.
      PowerLineFrequency: true,
      // `strmatch('type', lower(bids.data(1).chaninfo(1,:)), 'exact')`: only the SECOND recording's
      // channels.tsv has a type column, so the first recording decides false.
      ChannelTypes: false,
      // `checkBIDSfield(bids, 'elecinfo')`: one recording has an electrodes file.
      ElectrodePositions: true,
      // `ismember('age', lower(...))` and `ismember('gender', ...)`: the header says Age and Gender.
      ParticipantsAgeAndGender: true,
      // `checkBIDSfield(bids, 'SubjectArtefactDescription')`: every value is "", which is empty.
      SubjectArtefactDescription: false,
      // `fastif(inconsistentChannels > 0, 0, 1)`: no reader facts, so NEMAR says null.
      ChannelConsistency: null,
      // `length(intersect(lower(chanLabels), lower(standardLabels))) > length(chanLabels)/2`: the first
      // recording's labels are Fz, Fz, Fz, Cz, X1; four match, but intersect keeps two distinct names,
      // and 2 > 2.5 is false.
      StandardChannelLabels: false,
      // NEMAR's reconstruction, no line in the file: no reader facts, so null.
      ReadableByReader: null,
      // NEMAR's reconstruction: HEDVersion is declared and task-rest_events.json carries a HED key.
      HED: true,
    };
    expect(result.profiles[LEGACY_PROFILE_ID]).toEqual(expected);
  });

  test("one fact set, two aggregations: the NEMAR items disagree where the legacy rule is loose", async () => {
    const result = await run("legacy-profile");
    const row = (id: string) => result.document.items.find((i) => i.id === `metadata.${id}`);
    // The blank README is a placeholder, the ["n/a"] approval a placeholder, the "n/a" task text a
    // placeholder on one recording and absent on five.
    expect(row("readme")).toMatchObject({ value: "placeholder" });
    expect(row("ethics_approval_field")).toMatchObject({ value: "placeholder" });
    expect(row("task_description")).toMatchObject({
      value: "placeholder",
      with: 1,
      of: 6,
      counts: { present: 0, placeholder: 1, absent: 5, unknown: 0 },
    });
    // Channel types: present on the one recording that has the column, though the profile says false.
    expect(row("channel_types")).toMatchObject({ value: "present", with: 1, of: 6 });
    // Electrode positions: the one electrodes file has no coordinate system, so no recording is placed.
    expect(row("electrode_positions")).toMatchObject({ value: "absent", with: 6, of: 6 });
  });

  test("the comparison list is the file's: 345 names, 10-05 plus the older 10-20 and ear names", () => {
    expect(LEGACY_STANDARD_LABELS).toHaveLength(345);
    expect(new Set(LEGACY_STANDARD_LABELS).size).toBe(345);
    for (const name of ["Fp1", "Cz", "AFF1h", "OIz", "T3", "T6", "M1", "A2", "O10"]) {
      expect(LEGACY_STANDARD_LABELS).toContain(name);
    }
  });

  test("more than half of the distinct names: three of five distinct standard names pass", async () => {
    const files: Record<string, string> = {
      "sub-01/eeg/sub-01_task-rest_eeg.edf": "",
      "sub-01/eeg/sub-01_task-rest_channels.tsv":
        "name\ttype\nfz\tEEG\nCZ\tEEG\nPz\tEEG\nX1\tEEG\nX2\tEEG\n",
    };
    const input = await inputFromFiles(files);
    const result = checkMetadata(input, await inputSha256(input));
    expect(result.profiles[LEGACY_PROFILE_ID]?.StandardChannelLabels).toBe(true);
    expect(result.document.items.find((i) => i.id === "metadata.labels_1020")).toMatchObject({
      value: "present",
      with: 1,
      of: 1,
    });
  });

  test("no EEG recording, no profile", async () => {
    expect((await run("meg-only")).profiles).toEqual({});
  });
});
