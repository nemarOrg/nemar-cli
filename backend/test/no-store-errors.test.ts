/**
 * A server error never leaves cacheable (#2698, `middleware/no-store-errors.ts`): a response at or above
 * 500 leaves with `Cache-Control: no-store` and no other lifetime or validator header, a deliberate 503
 * keeps its `Retry-After`, body and other headers but is made uncacheable too, and a response below 500
 * is untouched.
 *
 * Driven through the entry point (`worker.fetch`) over a real migrated D1 (bun:sqlite behind `realD1`)
 * wrapped by `interceptingD1`, which throws D1's own error text ahead of the real statement: a platform
 * fault injected around the real code path. The last three cases drive the middleware on a small app:
 * a 503 with `Retry-After` and a lifetime and a 4xx with a lifetime (no entry-point response in a unit
 * test sets either), and a response with immutable headers, because Bun's responses never have them: its
 * `headers` is replaced by a `Headers` whose writes throw workerd's own error, the platform condition the
 * rebuild exists for.
 *
 * MUTATIONS (each fails a test below): delete `app.use("*", noStoreServerErrors)` in `index.ts` (cases 1
 * and 4); exempt a response carrying `Retry-After` (cases 2a, 2b and 2c); compare with `>= 400` instead
 * of `>= 500` (case 3b); keep `CDN-Cache-Control` (case 5); skip `c.res = undefined` before the rebuilt
 * response is set (case 5).
 *
 * CI TIER: unit-pure. A D1 in memory; no request leaves loopback.
 */

import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import worker from "../src/index";
import { noStoreServerErrors } from "../src/middleware/no-store-errors";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, interceptingD1, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";

/** A non-transient D1 error: the guard neither retries it nor turns it into a 503. */
const NO_SUCH_TABLE = "D1_ERROR: no such table: datasets: SQLITE_ERROR";
const ID = "nm000778";
const CATALOG_CACHE = "public, max-age=30, s-maxage=300, stale-while-revalidate=600";

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let db: Database;

beforeEach(() => {
  db = freshDb();
  db.query(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified, service_access)
     VALUES ('nostore', 'nostore@no-store-errors.test', 'x', 'approved', 'member', 1, 0)`,
  ).run();
  const owner =
    db.query<{ id: number }, []>("SELECT id FROM users WHERE username = 'nostore'").get()?.id ?? 0;
  db.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
     VALUES (?, 'No store', ?, 'active', 'public', 0)`,
  ).run(ID, owner);
  db.query(
    `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
     VALUES (?, '1.0.0', '10.5072/FK2nm000778', 'ezid', '2026-11-01 00:00:00')`,
  ).run(ID);
});

/** The real D1, throwing `text` ahead of every statement when `text` is given. */
function d1(text?: string): D1Database {
  return interceptingD1(realD1(db), () => {
    if (text) throw new Error(text);
  });
}

/** `development` takes the documented rate-limit bypass (`caches.default` does not exist under bun:test). */
function env(DB: D1Database, extra: Partial<Bindings> = {}): Bindings {
  return {
    DB,
    ENVIRONMENT: "development",
    API_BASE_URL: "https://api.nemar.org",
    APP_BASE_URL: "https://app.nemar.org",
    DATA_BASE_URL: "https://data.nemar.org",
    ...extra,
  } as Bindings;
}

async function quietFetch(url: string, e: Bindings, init: RequestInit = {}): Promise<Response> {
  let res: Response | undefined;
  await logged(async () => {
    res = await worker.fetch(new Request(url, init), e, ctx);
  });
  if (!res) throw new Error("worker.fetch returned nothing");
  return res;
}

