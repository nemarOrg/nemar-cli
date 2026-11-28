/**
 * One rule per metadata element of the quality inventory, keyed by the inventory's id, and the one
 * aggregation that turns per-unit classes into a dataset-level row (ADR 0146 decisions 4 to 6).
 *
 * A recording-level rule classifies each applicable recording; a participant rule each participant
 * with a recording; a dataset rule the dataset once. The row then follows, in this order:
 *  1. no recording of a datatype the element applies to: `not_applicable` with the inventory's word
 *     (`unknown`, `no_recordings`, when the version has no recording at all);
 *  2. recordings only of datatypes NEMAR has no producer for: `not_supported`;
 *  3. a participant element over fewer than {@link SMALL_CELL_MIN} participants: `withheld`,
 *     `small_cell`, and nothing counted;
 *  4. a reader element without the reader's facts for this commit: `not_processed`;
 *  5. no unit present, placeholder or absent: `unknown` with the most frequent reason (ties
 *     alphabetical) when any unit is unknown, else `not_computable`, `prerequisite_absent`;
 *  6. otherwise `measured`: `of` the applicable units (unknown and not computable ones included, so
 *     they are never folded into absent), `counts` per class, `value` the first of present,
 *     placeholder, absent with a non-zero count, and `with` that class's count. A dataset-scoped
 *     element counts the dataset once: 1 of 1.
 * Rows hold class words and counts, never a value read from a file. Pure: no I/O.
 */

import type { ReadonlyQualityElement } from "../contract/quality-inventory";
import { describesEthicsApproval, readmeStatesEthics } from "../submission-minimums";
import {
  type CheckerFacts,
  type RecordingFacts,
  type UnknownReason,
  channelSignature,
  columnOf,
} from "./facts";
import { LEGACY_STANDARD_LABELS_LOWER } from "./legacy-standard-labels";
import { classifyKey, isEthicsPlaceholder, isPlaceholderCell } from "./placeholders";
import type { ItemCounts, MeasuredValue, MetadataItemResult, RecordingClass } from "./types";

/** Fewer participants than this and a participant element is withheld (ADR 0146's small-cell rule). */
export const SMALL_CELL_MIN = 5;

/** Every reason word the checker writes; each is declared in the inventory with a sentence in copy.json. */
export const METADATA_REASON_WORDS = [
  "file_unreadable",
  "invalid_json",
  "invalid_tsv",
  "ambiguous_inheritance",
  "reader_pending",
  "no_recordings",
  "small_cell",
  "prerequisite_absent",
] as const;

/** One unit's class, with the reason when it is unknown. */
export interface Classified {
  cls: RecordingClass;
  reason?: UnknownReason;
}

const unknownOf = (reason: UnknownReason): Classified => ({ cls: "unknown", reason });
const NOT_COMPUTABLE: Classified = { cls: "not_computable" };

/** A row with no number: every state but measured. */
function bare(
  id: string,
  state: Exclude<MetadataItemResult["state"], "measured">,
  reason: string | null,
): MetadataItemResult {
  return { id, state, value: null, with: null, of: null, reason };
}

/** Rules 5 and 6 over the classes of the applicable units. */
export function aggregate(
  id: string,
  classes: readonly Classified[],
  datasetScoped = false,
): MetadataItemResult {
  const counts: ItemCounts = { present: 0, placeholder: 0, absent: 0, unknown: 0 };
  const reasons = new Map<string, number>();
  for (const c of classes) {
    if (c.cls === "not_computable") continue;
    counts[c.cls] += 1;
    if (c.cls === "unknown" && c.reason !== undefined) {
      reasons.set(c.reason, (reasons.get(c.reason) ?? 0) + 1);
    }
  }
  const value: MeasuredValue | undefined = (["present", "placeholder", "absent"] as const).find(
    (v) => counts[v] > 0,
  );
  if (value === undefined) {
    if (counts.unknown > 0) {
      const [reason] = [...reasons.entries()].sort((a, b) =>
        b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : 1,
      )[0] ?? ["file_unreadable"];
      return bare(id, "unknown", reason);
    }
    return bare(id, "not_computable", "prerequisite_absent");
  }
  if (datasetScoped) return { id, state: "measured", value, with: 1, of: 1, reason: null };
  return {
    id,
    state: "measured",
    value,
    with: counts[value],
    of: classes.length,
    reason: null,
    counts,
  };
}

