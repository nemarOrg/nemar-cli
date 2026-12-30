#!/usr/bin/env bun
/**
 * What migration 0216 would write, or left behind, on the public catalog (#3339, ADR 0199).
 *
 *   bun run scripts/dataset-origins-check.ts [--api https://api.nemar.org] [--verbose]
 *
 * READ-ONLY: it reads GET /datasets, and GET /datasets/:id for each public dataset that would still
 * have no source, and writes nothing. Before the migration it is its dry run; after a release it
 * lists the datasets published in between, with the origin their depositor declared, as rows for a
 * follow-up migration. Exits 1 when a public dataset would still have no source.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { originOfDeposit } from "../shared/dataset-origin.js";

export const ORIGINS_MIGRATION = join(
  import.meta.dir,
  "../backend/src/db/migrations/0216_dataset_origins.sql",
);
export type OriginRow = [datasetId: string, source: string, sourceId: string | null];
export type CatalogRow = { dataset_id: string; source: string | null; source_id: string | null };

/** The rows of the migration, from the file that is applied. */
export function migrationRows(sql = readFileSync(ORIGINS_MIGRATION, "utf-8")): OriginRow[] {
  return [...sql.matchAll(/json_each\('(\[[\s\S]*?\n\])'\)/g)].flatMap(
    (m) => JSON.parse(m[1]) as OriginRow[],
  );
}

/** Sort the catalog by what the migration does to each dataset. */
export function plan(catalog: readonly CatalogRow[], rows: readonly OriginRow[]) {
  const named = new Set(rows.map((r) => r[0]));
  const listed = new Set(catalog.map((d) => d.dataset_id));
  const empty = catalog.filter((d) => d.source === null);
  return {
    write: rows.filter((r) => empty.some((d) => d.dataset_id === r[0])),
    kept: catalog.filter((d) => d.source !== null && named.has(d.dataset_id)),
    left: empty.filter((d) => !named.has(d.dataset_id)),
    absent: rows.filter((r) => !listed.has(r[0])),
  };
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return (await res.json()) as T;
}

async function publicCatalog(api: string): Promise<CatalogRow[]> {
  const all: CatalogRow[] = [];
  for (;;) {
    const page = await getJson<{ datasets: CatalogRow[]; total_count: number }>(
      `${api}/datasets?limit=200&offset=${all.length}`,
    );
    all.push(...page.datasets);
    if (page.datasets.length === 0 || all.length >= page.total_count) return all;
  }
}

async function main(): Promise<void> {
  const at = process.argv.indexOf("--api");
  const api = at === -1 ? "https://api.nemar.org" : process.argv[at + 1];
  const catalog = await publicCatalog(api);
  const { write, kept, left, absent } = plan(catalog, migrationRows());

  const counts = new Map<string, number>();
  for (const [, source] of write) counts.set(source, (counts.get(source) ?? 0) + 1);
  console.log(`${catalog.length} public datasets at ${api}`);
  console.log(`${write.length} would be filled by the migration`);
  for (const [source, n] of [...counts].sort((a, b) => b[1] - a[1]))
    console.log(`  ${source} ${n}`);
  console.log(`${kept.length} named by the migration already have a source and would be kept`);
  console.log(`${absent.length} named by the migration are not public here`);
  if (process.argv.includes("--verbose")) for (const row of write) console.log(JSON.stringify(row));

  console.log(`${left.length} would still have no source`);
  for (const { dataset_id } of left) {
    const { dataset } = await getJson<{ dataset: Record<string, unknown> }>(
      `${api}/datasets/${dataset_id}`,
    );
    const origin = originOfDeposit(
      JSON.stringify({
        deposit_type: dataset.attestation_deposit_type,
        upstream_source: dataset.attestation_upstream_source,
      }),
    );
    console.log(`  ${JSON.stringify([dataset_id, origin.source, origin.source_id])}`);
  }
  if (left.length > 0) process.exitCode = 1;
}

if (import.meta.main) await main();
