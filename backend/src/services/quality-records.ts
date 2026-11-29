/**
 * The quality records of a dataset version (ADR 0146 decisions 11 and 12, epic #2524 phases 1a.2 and
 * 1a.3): the one append-only table `dataset_quality_records` (migration 0169), its insert, the pure
 * selection of the record a page shows, and the projection that builds `extensions.metadataQuality` and
 * `extensions.conformance` of `/<id>/metadata.json` and of the page bundle on read.
 *
 * APPEND-ONLY. This module inserts and reads; nothing in `backend/src` updates or deletes a row except
 * the deletion batch (`services/deletion.ts`), which backend/test/metadata-quality-append-only.test.ts
 * holds to the source. A recompute on the same input is a duplicate of the key and stores nothing.
 *
 * WHICH RECORD A PAGE SHOWS ({@link selectQualityRecord}, decision 12): the newest checker's record of
 * the dataset's latest version, else of the newest earlier version that has one. Whether it is stale is
 * derived by a reader from the record's own provenance against the current dataset version and the
 * producer versions the inventory declares (for `conformance`, the record's validator version against
 * the inventory's `@bids/validator`); nothing here stores or adds a `stale` member (the 0.7.0 schema has
 * none).
 *
 * THE PROJECTION mirrors `readPipelineExtensions` (services/compute-pipeline-progress.ts): the same gate
 * (`QUALITY_DATASET_GATE_SQL`, ADR 0137 decision 7, joined in the SQL), the same caller rule (never for a
 * concealed deposit), each document checked again against the vendored schema and the item checks on
 * read, and no cache layer of its own. A failed read throws; the caller decides what that means.
 */

import bundle from "../../../shared/contract/neuroschema/dataset.bundle.json" with { type: "json" };
import { checkConformance, checkQualityItems } from "../../../shared/contract/quality-checks.js";
import type { QualityNamespace } from "../../../shared/contract/quality-records.js";
import { SchemaSet, schemasReachableFrom } from "../../../shared/contract/schema-check.js";
import { QUALITY_DATASET_GATE_SQL } from "./quality-documents.js";

const LOG = "[quality-records]";

/** One record, as the result route writes it. */
export interface QualityRecordRow {
  datasetId: string;
  datasetVersion: string;
  namespace: QualityNamespace;
  checkerName: string;
  checkerVersion: string;
  sourceCommit: string;
  toolCommit: string;
  inputSha256: string;
  /** The document as stored and served: `JSON.stringify` of a checked object. */
  document: string;
  /** The checker's facts beside the document (`JSON.stringify`), or null. */
  facts: string | null;
  computedAt: string;
}

/** Insert one record; a row with the same key already there makes it a no-op (`changes` 0). */
export const INSERT_QUALITY_RECORD_SQL = `INSERT INTO dataset_quality_records
    (dataset_id, dataset_version, namespace, checker_name, checker_version, source_commit, tool_commit,
     input_sha256, document, facts, computed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (dataset_id, dataset_version, namespace, checker_version, input_sha256) DO NOTHING`;

/** The insert of one record, for a caller that runs it in a batch with its own writes. */
export function insertQualityRecordStatement(
  db: D1Database,
  row: QualityRecordRow,
): D1PreparedStatement {
  return db
    .prepare(INSERT_QUALITY_RECORD_SQL)
    .bind(
      row.datasetId,
      row.datasetVersion,
      row.namespace,
      row.checkerName,
      row.checkerVersion,
      row.sourceCommit,
      row.toolCommit,
      row.inputSha256,
      row.document,
      row.facts,
      row.computedAt,
    );
}

/** Store one record on its own: `stored`, or `duplicate` when its key was already there. */
export async function storeQualityRecord(
  db: D1Database,
  row: QualityRecordRow,
): Promise<"stored" | "duplicate"> {
  const res = await insertQualityRecordStatement(db, row).run();
  return (res.meta.changes ?? 0) === 1 ? "stored" : "duplicate";
}

// --- Selection (pure) -------------------------------------------------------------------------------

