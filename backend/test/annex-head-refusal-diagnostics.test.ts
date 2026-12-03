/**
 * Why S3 refuses the Worker's signed plain-object HEAD (#2656, part of #2633; step S9): when the HEAD
 * answers neither 200 nor 404, `resolveAnnexDelivery` makes one signed GET of the same key for one
 * byte, and the data route's `[data] annex delivery unavailable` line carries S3's error code and
 * request ids, the HEAD's `cf-cache-status` and the GET's status. The response does not change.
 *
 * The describes drive the REAL entry point (`worker.fetch`) with a real D1 (every migration applied)
 * and the local S3 stand-in (`helpers/s3-manifest-standin.ts`, a real HTTP server reached through
 * `S3_ENDPOINT_URL`), whose fixed status answers with S3's error XML. Two cases put a raw TCP front
 * (`startRawFront`) between the Worker and the stand-in: it passes every request through, adding the
 * `cf-cache-status: MISS` the zone would, except the plain object's GET, whose connection it either
 * closes before answering (the GET's `fetch` rejects) or answers with an error body that stops after
 * 6 KiB and never ends (only a bounded read returns). The log lines are captured with `logged`.
 *
 * MUTATIONS (each fails a test below): remove the diagnostic GET from `describeHeadRefusal` (the
 * `code=` assertions); remove the cap in `takeHeadRefusalDiagnostic` (the cap case); read the GET's
 * body without its 4 KiB bound (the never-ending body case times out).
 *
 * CI TIER: unit-pure. A D1 in memory and loopback HTTP and TCP stand-ins; no process is spawned.
 */

import type { Database } from "bun:sqlite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { Socket, TCPSocketListener } from "bun";
import worker from "../src/index";
import {
  HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE,
  HEAD_REFUSAL_FIELD_MAX,
  __resetHeadRefusalDiagnosticCapForTests,
  diagnosticValue,
  s3ErrorFields,
} from "../src/services/chunked-delivery";
import { resetManifestAnswerMemo } from "../src/services/manifest-source";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";
import {
  type S3ManifestStandin,
  type StandinS3Error,
  startS3ManifestStandin,
} from "./helpers/s3-manifest-standin";

const ID = "nm000779";
const HASH = "cd".repeat(32);
const KEY = `SHA256E-s10--${HASH}.edf.gz`;
const FILE = "sub-01/eeg/sub-01_task-rest_eeg.edf.gz";
const OBJECT_PATH = `/${ID}/objects/${KEY}`;
const MANIFEST_PATH = `/${ID}/version/v1.0.0.json`;
const FILE_URL = `https://data.nemar.org/${ID}/v1.0.0/${FILE}`;
const MANIFEST = JSON.stringify({
  dataset_id: ID,
  version: "1.0.0",
  doi: null,
  concept_doi: null,
  created: "2026-11-01T00:00:00Z",
  files: { [FILE]: { key: KEY, size: 10, checksum: `sha256:${HASH}` } },
});
const REFUSAL: StandinS3Error = { code: "SignatureDoesNotMatch", requestId: "4442587FB7D0A2F9" };
const LINE_PREFIX = `[data] annex delivery unavailable dataset=${ID} version=v1.0.0 path=${FILE}: plain object HEAD returned HTTP 403`;
const MINUTE = new Date("2026-12-02T12:00:05Z");

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let s3: S3ManifestStandin;
let db: Database;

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
  __resetHeadRefusalDiagnosticCapForTests();
  // One fixed minute, so a test's requests share one cap window.
  setSystemTime(MINUTE);
});

afterEach(() => {
  setSystemTime();
  __resetHeadRefusalDiagnosticCapForTests();
});

/** `development` takes the documented rate-limit bypass (`caches.default` does not exist under bun:test). */
function env(endpoint: string = s3.url): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "development",
    DATA_BASE_URL: "https://data.nemar.org",
    S3_ENDPOINT_URL: endpoint,
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATEST",
    AWS_SECRET_ACCESS_KEY: "secret",
  } as Bindings;
}

interface Answer {
  status: number;
  body: string;
  headers: [string, string][];
  /** The `[data] annex delivery unavailable` line, or undefined when none was logged. */
  line: string | undefined;
}

/** One GET of the file through the entry point, from a cold manifest memo, with its log line. */
async function getFile(e: Bindings = env()): Promise<Answer> {
  resetManifestAnswerMemo();
  let res: Response | undefined;
  const lines = await logged(async () => {
    res = await worker.fetch(new Request(FILE_URL), e, ctx);
  });
  const response = res as Response;
  const annex = lines.filter((l) => l.startsWith("[data] annex delivery unavailable"));
  expect(annex.length).toBeLessThanOrEqual(1);
  return {
    status: response.status,
    body: await response.text(),
    headers: [...response.headers.entries()],
    line: annex[0],
  };
}

/** The same request once the minute's diagnostic GETs are spent: the route without the diagnostic. */
async function withoutDiagnostic(e: Bindings = env()): Promise<Answer> {
  for (let i = 0; i < HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE; i++) await getFile(e);
  const skipped = await getFile(e);
  expect(skipped.line).toEndWith(" diagnostic=skipped");
  return skipped;
}