/**
 * Rules 1 and 2: the recordings an element is measured over, or the row that says why there are none.
 * In a mixed dataset the recordings of a datatype the element applies to but has no producer for (NIRS
 * and motion for readability and channel consistency) are left out of `of` rather than counted: a row
 * has one state, so the measured row covers the supported datatypes, and a reader shows the rest as
 * the not-supported part from the inventory's `supported_for` and the dataset's datatypes
 * (`qualityElementsFor`, the `qualifier.not_supported_part` sentence).
 */
function applicable(
  element: ReadonlyQualityElement,
  facts: CheckerFacts,
): RecordingFacts[] | MetadataItemResult {
  if (facts.recordings.length === 0) return bare(element.id, "unknown", "no_recordings");
  const applying = facts.recordings.filter((r) =>
    (element.applies_to as readonly string[]).includes(r.recording.datatype),
  );
  if (applying.length === 0) {
    const reason = element.not_applicable_reason;
    if (reason === null)
      throw new Error(`${element.id}: applies to every datatype but to none here`);
    return bare(element.id, "not_applicable", reason);
  }
  const supported = applying.filter((r) =>
    (element.supported_for as readonly string[]).includes(r.recording.datatype),
  );
  if (supported.length === 0) return bare(element.id, "not_supported", null);
  return supported;
}

type RecordingRule = (f: RecordingFacts) => Classified;

/** A sidecar key, after inheritance. */
const sidecarKey =
  (keyOf: (datatype: string) => string | null): RecordingRule =>
  (f) => {
    if (f.sidecar.kind === "unknown") return unknownOf(f.sidecar.reason);
    const key = keyOf(f.recording.datatype);
    if (key === null) return { cls: "absent" };
    return { cls: classifyKey(f.sidecar.kind === "ok" ? f.sidecar.value : {}, key) };
  };

/** The datatype's own reference key. */
const REFERENCE_KEY: Readonly<Record<string, string>> = {
  eeg: "EEGReference",
  ieeg: "iEEGReference",
  emg: "EMGReference",
};

/** TaskDescription or Instructions: the better of the two keys. */
const taskDescription: RecordingRule = (f) => {
  if (f.sidecar.kind === "unknown") return unknownOf(f.sidecar.reason);
  const sidecar = f.sidecar.kind === "ok" ? f.sidecar.value : {};
  const a = classifyKey(sidecar, "TaskDescription");
  const b = classifyKey(sidecar, "Instructions");
  if (a === "present" || b === "present") return { cls: "present" };
  if (a === "placeholder" || b === "placeholder") return { cls: "placeholder" };
  return { cls: "absent" };
};

/** The channels file's type column: every row typed, some placeholder, or no file or column. */
const channelTypes: RecordingRule = (f) => {
  if (f.channels.kind === "unknown") return unknownOf(f.channels.reason);
  if (f.channels.kind === "none") return { cls: "absent" };
  const table = f.channels.value;
  const type = columnOf(table, "type");
  if (type === -1) return { cls: "absent" };
  if (table.rows.length === 0) return { cls: "placeholder" };
  return {
    cls: table.rows.some((row) => isPlaceholderCell(row[type])) ? "placeholder" : "present",
  };
};

/** An electrodes file with one fully placed row, and a coordinate system that parses. */
const electrodePositions: RecordingRule = (f) => {
  if (f.electrodes.kind === "unknown") return unknownOf(f.electrodes.reason);
  if (f.electrodes.kind === "none") return { cls: "absent" };
  const placed = f.electrodes.value.some((table) => {
    const xyz = ["x", "y", "z"].map((c) => columnOf(table, c));
    if (xyz.includes(-1)) return false;
    return table.rows.some((row) => xyz.every((i) => !isPlaceholderCell(row[i])));
  });
  if (!placed) return { cls: "placeholder" };
  if (f.coordsystem.kind === "unknown") return unknownOf(f.coordsystem.reason);
  return { cls: f.coordsystem.kind === "ok" ? "present" : "absent" };
};

