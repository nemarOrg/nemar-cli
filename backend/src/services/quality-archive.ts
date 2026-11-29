/**
 * The archive-wide metadata tally (ADR 0146, epic #2524 phase 1a.3; design gap G12): over the newest
 * record per public dataset, how many datasets fall in each bucket of every metadata element, the
 * legacy profile's counts, and the conformance records' passing and failing counts, answered by the
 * public `GET /datasets/quality/metadata` (shape: `shared/contract/quality-archive.ts`).
 *
 * WHICH DATASETS. Those passing `QUALITY_DATASET_GATE_SQL` (active, public, not anonymous, first
 * published, not withdrawn, not tombstoned: the projection's own gate), outside the reserved fixture
 * band (`nm0999xx`, `xx0999xx`) and the `xx` prefix (blocked from publishing; the exemplar fleet is a
 * standing fixture, not part of the archive). WHICH RECORD. The one `selectQualityRecord` picks for the
 * projection, per namespace: stale records included, and counted in the version spreads, so a rollout is
 * visible rather than hidden. A selected record that fails its check on read is left out (as the
 * projection leaves it out), so its dataset counts as `not_processed`, and is logged.
 *
 * BOUNDED WORK. Three reads of keys (the public count, the record keys, the versions), then one read of
 * the selected documents only, each parsed once. More than {@link ARCHIVE_MAX_DOCUMENTS} selected
 * documents is answered as degraded (a thrown {@link QualityArchiveUnavailable}) with a log line, never a
 * silent timeout. Counts only: no percentage, ranking or score (ADR 0146 decision 2).
 *
 * CONFORMANCE COUNTS OVERLAP. `passing` and `failing` count the selected conformance records; `failed`
 * counts datasets whose newest metadata run's validator stage produced no document. A dataset can be in
 * `failed` and, through an older version's record, in `passing` or `failing` too: never sum the three.
 */

import {
  METADATA_ARCHIVE_BUCKETS,
  METADATA_ARCHIVE_FORMAT,
  type MetadataArchiveAnswer,
  type MetadataArchiveBucket,
  type MetadataArchiveItem,
} from "../../../shared/contract/quality-archive.js";
import {
  LEGACY_PROFILE_KEYS,
  type QualityNamespace,
} from "../../../shared/contract/quality-records.js";
import { LEGACY_PROFILE_ID } from "../../../shared/metadata-quality/version.js";
import { metadataItemIds } from "./metadata-quality-dispatch.js";
import { QUALITY_DATASET_GATE_SQL } from "./quality-documents.js";
import {
  type QualityRecordKey,
  qualityDocumentValid,
  selectQualityRecord,
} from "./quality-records.js";

const LOG = "[quality-archive]";

/** The most selected documents one answer parses; past it the answer is degraded. */
export const ARCHIVE_MAX_DOCUMENTS = 5_000;

/** The read would pass {@link ARCHIVE_MAX_DOCUMENTS}: the route answers degraded. */
export class QualityArchiveUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "QualityArchiveUnavailable";
  }
}

/** The archive's datasets over `datasets d`: the quality gate, without the fixture band and `xx`. */
export const ARCHIVE_DATASET_SQL = `${QUALITY_DATASET_GATE_SQL}
     AND d.dataset_id NOT GLOB 'nm0999[0-9][0-9]'
     AND d.dataset_id NOT GLOB 'xx*'`;

export const ARCHIVE_PUBLIC_COUNT_SQL = `SELECT COUNT(*) AS n FROM datasets d WHERE ${ARCHIVE_DATASET_SQL}`;

export const ARCHIVE_RECORD_KEYS_SQL = `SELECT r.id, r.dataset_id, r.namespace, r.dataset_version, r.checker_version
  FROM dataset_quality_records r
  JOIN datasets d ON d.dataset_id = r.dataset_id
  WHERE ${ARCHIVE_DATASET_SQL} AND r.namespace IN ('metadataQuality', 'conformance')`;

export const ARCHIVE_VERSIONS_SQL = `SELECT dv.dataset_id, dv.version
  FROM dataset_versions dv
  JOIN datasets d ON d.dataset_id = dv.dataset_id
  WHERE ${ARCHIVE_DATASET_SQL}
    AND EXISTS (SELECT 1 FROM dataset_quality_records r WHERE r.dataset_id = dv.dataset_id)
  ORDER BY dv.dataset_id, dv.created_at DESC, dv.id DESC`;

