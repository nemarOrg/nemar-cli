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
import { HEARTBEAT_REGISTRY, credentialLabelsFor } from "../src/services/heartbeat-registry";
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
let tracker: { number: number; title: string; state: "open" | "closed"; body: string } | undefined;
let issueBodies: string[];
let issueWrites: { method: string; path: string; state?: "closed" }[];
let comments: string[];
let workflowRunAt: Date;

beforeEach(() => {
  db = freshDb();
  previousApi = api.NEMAR_GITHUB_API_URL;
  originalFetch = globalThis.fetch;
  rejectedOutsideLoopback = false;
  rateLimit = new Response(null);
  mint = undefined;
  tracker = undefined;
  issueBodies = [];
  issueWrites = [];
  comments = [];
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
              created_at: workflowRunAt.toISOString().replace(".000Z", "Z"),
              updated_at: workflowRunAt.toISOString().replace(".000Z", "Z"),
              html_url: "https://github.com/nemarOrg/nemar-cli/actions/runs/42",
            },
          ],
        });
      }
      if (path.endsWith("/actions/runs")) return Response.json({ workflow_runs: [] });
      if (path === trackerPath && req.method === "GET") {
        return Response.json(tracker?.state === "open" ? [tracker] : []);
      }
      if (path === trackerPath || path.startsWith(`${trackerPath}/`)) {
        const data = (await req.json()) as { title?: string; body?: string; state?: "closed" };
        issueWrites.push({ method: req.method, path, state: data.state });
        if (data.body) issueBodies.push(data.body);
        if (req.method === "POST" && path === trackerPath && data.title && data.body) {
          tracker = { number: 1, state: "open", title: data.title, body: data.body };
        }
        if (req.method === "PATCH" && tracker && data.body) tracker.body = data.body;
        if (req.method === "PATCH" && tracker && data.state) tracker.state = data.state;
        if (req.method === "POST" && path === `${trackerPath}/1/comments` && data.body) {
          comments.push(data.body);
        }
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

function seedHealthyCiCredentials() {
  const insert = db.query(UPSERT_CREDENTIAL_STATE_SQL);
  for (const label of credentialLabelsFor("ci:nemar-cli")) {
    insert.run(label, "ci", "no_expiry", null, ledgerTime(now));
  }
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
  workflowRunAt = at;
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
  return lines;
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
    seedHealthyCiCredentials();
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
    else expect(tracker?.body).toContain(`- ${state}: 1`);
  });

  test("a successful PAT read without an expiry records no_expiry; an unconfigured App is absent", async () => {
    seedHealthyCiCredentials();
    await check();
    expect(row("GITHUB_ADMIN_PAT")).toMatchObject({ state: "no_expiry", expires_at: null });
    expect(row("github-app")).toBeNull();
    expect(issueBodies).toEqual([]);
  });

  test("a refused PAT records rejected without reading the response body", async () => {
    seedHealthyCiCredentials();
    rateLimit = new Response(pat, { status: 401 });
    await check();
    expect(row("GITHUB_ADMIN_PAT")).toMatchObject({ state: "rejected", expires_at: null });
    expect(tracker?.body).toContain("- rejected: 1");
  });

  test.each([503, 403, 200])(
    "an unreadable PAT (HTTP %i) preserves a previous row byte-for-byte and reports unknown",
    async (status) => {
      seedHealthyCiCredentials();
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
      expect(tracker?.body).toContain("- unknown: 1 (could not be checked)");
    },
  );

  test("an empty credential ledger reports all three registered CI credentials as unknown", async () => {
    expect(db.query("SELECT * FROM credential_states").all()).toEqual([]);
    respondWithExpiry(45);

    await check();

    expect(row("GITHUB_ADMIN_PAT")?.state).toBe("ok");
    expect(row("github-app")).toBeNull();
    expect(tracker?.body ?? "").toContain(
      "- unknown: 3 (could not be checked)\n\n<!-- heartbeat-problems: credential:unknown:3 -->",
    );
    expect(db.query("SELECT * FROM credential_states WHERE source = 'ci'").all()).toEqual([]);

    db.query(UPSERT_CREDENTIAL_STATE_SQL).run("GH_TOKEN", "ci", "ok", null, ledgerTime(tomorrow));
    await check(tomorrow);
    expect(tracker?.body).toContain(
      "- unknown: 2 (could not be checked)\n\n<!-- heartbeat-problems: credential:unknown:2 -->",
    );
  });

  test("CI observations are current through three days and unknown after that", async () => {
    const insert = db.query(UPSERT_CREDENTIAL_STATE_SQL);
    const stale = ledgerTime(new Date(now.getTime() - 4 * dayMs));
    insert.run("GH_TOKEN", "ci", "ok", null, stale);
    insert.run("AUTO_TAG_PAT", "ci", "ok", null, ledgerTime(new Date(now.getTime() - 3 * dayMs)));
    insert.run("DOCS_READ_TOKEN", "ci", "rejected", null, ledgerTime(now));
    await check();
    expect(tracker?.body).toContain("- unknown: 1 (could not be checked)");
    expect(tracker?.body).toContain("- rejected: 1");
    expect(tracker?.body).toContain("- ok: 1");
    expect(row("GH_TOKEN")).toMatchObject({ state: "ok", checked_at: stale });
  });

  test.each([201, 401, 503])(
    "probes the App key with a fresh signed mint (HTTP %i)",
    async (status) => {
      seedHealthyCiCredentials();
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
        expect(tracker?.body).toContain("- unknown: 1 (could not be checked)");
      } else {
        expect(row("github-app")).toMatchObject({
          state: status === 201 ? "no_expiry" : "rejected",
          expires_at: null,
        });
        if (status === 401) expect(tracker?.body).toContain("- rejected: 1");
        else expect(issueBodies).toEqual([]);
      }
    },
  );
});

