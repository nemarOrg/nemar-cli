/**
 * Unsampled failure records (#2634, part of #2633; step S1E): `recordServerErrors`, the first middleware
 * on the entry point's `app`, writes one Analytics Engine point for every response at or above 500 on
 * every host, with the ray id and a bounded reason, and removes the internal reason header from every
 * response; `recordHandlerFailures` writes one for a throw from the queue, email or scheduled handler and
 * rethrows. A per-isolate cap of 120 points a minute counts what it suppresses on the next point.
 *
 * The first describe drives the REAL entry point (`worker.fetch`, `worker.email`) with a real D1 (every
 * migration applied) and the local S3 stand-in (`helpers/s3-manifest-standin.ts`, a real HTTP server
 * reached through `S3_ENDPOINT_URL`). The `ANALYTICS_ERRORS` binding is one whose `writeDataPoint`
 * appends to an array, the accepted Analytics Engine test binding (`mcp-metrics.test.ts`). The later
 * describes mount `recordServerErrors` on a Hono app exactly as `index.ts` does, for the paths no route
 * of the entry point reaches on demand (a throw that escapes every error handler, a response with
 * immutable headers), and test the pure helpers.
 *
 * MUTATIONS (each fails a test below): delete `app.use("*", recordServerErrors)` in `index.ts` (case a);
 * change `>= 500` to `> 503` in the middleware (case a); stop removing the reason header (case a);
 * remove the cap (case f).
 *
 * CI TIER: unit-pure. A D1 in memory and a loopback S3 stand-in; no process is spawned.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import worker from "../src/index";
import {
  ERROR_PATH_MAX,
  ERROR_POINTS_PER_MINUTE,
  ERROR_REASON_HEADER,
  __resetServerErrorCapForTests,
  buildErrorDataPoint,
  datasetIdOfPath,
  exceptionReason,
  recordHandlerFailures,
  recordServerErrors,
} from "../src/middleware/server-errors";
import { resetManifestAnswerMemo } from "../src/services/manifest-source";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

const ID = "nm000777";
const HASH = "ab".repeat(32);
const KEY = `SHA256E-s10--${HASH}.set`;
const FILE = "sub-01/eeg/sub-01_task-rest_eeg.set";
const OBJECT_PATH = `/${ID}/objects/${KEY}`;
const MANIFEST_PATH = `/${ID}/version/v1.0.0.json`;
const FILE_URL = `https://data.nemar.org/${ID}/v1.0.0/${FILE}`;
const RAY = "8f1e2d3c4b5a6978-ORD";
const MANIFEST = JSON.stringify({
  dataset_id: ID,
  version: "1.0.0",
  doi: null,
  concept_doi: null,
  created: "2026-11-01T00:00:00Z",
  files: { [FILE]: { key: KEY, size: 10, checksum: `sha256:${HASH}` } },
});

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

/** An Analytics Engine binding whose `writeDataPoint` appends to an array. */
function recorder(): { binding: AnalyticsEngineDataset; points: AnalyticsEngineDataPoint[] } {
  const points: AnalyticsEngineDataPoint[] = [];
  const binding = {
    writeDataPoint: (point?: AnalyticsEngineDataPoint) => {
      if (point) points.push(point);
    },
  } as AnalyticsEngineDataset;
  return { binding, points };
}

let s3: S3ManifestStandin;
let db: Database;
let rec: ReturnType<typeof recorder>;

beforeAll(() => {
  s3 = startS3ManifestStandin();
});

afterAll(() => {
  s3.stop();
});

