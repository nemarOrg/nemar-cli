/** CI TIER: unit-pure. The daily cron uses migrated SQLite and a loopback GitHub API. */

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { UPSERT_CREDENTIAL_STATE_SQL } from "../src/routes/callbacks/heartbeat";
import {
  __seedInstallationTokenCacheForTests,
  invalidateInstallationToken,
} from "../src/services/github-auth";
import { type CredentialStateRow, ledgerTime } from "../src/services/heartbeat";
import { runHeartbeatCheckCron } from "../src/services/heartbeat-check";
import { HEARTBEAT_REGISTRY } from "../src/services/heartbeat-registry";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";

const api = globalThis as { NEMAR_GITHUB_API_URL?: string };
const now = new Date("2026-12-04T12:00:00Z");
const tomorrow = new Date("2026-12-05T12:00:00Z");
const dayMs = 86_400_000;
const pat = "synthetic-worker-pat-value";
const installationToken = "synthetic-installation-token";
const installationId = 216061;
const mintPath = `/app/installations/${installationId}/access_tokens`;
const trackerPath = "/repos/nemarDatasets/.github/issues";
const registry = HEARTBEAT_REGISTRY.filter((entry) => entry.id === "credential-probe");

let server: ReturnType<typeof Bun.serve>;
let db: Database;
let previousApi: string | undefined;
let originalFetch: typeof fetch;
let rejectedOutsideLoopback: boolean;
let rateLimit: Response;
let mint: ((req: Request) => Response) | undefined;
let tracker: { number: number; title: string; state: "open"; body: string } | undefined;
let issueBodies: string[];

beforeEach(() => {
  db = freshDb();
  previousApi = api.NEMAR_GITHUB_API_URL;
  originalFetch = globalThis.fetch;
  rejectedOutsideLoopback = false;
  rateLimit = new Response(null);
  mint = undefined;
  tracker = undefined;
  issueBodies = [];
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/rate_limit" && req.method === "GET") {
        if (req.headers.get("Authorization") !== `Bearer ${pat}`) {
          return new Response(null, { status: 403 });
        }
        return rateLimit.clone();
      }
      if (path === mintPath && req.method === "POST" && mint) return mint(req);
      if (path.includes("/actions/workflows/")) {
        if (!path.endsWith("/runs")) return Response.json({ state: "active" });
        return Response.json({
          workflow_runs: [
            {
              conclusion: "success",
              created_at: "2026-12-04T12:00:00Z",
              updated_at: "2026-12-04T12:00:00Z",
              html_url: "https://github.com/nemarOrg/nemar-cli/actions/runs/42",
            },
          ],
        });
      }
      if (path.endsWith("/actions/runs")) return Response.json({ workflow_runs: [] });
      if (path === trackerPath && req.method === "GET") {
        return Response.json(tracker ? [tracker] : []);
      }
      if (path === trackerPath || path.startsWith(`${trackerPath}/`)) {
        const data = (await req.json()) as { title?: string; body?: string };
        if (data.body) issueBodies.push(data.body);
        if (req.method === "POST" && path === trackerPath && data.title && data.body) {
          tracker = { number: 1, state: "open", title: data.title, body: data.body };
        }
        if (req.method === "PATCH" && tracker && data.body) tracker.body = data.body;
        return new Response(null, { status: 201 });
      }
      return new Response(null, { status: 404 });
    },
  });
  api.NEMAR_GITHUB_API_URL = server.url.origin;
  // Real requests within the fixture. A missing base override cannot send a synthetic secret out.
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (new URL(input instanceof Request ? input.url : input).origin === server.url.origin) {
        return originalFetch(input, init);
      }
      rejectedOutsideLoopback = true;
      return Promise.reject(new Error("Test network is restricted to loopback"));
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (previousApi === undefined) delete api.NEMAR_GITHUB_API_URL;
  else api.NEMAR_GITHUB_API_URL = previousApi;
  invalidateInstallationToken(installationId);
  server.stop(true);
  db.close();
  expect(rejectedOutsideLoopback).toBe(false);
});

function workerEnv(overrides: Partial<Bindings> = {}): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "production",
    GITHUB_ADMIN_PAT: pat,
    ...overrides,
  } as Bindings;
}

function row(label: string): CredentialStateRow | null {
  return db
    .query<CredentialStateRow, [string]>("SELECT * FROM credential_states WHERE label = ?")
    .get(label);
}

function expiryHeader(expiry: Date): string {
  return `${ledgerTime(expiry)} UTC`;
}

function respondWithExpiry(days: number): Date {
  const expiry = new Date(now.getTime() + days * dayMs);
  rateLimit = new Response(null, {
    headers: { "github-authentication-token-expiration": expiryHeader(expiry) },
  });
  return expiry;
}

async function check(at = now, env = workerEnv()) {
  const lines = await logged(async () => {
    const result = await runHeartbeatCheckCron(env, at, registry);
    if (!result || typeof result === "symbol") throw new Error("Expected a claimed check");
    console.log(result.line);
  });
  const artifacts = JSON.stringify([
    lines,
    db.query("SELECT * FROM credential_states").all(),
    issueBodies,
  ]);
  expect(artifacts.includes(pat) || artifacts.includes(installationToken)).toBe(false);
}

