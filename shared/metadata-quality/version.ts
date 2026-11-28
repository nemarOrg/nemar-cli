/**
 * The metadata completeness checker's identity (ADR 0146, epic #2524 phase 1a).
 *
 * `name` is the producer id the quality inventory declares (`nemar-metadata`), so a reader derives a
 * stale record by comparing `provenance.checker.version` with the inventory's
 * `producers["nemar-metadata"].current_version`; test/metadata-quality-rules.unit.test.ts holds the
 * two equal. Bump `version` with every change to what the checker reads or how it classifies, and
 * the inventory's version with it.
 */
export const METADATA_CHECKER = { name: "nemar-metadata", version: "1.0.0" } as const;

/** The legacy profile: sccn/EEG-BIDS `bids_metadata_stats.m`, as NEMAR's renewal proposal reported it. */
export const LEGACY_PROFILE_ID = "eeg-bids-metadata-stats-2024";
