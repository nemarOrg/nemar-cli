/**
 * A file's range headers reach a cross-origin reader (#2401).
 *
 * The api's global cors() sets `Access-Control-Expose-Headers` before a handler runs, and that
 * preset list overwrites any the handler sets, so a browser on another origin could not read
 * `Content-Range` (a 206's span, a 416's total size) or `ETag`. The data route's
 * `exposeFileHeaders` appends `Accept-Ranges`, `Content-Range` and `ETag` to whatever is listed on a
 * file answer (200, 206, 416, and HEAD 200), and gives a HEAD of a file `Access-Control-Allow-Origin: *`
 * when cors() gave it none (an origin outside cors()'s allowlist, the NEMAR and OSC surfaces). The
 * 302 to S3 is not a file answer here: the redirected answer's exposed headers come from the S3
 * bucket's CORS rule.
 *
 * Driven through the real worker entry (`worker.fetch`), so the global cors() is on the path, for
 * no Origin, a NEMAR origin and a third-party origin, on the data host and once through the API
 * mount (`/nemar/data`). Real SQLite with every migration and a loopback
 * HTTP stand-in for S3 through `S3_ENDPOINT_URL` (`helpers/s3-manifest-standin.ts`). For the 206 the
 * file is chunk-only, which is the path that streams a partial answer rather than redirecting to S3;
 * a small listing front answers S3's ListObjectsV2 for it and passes every other request through.
 *
 * MUTATIONS (each fails a test below): delete the `dataRoutes.use` line for `exposeFileHeaders`
 * (every case); drop the HEAD `Access-Control-Allow-Origin` branch (the no-Origin and third-party
 * HEADs); drop the `ETag` marker check (the directory listing); drop the status check (the 302).
 * The middleware's filter against listing a name twice is unreachable today: cors()'s shared list
 * names none of the three, so no test can fail on it.
 *
 * CI TIER: unit-pure. A D1 in memory and loopback HTTP stand-ins; no process is spawned.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import worker from "../src/index";
import { resetManifestAnswerMemo } from "../src/services/manifest-source";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

const ID = "nm000778";
const PLAIN_HASH = "ab".repeat(32);
const CHUNKED_HASH = "ef".repeat(32);
const PLAIN_KEY = `SHA256E-s10--${PLAIN_HASH}.set`;
const CHUNKED_KEY = `SHA256E-s10--${CHUNKED_HASH}.set`;
const PLAIN_FILE = "sub-01/eeg/sub-01_task-rest_eeg.set";
const CHUNKED_FILE = "sub-02/eeg/sub-02_task-rest_eeg.set";
/** A git-tracked file: its HEAD answers from the manifest alone, with no GitHub read. */
const GIT_FILE = "participants.tsv";
const GIT_KEY = `git:${"12".repeat(20)}`;
/** Three chunks of 4, 4 and 2 bytes: the chunk-only file's whole content. */
const CHUNKS: [string, string][] = [
  [`SHA256E-s10-S4-C1--${CHUNKED_HASH}.set`, "0123"],
  [`SHA256E-s10-S4-C2--${CHUNKED_HASH}.set`, "4567"],
  [`SHA256E-s10-S4-C3--${CHUNKED_HASH}.set`, "89"],
];
const BASE = `https://data.nemar.org/${ID}/v1.0.0`;
const API_BASE = `https://api.nemar.org/nemar/data/${ID}/v1.0.0`;
const MANIFEST = JSON.stringify({
  dataset_id: ID,
  version: "1.0.0",
  doi: null,
  concept_doi: null,
  created: "2026-11-01T00:00:00Z",
  files: {
    [PLAIN_FILE]: { key: PLAIN_KEY, size: 10, checksum: `sha256:${PLAIN_HASH}` },
    [CHUNKED_FILE]: { key: CHUNKED_KEY, size: 10, checksum: `sha256:${CHUNKED_HASH}` },
    [GIT_FILE]: { key: GIT_KEY, size: 20, checksum: GIT_KEY },
  },
});

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let s3: S3ManifestStandin;
let front: { url: string; stop(): void };
let db: Database;

