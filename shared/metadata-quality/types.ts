/**
 * The metadata completeness checker's input and output (ADR 0146, epic #2524 phase 1a).
 *
 * The document is the dataset-level neuroschema 0.7.0 `metadataQuality` namespace
 * (`nsc:/extensions/metadataQuality.schema.json`), whose members the vendored schema fixes; what that
 * closed schema has no member for (the recording tally, the reader the result relied on, the legacy
 * profile) travels beside it in {@link MetadataCheckResult}, for the runner to store.
 */

import type { RecordingDatatype, TreeEntry } from "../bids/recordings";
import type { QualityState } from "../contract/quality-inventory";

export type { GitMode, TreeEntry } from "../bids/recordings";

/** A file's text, or why the runner could not give it. */
export type FileText =
  | { kind: "text"; text: string }
  | { kind: "unreadable"; reason: "annexed" | "too_large" | "not_utf8" | "fetch_failed" };

/** What NEMAR's reader recorded for the commit, read from the serving copy's index (paths, group names and channel counts only). */
export interface ReaderFacts {
  engine: "biosigio";
  /** `biosigio_version`, else the index's `engine_version`. */
  engineVersion: string;
  sourceCommit: string;
  indexSha256: string;
  discovered: number;
  stores: ReadonlyArray<{
    path: string;
    groups: ReadonlyArray<{ name: string; nChannels: number | null }>;
  }>;
  failures: ReadonlyArray<{ path: string; code: string }>;
  pending: ReadonlyArray<{ path: string; reason: string }>;
}

export interface CheckerInput {
  datasetId: string;
  datasetVersion: string;
  /** The commit the listing is of (40 lowercase hexadecimal digits). */
  sourceCommit: string;
  /** Every git-tracked path at the commit. */
  tree: readonly TreeEntry[];
  /** The texts of exactly the paths {@link requiredTexts} named; a path left out reads as `fetch_failed`. */
  texts: ReadonlyMap<string, FileText>;
  /** The reader's facts, or null when there is no index; used only when its commit is `sourceCommit`. */
  reader: ReaderFacts | null;
  /** When the checker ran: an RFC 3339 UTC timestamp, injected so the output is reproducible. */
  computedAt: string;
}

/** How one recording (or participant, or the dataset) reads for one element. */
export type RecordingClass = "present" | "placeholder" | "absent" | "unknown" | "not_computable";

export type MeasuredValue = "present" | "placeholder" | "absent";

/** The applicable units per class; `not_computable` units are in `of` and in no count. */
export interface ItemCounts {
  present: number;
  placeholder: number;
  absent: number;
  unknown: number;
}

/** One row: a neuroschema 0.7.0 `qualityItemResult` at dataset level. */
export interface MetadataItemResult {
  id: string;
  state: QualityState;
  value: MeasuredValue | null;
  with: number | null;
  of: number | null;
  reason: string | null;
  counts?: ItemCounts;
}

/** The dataset-level `metadataQuality` document, members in the schema's order. */
export interface MetadataQualityDocument {
  level: "dataset";
  provenance: {
    checker: { name: string; version: string };
    item_set_version: string;
    dataset_version: string;
    source_commit: string;
    input_sha256: string;
    validator: null;
    bids_schema_version: null;
    computed_at: string;
  };
  items: MetadataItemResult[];
}

/** The reader a result relied on: engine, version, index commit and digest. */
export interface ReaderProvenance {
  engine: string;
  version: string;
  source_commit: string;
  index_sha256: string;
}

/**
 * The 13 booleans of the legacy profile, named and ordered as NEMAR's renewal proposal table lists
 * them. `ChannelConsistency` and `ReadableByReader` are null without the reader's facts for the commit;
 * `ChannelConsistency` is also null when the reader stored no EEG recording.
 */
export interface LegacyProfile {
  README: boolean;
  EthicsApprovals: boolean;
  TaskDescription: boolean;
  EEGReference: boolean;
  PowerLineFrequency: boolean;
  ChannelTypes: boolean;
  ElectrodePositions: boolean;
  ParticipantsAgeAndGender: boolean;
  SubjectArtefactDescription: boolean;
  ChannelConsistency: boolean | null;
  StandardChannelLabels: boolean;
  ReadableByReader: boolean | null;
  HED: boolean;
}

/** What one run of the checker produces. */
export interface MetadataCheckResult {
  /** The `extensions.metadataQuality` document. */
  document: MetadataQualityDocument;
  /** The raw recordings counted, by datatype (keys sorted). */
  recordings: { total: number; by_datatype: Partial<Record<RecordingDatatype, number>> };
  /** The reader whose facts the readability and channel-consistency rows used, or null. */
  reader: ReaderProvenance | null;
  /** The legacy profile, present only when the dataset has an `eeg` recording. */
  profiles: { "eeg-bids-metadata-stats-2024"?: LegacyProfile };
}