/** The selected records' documents and facts, by id (`?1` a JSON array of ids). */
export const ARCHIVE_DOCUMENTS_SQL = `SELECT id, dataset_id, namespace, dataset_version, checker_version,
       document, facts
  FROM dataset_quality_records WHERE id IN (SELECT value FROM json_each(?1))`;

/** One selected record, read and parsed. */
export interface SelectedRecord {
  dataset_id: string;
  namespace: QualityNamespace;
  dataset_version: string;
  checker_version: string;
  document: unknown;
  facts: unknown;
}

interface Row {
  state?: unknown;
  value?: unknown;
  with?: unknown;
  of?: unknown;
}

const STATE_BUCKETS: ReadonlySet<string> = new Set([
  "not_applicable",
  "not_supported",
  "not_computable",
  "unknown",
  "withheld",
  "not_processed",
  "failed",
]);

/** The bucket of one item row of a valid document. */
export function bucketOf(row: Row): MetadataArchiveBucket {
  if (row.state !== "measured") {
    return typeof row.state === "string" && STATE_BUCKETS.has(row.state)
      ? (row.state as MetadataArchiveBucket)
      : "unknown";
  }
  if (row.value === "placeholder") return "placeholder_only";
  if (row.value === "absent") return "none";
  if (row.value !== "present") return "unknown";
  // Dataset-level rows have no counts: present is `all`.
  if (typeof row.with !== "number" || typeof row.of !== "number") return "all";
  return row.with >= row.of ? "all" : "some";
}

const emptyItem = (): MetadataArchiveItem =>
  Object.fromEntries(METADATA_ARCHIVE_BUCKETS.map((b) => [b, 0])) as MetadataArchiveItem;

