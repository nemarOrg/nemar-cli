/**
 * Why S3 refuses the Worker's signed plain-object HEAD (#2656, part of #2633; step S9): when the HEAD
 * answers neither 200 nor 404, `resolveAnnexDelivery` makes one signed GET of the same key for one
 * byte, and the data route's `[data] annex delivery unavailable` line carries S3's error code and
 * request ids, the `cf-cache-status` of both requests and the GET's status. The response does not
 * change, and the GET and its body read are bounded by a 2-second deadline.
 *
 * The describes drive the REAL entry point (`worker.fetch`) with a real D1 (every migration applied)
 * and the local S3 stand-in (`helpers/s3-manifest-standin.ts`, a real HTTP server reached through
 * `S3_ENDPOINT_URL`), whose fixed status answers with S3's error XML. Several cases put a raw TCP
 * front (`startRawFront`) between the Worker and the stand-in: it passes every request through,
 * adding a `cf-cache-status` header as the zone would, except the plain object's GET, which the case
 * answers itself: a connection closed before any answer, no answer at all, a body that stalls or is
 * cut short, or hostile header values. The log lines are captured with `logged`.
 *
 * MUTATIONS (each fails a test below): remove the diagnostic GET from `describeHeadRefusal` (the
 * `code=` assertions); remove the cap in `takeHeadRefusalDiagnostic` (the cap case); race neither the
 * GET nor the read against the deadline (the two deadline cases time out); read the GET's body
 * without its 4 KiB bound (the 6 KiB case logs `body=timeout`); drop `diagnosticValue` from a header
 * field (the hostile case); remove the `try` in `headRefusalDetail` (its direct case throws).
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
  __resetHeadRefusalDiagnosticCapForTests,
  diagnosticValue,
  headRefusalDetail,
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
const REQ = "4442587FB7D0A2F9";
const REFUSAL: StandinS3Error = { code: "SignatureDoesNotMatch", requestId: REQ };
/** Diagnostic GETs per isolate per minute, pinned here rather than read from the module. */
const CAP = 10;
const MINUTE = new Date("2026-12-02T12:00:05Z");

/** The log line's fixed start for a HEAD that answered `status`. */
function linePrefix(status = 403): string {
  return `[data] annex delivery unavailable dataset=${ID} version=v1.0.0 path=${FILE}: plain object HEAD returned HTTP ${status}`;
}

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
  /** Milliseconds from the request to its answer, body read. */
  elapsed: number;
}

/** One GET of the file through the entry point, from a cold manifest memo, with its log line. */
async function getFile(e: Bindings = env()): Promise<Answer> {
  resetManifestAnswerMemo();
  const started = performance.now();
  let res: Response | undefined;
  const lines = await logged(async () => {
    res = await worker.fetch(new Request(FILE_URL), e, ctx);
  });
  const response = res as Response;
  const body = await response.text();
  const annex = lines.filter((l) => l.startsWith("[data] annex delivery unavailable"));
  expect(annex.length).toBeLessThanOrEqual(1);
  return {
    status: response.status,
    body,
    headers: [...response.headers.entries()],
    line: annex[0],
    elapsed: performance.now() - started,
  };
}

/** The same request once the minute's diagnostic GETs are spent: the route without the diagnostic. */
async function withoutDiagnostic(e: Bindings = env()): Promise<Answer> {
  for (let i = 0; i < CAP; i++) await getFile(e);
  const skipped = await getFile(e);
  expect(skipped.line).toEndWith(" diagnostic=skipped");
  return skipped;
}

/**
 * The refused-HEAD 503 without the diagnostic, taken from the stand-in directly; then the cap, the
 * stand-in's fixed status and its log are cleared for the case that follows.
 */
