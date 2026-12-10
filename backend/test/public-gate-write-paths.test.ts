/**
 * Every write that can take a dataset away from public purges its cached public gate answer (ADR 0173,
 * #2975).
 *
 * The data plane keeps a dataset's public gate answer in the Workers Cache API for 7 days, and only the
 * purge by URL ends it sooner. So the guarantee is exactly as strong as the set of code paths that lower
 * `datasets.visibility` or delete a row, and a new one added without a purge would leave a dataset
 * downloadable for up to a week after it went private. This file scans `backend/src` for every such
 * write and pins the list: a new write fails the test until it is classified here, either with the
 * purge or with the reason it cannot leave a public answer behind.
 *
 * The runtime proofs live beside the routes: `unpublish.test.ts` drives an unpublish against a warm
 * gate and a Cloudflare stand-in, and `review-auto-require-paths.test.ts` pins the purge request the
 * visibility service sends.
 *
 * CI TIER: unit-pure. Reads source files; no D1, no network.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

const rel = (file: string) =>
  file
    .slice(SRC.length + 1)
    .split(sep)
    .join("/");

/** `UPDATE datasets ... WHERE`, however it is wrapped across lines. */
const DATASET_UPDATE = /UPDATE\s+datasets\s+SET[\s\S]{0,500}?WHERE/gi;
/** The value a statement assigns to `visibility`, when it assigns one. */
const VISIBILITY_VALUE = /\bvisibility\s*=\s*('public'|'private'|\?|[^\s,]+)/i;
const DATASET_DELETE = /DELETE\s+FROM\s+datasets\b/gi;
/** An upsert that could take its visibility from the incoming row. */
const UPSERT_VISIBILITY = /excluded\.visibility/gi;

interface Writes {
  /** Statements that can lower visibility or remove the row: an assigned value other than 'public', or a delete. */
  lowering: number;
  /** Statements that set visibility to the literal 'public'. */
  raising: number;
}

function scan(): Record<string, Writes> {
  const found: Record<string, Writes> = {};
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    let lowering = 0;
    let raising = 0;
    for (const match of text.matchAll(DATASET_UPDATE)) {
      const value = VISIBILITY_VALUE.exec(match[0])?.[1];
      if (value === undefined) continue;
      if (value === "'public'") raising++;
      else lowering++;
    }
    lowering += [...text.matchAll(DATASET_DELETE)].length;
    lowering += [...text.matchAll(UPSERT_VISIBILITY)].length;
    if (lowering + raising > 0) found[rel(file)] = { lowering, raising };
  }
  return found;
}

/**
 * Every file that can lower visibility or delete a row, with how many such statements it holds and
 * how it keeps the gate honest: `purge` (it calls `purgePublicGate` after the write) or the reason no
 * public answer can be cached for the rows it writes.
 */
const LOWERING: Readonly<
  Record<string, { count: number; purge: true } | { count: number; exempt: string }>
> = {
  "services/visibility.ts": { count: 1, purge: true },
  "services/deletion.ts": { count: 1, purge: true },
  "routes/admin/datasets-lifecycle.ts": { count: 1, purge: true },
  "routes/datasets/upload.ts": {
    count: 2,
    exempt:
      "both delete a row the same request inserted with visibility 'private' (a failed create's rollback); no public answer exists for it",
  },
  "routes/admin/imports.ts": {
    count: 1,
    exempt:
      "deletes a folded OpenNeuro catalog shadow (owner nemar-system, dataset_id = the `ds` source id), which `isValidDatasetId` refuses before the gate reads D1 or the cache",
  },
};

/** Files that only ever set visibility to 'public'; a publication needs no purge. */
const RAISING_ONLY: Readonly<Record<string, number>> = {
  "routes/datasets/publication.ts": 1,
  // Two statements and the manual-repair instruction an administrator is given when one fails.
  "services/publication-orchestrator.ts": 3,
};

describe("the writes that take a dataset away from public (ADR 0173)", () => {
  const found = scan();

  test("the scan finds exactly the pinned lowering writes; a new one must be classified here", () => {
    const lowering = Object.fromEntries(
      Object.entries(found)
        .filter(([, w]) => w.lowering > 0)
        .map(([file, w]) => [file, w.lowering]),
    );
    expect(lowering).toEqual(
      Object.fromEntries(Object.entries(LOWERING).map(([file, entry]) => [file, entry.count])),
    );
  });

  test("the scan finds exactly the pinned raising writes", () => {
    const raising = Object.fromEntries(
      Object.entries(found)
        .filter(([, w]) => w.raising > 0)
        .map(([file, w]) => [file, w.raising]),
    );
    expect(raising).toEqual(RAISING_ONLY);
  });

  test("every lowering write that is not exempt purges the gate (MUTATION: drop a purgePublicGate call)", () => {
    const missing = Object.entries(LOWERING)
      .filter(([, entry]) => "purge" in entry)
      .filter(([file]) => !/\bpurgePublicGate\(/.test(readFileSync(join(SRC, file), "utf8")))
      .map(([file]) => file);
    expect(missing).toEqual([]);
  });

  test("the scanner sees the shapes it claims to (inert, valid and lowering samples)", () => {
    const sample = (sql: string) => {
      const value = VISIBILITY_VALUE.exec([...sql.matchAll(DATASET_UPDATE)][0]?.[0] ?? "")?.[1];
      return value;
    };
    expect(sample("UPDATE datasets SET visibility = 'public', x = 1 WHERE id = ?")).toBe(
      "'public'",
    );
    expect(
      sample("UPDATE datasets\n  SET a = 1, visibility = 'private'\n WHERE dataset_id = ?"),
    ).toBe("'private'");
    expect(sample("UPDATE datasets SET visibility = ?${extra} WHERE dataset_id = ?")).toBe("?");
    expect(sample("UPDATE datasets SET name = ? WHERE visibility = 'private'")).toBeUndefined();
    expect([..."DELETE FROM datasets WHERE dataset_id = ?".matchAll(DATASET_DELETE)]).toHaveLength(
      1,
    );
    expect([..."DELETE FROM dataset_versions WHERE x".matchAll(DATASET_DELETE)]).toHaveLength(0);
  });
});