/** What the selection reads of a record. */
export interface QualityRecordKey {
  id: number;
  dataset_version: string;
  checker_version: string;
}

/** Compare two `X.Y.Z` versions numerically (a part that is not a number compares as 0). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((p) => Number.parseInt(p, 10) || 0);
  const pb = b.split(".").map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * The record a page shows (ADR 0146 decision 12): of the rows of the first version in
 * `versionsNewestFirst` (the dataset's `dataset_versions`, newest `created_at` first) that has any, the
 * one with the highest checker version, a tie going to the larger id (the later insert). A row of a
 * version that is not in the list is never shown. Null when no listed version has a row.
 */
export function selectQualityRecord<T extends QualityRecordKey>(
  rows: readonly T[],
  versionsNewestFirst: readonly string[],
): T | null {
  for (const version of versionsNewestFirst) {
    let best: T | null = null;
    for (const row of rows) {
      if (row.dataset_version !== version) continue;
      if (best === null) {
        best = row;
        continue;
      }
      const c = compareVersions(row.checker_version, best.checker_version);
      if (c > 0 || (c === 0 && row.id > best.id)) best = row;
    }
    if (best !== null) return best;
  }
  return null;
}

// --- Validation on read and on write ------------------------------------------------------------------

/** The vendored neuroschema extension of each namespace. */
export const QUALITY_NAMESPACE_SCHEMAS: Readonly<Record<QualityNamespace, string>> = Object.freeze({
  metadataQuality: "nsc:/extensions/metadataQuality.schema.json",
  conformance: "nsc:/extensions/conformance.schema.json",
  annotationQuality: "nsc:/extensions/annotationQuality.schema.json",
});

const schemaSets = new Map<QualityNamespace, SchemaSet>();

/** The vendored schemas a namespace's extension reaches, built once per isolate and namespace. */
function schemasOf(namespace: QualityNamespace): SchemaSet {
  let set = schemaSets.get(namespace);
  if (set === undefined) {
    const all = (bundle as { schemas: Record<string, unknown>[] }).schemas;
    set = new SchemaSet(schemasReachableFrom(all, QUALITY_NAMESPACE_SCHEMAS[namespace]));
    schemaSets.set(namespace, set);
  }
  return set;
}

/** Whether a document is valid against its namespace's vendored schema (the Worker's own checker). */
export function qualitySchemaValid(namespace: QualityNamespace, document: unknown): boolean {
  return schemasOf(namespace).check(QUALITY_NAMESPACE_SCHEMAS[namespace], document).valid;
}

/**
 * Whether the rows of a schema-valid `metadataQuality` or `annotationQuality` document pass the item
 * checks of neuroschema 0.7.0 (`nemar.quality-item-checks.v1`, shared/contract/quality-checks.ts).
 */
export function qualityItemsConsistent(document: unknown): boolean {
  const doc = document as { level?: unknown; items?: unknown };
  if (!Array.isArray(doc.items) || typeof doc.level !== "string") return false;
  return checkQualityItems(doc.items, doc.level).length === 0;
}

/**
 * Schema-valid and, for an item namespace, item-consistent, or for `conformance`, passing the
 * conformance checks (its issues add up to its counts): what may be stored and what may be shown.
 */
export function qualityDocumentValid(namespace: QualityNamespace, document: unknown): boolean {
  if (!qualitySchemaValid(namespace, document)) return false;
  return namespace === "conformance"
    ? checkConformance(document as Parameters<typeof checkConformance>[0]).length === 0
    : qualityItemsConsistent(document);
}

// --- The projection -----------------------------------------------------------------------------------

/** The namespaces `metadata.json` and the page bundle project, each selected on its own. */
export const PROJECTED_QUALITY_NAMESPACES = [
  "metadataQuality",
  "conformance",
] as const satisfies readonly QualityNamespace[];