/**
 * A loopback front for the S3 stand-in that answers ListObjectsV2 (`GET /?list-type=2`) with the
 * chunk objects, and passes every other request through to the stand-in, which has no listing.
 */
function startListingFront(): { url: string; stop(): void } {
  const listed = CHUNKS.map(([key, body]) => [`${ID}/objects/${key}`, body.length] as const);
  const server: Server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/" && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const contents = listed
          .filter(([key]) => key.startsWith(prefix))
          .map(
            ([key, size]) =>
              `<Contents><Key>${encodeURIComponent(key)}</Key><Size>${size}</Size></Contents>`,
          )
          .join("");
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>${contents}<IsTruncated>false</IsTruncated></ListBucketResult>`,
          { headers: { "Content-Type": "application/xml" } },
        );
      }
      const upstream = await fetch(`${s3.url}${url.pathname}${url.search}`, {
        method: req.method,
        headers: req.headers,
      });
      return new Response(req.method === "HEAD" ? null : await upstream.arrayBuffer(), {
        status: upstream.status,
        headers: upstream.headers,
      });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

beforeAll(() => {
  s3 = startS3ManifestStandin();
  front = startListingFront();
});

afterAll(() => {
  front.stop();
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
  s3.put(`/${ID}/version/v1.0.0.json`, MANIFEST);
  s3.put(`/${ID}/objects/${PLAIN_KEY}`, "0123456789");
  for (const [key, body] of CHUNKS) s3.put(`/${ID}/objects/${key}`, body);
  resetManifestAnswerMemo();
});

/** `development` takes the documented rate-limit bypass (`caches.default` does not exist under bun:test). */
function env(): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "development",
    DATA_BASE_URL: "https://data.nemar.org",
    S3_ENDPOINT_URL: front.url,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "secret",
  } as Bindings;
}

async function call(url: string, init: RequestInit, origin: string | null) {
  const headers = new Headers(init.headers);
  if (origin) headers.set("Origin", origin);
  resetManifestAnswerMemo();
  let res: Response | undefined;
  await logged(async () => {
    res = await worker.fetch(new Request(url, { ...init, headers }), env(), ctx);
  });
  const answer = res as Response;
  return { status: answer.status, headers: answer.headers, body: await answer.text() };
}

function exposed(headers: Headers): string[] {
  return (headers.get("Access-Control-Expose-Headers") ?? "")
    .split(",")
    .map((n) => n.trim().toLowerCase())
    .filter((n) => n !== "");
}

const ORIGINS: { name: string; origin: string | null }[] = [
  { name: "no Origin", origin: null },
  { name: "a NEMAR origin", origin: "https://nemar.org" },
  { name: "a third-party origin", origin: "https://notebook.example.org" },
];

describe("a file answer exposes its range headers to a cross-origin reader (#2401)", () => {
  for (const { name, origin } of ORIGINS) {
    test(`${name}: a chunk-only file's 206 exposes Content-Range and ETag`, async () => {
      const r = await call(`${BASE}/${CHUNKED_FILE}`, { headers: { Range: "bytes=2-5" } }, origin);
      expect(r.status).toBe(206);
      expect(r.body).toBe("2345");
      expect(r.headers.get("Content-Range")).toBe("bytes 2-5/10");
      expect(exposed(r.headers)).toEqual(
        expect.arrayContaining(["accept-ranges", "content-range", "etag"]),
      );
      // Appended to the shared list, never replacing it.
      expect(exposed(r.headers)).toContain("x-request-id");
    });

    // A browser preflights any Range that is not a single `bytes=a-b` or `bytes=a-`, and the global
    // cors() does not yet allow `Range` in a preflight (#2987, out of scope here): this case is what a
    // non-browser reader, or a browser once #2987 lands, receives.
    test(`${name}: a multi-range request's full 200 exposes Content-Range and ETag`, async () => {
      const r = await call(
        `${BASE}/${PLAIN_FILE}`,
        { headers: { Range: "bytes=0-1,4-5" } },
        origin,
      );
      expect(r.status).toBe(200);
      expect(r.body).toBe("0123456789");
      expect(exposed(r.headers)).toEqual(
        expect.arrayContaining(["accept-ranges", "content-range", "etag", "x-request-id"]),
      );
    });

    test(`${name}: an unsatisfiable range's 416 exposes Content-Range and ETag`, async () => {
      const r = await call(`${BASE}/${PLAIN_FILE}`, { headers: { Range: "bytes=50-" } }, origin);
      expect(r.status).toBe(416);
      expect(r.headers.get("Content-Range")).toBe("bytes */10");
      expect(exposed(r.headers)).toEqual(
        expect.arrayContaining(["accept-ranges", "content-range", "etag", "x-request-id"]),
      );
    });

    test(`${name}: a HEAD of a file exposes ETag and carries Access-Control-Allow-Origin`, async () => {
      const r = await call(`${BASE}/${PLAIN_FILE}`, { method: "HEAD" }, origin);
      expect(r.status).toBe(200);
      expect(exposed(r.headers)).toEqual(
        expect.arrayContaining(["accept-ranges", "content-range", "etag"]),
      );
      // cors() answers an origin on its allowlist (the NEMAR and OSC surfaces) with that origin;
      // any other caller, or none, gets `*`.
      expect(r.headers.get("Access-Control-Allow-Origin")).toBe(
        origin === "https://nemar.org" ? origin : "*",
      );
    });
  }

  // Unreachable today: cors()'s shared list names none of the three, so this pins the output shape
  // only, and cannot fail on the middleware's duplicate filter (see MUTATIONS above).
  test("a third-party 206 lists each of the three names exactly once", async () => {
    const r = await call(
      `${BASE}/${CHUNKED_FILE}`,
      { headers: { Range: "bytes=0-1" } },
      "https://notebook.example.org",
    );
    const names = exposed(r.headers);
    expect(names.filter((n) => n === "etag")).toHaveLength(1);
    expect(names.filter((n) => n === "content-range")).toHaveLength(1);
    expect(names.filter((n) => n === "accept-ranges")).toHaveLength(1);
  });

  test("the 302 to S3 is not a file answer: its exposed headers are the bucket's to declare", async () => {
    const r = await call(
      `${BASE}/${PLAIN_FILE}`,
      { redirect: "manual" },
      "https://notebook.example.org",
    );
    expect(r.status).toBe(302);
    // It carries the file's ETag, so only the status check keeps the names off it.
    expect(r.headers.get("ETag")).toBe(`"sha256:${PLAIN_HASH}"`);
    expect(exposed(r.headers)).not.toContain("etag");
    expect(exposed(r.headers)).not.toContain("content-range");
  });

  test("a third-party 206 through the API mount exposes Content-Range and ETag", async () => {
    const r = await call(
      `${API_BASE}/${CHUNKED_FILE}`,
      { headers: { Range: "bytes=2-5" } },
      "https://notebook.example.org",
    );
    expect(r.status).toBe(206);
    expect(r.body).toBe("2345");
    expect(r.headers.get("Content-Range")).toBe("bytes 2-5/10");
    expect(exposed(r.headers)).toEqual(
      expect.arrayContaining(["accept-ranges", "content-range", "etag", "x-request-id"]),
    );
  });

  test("a third-party HEAD of a git-tracked file exposes ETag and carries ACAO *", async () => {
    const r = await call(`${BASE}/${GIT_FILE}`, { method: "HEAD" }, "https://notebook.example.org");
    expect(r.status).toBe(200);
    expect(r.headers.get("ETag")).toBe(`"${GIT_KEY}"`);
    expect(exposed(r.headers)).toContain("etag");
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("a directory listing is not a file answer and keeps the shared list", async () => {
    const r = await call(`${BASE}/sub-01/`, {}, "https://notebook.example.org");
    expect(r.status).toBe(200);
    expect(r.headers.get("ETag")).toBeNull();
    expect(exposed(r.headers)).not.toContain("content-range");
    expect(exposed(r.headers)).not.toContain("etag");
  });
});
