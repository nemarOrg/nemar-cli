/**
 * What the move to zod 4 (issue #1316) could change on the wire, held where it was under zod 3.
 *
 * CI TIER: unit-pure. Hono's in-process dispatch and one loopback stand-in; no process is spawned.
 *
 * - zod 4 makes a record keyed by an enum exhaustive: every key of the enum is required. The job
 *   environment and the reconcile answer's `states` hold a subset, so both are partial records, and
 *   a subset still parses.
 * - zod 4 keeps a `ZodError`'s `issues` off its enumerable properties, so the body
 *   `@hono/zod-validator` derives from a failed parse would lose them. The shared validator
 *   (`backend/src/middleware/validator.ts`) writes the 400 body out, and the command-line client
 *   still names the field at fault from it.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { collaboratorReconcileResponseSchema } from "../../shared/contract/collaborators";
import { JOB_ENV_ALLOWLIST, computeJobEnvSchema } from "../../shared/contract/compute";
import { API_URL_OVERRIDE_ENV, request } from "../../src/lib/api/client";
import { ApiError } from "../../src/lib/api/errors";
import { zValidator } from "../src/middleware/validator";
import { authDeviceRoutes } from "../src/routes/auth-device";
import type { Bindings, Variables } from "../src/types/bindings";

describe("enum-keyed records accept a subset of their keys", () => {
  test("a job environment holding one allowlisted name parses", () => {
    const env = { [JOB_ENV_ALLOWLIST[0]]: "4" };
    expect(computeJobEnvSchema.parse(env)).toEqual(env);
    expect(computeJobEnvSchema.parse({})).toEqual({});
  });

  test("a job environment still refuses a name outside the allowlist", () => {
    expect(computeJobEnvSchema.safeParse({ PATH: "/bin" }).success).toBe(false);
  });

  test("the reconcile answer's states parse with one state counted", () => {
    const states = collaboratorReconcileResponseSchema.shape.states;
    expect(states.parse({ pending: 2 })).toEqual({ pending: 2 });
    expect(states.safeParse({ unheard_of: 1 }).success).toBe(false);
  });
});

/** POST a JSON body to the real device-token route, which validates before it reads anything. */
async function postDeviceToken(body: unknown): Promise<Response> {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/auth", authDeviceRoutes);
  return app.request(
    "/auth/device/token",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    {} as Bindings,
  );
}

type FailureBody = {
  success: boolean;
  error: { name: string; issues: Array<{ path: unknown[]; message: string; code: string }> };
};

describe("a validated route answers a bad body with the issues", () => {
  test("POST /auth/device/token with a short device_code answers 400 with error.issues", async () => {
    const res = await postDeviceToken({ device_code: "short" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as FailureBody;
    expect(body.success).toBe(false);
    expect(body.error.name).toBe("ZodError");
    expect(Array.isArray(body.error.issues)).toBe(true);
    expect(body.error.issues.length).toBeGreaterThan(0);
    expect(body.error.issues[0].path).toEqual(["device_code"]);
    expect(body.error.issues[0].code).toBe("too_small");
  });

  test("a route's own hook answers first, and one that answers nothing falls through to the issues", async () => {
    const app = new Hono();
    const schema = z.object({ n: z.number() });
    app.post(
      "/worded",
      zValidator("json", schema, (result, c) => {
        if (!result.success) return c.json({ error: "worded by the route" }, 422);
      }),
      (c) => c.json({ ok: true }),
    );
    app.post(
      "/silent",
      zValidator("json", schema, () => undefined),
      (c) => c.json({ ok: true }),
    );
    const send = (path: string, body: unknown) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    const worded = await send("/worded", { n: "x" });
    expect(worded.status).toBe(422);
    expect(await worded.json()).toEqual({ error: "worded by the route" });

    const silent = await send("/silent", { n: "x" });
    expect(silent.status).toBe(400);
    expect(((await silent.json()) as FailureBody).error.issues[0].path).toEqual(["n"]);

    const fine = await send("/silent", { n: 1 });
    expect(fine.status).toBe(200);
  });
});

describe("the command-line client reads the route's 400 body", () => {
  let served: unknown;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let previousApiUrl: string | undefined;
  let previousConfigDir: string | undefined;
  // An empty configuration of its own, so no key of the person running the test is read or sent.
  const configDir = mkdtempSync(join(tmpdir(), "zod4-wire-"));

  beforeAll(() => {
    previousApiUrl = process.env[API_URL_OVERRIDE_ENV];
    previousConfigDir = process.env.NEMAR_CONFIG_DIR;
    process.env.NEMAR_CONFIG_DIR = configDir;
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json(served, { status: 400 }),
    });
    process.env[API_URL_OVERRIDE_ENV] = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server?.stop(true);
    if (previousApiUrl === undefined) Reflect.deleteProperty(process.env, API_URL_OVERRIDE_ENV);
    else process.env[API_URL_OVERRIDE_ENV] = previousApiUrl;
    if (previousConfigDir === undefined) Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
    else process.env.NEMAR_CONFIG_DIR = previousConfigDir;
    rmSync(configDir, { recursive: true, force: true });
  });

  test("the message names the field and zod's message, never [object Object]", async () => {
    const res = await postDeviceToken({ device_code: "short" });
    served = await res.json();
    const issue = (served as FailureBody).error.issues[0];
    let caught: unknown;
    try {
      await request("/auth/device/token", { method: "POST", body: "{}" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const err = caught as ApiError;
    expect(err.statusCode).toBe(400);
    expect(err.message).toContain(`device_code: ${issue.message}`);
    expect(err.message).not.toContain("[object Object]");
  });
});
