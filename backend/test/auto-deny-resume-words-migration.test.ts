/**
 * Migration 0168_publication_auto_deny_resume_words.sql (ADR 0139, as amended on 2026-11-29) on
 * Miniflare's D1, the implementation `wrangler --local` runs: bun:sqlite is more permissive than
 * the SQLite D1 ships, so a column replaced by ADD, copy, DROP and RENAME is proven here.
 *
 * What is pinned: a word written under 0167 survives, `head_moved` and `expired` are accepted
 * afterwards with every 0167 word, anything else and a confirming row's word are still refused.
 *
 * CI TIER: unit-pure. Hermetic: an in-process Miniflare D1.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { Miniflare } from "miniflare";
import { AUTO_DENY_RESUME_WHY } from "../../shared/publication-auto-deny";
import { applyMigrations, migrationFiles } from "./helpers/miniflare-d1";
import { keepMiniflareForFile, selectOne } from "./helpers/miniflare-lifecycle";

const FILE = "0168_publication_auto_deny_resume_words.sql";
const HEAD = "a".repeat(40);

/** The table's columns (name, type, NOT NULL, default) and its indexes (name, SQL) as D1 reports them. */
interface Shape {
  columns: { name: string; type: string; notnull: number; dflt_value: unknown }[];
  indexes: { name: string; sql: string | null }[];
}

async function shapeOf(on: MiniflareD1 = d1): Promise<Shape> {
  const columns = (
    await on
      .prepare(
        "SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('publication_reviews')",
      )
      .all<Shape["columns"][number]>()
  ).results;
  const indexes = (
    await on
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'publication_reviews' ORDER BY name",
      )
      .all<Shape["indexes"][number]>()
  ).results;
  return { columns, indexes };
}

type MiniflareD1 = Awaited<ReturnType<Miniflare["getD1Database"]>>;

let before: Shape;
let d1: MiniflareD1;

/** A reported first run (or a confirming one), ended `not_eligible` with `why`. */
function insert(on: MiniflareD1, id: number, why: string | null, confirmOf: number | null = null) {
  return on
    .prepare(
      `INSERT INTO publication_reviews (id, request_id, dataset_id, head_sha, anonymous, requested_by,
                                        state, verdict, report, decided_at, confirm_of,
                                        auto_deny_state, auto_deny_at, auto_deny_resume_why)
       VALUES (?, ?, 'nm000901', ?, 0, 1, 'reported', 'fail', '{}', datetime('now'), ?,
               ?, ?, ?)`,
    )
    .bind(
      id,
      id,
      HEAD,
      confirmOf,
      confirmOf === null ? "not_eligible" : "none",
      confirmOf === null ? "2026-11-28 00:00:00" : null,
      why,
    )
    .run();
}

async function refused(id: number, why: string, confirmOf: number | null = null) {
  try {
    await insert(d1, id, why, confirmOf);
    return false;
  } catch {
    return true;
  }
}

const kept = keepMiniflareForFile({
  start: async () => {
    const mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      compatibilityDate: "2024-12-01",
      d1Databases: ["DB"],
    });
    try {
      const d1 = await mf.getD1Database("DB");
      await applyMigrations(
        d1,
        migrationFiles().filter((f) => f < FILE),
      );
      // A row the resume ended under 0167, and one with no word.
      await insert(d1, 1, "decided");
      await insert(d1, 2, null);
      before = await shapeOf(d1);
      // This migration alone: a later one (0169 rebuilds the table and adds an index) is not 0168's.
      await applyMigrations(d1, [FILE]);
      return { mf, d1 };
    } catch (err) {
      await mf.dispose().catch(() => {});
      throw err;
    }
  },
  probe: ({ d1 }) => selectOne(d1),
});

beforeEach(async () => {
  d1 = kept.current.d1;
});

describe("0168 on D1", () => {
  test("every other column and every index of publication_reviews is as it was", async () => {
    const after = await shapeOf();
    // The replaced column keeps its name, type and default.
    const others = (s: Shape) => s.columns.filter((c) => c.name !== "auto_deny_resume_why");
    expect(others(after)).toEqual(others(before));
    expect(after.columns.find((c) => c.name === "auto_deny_resume_why")).toEqual(
      before.columns.find((c) => c.name === "auto_deny_resume_why"),
    );
    expect(after.columns).toHaveLength(before.columns.length);
    expect(after.indexes).toEqual(before.indexes);
    // The five indexes 0153 declares (depositor, state, key, confirm, auto_deny), each still there.
    const named = after.indexes.map((i) => i.name).filter((n) => n.startsWith("idx_"));
    expect(named).toEqual(
      expect.arrayContaining([
        "idx_publication_reviews_depositor",
        "idx_publication_reviews_state",
        "idx_publication_reviews_key",
        "idx_publication_reviews_confirm",
        "idx_publication_reviews_auto_deny",
      ]),
    );
    expect(named.length).toBeGreaterThanOrEqual(5);
  });

  test("the words written before survive the column's replacement", async () => {
    const { results } = await d1
      .prepare("SELECT id, auto_deny_resume_why AS why FROM publication_reviews ORDER BY id")
      .all<{ id: number; why: string | null }>();
    expect(results).toEqual([
      { id: 1, why: "decided" },
      { id: 2, why: null },
    ]);
    const cols = await d1.prepare("PRAGMA table_info(publication_reviews)").all<{ name: string }>();
    const names = cols.results.map((c) => c.name);
    expect(names).toContain("auto_deny_resume_why");
    expect(names).not.toContain("auto_deny_resume_why_next");
  });

  test("every word of AUTO_DENY_RESUME_WHY is accepted, head_moved and expired included", async () => {
    expect(AUTO_DENY_RESUME_WHY).toContain("head_moved");
    expect(AUTO_DENY_RESUME_WHY).toContain("expired");
    let id = 100;
    for (const why of AUTO_DENY_RESUME_WHY) {
      expect(await refused(id++, why)).toBe(false);
    }
  });

  test("any other word, and a confirming row's word, are refused", async () => {
    expect(await refused(200, "later")).toBe(true);
    expect(await refused(201, "head_moved", 1)).toBe(true);
  });
});