beforeEach(() => {
  db = freshDb();
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
     VALUES (?, ?, 1, 'active', 'public', 0)`,
  ).run(ID, ID);
  db.prepare(
    `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
     VALUES (?, '1.0.0', ?, 'ezid', '2026-11-01 00:00:00')`,
  ).run(ID, `10.5072/FK2${ID}`);
  s3.put(MANIFEST_PATH, MANIFEST);
  s3.remove(OBJECT_PATH);
  s3.setFixedStatus(OBJECT_PATH, null);
  s3.log.length = 0;
  resetManifestAnswerMemo();
  __resetServerErrorCapForTests();
  rec = recorder();
});

/** `development` takes the documented rate-limit bypass (`caches.default` does not exist under bun:test). */
function env(extra: Partial<Bindings> = {}): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "development",
    DATA_BASE_URL: "https://data.nemar.org",
    S3_ENDPOINT_URL: s3.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "secret",
    ANALYTICS_ERRORS: rec.binding,
    ...extra,
  } as Bindings;
}

/** A request as the platform hands it over: the `cf-ray` header and `request.cf.colo`. */
function platformRequest(url: string, init: RequestInit = {}): Request {
  const request = new Request(url, {
    ...init,
    headers: { "cf-ray": RAY, ...(init.headers as Record<string, string> | undefined) },
  });
  Object.defineProperty(request, "cf", { value: { colo: "ORD" } });
  return request;
}

describe("the entry point records every 5xx (#2634)", () => {
  test("(a) a data-host GET whose plain object answers the signed HEAD with 403: 503, no reason header, one point", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403);
    const res = await worker.fetch(platformRequest(`${FILE_URL}?token=not-recorded`), env(), ctx);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "Unable to check stored object availability",
      dataset_id: ID,
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get(ERROR_REASON_HEADER)).toBeNull();
    // The S3 HEAD really was signed and really was refused.
    expect(s3.log.filter((r) => r.path === OBJECT_PATH)).toEqual([
      expect.objectContaining({ method: "HEAD", signed: true, status: 403 }),
    ]);
    expect(rec.points).toEqual([
      {
        indexes: [ID],
        blobs: ["data", "GET", `/${ID}/v1.0.0/${FILE}`, RAY, "ORD", ID, "annex-head-403"],
        doubles: [503, 0],
      },
    ]);
  });

  test("(b) the same request with the object present: a 302 and no point", async () => {
    s3.put(OBJECT_PATH, "0123456789");
    const res = await worker.fetch(platformRequest(FILE_URL, { redirect: "manual" }), env(), ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain(`${ID}/objects/${KEY}`);
    expect(res.headers.get(ERROR_REASON_HEADER)).toBeNull();
    expect(rec.points).toEqual([]);
  });

  test("(c) a request whose handler throws: one point with an `exception:` reason", async () => {
    // No D1 binding: the data route's dataset lookup throws, and `api.onError` answers 500.
    const res = await worker.fetch(platformRequest(FILE_URL), env({ DB: undefined }), ctx);
    expect(res.status).toBe(500);
    expect((await res.json()) as { error: string }).toMatchObject({
      error: "Internal Server Error",
    });
    expect(res.headers.get(ERROR_REASON_HEADER)).toBeNull();
    expect(rec.points).toHaveLength(1);
    expect(rec.points[0]?.indexes).toEqual([ID]);
    expect(rec.points[0]?.blobs?.[0]).toBe("data");
    expect(rec.points[0]?.blobs?.[6]).toBe("exception:TypeError");
    expect(rec.points[0]?.doubles).toEqual([500, 0]);
  });

  test("(d) the 503 with no ANALYTICS_ERRORS binding: the same response, nothing thrown", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403);
    const recorded = await worker.fetch(platformRequest(FILE_URL), env(), ctx);
    resetManifestAnswerMemo();
    const unbound = await worker.fetch(
      platformRequest(FILE_URL),
      env({ ANALYTICS_ERRORS: undefined }),
      ctx,
    );
    expect(unbound.status).toBe(recorded.status);
    expect(await unbound.text()).toBe(await recorded.text());
    expect([...unbound.headers.entries()]).toEqual([...recorded.headers.entries()]);
    expect(unbound.headers.get(ERROR_REASON_HEADER)).toBeNull();
    expect(rec.points).toHaveLength(1);
  });

  test("(d') a throwing writeDataPoint changes nothing either", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403);
    const throwing = {
      writeDataPoint: () => {
        throw new Error("Analytics Engine unavailable");
      },
    } as AnalyticsEngineDataset;
    const res = await worker.fetch(
      platformRequest(FILE_URL),
      env({ ANALYTICS_ERRORS: throwing }),
      ctx,
    );
    expect(res.status).toBe(503);
    expect(res.headers.get(ERROR_REASON_HEADER)).toBeNull();
  });

  test("(e) maintenance mode `full`: the 503 is recorded with reason `maintenance`", async () => {
    const res = await worker.fetch(
      platformRequest("https://api.nemar.org/datasets"),
      env({ MAINTENANCE_MODE: "full" }),
      ctx,
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("3600");
    expect(res.headers.get(ERROR_REASON_HEADER)).toBeNull();
    expect(rec.points).toEqual([
      {
        indexes: ["api:503"],
        blobs: ["api", "GET", "/datasets", RAY, "ORD", "", "maintenance"],
        doubles: [503, 0],
      },
    ]);
  });

  test("(f) 130 failures in one minute write 120 points; the next minute's first carries the 10", async () => {
    const maintenance = env({ MAINTENANCE_MODE: "full" });
    try {
      setSystemTime(new Date("2026-12-02T12:00:05Z"));
      const statuses: number[] = [];
      // `logged` only keeps the maintenance refusal lines out of the test output.
      await logged(async () => {
        for (let i = 0; i < 130; i++) {
          const res = await worker.fetch(
            platformRequest("https://api.nemar.org/datasets"),
            maintenance,
            ctx,
          );
          statuses.push(res.status);
        }
      });
      expect(statuses).toEqual(Array(130).fill(503));
      expect(rec.points).toHaveLength(ERROR_POINTS_PER_MINUTE);
      expect(rec.points.every((p) => p.doubles?.[1] === 0)).toBe(true);

      setSystemTime(new Date("2026-12-02T12:01:00Z"));
      await worker.fetch(platformRequest("https://api.nemar.org/datasets"), maintenance, ctx);
      expect(rec.points).toHaveLength(ERROR_POINTS_PER_MINUTE + 1);
      expect(rec.points.at(-1)?.doubles).toEqual([503, 10]);

      // The count was handed over once: the next point carries none.
      await worker.fetch(platformRequest("https://api.nemar.org/datasets"), maintenance, ctx);
      expect(rec.points.at(-1)?.doubles).toEqual([503, 0]);
    } finally {
      setSystemTime();
    }
  });

  test("(g) an email invocation whose work throws: one `email` point, and the error still propagates", async () => {
    const failure = new RangeError("raw message stream reset");
    const message = {
      from: "sender@example.org",
      to: "support@nemar.org",
      headers: new Headers(),
      rawSize: 10,
      raw: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(failure);
        },
      }),
      setReject: () => {
        throw new Error("a stored message is never rejected");
      },
    } as unknown as ForwardableEmailMessage;
    // The raw stream fails before the bucket is reached: any use of it would throw a different error.
    const unreachable = new Proxy(
      {},
      {
        get: () => {
          throw new Error("MAIL_INBOUND must not be reached");
        },
      },
    ) as R2Bucket;

    let thrown: unknown;
    try {
      await worker.email(message, env({ DB: undefined, MAIL_INBOUND: unreachable }));
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("raw message stream reset");
    expect(rec.points).toEqual([
      {
        indexes: ["email:500"],
        blobs: ["email", "", "email", "", "", "", exceptionReason(thrown)],
        doubles: [500, 0],
      },
    ]);
    expect(exceptionReason(thrown)).toBe("exception:RangeError");
  });

  test("a zarr-host 5xx is seen too: the host fork's sub-app response passes through the middleware", async () => {
    // `zarr.nemar.org/catalog.json` reads the edge cache first; with no Cache API that read throws and
    // the zarr sub-app's own `onError` answers 500, before any upstream request.
    const saved = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = undefined;
    try {
      const res = await worker.fetch(
        platformRequest("https://zarr.nemar.org/catalog.json"),
        env(),
        ctx,
      );
      expect(res.status).toBe(500);
    } finally {
      (globalThis as { caches?: unknown }).caches = saved;
    }
    expect(rec.points).toEqual([
      {
        indexes: ["zarr:500"],
        blobs: ["zarr", "GET", "/catalog.json", RAY, "ORD", "", "unclassified"],
        doubles: [500, 0],
      },
    ]);
  });

  test("a 4xx is not recorded", async () => {
    const res = await worker.fetch(
      platformRequest(`https://data.nemar.org/${ID}/v1.0.0/no/such/file.set`),
      env(),
      ctx,
    );
    expect(res.status).toBe(404);
    expect(rec.points).toEqual([]);
  });
});

