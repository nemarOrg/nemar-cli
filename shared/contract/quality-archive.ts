/**
 * The archive-wide metadata tally (ADR 0146, epic #2524 phase 1a.3): the answer of the public
 * `GET /datasets/quality/metadata`, which the website's archive page reads (phase 1b).
 *
 * Counts only, over the public datasets (the quality gate, without the reserved fixture band and the
 * `xx` prefix): for each metadata element of the inventory, how many datasets fall in each bucket of
 * its selected record; the legacy profile's true and null counts; the conformance records' passing and
 * failing counts; and the checker, item-set and validator version spreads, so a rollout in progress is
 * visible rather than hidden. No percentage, ranking or score (ADR 0146 decision 2): the reader divides.
 *
 * A RESPONSE, so lenient: every object passes an unknown key through, never refusing or dropping it
 * (a strict schema breaks every reader that has not upgraded). Pure: no I/O.
 */

import { z } from "zod";

export const METADATA_ARCHIVE_FORMAT = "nemar.metadata-quality-archive.v1";

/** The route's path under the API origin, and the cache tag its answer carries. */
export const METADATA_ARCHIVE_PATH = "/datasets/quality/metadata";
export const METADATA_ARCHIVE_CACHE_TAG = "nemar-quality-archive";

/**
 * The buckets of one metadata element: a measured row with the value present in every applicable
 * recording (or present, for a dataset-level row) is `all`, in some of them `some`, a placeholder
 * `placeholder_only`, absent `none`; every other state is its own bucket, and a public dataset without a
 * record is `not_processed`. They add up to `datasets_public`.
 */
export const METADATA_ARCHIVE_BUCKETS = [
  "all",
  "some",
  "none",
  "placeholder_only",
  "not_applicable",
  "not_supported",
  "not_computable",
  "unknown",
  "withheld",
  "not_processed",
  "failed",
] as const;
export type MetadataArchiveBucket = (typeof METADATA_ARCHIVE_BUCKETS)[number];

const count = z.number().int().nonnegative();
const tally = z.record(z.string(), count);

export const MetadataArchiveItemSchema = z
  .object(
    Object.fromEntries(METADATA_ARCHIVE_BUCKETS.map((b) => [b, count])) as Record<
      MetadataArchiveBucket,
      typeof count
    >,
  )
  .passthrough();
export type MetadataArchiveItem = z.infer<typeof MetadataArchiveItemSchema>;

export const MetadataArchiveAnswerSchema = z
  .object({
    format: z.literal(METADATA_ARCHIVE_FORMAT),
    /** Public datasets (the quality gate, without the fixture band and the `xx` prefix). */
    datasets_public: count,
    /** Of those, with a `metadataQuality` record. */
    datasets_counted: count,
    /** Selected metadata records by checker version (stale ones included). */
    checker_versions: tally,
    /** Selected metadata records by item-set version. */
    item_set_versions: tally,
    /** Keyed by inventory id, every metadata element. */
    items: z.record(z.string(), MetadataArchiveItemSchema),
    profiles: z
      .object({
        "eeg-bids-metadata-stats-2024": z
          .object({
            /** Datasets whose record carries the profile (its denominator: EEG datasets). */
            datasets: count,
            true_counts: tally,
            null_counts: tally,
          })
          .passthrough(),
      })
      .passthrough(),
    conformance: z
      .object({
        /** Public datasets with a conformance record. */
        datasets_counted: count,
        passing: count,
        failing: count,
        /**
         * Public datasets whose selected metadata record's run had a validator stage that produced no
         * conformance document, and no conformance record of that same version. NOT a third share beside
         * `passing` and `failing`: such a dataset may also hold an older version's conformance record, which
         * `passing` or `failing` counts, so the three overlap and must not be summed.
         */
        failed: count,
        /** Selected conformance records by validator version. */
        validator_versions: tally,
      })
      .passthrough(),
  })
  .passthrough();
export type MetadataArchiveAnswer = z.infer<typeof MetadataArchiveAnswerSchema>;
