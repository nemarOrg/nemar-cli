/**
 * `POST /admin/datasets/reindex/bulk` takes on a bounded page of datasets per request (#1555):
 * `limit` defaults to 5 and is clamped to [1, 10], `after` is the keyset cursor, and the response
 * carries `last_id` and `has_more`, the same contract as `POST /admin/vectorize/reindex-all`.
 * A dry run stays unpaged: it only runs the D1 query.
 *
 * Driven through the real Hono route against a real D1 (freshDb = every production migration).
 * The env carries no GitHub or S3 configuration, so each dataset's metadata refresh fails at the
 * GitHub token fetch, before any network call; `skip_enrichment` keeps the Claude path out. The
 * per-dataset entries still name exactly the datasets the page took on, which is what is under
 * test.
 *
 * CI TIER: unit-pure. Hermetic: in-memory SQLite, no network.
 */

import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { adminRoutes } from "../src/routes/admin";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const ADMIN_KEY = "reindex-bulk-paging-admin-key-0123456789abcdef";
const DATASET_COUNT = 12;
const ids = Array.from({ length: DATASET_COUNT }, (_, i) => `nm${String(i + 1).padStart(6, "0")}`);

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;

interface BulkPage {
  filter: string;
  total: number;
  results?: { dataset_id: string }[];
  datasets?: string[];
  last_id?: string;
  has_more?: boolean;
  error?: string;
}

async function bulk(body: Record<string, unknown>): Promise<{ status: number; page: BulkPage }> {
  const res = await app.request(
    "/admin/datasets/reindex/bulk",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ filter: "all", skip_enrichment: true, ...body }),
    },
    { DB: realD1(db), ENVIRONMENT: "development" } as Bindings,
  );
  return { status: res.status, page: (await res.json()) as BulkPage };
}

const taken = (page: BulkPage): string[] => (page.results ?? []).map((r) => r.dataset_id);

beforeEach(async () => {
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  db.run(
    `INSERT INTO users (id, username, email, status, role, email_verified)
     VALUES (1, 'pageadmin', 'pageadmin@example.org', 'approved', 'admin', 1)`,
  );
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (1, ?, ?)").run(
    await hashApiKey(ADMIN_KEY),
    ADMIN_KEY.slice(0, 8),
  );
  // Inserted out of order so the page order can only come from the route's ORDER BY.
  for (const id of [...ids].reverse()) {
    db.prepare(
      "INSERT INTO datasets (dataset_id, name, owner_user_id, visibility, github_repo) VALUES (?, ?, 1, 'public', ?)",
    ).run(id, id, `nemarDatasets/${id}`);
  }
  // Matches no filter: no GitHub repo, so it must never appear on a page.
  db.prepare(
    "INSERT INTO datasets (dataset_id, name, owner_user_id, visibility) VALUES ('nm000006a', 'x', 1, 'public')",
  ).run();
});

describe("POST /admin/datasets/reindex/bulk paging (#1555)", () => {
  test("a paged request without limit takes on the first 5 datasets and says there is more", async () => {
    const { status, page } = await bulk({ after: "" });
    expect(status).toBe(200);
    expect(taken(page)).toEqual(ids.slice(0, 5));
    expect(page.total).toBe(5);
    expect(page.last_id).toBe("nm000005");
    expect(page.has_more).toBe(true);
  });

  test("a limit above 10 is clamped to 10", async () => {
    const { page } = await bulk({ limit: 50 });
    expect(taken(page)).toEqual(ids.slice(0, 10));
    expect(page.has_more).toBe(true);
  });

  test("a fractional limit is truncated, and 0 becomes 1", async () => {
    expect(taken((await bulk({ limit: 2.5 })).page)).toEqual(["nm000001", "nm000002"]);
    expect(taken((await bulk({ limit: 0 })).page)).toEqual(["nm000001"]);
  });

  test("a limit below 1 is clamped to 1", async () => {
    const { page } = await bulk({ limit: -3 });
    expect(taken(page)).toEqual(["nm000001"]);
  });

  test("after resumes strictly past the cursor and the last page says there is no more", async () => {
    const { page } = await bulk({ after: "nm000010", limit: 10 });
    expect(taken(page)).toEqual(["nm000011", "nm000012"]);
    expect(page.last_id).toBe("nm000012");
    expect(page.has_more).toBe(false);
  });

  test("following last_id until has_more is false takes on every dataset exactly once", async () => {
    const seen: string[] = [];
    let after: string | undefined;
    for (let round = 0; round < 10; round++) {
      const { page } = await bulk({ limit: 5, ...(after !== undefined && { after }) });
      seen.push(...taken(page));
      if (!page.has_more) break;
      after = page.last_id;
    }
    expect(seen).toEqual(ids);
  });

  test("an empty page past the end echoes the cursor back", async () => {
    const { page } = await bulk({ after: "nm000012" });
    expect(taken(page)).toEqual([]);
    expect(page.last_id).toBe("nm000012");
    expect(page.has_more).toBe(false);
  });

  test("a non-string after is refused rather than restarting the sweep", async () => {
    const { status } = await bulk({ after: 7 });
    expect(status).toBe(400);
  });

  test("a pre-paging request (neither limit nor after) matching 6 or more is refused, not truncated", async () => {
    const keep = (n: number) =>
      db.prepare("DELETE FROM datasets WHERE dataset_id > ?").run(ids[n - 1] as string);
    const twelve = await bulk({});
    expect(twelve.status).toBe(409);
    expect(twelve.page.error).toContain(
      "update the CLI (bun install -g nemar-cli@latest) and rerun",
    );
    keep(6);
    expect((await bulk({})).status).toBe(409);
  });

  test("a pre-paging request matching 5 or fewer runs them all, as before", async () => {
    db.prepare("DELETE FROM datasets WHERE dataset_id > ?").run("nm000005");
    const { status, page } = await bulk({});
    expect(status).toBe(200);
    expect(taken(page)).toEqual(ids.slice(0, 5));
    expect(page.has_more).toBe(false);
  });

  test("a dry run stays unpaged and lists every match", async () => {
    const { status, page } = await bulk({ dry_run: true });
    expect(status).toBe(200);
    expect(page.datasets).toEqual(ids);
    expect(page.total).toBe(DATASET_COUNT);
  });
});