describe("index.ts wires both recorders", () => {
  const source = readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8");

  test("`recordServerErrors` is the first middleware on `app`, before the host fork", () => {
    const appStart = source.indexOf("const app = new Hono");
    const firstUse = source.indexOf("app.use(", appStart);
    expect(appStart).toBeGreaterThan(-1);
    expect(source.startsWith('app.use("*", recordServerErrors);', firstUse)).toBe(true);
    expect(source.indexOf("resolveHostRoute(", appStart)).toBeGreaterThan(firstUse);
  });

  test("the default export's queue, email and scheduled handlers all go through `recordHandlerFailures`", () => {
    const start = source.indexOf("export default recordHandlerFailures({");
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start);
    expect(body.trimEnd().endsWith("});")).toBe(true);
    for (const handler of ["async queue(", "async email(", "async scheduled("]) {
      expect(body).toContain(handler);
      expect(source.indexOf(handler)).toBeGreaterThan(start);
    }
    expect(source.match(/^export default /gm)).toHaveLength(1);
  });
});

describe("recordHandlerFailures", () => {
  const event = { cron: "0 3 * * *", scheduledTime: 0 } as unknown as ScheduledEvent;
  const batch = { queue: "nemar-email-events", messages: [] } as unknown as MessageBatch<unknown>;

  test("a throw from queue or scheduled writes one point of that kind and is rethrown", async () => {
    const handlers = recordHandlerFailures({
      fetch: () => new Response(null),
      queue: async () => {
        throw new SyntaxError("bad body");
      },
      email: async () => {},
      scheduled: async () => {
        throw new TypeError("job failed");
      },
    });
    const e = env();
    await expect(handlers.queue(batch, e, ctx)).rejects.toThrow("bad body");
    await expect(handlers.scheduled(event, e, ctx)).rejects.toThrow("job failed");
    expect(rec.points).toEqual([
      {
        indexes: ["queue:500"],
        blobs: ["queue", "", "nemar-email-events", "", "", "", "exception:SyntaxError"],
        doubles: [500, 0],
      },
      {
        indexes: ["scheduled:500"],
        blobs: ["scheduled", "", "0 3 * * *", "", "", "", "exception:TypeError"],
        doubles: [500, 0],
      },
    ]);
  });

  test("handlers that succeed write nothing, and fetch passes through untouched", async () => {
    const fetch = () => new Response("ok");
    const seen: string[] = [];
    const handlers = recordHandlerFailures({
      fetch,
      queue: async (b) => {
        seen.push(b.queue);
      },
      email: async () => {
        seen.push("email");
      },
      scheduled: async (ev) => {
        seen.push(ev.cron);
      },
    });
    const e = env();
    await handlers.queue(batch, e, ctx);
    await handlers.email({} as ForwardableEmailMessage, e);
    await handlers.scheduled(event, e, ctx);
    expect(seen).toEqual(["nemar-email-events", "email", "0 3 * * *"]);
    expect(handlers.fetch).toBe(fetch);
    expect(rec.points).toEqual([]);
  });
});