function expectSameResponse(actual: Answer, expected: Answer): void {
  expect(actual.status).toBe(expected.status);
  expect(actual.body).toBe(expected.body);
  expect(actual.headers).toEqual(expected.headers);
}

/** What the stand-in saw for the plain object: method, signed, status. */
function objectRequests(): [string, boolean, number][] {
  return s3.log.filter((r) => r.path === OBJECT_PATH).map((r) => [r.method, r.signed, r.status]);
}

/**
 * A raw TCP front for the stand-in. Every request but the plain object's GET is passed through and
 * its answer written back with `cf-cache-status: MISS` and `Connection: close`. The object's GET is
 * `drop`ped (the connection closes before any answer) or `stall`ed (a 403 whose chunked error body
 * stops after 6 KiB, with `RequestId` past the first 4 KiB, and never ends).
 */
function startRawFront(mode: "drop" | "stall"): { url: string; objectGets: number; stop(): void } {
  const front = { url: "", objectGets: 0, stop: () => {} };
  const listener: TCPSocketListener<{ head: string }> = Bun.listen<{ head: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { head: "" };
      },
      async data(socket, chunk) {
        socket.data.head += Buffer.from(chunk).toString("latin1");
        const end = socket.data.head.indexOf("\r\n\r\n");
        if (end === -1) return;
        const [requestLine = "", ...headerLines] = socket.data.head.slice(0, end).split("\r\n");
        socket.data.head = "";
        const [method = "", target = "/"] = requestLine.split(" ");
        const path = decodeURIComponent(new URL(target, "http://front").pathname);
        if (method === "GET" && path === OBJECT_PATH) {
          front.objectGets++;
          if (mode === "drop") socket.end();
          else stall(socket);
          return;
        }
        const headers = new Headers();
        for (const line of headerLines) {
          const colon = line.indexOf(":");
          const name = line.slice(0, colon).trim().toLowerCase();
          if (name !== "host" && name !== "connection") headers.append(name, line.slice(colon + 1));
        }
        const upstream = await fetch(`${s3.url}${target}`, { method, headers });
        const body = new Uint8Array(await upstream.arrayBuffer());
        let head = `HTTP/1.1 ${upstream.status} Front\r\n`;
        for (const [name, value] of upstream.headers) {
          if (!["connection", "content-length", "keep-alive", "transfer-encoding"].includes(name)) {
            head += `${name}: ${value}\r\n`;
          }
        }
        const length =
          method === "HEAD" ? (upstream.headers.get("content-length") ?? "0") : body.length;
        head += `content-length: ${length}\r\ncf-cache-status: MISS\r\nconnection: close\r\n\r\n`;
        send(socket, head);
        if (method !== "HEAD") send(socket, body);
        socket.end();
      },
    },
  });
  front.url = `http://127.0.0.1:${listener.port}`;
  front.stop = () => listener.stop(true);
  return front;
}

/** Write all of `data` (each write here is under 8 KiB, which loopback takes at once), or throw. */
function send(socket: Socket<{ head: string }>, data: string | Uint8Array): void {
  const length = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
  const written = socket.write(data);
  if (written !== length) throw new Error(`raw front wrote ${written} of ${length} bytes`);
}