describe("credentials in the daily heartbeat check", () => {
  test.each([
    [45, "ok"],
    [31, "ok"],
    [30, "expiring"],
    [20, "expiring"],
    [10, "expiring"],
    [-1, "expired"],
  ] as const)("PAT expiry %i days out records %s", async (days, state) => {
    const expiry = respondWithExpiry(days);
    await check();
    expect(row("GITHUB_ADMIN_PAT")).toEqual({
      label: "GITHUB_ADMIN_PAT",
      source: "worker",
      state,
      expires_at: ledgerTime(expiry),
      checked_at: ledgerTime(now),
    });
    if (state === "ok") expect(issueBodies).toEqual([]);
    else expect(tracker?.body).toContain(`\`GITHUB_ADMIN_PAT\` is ${state}`);
  });

  test("a successful PAT read without an expiry records no_expiry; an unconfigured App is absent", async () => {
    await check();
    expect(row("GITHUB_ADMIN_PAT")).toMatchObject({ state: "no_expiry", expires_at: null });
    expect(row("github-app")).toBeNull();
    expect(issueBodies).toEqual([]);
  });

  test("a refused PAT records rejected without reading the response body", async () => {
    rateLimit = new Response(pat, { status: 401 });
    await check();
    expect(row("GITHUB_ADMIN_PAT")).toMatchObject({ state: "rejected", expires_at: null });
    expect(tracker?.body).toContain("`GITHUB_ADMIN_PAT` is rejected");
  });

  test.each([503, 403, 200])(
    "an unreadable PAT (HTTP %i) preserves a previous row byte-for-byte and reports unknown",
    async (status) => {
      respondWithExpiry(45);
      await check();
      const before = JSON.stringify(row("GITHUB_ADMIN_PAT"));
      expect(row("GITHUB_ADMIN_PAT")?.state).toBe("ok");
      rateLimit = new Response(pat, {
        status,
        headers: { "github-authentication-token-expiration": pat },
      });
      await check(tomorrow);
      expect(JSON.stringify(row("GITHUB_ADMIN_PAT"))).toBe(before);
      expect(tracker?.body).toContain("`GITHUB_ADMIN_PAT` credential could not be checked");
    },
  );

  test("CI observations are current through three days and unknown after that", async () => {
    const insert = db.query(UPSERT_CREDENTIAL_STATE_SQL);
    const stale = ledgerTime(new Date(now.getTime() - 4 * dayMs));
    insert.run("GH_TOKEN", "ci", "ok", null, stale);
    insert.run("AUTO_TAG_PAT", "ci", "ok", null, ledgerTime(new Date(now.getTime() - 3 * dayMs)));
    insert.run("DOCS_READ_TOKEN", "ci", "rejected", null, ledgerTime(now));
    await check();
    expect(tracker?.body).toContain("`GH_TOKEN` credential could not be checked");
    expect(tracker?.body).toContain("`DOCS_READ_TOKEN` is rejected");
    expect(tracker?.body).not.toContain("AUTO_TAG_PAT");
    expect(row("GH_TOKEN")).toMatchObject({ state: "ok", checked_at: stale });
  });

  test.each([201, 401, 503])(
    "probes the App key with a fresh signed mint (HTTP %i)",
    async (status) => {
      const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      // B4's Actions pull can reuse a cached installation token. B6 must perform its own mint.
      __seedInstallationTokenCacheForTests(installationId, installationToken, Date.UTC(2099, 0, 1));
      let verifiedMint = false;
      mint = (req) => {
        const jwt = req.headers.get("Authorization")?.replace(/^Bearer /, "");
        const [header, payload, signature] = jwt?.split(".") ?? [];
        verifiedMint = Boolean(
          header &&
            payload &&
            signature &&
            verify(
              "RSA-SHA256",
              Buffer.from(`${header}.${payload}`),
              publicKey,
              Buffer.from(signature, "base64url"),
            ),
        );
        if (status !== 201) return new Response(jwt, { status });
        return Response.json(
          { token: installationToken, expires_at: "2099-01-01T00:00:00Z" },
          { status },
        );
      };
      await check(
        now,
        workerEnv({
          GITHUB_APP_ID: "2160",
          GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
          GITHUB_APP_INSTALLATION_ID_NEMAR_DATASETS: String(installationId),
        }),
      );
      expect(verifiedMint).toBe(true);
      if (status === 503) {
        expect(row("github-app")).toBeNull();
        expect(tracker?.body).toContain("`github-app` credential could not be checked");
      } else {
        expect(row("github-app")).toMatchObject({
          state: status === 201 ? "no_expiry" : "rejected",
          expires_at: null,
        });
        if (status === 401) expect(tracker?.body).toContain("`github-app` is rejected");
        else expect(issueBodies).toEqual([]);
      }
    },
  );
});