describe("recordServerErrors on an app mounted as index.ts mounts it", () => {
  function app(route: (a: Hono<{ Bindings: Bindings; Variables: Variables }>) => void) {
    const a = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    a.use("*", recordServerErrors);
    route(a);
    return a;
  }

  test("a throw that escapes every error handler is recorded as a 500 and rethrown", async () => {
    // Hono hands only an `Error` to an error handler; anything else is rethrown through `next()`.
    const a = app((h) =>
      h.get("/datasets/:id", () => {
        throw "not an Error";
      }),
    );
    let thrown: unknown;
    try {
      await a.fetch(platformRequest(`https://api.nemar.org/datasets/${ID}`), env(), ctx);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBe("not an Error");
    expect(rec.points).toEqual([
      {
        indexes: [ID],
        blobs: ["api", "GET", `/datasets/${ID}`, RAY, "ORD", ID, "exception:Error"],
        doubles: [500, 0],
      },
    ]);
  });

  test("a throw Hono's own handler answers is recorded with the error's name", async () => {
    const a = app((h) =>
      h.get("/x", () => {
        throw new RangeError("out of range");
      }),
    );
    const res = await a.fetch(platformRequest("https://api.nemar.org/x"), env(), ctx);
    expect(res.status).toBe(500);
    expect(rec.points[0]?.blobs?.[6]).toBe("exception:RangeError");
    expect(rec.points[0]?.indexes).toEqual(["api:500"]);
  });

  test("a response with immutable headers is rebuilt without the reason header, all else kept", async () => {
    class ImmutableHeaders extends Headers {
      override delete(): void {
        throw new TypeError("Can't modify immutable headers.");
      }
      override set(): void {
        throw new TypeError("Can't modify immutable headers.");
      }
    }
    const a = app((h) =>
      h.get("/x", () => {
        const res = new Response("upstream body", {
          status: 502,
          statusText: "Bad Gateway",
          headers: { "x-kept": "1", [ERROR_REASON_HEADER]: "annex-fetch-error" },
        });
        Object.defineProperty(res, "headers", { value: new ImmutableHeaders(res.headers) });
        return res;
      }),
    );
    const res = await a.fetch(platformRequest("https://api.nemar.org/x"), env(), ctx);
    expect(res.status).toBe(502);
    expect(res.statusText).toBe("Bad Gateway");
    expect(await res.text()).toBe("upstream body");
    expect(res.headers.get("x-kept")).toBe("1");
    expect(res.headers.get(ERROR_REASON_HEADER)).toBeNull();
    expect(rec.points[0]?.blobs?.[6]).toBe("annex-fetch-error");
  });

  test("the reason header is removed from a response below 500 too, and nothing is recorded", async () => {
    const a = app((h) =>
      h.get("/x", (c) => {
        c.header(ERROR_REASON_HEADER, "maintenance");
        return c.text("fine");
      }),
    );
    const res = await a.fetch(platformRequest("https://api.nemar.org/x"), env(), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get(ERROR_REASON_HEADER)).toBeNull();
    expect(rec.points).toEqual([]);
  });

  test("a reason outside the vocabulary, or none, is recorded as `unclassified`", async () => {
    const a = app((h) => {
      h.get("/odd", (c) => {
        c.header(ERROR_REASON_HEADER, "anything a response might carry");
        return c.text("x", 500);
      });
      h.get("/none", (c) => c.text("x", 504));
    });
    await a.fetch(platformRequest("https://api.nemar.org/odd"), env(), ctx);
    await a.fetch(platformRequest("https://api.nemar.org/none"), env(), ctx);
    expect(rec.points.map((p) => [p.blobs?.[6], p.doubles?.[0]])).toEqual([
      ["unclassified", 500],
      ["unclassified", 504],
    ]);
  });

  test("the path is redacted, cut to 512 characters, and never carries the query string", async () => {
    const job = `job_${"a1".repeat(12)}`;
    const token = "0123456789abcdef".repeat(4);
    const a = app((h) => {
      h.post("/webhooks/tapis/:job/:token", (c) => c.text("x", 500));
      h.get("/long/*", (c) => c.text("x", 500));
    });
    await a.fetch(
      platformRequest(`https://api.nemar.org/webhooks/tapis/${job}/${token}?secret=1`, {
        method: "POST",
      }),
      env(),
      ctx,
    );
    await a.fetch(platformRequest(`https://api.nemar.org/long/${"a".repeat(600)}`), env(), ctx);
    expect(rec.points[0]?.blobs?.slice(1, 3)).toEqual([
      "POST",
      `/webhooks/tapis/${job}/[redacted]`,
    ]);
    expect(JSON.stringify(rec.points[0])).not.toContain(token);
    expect(JSON.stringify(rec.points[0])).not.toContain("secret");
    expect(rec.points[1]?.blobs?.[2]).toHaveLength(ERROR_PATH_MAX);
  });
});

describe("the pure helpers", () => {
  test("exceptionReason keeps a plain identifier and falls back to `exception:Error`", () => {
    expect(exceptionReason(new TypeError("x"))).toBe("exception:TypeError");
    expect(exceptionReason({ name: "D1Error" })).toBe("exception:D1Error");
    expect(exceptionReason("a string")).toBe("exception:Error");
    expect(exceptionReason(null)).toBe("exception:Error");
    expect(exceptionReason({ name: "Bad Name!" })).toBe("exception:Error");
    expect(exceptionReason({ name: "1Leading" })).toBe("exception:Error");
    expect(exceptionReason({ name: `A${"b".repeat(39)}` })).toBe(`exception:A${"b".repeat(39)}`);
    expect(exceptionReason({ name: `A${"b".repeat(40)}` })).toBe("exception:Error");
  });

  test("datasetIdOfPath reads the data host's first segment and the api host's data and datasets routes", () => {
    expect(datasetIdOfPath("data", `/${ID}/v1.0.0/x.set`)).toBe(ID);
    expect(datasetIdOfPath("data", "/")).toBe("");
    expect(datasetIdOfPath("data", "/nm9999999/v1")).toBe("");
    expect(datasetIdOfPath("api", `/data/${ID}/v1.0.0/x`)).toBe(ID);
    expect(datasetIdOfPath("api", `/nemar/data/${ID}`)).toBe(ID);
    expect(datasetIdOfPath("api", `/datasets/${ID}/files`)).toBe(ID);
    expect(datasetIdOfPath("api", `/nemar/datasets/${ID}`)).toBe(ID);
    expect(datasetIdOfPath("api", `/admin/datasets/${ID}`)).toBe("");
    expect(datasetIdOfPath("api", "/datasets/not-an-id")).toBe("");
    expect(datasetIdOfPath("zarr", `/${ID}/zarr/index.json`)).toBe("");
    expect(datasetIdOfPath("mcp", `/${ID}`)).toBe("");
  });

  test("buildErrorDataPoint: the index falls back to host kind and status", () => {
    expect(
      buildErrorDataPoint(
        {
          kind: "mcp",
          method: "POST",
          path: "/",
          ray: "",
          colo: "",
          datasetId: "",
          reason: "unclassified",
          status: 502,
        },
        3,
      ),
    ).toEqual({
      indexes: ["mcp:502"],
      blobs: ["mcp", "POST", "/", "", "", "", "unclassified"],
      doubles: [502, 3],
    });
  });
});