/**
 * More than half of the recording's EEG channel labels (rows typed EEG) are standard labels, by the
 * legacy list; not computable without channel types (the inventory's prerequisite,
 * `metadata.channel_types`): no channels file, no type or name column, or no row whose type is a
 * real value. Channels typed, but none EEG, is absent.
 *
 * The more-than-half rule stands in for the `nemar.sensor-labels.v1` inference (names placed on a
 * montage family), whose port to `shared/sensor-labels/` is tracked in nemarOrg/nemar-cli#2546.
 */
const labels1020: RecordingRule = (f) => {
  if (f.channels.kind === "unknown") return unknownOf(f.channels.reason);
  if (f.channels.kind === "none") return NOT_COMPUTABLE;
  const table = f.channels.value;
  const type = columnOf(table, "type");
  const name = columnOf(table, "name");
  if (type === -1 || name === -1) return NOT_COMPUTABLE;
  if (table.rows.every((row) => isPlaceholderCell(row[type]))) return NOT_COMPUTABLE;
  const labels = table.rows
    .filter((row) => row[type].trim().toUpperCase() === "EEG")
    .map((row) => row[name].trim().toLowerCase());
  if (labels.length === 0) return { cls: "absent" };
  const standard = new Set(labels.filter((l) => LEGACY_STANDARD_LABELS_LOWER.has(l)));
  return { cls: standard.size > labels.length / 2 ? "present" : "absent" };
};

/** Whether the reader stored, failed or has not finished a recording. */
function readerClass(f: RecordingFacts, facts: CheckerFacts): Classified {
  const reader = facts.reader;
  if (reader === null) throw new Error("readerClass needs the reader's facts");
  const members = new Set(f.recording.members);
  if (reader.stores.some((s) => members.has(s.path))) return { cls: "present" };
  if (reader.failures.some((s) => members.has(s.path))) return { cls: "absent" };
  return unknownOf("reader_pending");
}

/** One recording-level element: rules 1, 2, 5 and 6. */
const recordingElement =
  (rule: RecordingRule) =>
  (element: ReadonlyQualityElement, facts: CheckerFacts): MetadataItemResult => {
    const over = applicable(element, facts);
    return Array.isArray(over) ? aggregate(element.id, over.map(rule)) : over;
  };

type ElementRule = (element: ReadonlyQualityElement, facts: CheckerFacts) => MetadataItemResult;

/** The README: non-empty, empty, missing, or unreadable. */
function readmeClass(facts: CheckerFacts): Classified {
  const r = facts.readme;
  if (r.kind === "none") return { cls: "absent" };
  if (r.kind === "unknown") return unknownOf(r.reason);
  return { cls: r.value.trim() === "" ? "placeholder" : "present" };
}

const readme: ElementRule = (element, facts) => aggregate(element.id, [readmeClass(facts)], true);

/**
 * `EthicsApprovals`: a listed approval is present, and so is a string
 * (BIDS asks for a list, but "Approved by IRB 2020-01" still states an approval); a key holding only
 * placeholders or negations ("none", "not applicable", `isEthicsPlaceholder`), or a value of another
 * shape (a number, an object), is a placeholder; a missing key or file is absent.
 */
const ethicsApprovalField: ElementRule = (element, facts) => {
  const d = facts.description;
  let c: Classified;
  if (d.kind === "none") c = { cls: "absent" };
  else if (d.kind === "unknown") c = unknownOf(d.reason);
  else if (!Object.hasOwn(d.value, "EthicsApprovals")) c = { cls: "absent" };
  else {
    const value = d.value.EthicsApprovals;
    const listed = describesEthicsApproval(JSON.stringify({ EthicsApprovals: value }));
    const stated = listed || typeof value === "string";
    c = { cls: stated && !isEthicsPlaceholder(value) ? "present" : "placeholder" };
  }
  return aggregate(element.id, [c], true);
};

/** An ethics statement in the README, by pattern (never "approved"); not computable without a README. */
const ethicsStatement: ElementRule = (element, facts) => {
  const r = facts.readme;
  let c: Classified;
  if (r.kind === "none") c = NOT_COMPUTABLE;
  else if (r.kind === "unknown") c = unknownOf(r.reason);
  else c = { cls: readmeStatesEthics(r.value) ? "present" : "absent" };
  return aggregate(element.id, [c], true);
};