const bump = (t: Record<string, number>, key: string) => {
  t[key] = (t[key] ?? 0) + 1;
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The tally (pure) over the selected records of the public datasets and their number. Each public
 * dataset adds exactly one to one bucket of every item, so the buckets of every item add up to
 * `publicCount`; a dataset without a metadata record adds to `not_processed`.
 */
export function archiveTally(
  selected: readonly SelectedRecord[],
  publicCount: number,
  itemIds: readonly string[] = metadataItemIds(),
): MetadataArchiveAnswer {
  const items: Record<string, MetadataArchiveItem> = {};
  for (const id of itemIds) items[id] = emptyItem();
  const checker_versions: Record<string, number> = {};
  const item_set_versions: Record<string, number> = {};
  const profile = {
    datasets: 0,
    true_counts: Object.fromEntries(LEGACY_PROFILE_KEYS.map((k) => [k, 0])) as Record<
      string,
      number
    >,
    null_counts: Object.fromEntries(LEGACY_PROFILE_KEYS.map((k) => [k, 0])) as Record<
      string,
      number
    >,
  };
  const conformance = {
    datasets_counted: 0,
    passing: 0,
    failing: 0,
    failed: 0,
    validator_versions: {} as Record<string, number>,
  };

  const metadata = selected.filter((r) => r.namespace === "metadataQuality");
  const conformanceByDataset = new Map(
    selected.filter((r) => r.namespace === "conformance").map((r) => [r.dataset_id, r]),
  );

  for (const record of metadata) {
    const doc = record.document as {
      provenance: { item_set_version: string | null };
      items: ({ id: string } & Row)[];
    };
    bump(checker_versions, record.checker_version);
    bump(item_set_versions, doc.provenance.item_set_version ?? "none");
    const rows = new Map(doc.items.map((row) => [row.id, row]));
    for (const id of itemIds) {
      const row = rows.get(id);
      (items[id] as MetadataArchiveItem)[row === undefined ? "not_processed" : bucketOf(row)]++;
    }
    const facts = isObject(record.facts) ? record.facts : {};
    const profiles = isObject(facts.profiles) ? facts.profiles : {};
    const legacy = profiles[LEGACY_PROFILE_ID];
    if (isObject(legacy)) {
      profile.datasets++;
      for (const key of LEGACY_PROFILE_KEYS) {
        if (legacy[key] === true) bump(profile.true_counts, key);
        else if (legacy[key] === null) bump(profile.null_counts, key);
      }
    }
    // `failed` overlaps `passing` and `failing`: a dataset whose newest run's validator failed may still
    // hold an older version's conformance record, counted there. Consumers must not sum the three.
    if (typeof facts.conformance_failure === "string") {
      const c = conformanceByDataset.get(record.dataset_id);
      if (c === undefined || c.dataset_version !== record.dataset_version) conformance.failed++;
    }
  }
  // Datasets with no metadata record: not processed, for every item.
  const unprocessed = Math.max(publicCount - metadata.length, 0);
  for (const id of itemIds) (items[id] as MetadataArchiveItem).not_processed += unprocessed;

  for (const record of conformanceByDataset.values()) {
    const doc = record.document as {
      passed: boolean;
      provenance: { validator: { version: string } };
    };
    conformance.datasets_counted++;
    if (doc.passed) conformance.passing++;
    else conformance.failing++;
    bump(conformance.validator_versions, doc.provenance.validator.version);
  }

  return {
    format: METADATA_ARCHIVE_FORMAT,
    datasets_public: publicCount,
    datasets_counted: metadata.length,
    checker_versions,
    item_set_versions,
    items,
    profiles: { [LEGACY_PROFILE_ID]: profile } as MetadataArchiveAnswer["profiles"],
    conformance,
  };
}

/**
 * Read and tally. Throws on a database fault, and {@link QualityArchiveUnavailable} when the read would
 * parse more than {@link ARCHIVE_MAX_DOCUMENTS} documents; the route answers both as degraded.
 */
export async function readMetadataArchive(db: D1Database): Promise<MetadataArchiveAnswer> {
  const [count, keys, versions] = await db.batch([
    db.prepare(ARCHIVE_PUBLIC_COUNT_SQL),
    db.prepare(ARCHIVE_RECORD_KEYS_SQL),
    db.prepare(ARCHIVE_VERSIONS_SQL),
  ]);
  const publicCount = Number((count.results?.[0] as { n?: number } | undefined)?.n ?? 0);
  const rows = (keys.results ?? []) as (QualityRecordKey & {
    dataset_id: string;
    namespace: QualityNamespace;
  })[];
  const order = new Map<string, string[]>();
  for (const v of (versions.results ?? []) as { dataset_id: string; version: string }[]) {
    const list = order.get(v.dataset_id);
    if (list) list.push(v.version);
    else order.set(v.dataset_id, [v.version]);
  }
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.dataset_id}\u0000${row.namespace}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  const chosen: number[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (first === undefined) continue;
    const pick = selectQualityRecord(group, order.get(first.dataset_id) ?? []);
    if (pick !== null) chosen.push(pick.id);
  }
  if (chosen.length > ARCHIVE_MAX_DOCUMENTS) {
    console.error(`${LOG} too_many_documents selected=${chosen.length}`);
    throw new QualityArchiveUnavailable("too_many_documents");
  }
  if (chosen.length === 0) return archiveTally([], publicCount);
  const docs = await db.prepare(ARCHIVE_DOCUMENTS_SQL).bind(JSON.stringify(chosen)).all<{
    id: number;
    dataset_id: string;
    namespace: QualityNamespace;
    dataset_version: string;
    checker_version: string;
    document: string;
    facts: string | null;
  }>();
  const selected: SelectedRecord[] = [];
  for (const row of docs.results ?? []) {
    let document: unknown = null;
    let facts: unknown = null;
    try {
      document = JSON.parse(row.document);
      facts = row.facts === null ? null : JSON.parse(row.facts);
    } catch {
      document = null;
    }
    if (!qualityDocumentValid(row.namespace, document)) {
      console.warn(
        `${LOG} quality_record_invalid dataset=${row.dataset_id} namespace=${row.namespace} id=${row.id}`,
      );
      continue;
    }
    selected.push({
      dataset_id: row.dataset_id,
      namespace: row.namespace,
      dataset_version: row.dataset_version,
      checker_version: row.checker_version,
      document,
      facts,
    });
  }
  return archiveTally(selected, publicCount);
}