/** The keys of a gated dataset's records of the projected namespaces (`?1`): no document is read here. */
export const QUALITY_RECORD_KEYS_SQL = `SELECT r.id, r.namespace, r.dataset_version, r.checker_version
  FROM dataset_quality_records r
  JOIN datasets d ON d.dataset_id = r.dataset_id AND ${QUALITY_DATASET_GATE_SQL}
  WHERE r.dataset_id = ?1 AND r.namespace IN (${PROJECTED_QUALITY_NAMESPACES.map((n) => `'${n}'`).join(", ")})`;

/** A dataset's versions, newest first (`?1`), the order the selection walks. */
export const QUALITY_VERSIONS_SQL = `SELECT version FROM dataset_versions
  WHERE dataset_id = ?1 ORDER BY created_at DESC, id DESC`;

/** The documents of the selected records (`?1` the dataset, then the ids), gated again. */
function documentsSql(n: number): string {
  return `SELECT r.id, r.namespace, r.document
  FROM dataset_quality_records r
  JOIN datasets d ON d.dataset_id = r.dataset_id AND ${QUALITY_DATASET_GATE_SQL}
  WHERE r.dataset_id = ?1 AND r.id IN (${Array.from({ length: n }, (_, i) => `?${i + 2}`).join(", ")})`;
}

export interface QualityExtensions {
  metadataQuality?: unknown;
  conformance?: unknown;
}

/** What the projection read: the namespaces to serve, and whether a selected record failed its check. */
export interface QualityRead {
  extensions: QualityExtensions;
  /**
   * A selected record failed the schema or the item checks on read: its namespace is left out, and
   * NOTHING older stands in for it (the page would show an earlier version's facts as the current one's).
   * The page bundle reports it as `quality_degraded`, so it is not cached.
   */
  degraded: boolean;
}

/**
 * The quality namespaces of a dataset document, as `/<id>/metadata.json` and the page bundle both serve
 * them: for each projected namespace, the selected record's document, checked against the vendored
 * schema and the item checks. A selected document that fails is left out with a fixed-word log line and
 * makes the read `degraded`; the selection never falls back to an earlier record. Two reads: the record
 * keys and the versions in one batch, then only the selected documents, so a dataset with many records
 * never reads more than one document per namespace. The caller gates the dataset first (public, and
 * never a concealed deposit); the statements gate it again. A failed read throws.
 */
export async function readQualityExtensions(
  db: D1Database,
  datasetId: string,
): Promise<QualityRead> {
  const [keys, versions] = await db.batch([
    db.prepare(QUALITY_RECORD_KEYS_SQL).bind(datasetId),
    db.prepare(QUALITY_VERSIONS_SQL).bind(datasetId),
  ]);
  const rows = (keys.results ?? []) as (QualityRecordKey & { namespace: QualityNamespace })[];
  if (rows.length === 0) return { extensions: {}, degraded: false };
  const order = ((versions.results ?? []) as { version: string }[]).map((v) => v.version);
  const chosen: number[] = [];
  for (const namespace of PROJECTED_QUALITY_NAMESPACES) {
    const pick = selectQualityRecord(
      rows.filter((r) => r.namespace === namespace),
      order,
    );
    if (pick !== null) chosen.push(pick.id);
  }
  if (chosen.length === 0) return { extensions: {}, degraded: false };
  const docs = await db
    .prepare(documentsSql(chosen.length))
    .bind(datasetId, ...chosen)
    .all<{ id: number; namespace: QualityNamespace; document: string }>();
  const out: QualityExtensions = {};
  let degraded = false;
  for (const row of docs.results ?? []) {
    let document: unknown;
    try {
      document = JSON.parse(row.document);
    } catch {
      document = null;
    }
    if (!qualityDocumentValid(row.namespace, document)) {
      console.warn(
        `${LOG} quality_record_invalid dataset=${datasetId} namespace=${row.namespace} id=${row.id}`,
      );
      degraded = true;
      continue;
    }
    if (row.namespace === "metadataQuality") out.metadataQuality = document;
    else if (row.namespace === "conformance") out.conformance = document;
  }
  return { extensions: out, degraded };
}