function stall(socket: Socket<{ head: string }>): void {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>SignatureDoesNotMatch</Code><StringToSignBytes>${"41 ".repeat(2048)}</StringToSignBytes><RequestId>PASTTHEBOUND</RequestId>`;
  send(
    socket,
    "HTTP/1.1 403 Forbidden\r\ncontent-type: application/xml\r\nx-amz-request-id: STALLEDGET\r\ntransfer-encoding: chunked\r\n\r\n",
  );
  send(socket, `${Buffer.byteLength(xml).toString(16)}\r\n${xml}\r\n`);
}

describe("a refused signed HEAD is diagnosed by one signed GET (#2656)", () => {
  test("S3's error code and request ids reach the log line; the response is the one without the diagnostic", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403, undefined, REFUSAL);
    const diagnosed = await getFile();

    expect(diagnosed.line).toBe(
      `${LINE_PREFIX} head=403 head-cache=none head-req=4442587FB7D0A2F9 get=403 get-req=4442587FB7D0A2F9 code=SignatureDoesNotMatch req=4442587FB7D0A2F9`,
    );
    // Both requests were signed, and the GET is the only request beyond the HEAD.
    expect(objectRequests()).toEqual([
      ["HEAD", true, 403],
      ["GET", true, 403],
    ]);
    expect(diagnosed.status).toBe(503);
    expect(JSON.parse(diagnosed.body)).toEqual({
      error: "Unable to check stored object availability",
      dataset_id: ID,
    });

    s3.log.length = 0;
    const reference = await withoutDiagnostic();
    expect(objectRequests().filter(([method]) => method === "HEAD")).toHaveLength(
      HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE + 1,
    );
    expectSameResponse(diagnosed, reference);
  });

  test(`past ${HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE} diagnostic GETs in a clock minute the line says diagnostic=skipped; the next minute diagnoses again`, async () => {
    s3.setFixedStatus(OBJECT_PATH, 403, undefined, REFUSAL);
    const lines: (string | undefined)[] = [];
    for (let i = 0; i < HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE + 2; i++)
      lines.push((await getFile()).line);

    expect(lines.filter((l) => l?.includes(" get=403 "))).toHaveLength(
      HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE,
    );
    expect(lines.slice(HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE)).toEqual([
      `${LINE_PREFIX} head=403 head-cache=none head-req=4442587FB7D0A2F9 diagnostic=skipped`,
      `${LINE_PREFIX} head=403 head-cache=none head-req=4442587FB7D0A2F9 diagnostic=skipped`,
    ]);
    expect(objectRequests().filter(([method]) => method === "GET")).toHaveLength(
      HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE,
    );

    setSystemTime(new Date("2026-12-02T12:01:00Z"));
    expect((await getFile()).line).toContain(
      " get=403 get-req=4442587FB7D0A2F9 code=SignatureDoesNotMatch ",
    );
    expect(objectRequests().filter(([method]) => method === "GET")).toHaveLength(
      HEAD_REFUSAL_DIAGNOSTICS_PER_MINUTE + 1,
    );
  });

  test("a diagnostic GET that throws still answers the same 503, and the line says get=failed", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403, "HEAD", REFUSAL);
    const front = startRawFront("drop");
    try {
      const failed = await getFile(env(front.url));
      expect(front.objectGets).toBe(1);
      expect(failed.line).toBe(
        `${LINE_PREFIX} head=403 head-cache=MISS head-req=4442587FB7D0A2F9 get=failed`,
      );
      expect(failed.status).toBe(503);
      expectSameResponse(failed, await withoutDiagnostic(env(front.url)));
    } finally {
      front.stop();
    }
  });

  test("a GET body that never ends is read only to 4 KiB: the code is taken, a RequestId past the bound is not", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403, "HEAD", REFUSAL);
    const front = startRawFront("stall");
    try {
      const stalled = await getFile(env(front.url));
      expect(front.objectGets).toBe(1);
      expect(stalled.line).toBe(
        `${LINE_PREFIX} head=403 head-cache=MISS head-req=4442587FB7D0A2F9 get=403 get-req=STALLEDGET code=SignatureDoesNotMatch req=none`,
      );
      expect(stalled.status).toBe(503);
    } finally {
      front.stop();
    }
  });

  test("a signed GET that S3 serves while it refused the HEAD logs get=206 and no error code", async () => {
    // The object is stored, only the HEAD is refused: the one-byte GET is served (#2656's zone-cache hypothesis).
    s3.put(OBJECT_PATH, "0123456789");
    s3.setFixedStatus(OBJECT_PATH, 403, "HEAD", REFUSAL);
    const served = await getFile();
    expect(served.line).toBe(
      `${LINE_PREFIX} head=403 head-cache=none head-req=4442587FB7D0A2F9 get=206 get-req=none code=none req=none`,
    );
    expect(objectRequests()).toEqual([
      ["HEAD", true, 403],
      ["GET", true, 206],
    ]);
    expect(served.status).toBe(503);
  });

  test("a HEAD that S3 answers 200 makes no diagnostic GET", async () => {
    s3.put(OBJECT_PATH, "0123456789");
    const res = await getFile();
    expect(res.status).toBe(302);
    expect(res.line).toBeUndefined();
    expect(objectRequests()).toEqual([["HEAD", true, 200]]);
  });
});

describe("the detail's values are bounded", () => {
  test("only [A-Za-z0-9._-] is kept, cut to 64 characters, and nothing left is `none`", () => {
    expect(diagnosticValue("MISS")).toBe("MISS");
    expect(diagnosticValue("a b=c\ndé")).toBe("abcd");
    expect(diagnosticValue("x".repeat(100))).toBe("x".repeat(HEAD_REFUSAL_FIELD_MAX));
    expect(diagnosticValue("  ")).toBe("none");
    expect(diagnosticValue(null)).toBe("none");
    expect(diagnosticValue(undefined)).toBe("none");
  });

  test("Code and RequestId are taken only from S3 error XML", () => {
    expect(
      s3ErrorFields(
        "<Error><Code>AccessDenied</Code><Message>Access Denied</Message><RequestId>R1</RequestId></Error>",
      ),
    ).toEqual({ code: "AccessDenied", requestId: "R1" });
    expect(s3ErrorFields("<Error><Code>Request Time Too Skewed</Code></Error>")).toEqual({
      code: "RequestTimeTooSkewed",
      requestId: "none",
    });
    expect(s3ErrorFields("<Code>NotAnError</Code><RequestId>R2</RequestId>")).toEqual({
      code: "none",
      requestId: "none",
    });
    expect(s3ErrorFields("")).toEqual({ code: "none", requestId: "none" });
  });
});
