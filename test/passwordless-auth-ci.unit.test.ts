/**
 * The live passwordless suite (test/auth-passwordless.test.ts) cannot run here, so this file pins,
 * offline, the three things #1427 and #1318 changed about it:
 *
 * - a 429 from `/auth/code/request` fails with a message that names the 5-an-hour code budget,
 *   not a bare `Expected: 200 / Received: 429` that reads like an auth regression (#1427);
 * - every sign-in in the suite uses a `freshEmail()` address except the GitHub-handle test, which
 *   needs a stable row (#1427);
 * - the CI job runs on pushes to dev, after the dev Worker has deployed them, and not on pull
 *   requests, whose code is not on the dev Worker yet (#1318).
 *
 * CI TIER: unit-pure. It reads two files from disk and serves a loopback stand-in in-process.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { codeBudgetMessage, signInWithCode } from "./helpers/passwordless-sign-in";

const ROOT = new URL("../", import.meta.url).pathname;

describe("signInWithCode against a loopback stand-in", () => {
  let server: ReturnType<typeof Bun.serve>;
  let api: string;
  const seen: string[] = [];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        const body = (await req.json()) as { email: string; code?: string };
        seen.push(`${path} ${body.email} ${req.headers.get("Origin") ?? "-"}`);
        if (path === "/auth/code/request") {
          if (body.email.startsWith("spent")) {
            return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
          }
          return Response.json({ ok: true, masked_email: "x", dev_code: "123456" });
        }
        if (path === "/auth/code/verify" && body.code === "123456") {
          return Response.json(
            { user: { id: 1 } },
            { headers: { "Set-Cookie": "__Host-nemar_session=abc; Path=/; Secure; HttpOnly" } },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });
    api = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => server.stop(true));

  test("a 429 fails with the code budget named, not a bare status", async () => {
    const email = "spent@nemar.test";
    const err = await signInWithCode(email, { api, origin: "https://app.nemar.org" }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(codeBudgetMessage(email));
    expect((err as Error).message).toContain("5 codes an hour");
    expect((err as Error).message).toContain("not an auth regression");
  });

  test("a 200 code request and verify hand back the session cookie pair", async () => {
    const cookie = await signInWithCode("ok@nemar.test", {
      api,
      origin: "https://app.nemar.org",
      headers: { "X-Test-Bypass": "t" },
    });
    expect(cookie).toBe("__Host-nemar_session=abc");
    expect(seen).toContain("/auth/code/verify ok@nemar.test https://app.nemar.org");
  });
});

describe("the live suite signs in as a fresh address, except the handle test", () => {
  const source = readFileSync(`${ROOT}test/auth-passwordless.test.ts`, "utf8");
  const freshNames = new Set(
    [...source.matchAll(/const (\w+) = freshEmail\(/g)].map((m) => m[1] as string),
  );
  // Every call site of the suite's sign-in helper, the definition excluded.
  const signInArgs = [...source.matchAll(/(?<!function )\bsignIn\((\w+)\)/g)].map(
    (m) => m[1] as string,
  );

  test("there are sign-ins to check", () => {
    expect(signInArgs.length).toBeGreaterThan(3);
  });

  test("only HANDLE_EMAIL is not a freshEmail() address, and it signs in once", () => {
    const fixed = signInArgs.filter((name) => !freshNames.has(name));
    expect(fixed).toEqual(["HANDLE_EMAIL"]);
  });

  test("HANDLE_EMAIL lives in a block that holds the GitHub-handle test alone", () => {
    const start = source.indexOf('const HANDLE_EMAIL = "');
    expect(start).toBeGreaterThan(-1);
    const blockStart = source.lastIndexOf("describe.skipIf(", start);
    const blockEnd = source.indexOf("\ndescribe", start);
    const block = source.slice(blockStart, blockEnd === -1 ? undefined : blockEnd);
    const tests = [...block.matchAll(/\n {2}test\("([^"]+)"/g)].map((m) => m[1]);
    expect(tests).toEqual([
      "github handle: clear, then set a real handle via the live GitHub check",
    ]);
  });

  test("no code request goes to a literal address", () => {
    expect(source).not.toMatch(/requestCode\(\s*["'`]/);
    expect(source).not.toMatch(/signIn\(\s*["'`]/);
  });
});

describe("the passwordless-auth-test job runs on pushes to dev, after the deploy", () => {
  const workflow = parse(readFileSync(`${ROOT}.github/workflows/test.yml`, "utf8")) as {
    jobs: Record<string, { if?: string; steps: { name?: string; run?: string }[] }>;
  };
  const job = workflow.jobs["passwordless-auth-test"];
  const condition = (job?.if ?? "").replace(/\s+/g, " ").trim();

  test("its condition is the email filter on a push to dev, and nothing else", () => {
    expect(condition).toBe(
      "needs.changes.outputs.email == 'true' && github.event_name == 'push' && github.ref == 'refs/heads/dev'",
    );
  });

  test("it waits for the dev Worker to serve this push before the suite runs", () => {
    const names = job?.steps.map((s) => s.name ?? "") ?? [];
    const wait = names.indexOf("Wait for the dev Worker to deploy this push");
    const run = names.indexOf("Run passwordless auth tests");
    expect(wait).toBeGreaterThan(-1);
    expect(run).toBeGreaterThan(wait);
    expect(job?.steps[wait]?.run).toContain("nemar-api-dev.sccn-org.workers.dev/health");
  });
});
