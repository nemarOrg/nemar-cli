/**
 * A read the CLI sends through `request()` waits out a transient 5xx (#1995): a 503 with
 * `Retry-After` is retried after that many seconds (capped at 30, at most twice), a bare 500, 502 or
 * 504 once after 2 seconds; a write is sent exactly once; the maintenance 503 is not retried; and a
 * caller's abort ends the wait at once.
 *
 * Driven against a loopback `Bun.serve` stand-in that counts requests, through the real `request()`.
 * The wait goes through `setTransientRetrySleepForTests`, so nothing sleeps on the wall clock.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  API_URL_OVERRIDE_ENV,
  request,
  setTransientRetrySleepForTests,
} from "../src/lib/api/client";
import { ApiError, MaintenanceError } from "../src/lib/api/errors";

type Answer = { status: number; body: unknown; headers?: Record<string, string> };

let script: Answer[] = [];
let received: { method: string; body: string }[] = [];
let waits: number[] = [];
let stderrLines: string[] = [];
let server: ReturnType<typeof Bun.serve> | undefined;
let previousApiUrl: string | undefined;
const originalStderrWrite = process.stderr.write.bind(process.stderr);

const OK: Answer = { status: 200, body: { ok: true } };
const UNAVAILABLE_10: Answer = {
  status: 503,
  headers: { "Retry-After": "10", "Cache-Control": "no-store" },
  body: {
    error: "Service Unavailable",
    message: "The database is briefly unavailable. Retry after 10 seconds.",
    retry_after: 10,
  },
};
const BARE_500: Answer = { status: 500, body: "Internal Server Error" };

beforeAll(() => {
  previousApiUrl = process.env[API_URL_OVERRIDE_ENV];
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      received.push({ method: req.method, body: await req.text() });
      const answer = script.shift() ?? OK;
      const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
      return new Response(text, {
        status: answer.status,
        headers: { "Content-Type": "application/json", ...answer.headers },
      });
    },
  });
  process.env[API_URL_OVERRIDE_ENV] = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server?.stop(true);
  if (previousApiUrl === undefined) Reflect.deleteProperty(process.env, API_URL_OVERRIDE_ENV);
  else process.env[API_URL_OVERRIDE_ENV] = previousApiUrl;
});

beforeEach(() => {
  script = [];
  received = [];
  waits = [];
  stderrLines = [];
  setTransientRetrySleepForTests(async (ms) => {
    waits.push(ms);
  });
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrLines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
});

afterEach(() => {
  process.stderr.write = originalStderrWrite;
  setTransientRetrySleepForTests(undefined);
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to reject");
}

describe("request() retries a transient 5xx on a read", () => {
  test("a GET answered 503 + Retry-After: 10 twice, then 200, resolves after two 10 s waits", async () => {
    script = [UNAVAILABLE_10, UNAVAILABLE_10, OK];
    const result = await request<{ ok: boolean }>("/admin/repulls/1/screens");
    expect(result).toEqual({ ok: true });
    expect(received.length).toBe(3);
    expect(waits).toEqual([10_000, 10_000]);
    expect(stderrLines).toEqual([
      "NEMAR answered 503; retrying in 10 s (1 of 2).\n",
      "NEMAR answered 503; retrying in 10 s (2 of 2).\n",
    ]);
  });

  test("a GET answered 503 + Retry-After: 10 three times rejects with the last 503", async () => {
    script = [UNAVAILABLE_10, UNAVAILABLE_10, UNAVAILABLE_10];
    const error = await rejection(request("/admin/repulls/1/screens"));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).not.toBeInstanceOf(MaintenanceError);
    expect((error as ApiError).statusCode).toBe(503);
    expect((error as ApiError).retryAfterSeconds).toBe(10);
    expect(received.length).toBe(3);
    expect(waits).toEqual([10_000, 10_000]);
  });

  test("a Retry-After of 600 is capped at 30 s", async () => {
    script = [{ ...UNAVAILABLE_10, headers: { "Retry-After": "600" } }, OK];
    await request("/datasets");
    expect(received.length).toBe(2);
    expect(waits).toEqual([30_000]);
  });

  test("a GET answered 500 then 200 resolves after one 2 s wait", async () => {
    script = [BARE_500, OK];
    const result = await request<{ ok: boolean }>("/admin/repulls/1/screens");
    expect(result).toEqual({ ok: true });
    expect(received.length).toBe(2);
    expect(waits).toEqual([2_000]);
    expect(stderrLines).toEqual(["NEMAR answered 500; retrying in 2 s (1 of 1).\n"]);
  });

  test("a GET answered 500 twice rejects with the 500 after two requests", async () => {
    script = [BARE_500, BARE_500];
    const error = await rejection(request("/admin/repulls/1/screens"));
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).statusCode).toBe(500);
    expect(received.length).toBe(2);
    expect(waits).toEqual([2_000]);
  });

  test("a 502, a 504 and a 503 without Retry-After are each retried once", async () => {
    for (const status of [502, 504, 503]) {
      script = [{ status, body: { error: "upstream" } }, OK];
      received = [];
      waits = [];
      await request("/datasets");
      expect(received.length).toBe(2);
      expect(waits).toEqual([2_000]);
    }
  });

  test("a HEAD is retried like a GET, and a lower-case get is a GET", async () => {
    script = [BARE_500, OK];
    await request("/datasets", { method: "get" });
    expect(received.length).toBe(2);
    script = [BARE_500, { status: 200, body: "" }];
    received = [];
    await request("/datasets", { method: "HEAD" }, false, undefined, "text");
    expect(received.map((r) => r.method)).toEqual(["HEAD", "HEAD"]);
  });

  test("a 4xx on a GET is not retried", async () => {
    script = [{ status: 404, body: { error: "Dataset not found" } }];
    const error = await rejection(request("/datasets/nm000000"));
    expect((error as ApiError).statusCode).toBe(404);
    expect(received.length).toBe(1);
    expect(waits).toEqual([]);
  });
});

describe("request() never retries a write", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
    for (const answer of [
      { ...UNAVAILABLE_10, headers: { "Retry-After": "1" } },
      BARE_500,
    ] satisfies Answer[]) {
      test(`${method} answered ${answer.status} is sent exactly once`, async () => {
        script = [answer, OK, OK];
        const error = await rejection(
          request("/datasets/nm099999/publish", { method, body: JSON.stringify({ n: 1 }) }),
        );
        expect((error as ApiError).statusCode).toBe(answer.status);
        expect(received.length).toBe(1);
        expect(waits).toEqual([]);
        expect(stderrLines).toEqual([]);
      });
    }
  }
});

describe("request() does not retry maintenance", () => {
  test("a maintenance 503 is sent once and rejects with MaintenanceError", async () => {
    script = [
      {
        status: 503,
        headers: { "Retry-After": "3600" },
        body: { error: "Service Unavailable", message: "freeze", mode: "read-only", eta: null },
      },
      OK,
    ];
    const error = await rejection(request("/datasets"));
    expect(error).toBeInstanceOf(MaintenanceError);
    expect(received.length).toBe(1);
    expect(waits).toEqual([]);
  });
});

describe("a caller's abort ends the wait", () => {
  test("an abort during the wait rejects and sends no further request", async () => {
    const controller = new AbortController();
    setTransientRetrySleepForTests(
      (ms, signal) =>
        new Promise((resolve) => {
          waits.push(ms);
          signal?.addEventListener("abort", () => resolve(), { once: true });
          setTimeout(() => controller.abort(new Error("canceled by the caller")), 0);
        }),
    );
    script = [UNAVAILABLE_10, OK];
    const error = await rejection(request("/datasets", { signal: controller.signal }));
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).statusCode).toBe(0);
    expect((error as ApiError).message).toBe("Request aborted while waiting to retry");
    expect(received.length).toBe(1);
    expect(waits).toEqual([10_000]);
  });

  test("the production wait honors the abort (a 30 s Retry-After ends at once)", async () => {
    setTransientRetrySleepForTests(undefined);
    const controller = new AbortController();
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrLines.push(String(chunk));
      setTimeout(() => controller.abort(), 0);
      return true;
    }) as typeof process.stderr.write;
    script = [{ ...UNAVAILABLE_10, headers: { "Retry-After": "30" } }, OK];
    // Without the abort this would wait 30 s and the test's 5 s timeout would fail it.
    const error = await rejection(request("/datasets", { signal: controller.signal }));
    expect((error as ApiError).statusCode).toBe(0);
    expect(received.length).toBe(1);
  });
});
