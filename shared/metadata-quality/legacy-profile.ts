/**
 * The legacy profile `eeg-bids-metadata-stats-2024`: the 13 booleans of NEMAR's renewal proposal,
 * computed as sccn/EEG-BIDS `bids_metadata_stats.m` computes them, from the same per-recording facts
 * as the NEMAR items, over the dataset's `eeg` recordings. Kept for continuity, never the model: a
 * field counts when ANY recording has it with a non-empty value (an `n/a` counts), channel types and
 * labels are read from the FIRST recording only, and `EthicsApprovals` counts when the key exists.
 *
 * Two lines have no code in `bids_metadata_stats.m` and are NEMAR's reconstruction: `ReadableByReader`
 * (at least one EEG recording stored by NEMAR's reader) and `HED` (a declared `HEDVersion` plus a HED
 * key in any events sidecar; events tables are not read, unlike the catalog's `datasets.has_hed`).
 * `ChannelConsistency` compares channel-count sets from the reader's index. Both reader lines are null
 * without the reader's facts for the commit, and `ChannelConsistency` is null too when the reader
 * stored no EEG recording. Pure: no I/O.
 */

import { eventsJsonHasHed, parseHedVersion } from "../hed-presence";
import { type CheckerFacts, type RecordingFacts, channelSignature, columnOf } from "./facts";
import { LEGACY_STANDARD_LABELS_LOWER } from "./legacy-standard-labels";
import type { LegacyProfile } from "./types";

/** MATLAB's `isempty` on a decoded JSON value: null, "", [] and {} are empty; "n/a" and 0 are not. */
function nonEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** `checkBIDSfield`: any recording's sidecar has the key with a non-empty value. */
function anyField(recordings: readonly RecordingFacts[], key: string): boolean {
  return recordings.some(
    (f) =>
      f.sidecar.kind === "ok" &&
      Object.hasOwn(f.sidecar.value, key) &&
      nonEmpty(f.sidecar.value[key]),
  );
}

function hasHed(facts: CheckerFacts): boolean {
  if (facts.description.kind !== "ok" || parseHedVersion(facts.description.value) === null) {
    return false;
  }
  return facts.eventsSidecars.some((text) => {
    try {
      return eventsJsonHasHed(text);
    } catch {
      return false;
    }
  });
}

/** The profile, or null when the dataset has no `eeg` recording. */
export function legacyProfile(facts: CheckerFacts): LegacyProfile | null {
  const eeg = facts.recordings
    .filter((f) => f.recording.datatype === "eeg")
    .sort((a, b) => (a.recording.dataPath < b.recording.dataPath ? -1 : 1));
  if (eeg.length === 0) return null;
  const first = eeg[0];
  const firstChannels = first.channels.kind === "ok" ? first.channels.value : null;

  // `~isempty(bids.README)`
  const readme = facts.readme.kind === "ok" && facts.readme.value.length > 0;
  // `isfield(bids.dataset_description, 'EthicsApprovals')`
  const ethics =
    facts.description.kind === "ok" && Object.hasOwn(facts.description.value, "EthicsApprovals");
  // `ismember('age', ...)` and (`'gender'` or `'sex'`), on the lowercased header
  const participants =
    facts.participants.kind === "ok" &&
    columnOf(facts.participants.value, "age") !== -1 &&
    (columnOf(facts.participants.value, "gender") !== -1 ||
      columnOf(facts.participants.value, "sex") !== -1);
  // `strmatch('type', lower(bids.data(1).chaninfo(1,:)), 'exact')`
  const channelTypes = firstChannels !== null && columnOf(firstChannels, "type") !== -1;
  // `length(intersect(lower(chanLabels), lower(standardLabels))) > length(chanLabels)/2`, first column
  let standardLabels = false;
  if (firstChannels !== null && firstChannels.rows.length > 0) {
    const labels = firstChannels.rows.map((row) => (row[0] ?? "").toLowerCase());
    const matched = new Set(labels.filter((l) => LEGACY_STANDARD_LABELS_LOWER.has(l)));
    standardLabels = matched.size > labels.length / 2;
  }

  let channelConsistency: boolean | null = null;
  let readable: boolean | null = null;
  if (facts.reader !== null) {
    const stores = facts.reader.stores;
    const stored = eeg.flatMap((f) => {
      const members = new Set(f.recording.members);
      const store = stores.find((s) => members.has(s.path));
      return store === undefined ? [] : [store];
    });
    readable = stored.length > 0;
    // Nothing stored: there is no channel set to compare, so the line says nothing (null).
    if (stored.length > 0) {
      const signatures = new Set(stored.map((s) => channelSignature(s.groups)));
      channelConsistency = signatures.size === 1;
    }
  }

  return {
    README: readme,
    EthicsApprovals: ethics,
    TaskDescription: anyField(eeg, "TaskDescription"),
    EEGReference: anyField(eeg, "EEGReference"),
    PowerLineFrequency: anyField(eeg, "PowerLineFrequency"),
    ChannelTypes: channelTypes,
    // `checkBIDSfield(bids, 'elecinfo')`: an applicable electrodes file exists
    ElectrodePositions: eeg.some((f) => f.electrodePaths.length > 0),
    ParticipantsAgeAndGender: participants,
    SubjectArtefactDescription: anyField(eeg, "SubjectArtefactDescription"),
    ChannelConsistency: channelConsistency,
    StandardChannelLabels: standardLabels,
    ReadableByReader: readable,
    HED: hasHed(facts),
  };
}