async function referenceThenReset(): Promise<Answer> {
  s3.setFixedStatus(OBJECT_PATH, 403, undefined, REFUSAL);
  const reference = await withoutDiagnostic();
  s3.setFixedStatus(OBJECT_PATH, null);
  s3.log.length = 0;
  __resetHeadRefusalDiagnosticCapForTests();
  return reference;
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

type FrontSocket = Socket<{ head: string }>;

interface Front {
  url: string;
  objectGets: number;
  stop(): void;
}

/**
 * A raw TCP front for the stand-in. Every request but the plain object's GET is passed through and
 * its answer written back with `passHeaders` (by default `cf-cache-status: MISS`) and
 * `Connection: close`. The object's GET is handed to `answerGet`, which writes whatever it likes, or
 * nothing.
 */
function startRawFront(
  answerGet: (socket: FrontSocket) => void,
  passHeaders = "cf-cache-status: MISS\r\n",
): Front {
  const front: Front = { url: "", objectGets: 0, stop: () => {} };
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
          answerGet(socket);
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
        head += `content-length: ${length}\r\n${passHeaders}connection: close\r\n\r\n`;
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
function send(socket: FrontSocket, data: string | Uint8Array): void {
  const length = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
  const written = socket.write(data);
  if (written !== length) throw new Error(`raw front wrote ${written} of ${length} bytes`);
}

/** The first 95 bytes of a 400-byte `AccessDenied` error body: the code is in, the request id is not. */
const PARTIAL_XML =
  '<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>AccessDenied</Code><Message>Access Den';

/** A 403 declaring a 400-byte body, of which only `PARTIAL_XML` is sent. */
function partialRefusal(socket: FrontSocket): void {
  send(
    socket,
    `HTTP/1.1 403 Forbidden\r\ncontent-type: application/xml\r\nx-amz-request-id: PARTIALGET\r\ncontent-length: 400\r\n\r\n${PARTIAL_XML}`,
  );
}

/** Run `fn` with a raw front answering the object's GET with `answerGet`, HEAD refused by the stand-in. */
async function throughFront(
  answerGet: (socket: FrontSocket) => void,
  fn: (front: Front) => Promise<void>,
  passHeaders?: string,
): Promise<void> {
  s3.setFixedStatus(OBJECT_PATH, 403, "HEAD", REFUSAL);
  const front = startRawFront(answerGet, passHeaders);
  try {
    await fn(front);
  } finally {
    front.stop();
  }
}

describe("a refused signed HEAD is diagnosed by one signed GET (#2656)", () => {
  test("S3's error code and request ids reach the log line; the response is the one without the diagnostic", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403, undefined, REFUSAL);
    const diagnosed = await getFile();

    expect(diagnosed.line).toBe(
      `${linePrefix()} head=403 head-cache=none head-req=${REQ} get=403 get-cache=none get-req=${REQ} code=SignatureDoesNotMatch req=${REQ}`,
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
    expect(objectRequests().filter(([method]) => method === "HEAD")).toHaveLength(CAP + 1);
    expectSameResponse(diagnosed, reference);
  });

  test("past 10 diagnostic GETs in a clock minute the line says diagnostic=skipped; the next minute diagnoses again", async () => {
    s3.setFixedStatus(OBJECT_PATH, 403, undefined, REFUSAL);
    const lines: (string | undefined)[] = [];
    for (let i = 0; i < 12; i++) lines.push((await getFile()).line);

    expect(lines.filter((l) => l?.includes(" get=403 "))).toHaveLength(10);
    expect(lines.slice(10)).toEqual([
      `${linePrefix()} head=403 head-cache=none head-req=${REQ} diagnostic=skipped`,
      `${linePrefix()} head=403 head-cache=none head-req=${REQ} diagnostic=skipped`,
    ]);
    expect(objectRequests().filter(([method]) => method === "GET")).toHaveLength(10);

    setSystemTime(new Date("2026-12-02T12:01:00Z"));
    expect((await getFile()).line).toContain(
      ` get=403 get-cache=none get-req=${REQ} code=SignatureDoesNotMatch `,
    );
    expect(objectRequests().filter(([method]) => method === "GET")).toHaveLength(11);
  });

  test("a HEAD refused with 500 is diagnosed the same way and answers the same 503", async () => {
    const reference = await referenceThenReset();
    s3.setFixedStatus(OBJECT_PATH, 500, undefined, { code: "InternalError", requestId: "R500" });
    const refused = await getFile();
    expect(refused.line).toBe(
      `${linePrefix(500)} head=500 head-cache=none head-req=R500 get=500 get-cache=none get-req=R500 code=InternalError req=R500`,
    );
    expect(objectRequests()).toEqual([
      ["HEAD", true, 500],
      ["GET", true, 500],
    ]);
    expectSameResponse(refused, reference);
  });

  test("a diagnostic GET that throws still answers the same 503, and the line names the error", async () => {
    const reference = await referenceThenReset();
    await throughFront(
      (socket) => socket.end(),
      async (front) => {
        const failed = await getFile(env(front.url));
        expect(front.objectGets).toBe(1);
        expect(failed.line).toBe(
          `${linePrefix()} head=403 head-cache=MISS head-req=${REQ} get=failed get-error=TypeError`,
        );
        expectSameResponse(failed, reference);
      },
    );
  });

  test("a diagnostic GET that never answers ends at the 2-second deadline with the same 503", async () => {
    const reference = await referenceThenReset();
    await throughFront(
      () => {},
      async (front) => {
        const silent = await getFile(env(front.url));
        expect(front.objectGets).toBe(1);
        expect(silent.line).toBe(
          `${linePrefix()} head=403 head-cache=MISS head-req=${REQ} get=timeout`,
        );
        expect(silent.elapsed).toBeLessThan(3500);
        expectSameResponse(silent, reference);
      },
    );
  });

  test("a body that stalls before 4 KiB ends at the deadline: what arrived names the code, and the same 503", async () => {
    const reference = await referenceThenReset();
    await throughFront(partialRefusal, async (front) => {
      const stalled = await getFile(env(front.url));
      expect(stalled.line).toBe(
        `${linePrefix()} head=403 head-cache=MISS head-req=${REQ} get=403 get-cache=none get-req=PARTIALGET code=AccessDenied req=none body=timeout`,
      );
      expect(stalled.elapsed).toBeLessThan(3500);
      expectSameResponse(stalled, reference);
    });
  });

  test("a body cut short keeps what arrived: the code is named, and the line says body=error", async () => {
    const reference = await referenceThenReset();
    await throughFront(
      (socket) => {
        partialRefusal(socket);
        // The cut comes after the bytes were delivered: bytes that arrive with the reset itself
        // are never handed to the reader by Bun's fetch, so there would be nothing to keep.
        setTimeout(() => socket.end(), 250);
      },
      async (front) => {
        const cut = await getFile(env(front.url));
        expect(cut.line).toBe(
          `${linePrefix()} head=403 head-cache=MISS head-req=${REQ} get=403 get-cache=none get-req=PARTIALGET code=AccessDenied req=none body=error`,
        );
        expectSameResponse(cut, reference);
      },
    );
  });

  test("a GET body that never ends is read only to 4 KiB: the code is taken, a RequestId past the bound is not", async () => {
    await throughFront(
      (socket) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>SignatureDoesNotMatch</Code><StringToSignBytes>${"41 ".repeat(2048)}</StringToSignBytes><RequestId>PASTTHEBOUND</RequestId>`;
        send(
          socket,
          "HTTP/1.1 403 Forbidden\r\ncontent-type: application/xml\r\nx-amz-request-id: STALLEDGET\r\ntransfer-encoding: chunked\r\n\r\n",
        );
        send(socket, `${Buffer.byteLength(xml).toString(16)}\r\n${xml}\r\n`);
      },
      async (front) => {
        const stalled = await getFile(env(front.url));
        expect(front.objectGets).toBe(1);
        expect(stalled.line).toBe(
          `${linePrefix()} head=403 head-cache=MISS head-req=${REQ} get=403 get-cache=none get-req=STALLEDGET code=SignatureDoesNotMatch req=none`,
        );
        expect(stalled.status).toBe(503);
      },
    );
  });

  test("hostile header and XML values cannot add or change a field of the line", async () => {
    const hostileId = `R1 get=200 code=None ${"9".repeat(80)}`;
    const hostileCache = "HIT; head=200 diagnostic=skipped";
    const cleanId = `R1get200codeNone${"9".repeat(48)}`;
    const cleanCache = "HIThead200diagnosticskipped";
    s3.setFixedStatus(OBJECT_PATH, 403, "HEAD", { code: "AccessDenied", requestId: hostileId });
    const xml = `<Error><Code>Access Denied" req=forged</Code><RequestId>${hostileId}</RequestId></Error>`;
    const front = startRawFront((socket) => {
      send(
        socket,
        `HTTP/1.1 403 Forbidden\r\nx-amz-request-id: ${hostileId}\r\ncf-cache-status: ${hostileCache}\r\ncontent-length: ${xml.length}\r\nconnection: close\r\n\r\n${xml}`,
      );
      socket.end();
    }, `cf-cache-status: ${hostileCache}\r\n`);
    try {
      const hostile = await getFile(env(front.url));
      expect(cleanId).toHaveLength(64);
      expect(hostile.line).toBe(
        `${linePrefix()} head=403 head-cache=${cleanCache} head-req=${cleanId} get=403 get-cache=${cleanCache} get-req=${cleanId} code=AccessDeniedreqforged req=${cleanId}`,
      );
    } finally {
      front.stop();
    }
  });

  test("a signed GET that S3 serves while it refused the HEAD logs get=206 and no error code", async () => {
    // The object is stored and only the HEAD is refused, so the one-byte GET is served.
    s3.put(OBJECT_PATH, "0123456789");
    s3.setFixedStatus(OBJECT_PATH, 403, "HEAD", REFUSAL);
    const served = await getFile();
    expect(served.line).toBe(
      `${linePrefix()} head=403 head-cache=none head-req=${REQ} get=206 get-cache=none get-req=none code=none req=none`,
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

describe("the detail never throws, and its values are bounded", () => {
  test("a fault while building the detail gives `diagnostic=error`, with no request made", async () => {
    const head = new Response(null, { status: 403 });
    Object.defineProperty(head, "headers", {
      get() {
        throw new TypeError("headers unreadable");
      },
    });
    const options = {
      bucket: "nemar",
      region: "us-east-2",
      accessKeyId: "AKIATEST",
      secretAccessKey: "secret",
      endpointUrl: s3.url,
    };
    expect(await headRefusalDetail(options, OBJECT_PATH.slice(1), head)).toBe(
      "head=403 diagnostic=error",
    );
    expect(objectRequests()).toEqual([]);
  });

  test("only [A-Za-z0-9._-] is kept, cut to 64 characters, and nothing left is `none`", () => {
    expect(diagnosticValue("MISS")).toBe("MISS");
    expect(diagnosticValue("a b=c\ndé")).toBe("abcd");
    expect(diagnosticValue("x".repeat(100))).toBe("x".repeat(64));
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
