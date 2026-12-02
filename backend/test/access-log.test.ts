/**
 * Secret-path redaction and the removed per-request logger (epic #2005 phase A5, #2010; ADR 0118, round 1
 * review; #2634): the Tapis webhook address carries a bearer token in its path, and the unsubscribe
 * address carries a signed token. `redactSecretPaths` takes the token out of any line that still prints a
 * path. Hono's per-request `logger()` lines were removed by #2634 (the invocation log records the same
 * request), and the entry point must not mount one again.
 *
 * Real Hono, the real middleware, the real console capture. MUTATIONS (each makes a test below fail):
 * return the line unchanged from `redactSecretPaths`; mount `accessLogger()` or Hono's own `logger()` in
 * `index.ts` again; stop redacting the path in the maintenance middleware's refusal line.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { redactSecretPaths } from "../src/middleware/access-log";
import { maintenanceMode } from "../src/middleware/maintenance";
import type { Bindings, Variables } from "../src/types/bindings";
import { logged } from "./helpers/logs";

const JOB = `job_${"a1".repeat(12)}`;
const TOKEN = "0123456789abcdef".repeat(4);
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

describe("redactSecretPaths", () => {
  test("keeps the job id and replaces the token, in an incoming and an outgoing line", () => {
    expect(redactSecretPaths(`<-- POST /webhooks/tapis/${JOB}/${TOKEN}`)).toBe(
      `<-- POST /webhooks/tapis/${JOB}/[redacted]`,
    );
    expect(redactSecretPaths(`--> POST /webhooks/tapis/${JOB}/${TOKEN} 200 5ms`)).toBe(
      `--> POST /webhooks/tapis/${JOB}/[redacted] 200 5ms`,
    );
  });

  test("a first segment that is not a job id is replaced too, and a prefix before the route is kept", () => {
    expect(redactSecretPaths(`<-- POST /webhooks/tapis/${TOKEN}`)).toBe(
      "<-- POST /webhooks/tapis/[redacted]/[redacted]",
    );
    expect(redactSecretPaths(`<-- POST /nemar/webhooks/tapis/${JOB}/${TOKEN}/extra`)).toBe(
      `<-- POST /nemar/webhooks/tapis/${JOB}/[redacted]`,
    );
  });

  test("the unsubscribe token is replaced, the route and its /info twin kept, at both mounts", () => {
    const token = `v1.7.news.42.${"A".repeat(43)}`;
    expect(redactSecretPaths(`<-- POST /mail/unsubscribe/${token}`)).toBe(
      "<-- POST /mail/unsubscribe/[redacted]",
    );
    expect(redactSecretPaths(`--> GET /nemar/mail/unsubscribe/${token}/info 200 4ms`)).toBe(
      "--> GET /nemar/mail/unsubscribe/[redacted]/info 200 4ms",
    );
    expect(redactSecretPaths(`<-- GET /mail/unsubscribe/${token}?x=1`)).toBe(
      "<-- GET /mail/unsubscribe/[redacted]?x=1",
    );
  });

  test("every other line is returned exactly as it came", () => {
    for (const line of [
      "<-- GET /datasets",
      "--> POST /webhooks/github 200 3ms",
      `<-- POST /compute/jobs/${JOB}/outputs`,
      "",
    ]) {
      expect(redactSecretPaths(line)).toBe(line);
    }
  });
});

describe("the maintenance refusal line", () => {
  function app() {
    const a = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    a.use("*", maintenanceMode);
    a.post("/webhooks/tapis/:jobId/:token", (c) => c.json({ ok: true }));
    a.get("/datasets", (c) => c.json({ datasets: [] }));
    return a;
  }
  const call = (a: ReturnType<typeof app>, path: string, method: string, mode?: string) =>
    a.fetch(
      new Request(`http://localhost${path}`, { method }),
      (mode === undefined ? {} : { MAINTENANCE_MODE: mode }) as unknown as Bindings,
    );

  test("an ordinary request writes no log line at all", async () => {
    const a = app();
    const lines = await logged(async () => {
      expect((await call(a, `/webhooks/tapis/${JOB}/${TOKEN}`, "POST")).status).toBe(200);
      expect((await call(a, "/datasets", "GET")).status).toBe(200);
    });
    expect(lines).toEqual([]);
  });

  test("the maintenance middleware's refusal line does not hold the token either (full mode refuses the route)", async () => {
    const a = app();
    const lines = await logged(async () => {
      expect((await call(a, `/webhooks/tapis/${JOB}/${TOKEN}`, "POST", "full")).status).toBe(503);
    });
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(lines.some((l) => l.startsWith("[maintenance] blocked POST /webhooks/tapis/"))).toBe(
      true,
    );
  });
});

describe("the entry point mounts no per-request logger (#2634)", () => {
  const source = readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8");
  const accessLogSource = readFileSync(
    join(import.meta.dir, "../src/middleware/access-log.ts"),
    "utf8",
  );

  test("`index.ts` imports neither `hono/logger` nor `accessLogger`, and calls no `logger(`", () => {
    expect(source).not.toMatch(/from "hono\/logger"/);
    expect(source).not.toContain("accessLogger");
    expect(source).not.toMatch(/(^|[^A-Za-z])logger\(/m);
  });

  test("`access-log.ts` no longer exports a logger or imports `hono/logger`", () => {
    expect(accessLogSource).not.toMatch(/from "hono\/logger"/);
    expect(accessLogSource).not.toMatch(/export function accessLogger/);
  });
});