describe("noStoreServerErrors through the entry point", () => {
  test("(1) the anonymous catalog's own 500 leaves no-store, not its success-path lifetime", async () => {
    const res = await quietFetch("https://api.nemar.org/datasets", env(d1(NO_SUCH_TABLE)));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe("Failed to retrieve datasets");
    expect(res.headers.get("cache-control")).toBe("no-store");
    for (const name of [
      "cdn-cache-control",
      "cloudflare-cdn-cache-control",
      "expires",
      "etag",
      "last-modified",
    ]) {
      expect(res.headers.get(name)).toBeNull();
    }
    // The route's other headers are kept.
    expect(res.headers.get("vary")).toContain("Authorization");
  });

  test("(2a) the maintenance mode's 503 keeps Retry-After and its body, and leaves no-store", async () => {
    const res = await quietFetch(
      "https://api.nemar.org/datasets",
      env(d1(), { MAINTENANCE_MODE: "full" as Bindings["MAINTENANCE_MODE"] }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("3600");
    expect((await res.json()) as { error: string; mode: string }).toMatchObject({
      error: "Service Unavailable",
      mode: "full",
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("(2b) the data host's catalog index 503 keeps Retry-After and its body, and leaves no-store", async () => {
    const res = await quietFetch("https://data.nemar.org/?format=json", env(d1(NO_SUCH_TABLE)));
    expect(res.status).toBe(503);
    expect((await res.json()) as unknown).toEqual({ error: "catalog_unavailable" });
    expect(res.headers.get("retry-after")).toBe("30");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("vary")).toContain("Accept");
  });

  test("(3) the anonymous catalog's 200 keeps its lifetime", async () => {
    const res = await quietFetch("https://api.nemar.org/datasets", env(d1()));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { datasets: { dataset_id: string }[] };
    expect(body.datasets.map((d) => d.dataset_id)).toEqual([ID]);
    expect(res.headers.get("cache-control")).toBe(CATALOG_CACHE);
  });

  test("(4) a data-host 5xx leaves no-store", async () => {
    const res = await quietFetch(
      `https://data.nemar.org/${ID}?format=json`,
      env(d1(NO_SUCH_TABLE)),
    );
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe("Internal Server Error");
    expect(res.headers.get("retry-after")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

/** workerd's own text for a write to an immutable `Headers`. */
const IMMUTABLE = "Can't modify immutable headers.";

class ImmutableHeaders extends Headers {
  override set(): void {
    throw new TypeError(IMMUTABLE);
  }
  override delete(): void {
    throw new TypeError(IMMUTABLE);
  }
  override append(): void {
    throw new TypeError(IMMUTABLE);
  }
}

describe("noStoreServerErrors on its own", () => {
  test("(2c) a 503 with Retry-After and a lifetime leaves no-store and keeps Retry-After", async () => {
    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.use("*", noStoreServerErrors);
    app.get("/", (c) => {
      c.header("Retry-After", "30");
      c.header("Cache-Control", "public, s-maxage=300");
      return c.json({ error: "busy" }, 503);
    });
    const res = await app.request("/");
    expect(res.status).toBe(503);
    expect((await res.json()) as unknown).toEqual({ error: "busy" });
    expect(res.headers.get("retry-after")).toBe("30");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("(3b) a 4xx keeps its lifetime: only a server error is made uncacheable", async () => {
    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.use("*", noStoreServerErrors);
    app.get("/", (c) => {
      c.header("Cache-Control", "public, max-age=60");
      c.header("ETag", '"v1"');
      return c.json({ error: "Not found" }, 404);
    });
    const res = await app.request("/");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("etag")).toBe('"v1"');
  });

  test("(5) the response is rebuilt without the old lifetime, body passed through", async () => {
    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.use("*", noStoreServerErrors);
    app.get("/", () => {
      const res = new Response("upstream failed", { status: 502 });
      Object.defineProperty(res, "headers", {
        value: new ImmutableHeaders({
          "Cache-Control": "public, max-age=300",
          "CDN-Cache-Control": "max-age=600",
          ETag: '"abc"',
          "Content-Type": "text/plain",
        }),
      });
      expect(() => res.headers.set("x", "y")).toThrow(IMMUTABLE);
      return res;
    });
    const res = await app.request("/");
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("upstream failed");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("cdn-cache-control")).toBeNull();
    expect(res.headers.get("etag")).toBeNull();
    expect(res.headers.get("content-type")).toBe("text/plain");
  });
});