describe("public credential counts", () => {
  test("issue creation publishes fixed counts in the body and marker without credential details", async () => {
    const insert = db.query(UPSERT_CREDENTIAL_STATE_SQL);
    const soon = respondWithExpiry(20);
    const expiredAt = "2026-11-28 15:34:12";
    const checkedAt = "2026-12-03 09:21:17";
    const staleAt = "2026-11-30 10:51:12";
    insert.run("GH_TOKEN", "ci", "expired", expiredAt, checkedAt);
    insert.run("AUTO_TAG_PAT", "ci", "ok", null, staleAt);
    insert.run("DOCS_READ_TOKEN", "ci", "rejected", null, checkedAt);
    insert.run("github-app", "worker", "expired", expiredAt, checkedAt);
    insert.run("host-fixture", "host", "expired", expiredAt, checkedAt);

    const lines = await check();
    expect(lines).toContain(
      "[heartbeat-check] late=0 failing=0 unreadable=0 over_threshold=0 credential_problems=4 issue=created",
    );
    expect(issueWrites).toEqual([{ method: "POST", path: trackerPath, state: undefined }]);
    const published = issueBodies.join("\n");
    for (const privateField of [
      "GITHUB_ADMIN_PAT",
      "GH_TOKEN",
      "AUTO_TAG_PAT",
      "DOCS_READ_TOKEN",
      "github-app",
      "host-fixture",
      ledgerTime(soon),
      expiredAt,
      checkedAt,
      staleAt,
    ]) {
      expect(published.includes(privateField)).toBe(false);
    }
    expect(/\b(?:worker|ci|host)\b/.test(published)).toBe(false);
    expect(published.split("### Credentials\n\n")[1]).toBe(
      "- ok: 0\n- no_expiry: 0\n- expiring: 1\n- expired: 1\n- rejected: 1\n- unknown: 1 (could not be checked)\n\n" +
        "<!-- heartbeat-problems: credential:expired:1 credential:expiring:1 credential:rejected:1 credential:unknown:1 -->",
    );
    expect(row("GH_TOKEN")).toMatchObject({
      source: "ci",
      expires_at: expiredAt,
      checked_at: checkedAt,
    });
  });

  test.each(["expiring", "expired", "rejected", "unknown"] as const)(
    "comments when the %s count increases, decreases or reaches zero",
    async (state) => {
      const insert = db.query(UPSERT_CREDENTIAL_STATE_SQL);
      const report = (label: string, value: CredentialStateRow["state"] | "unknown", at: Date) => {
        const checked = value === "unknown" ? new Date(at.getTime() - 4 * dayMs) : at;
        const expiry = value === "expiring" || value === "expired" ? "2026-12-01 09:21:17" : null;
        insert.run(label, "ci", value === "unknown" ? "ok" : value, expiry, ledgerTime(checked));
      };
      const sweep = async (offset: number, first: typeof state | "ok", second: typeof first) => {
        const at = new Date(now.getTime() + offset * dayMs);
        report("GH_TOKEN", first, at);
        report("AUTO_TAG_PAT", second, at);
        report("DOCS_READ_TOKEN", state === "rejected" ? "expired" : "rejected", at);
        await check(at);
      };
      const comment = (count: number) =>
        `@nemarAdmin\n\n- ${state}: ${count}${state === "unknown" ? " (could not be checked)" : ""}`;

      await sweep(0, state, "ok");
      expect(comments).toEqual([]);
      await sweep(1, state, state);
      expect(comments).toEqual([comment(2)]);
      await sweep(2, state, state);
      expect(comments).toEqual([comment(2)]);
      await sweep(3, state, "ok");
      expect(comments).toEqual([comment(2), comment(1)]);
      await sweep(4, "ok", state);
      expect(comments).toEqual([comment(2), comment(1)]);
      await sweep(5, "ok", "ok");
      expect(comments).toEqual([comment(2), comment(1), comment(0)]);
      expect(tracker?.body).toContain(`- ${state}: 0`);
      expect(tracker?.body).not.toContain(`credential:${state}:`);
      expect(tracker?.state).toBe("open");
    },
  );

  test("an ok-only count change refreshes the body without changing the marker or commenting", async () => {
    seedHealthyCiCredentials();
    rateLimit = new Response(null, { status: 401 });
    await check();
    expect(tracker?.body).toContain("- ok: 0");
    const marker = "<!-- heartbeat-problems: credential:rejected:1 -->";
    expect(tracker?.body).toContain(marker);
    db.query(UPSERT_CREDENTIAL_STATE_SQL).run("GH_TOKEN", "ci", "ok", null, ledgerTime(tomorrow));

    await check(tomorrow);
    expect(tracker?.body).toContain("- ok: 1");
    expect(comments).toEqual([]);
    expect(tracker?.body).toContain(marker);
  });

  test("recovery of the last credential problem comments before closing", async () => {
    seedHealthyCiCredentials();
    respondWithExpiry(20);
    await check();
    expect(tracker?.state).toBe("open");
    rateLimit = new Response(null);
    await check(tomorrow);

    expect(comments).toEqual([
      "All monitored jobs are on time and all reads succeeded. Closing this issue.",
    ]);
    expect(issueWrites.slice(1)).toEqual([
      { method: "POST", path: `${trackerPath}/1/comments`, state: undefined },
      { method: "PATCH", path: `${trackerPath}/1`, state: "closed" },
    ]);
    expect(tracker?.state).toBe("closed");
  });
});
