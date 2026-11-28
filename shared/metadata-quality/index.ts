/**
 * The metadata completeness checker, pure (ADR 0146, epic #2524 phase 1a.1).
 *
 * One commit's git listing, the texts of the metadata files it asks for ({@link requiredTexts}) and,
 * when they are of the same commit, the reader's facts become the dataset-level neuroschema 0.7.0
 * `metadataQuality` document: one row per metadata element of the quality inventory, in inventory
 * order. No data byte and no events table is read. Beside the document: the recording tally, the
 * reader the result relied on and the legacy profile `eeg-bids-metadata-stats-2024`.
 *
 * {@link checkMetadata} is synchronous and takes the input digest as an argument; the caller computes
 * it with {@link inputSha256} (Web Crypto, async) on the same input. No `node:*`, no fetch, no clock,
 * no randomness: the same input gives byte-identical `JSON.stringify` output.
 */

import { QUALITY_INVENTORY, type ReadonlyQualityInventory } from "../contract/quality-inventory";
import { indexListing, readFacts } from "./facts";
import { legacyProfile } from "./legacy-profile";
import { METADATA_RULES } from "./rules";
import type { CheckerInput, MetadataCheckResult, MetadataItemResult } from "./types";
import { LEGACY_PROFILE_ID, METADATA_CHECKER } from "./version";

export { inputSha256 } from "./digest";
export { readerFactsFromZarrIndex } from "./reader";
export { consultedPaths, requiredTexts } from "./required";
export { METADATA_REASON_WORDS, METADATA_RULE_IDS, SMALL_CELL_MIN } from "./rules";
export { LEGACY_PROFILE_ID, METADATA_CHECKER } from "./version";
export type * from "./types";

/** The inventory's metadata elements the checker produces, in inventory order. */
export function metadataElements(inventory: ReadonlyQualityInventory = QUALITY_INVENTORY) {
  return inventory.elements.filter(
    (e) => e.axis === "metadata" && e.producers.includes(METADATA_CHECKER.name),
  );
}

/** A row with its members in the schema's order (counts last, only when carried). */
function ordered(row: MetadataItemResult): MetadataItemResult {
  const out: MetadataItemResult = {
    id: row.id,
    state: row.state,
    value: row.value,
    with: row.with,
    of: row.of,
    reason: row.reason,
  };
  if (row.counts !== undefined) {
    const { present, placeholder, absent, unknown } = row.counts;
    out.counts = { present, placeholder, absent, unknown };
  }
  return out;
}

/**
 * Check one commit. `inputDigest` is {@link inputSha256} of the same input. Throws when an inventory
 * metadata element has no rule (the rule table and the inventory must name the same ids).
 */
export function checkMetadata(
  input: CheckerInput,
  inputDigest: string,
  inventory: ReadonlyQualityInventory = QUALITY_INVENTORY,
): MetadataCheckResult {
  const listing = indexListing(input.tree);
  const facts = readFacts(input, listing);
  const items = metadataElements(inventory).map((element) => {
    const rule = Object.hasOwn(METADATA_RULES, element.id) ? METADATA_RULES[element.id] : undefined;
    if (rule === undefined) throw new Error(`metadata element ${element.id} has no rule`);
    return ordered(rule(element, facts));
  });

  const byDatatype: Record<string, number> = {};
  for (const r of listing.recordings) byDatatype[r.datatype] = (byDatatype[r.datatype] ?? 0) + 1;
  const sortedByDatatype = Object.fromEntries(
    Object.keys(byDatatype)
      .sort()
      .map((k) => [k, byDatatype[k]]),
  );

  const profile = legacyProfile(facts);
  return {
    document: {
      level: "dataset",
      provenance: {
        checker: { name: METADATA_CHECKER.name, version: METADATA_CHECKER.version },
        item_set_version: inventory.item_set_version,
        dataset_version: input.datasetVersion,
        source_commit: input.sourceCommit,
        input_sha256: inputDigest,
        validator: null,
        bids_schema_version: null,
        computed_at: input.computedAt,
      },
      items,
    },
    recordings: { total: listing.recordings.length, by_datatype: sortedByDatatype },
    reader:
      facts.reader === null
        ? null
        : {
            engine: facts.reader.engine,
            version: facts.reader.engineVersion,
            source_commit: facts.reader.sourceCommit,
            index_sha256: facts.reader.indexSha256,
          },
    profiles: profile === null ? {} : { [LEGACY_PROFILE_ID]: profile },
  };
}