/** One participant's age and sex: present only when both are real values. */
function participantClass(facts: CheckerFacts, subject: string): Classified {
  const p = facts.participants;
  if (p.kind === "none") return { cls: "absent" };
  if (p.kind === "unknown") return unknownOf(p.reason);
  const table = p.value;
  const id = columnOf(table, "participant_id");
  if (id === -1) return { cls: "absent" };
  const row = table.rows.find((r) => r[id].trim() === `sub-${subject}`);
  if (row === undefined) return { cls: "absent" };
  const sexColumn =
    columnOf(table, "sex") !== -1 ? columnOf(table, "sex") : columnOf(table, "gender");
  const cell = (i: number): RecordingClass =>
    i === -1 ? "absent" : isPlaceholderCell(row[i]) ? "placeholder" : "present";
  const age = cell(columnOf(table, "age"));
  const sex = cell(sexColumn);
  if (age === "absent" || sex === "absent") return { cls: "absent" };
  if (age === "placeholder" || sex === "placeholder") return { cls: "placeholder" };
  return { cls: "present" };
}

/** Age and sex, counted per participant who has an applicable recording; withheld under five. */
const participantAgeSex: ElementRule = (element, facts) => {
  const over = applicable(element, facts);
  if (!Array.isArray(over)) return over;
  const subjects = [...new Set(over.map((r) => r.recording.subject))].sort();
  if (subjects.length < SMALL_CELL_MIN) return bare(element.id, "withheld", "small_cell");
  return aggregate(
    element.id,
    subjects.map((s) => participantClass(facts, s)),
  );
};

/** Readable by NEMAR's reader, per recording, from the reader's facts for this commit. */
const readability: ElementRule = (element, facts) => {
  const over = applicable(element, facts);
  if (!Array.isArray(over)) return over;
  if (facts.reader === null) return bare(element.id, "not_processed", null);
  return aggregate(
    element.id,
    over.map((f) => readerClass(f, facts)),
  );
};

/**
 * Whether the stored recordings of each datatype share one set of channel counts per group. The
 * index carries counts, not names, so names are not compared. Not computable with nothing stored.
 */
const channelConsistency: ElementRule = (element, facts) => {
  const over = applicable(element, facts);
  if (!Array.isArray(over)) return over;
  const reader = facts.reader;
  if (reader === null) return bare(element.id, "not_processed", null);
  const signatures = new Map<string, Set<string>>();
  for (const f of over) {
    const members = new Set(f.recording.members);
    const store = reader.stores.find((s) => members.has(s.path));
    if (store === undefined) continue;
    const set = signatures.get(f.recording.datatype) ?? new Set<string>();
    set.add(channelSignature(store.groups));
    signatures.set(f.recording.datatype, set);
  }
  if (signatures.size === 0) return aggregate(element.id, [NOT_COMPUTABLE], true);
  const consistent = [...signatures.values()].every((s) => s.size === 1);
  return aggregate(element.id, [{ cls: consistent ? "present" : "absent" }], true);
};

/** The rule of every metadata element, by inventory id; test/metadata-quality-rules.unit.test.ts holds the keys to the inventory. */
export const METADATA_RULES: Readonly<Record<string, ElementRule>> = {
  "metadata.readme": readme,
  "metadata.ethics_approval_field": ethicsApprovalField,
  "metadata.ethics_statement": ethicsStatement,
  "metadata.task_description": recordingElement(taskDescription),
  "metadata.electrical_reference": recordingElement(sidecarKey((d) => REFERENCE_KEY[d] ?? null)),
  "metadata.power_line_frequency": recordingElement(sidecarKey(() => "PowerLineFrequency")),
  "metadata.channel_types": recordingElement(channelTypes),
  "metadata.electrode_positions": recordingElement(electrodePositions),
  "metadata.participant_age_sex": participantAgeSex,
  "metadata.subject_artifact_description": recordingElement(
    sidecarKey(() => "SubjectArtefactDescription"),
  ),
  "metadata.channel_consistency": channelConsistency,
  "metadata.labels_1020": recordingElement(labels1020),
  "metadata.readability": readability,
};

/** The element ids the rule table covers. */
export const METADATA_RULE_IDS: readonly string[] = Object.keys(METADATA_RULES);
