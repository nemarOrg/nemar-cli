/**
 * Tests for scripts/ci/probe-github-token.ts (issue #1321).
 *
 * Drives the REAL script entry point as a subprocess against a local
 * `Bun.serve` stand-in for `api.github.com` (`test/helpers/fetch-counter`),
 * per this repo's "test the entry point, not the piece" rule
 * (.rules/testing.md): calling `evaluateTokenStatus` directly would not
 * catch a regression in argument parsing, env-var handling, or how `main()`
 * wires the fetch into the decision function.
 *
 * The stand-in's base URL is passed via `GITHUB_API_BASE_URL`, a name this
 * repo's CI tier grep does not recognize as a live-backend marker, so this
 * file is auto-classified as a pure/offline test (see the `unit-pure` and
 * `integration-dev` job bodies in `.github/workflows/test.yml`). Do not add
 * this suite's server-selection env var, or literally spell out the three
 * marker names those jobs grep for, anywhere in this file: doing so moves
 * it to the live tier even though it never touches a real backend.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json, startFakeGithub } from "./helpers/fetch-counter";

const SCRIPT = new URL("../scripts/ci/probe-github-token.ts", import.meta.url).pathname;
let temp: string;

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "probe-github-token-"));
});

afterEach(async () => {
  await rm(temp, { recursive: true, force: true });
});

interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * GitHub's real `github-authentication-token-expiration` header is
 * space-separated ("2026-10-01 12:00:00 UTC"), not the ISO 8601 format
 * `toISOString()` produces. `Date` parses both, but the header value is
 * echoed verbatim into the probe's output, so this locks in that the day
 * count is still computed correctly against the format GitHub actually
 * sends.
 */
function formatGithubExpiry(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const y = date.getUTCFullYear();
  const mo = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const h = pad(date.getUTCHours());
  const mi = pad(date.getUTCMinutes());
  const s = pad(date.getUTCSeconds());
  return `${y}-${mo}-${d} ${h}:${mi}:${s} UTC`;
}

async function runProbe(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<RunResult> {
  const proc = Bun.spawn([process.execPath, "run", "--no-env-file", SCRIPT, ...args], {
    cwd: temp,
    env: { NEMAR_CONFIG_DIR: temp, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

describe("probe-github-token", () => {
  test("appends one fact per response and leaves the report intact on unavailable reads", async () => {
    const token = "report-test-token";
    const reportPath = join(temp, "credentials.jsonl");
    const report = Bun.file(reportPath);
    const expiryOk = new Date(Date.now() + 45 * 86_400_000);
    const expirySoon = new Date(Date.now() + 20 * 86_400_000);
    const expiryPast = new Date(Date.now() - 86_400_000);
    const responses = [
      [200, formatGithubExpiry(expiryOk)],
      [200, formatGithubExpiry(expirySoon)],
      [200, formatGithubExpiry(expiryPast)],
      [200, null],
      [401, null],
      [503, null],
      [200, token],
    ] as const;
    let index = 0;
    const fake = startFakeGithub({
      "GET /user": () => {
        const [status, expiry] = responses[index++];
        const headers = expiry ? { "github-authentication-token-expiration": expiry } : undefined;
        // If an upstream response echoes authorization, neither output nor JSONL may repeat it.
        return Response.json({ login: token }, { status, headers });
      },
    });
    const probe = () =>
      runProbe(["GH_TOKEN", "--fail-days", "14", "--report-file", reportPath], {
        GH_TOKEN: token,
        GITHUB_API_BASE_URL: fake.url,
      });
    try {
      for (const code of [0, 0, 1, 0, 1, 1, 0]) {
        const result = await probe();
        expect(result.exitCode).toBe(code);
        expect((result.stdout + result.stderr).includes(token)).toBe(false);
      }
    } finally {
      fake.stop();
    }
    const before = await report.text();
    const unavailable = await probe();
    expect(unavailable.exitCode).toBe(1);
    expect(unavailable.stdout).toContain("network error");
    expect((unavailable.stdout + unavailable.stderr + before).includes(token)).toBe(false);
    expect(await report.text()).toBe(before);
    expect(
      before
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual(
      [
        { state: "ok", expires_at: new Date(formatGithubExpiry(expiryOk)).toISOString() },
        { state: "expiring", expires_at: new Date(formatGithubExpiry(expirySoon)).toISOString() },
        { state: "expired", expires_at: new Date(formatGithubExpiry(expiryPast)).toISOString() },
        { state: "no_expiry", expires_at: null },
        { state: "rejected", expires_at: null },
      ].map((row) => ({ label: "GH_TOKEN", ...row })),
    );
  });

  test("401 fails with a labeled error naming the secret, owner, scopes, and rotation command", async () => {
    const fake = startFakeGithub({
      "GET /user": () => json(401, { message: "Bad credentials" }),
    });
    try {
      const result = await runProbe(
        [
          "GH_TOKEN",
          "--owner",
          "nemarAdmin",
          "--require-scopes",
          "repo,workflow",
          "--issue",
          "1321",
        ],
        { GH_TOKEN: "fake-token", GITHUB_API_BASE_URL: fake.url },
      );
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain("::error::");
      expect(result.stdout).toContain("GH_TOKEN");
      expect(result.stdout).toContain("nemarAdmin");
      expect(result.stdout).toContain("repo, workflow");
      expect(result.stdout).toContain("gh secret set GH_TOKEN --repo nemarOrg/nemar-cli");
      expect(result.stdout).toContain("#1321");
      // Never echo the token itself.
      expect(result.stdout).not.toContain("fake-token");
    } finally {
      fake.stop();
    }
  });

  test("200 with scopes and a near expiry warns but passes", async () => {
    const nearExpiry = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const fake = startFakeGithub({
      "GET /user": () =>
        new Response(JSON.stringify({ login: "nemarAdmin" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-oauth-scopes": "repo, workflow",
            "github-authentication-token-expiration": nearExpiry,
          },
        }),
    });
    try {
      const result = await runProbe(
        [
          "GH_TOKEN",
          "--owner",
          "nemarAdmin",
          "--require-scopes",
          "repo,workflow",
          "--warn-days",
          "30",
        ],
        { GH_TOKEN: "fake-token", GITHUB_API_BASE_URL: fake.url },
      );
      expect(result.stdout).toContain("authenticated as nemarAdmin");
      expect(result.stdout).toContain("scopes = repo, workflow");
      expect(result.stdout).toContain("::warning::");
      expect(result.stdout).not.toContain("::error::");
      expect(result.exitCode).toBe(0);
    } finally {
      fake.stop();
    }
  });

  /** A stand-in whose token is valid and expires `days` days from now. */
  function fakeGithubExpiringIn(days: number) {
    const expiry = formatGithubExpiry(new Date(Date.now() + days * 24 * 60 * 60 * 1000));
    return startFakeGithub({
      "GET /user": () =>
        new Response(JSON.stringify({ login: "nemarAdmin" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-oauth-scopes": "repo, workflow",
            "github-authentication-token-expiration": expiry,
          },
        }),
    });
  }

  test("--fail-days: an expiry inside the threshold fails with an error naming it", async () => {
    // 5 days out against --fail-days 14: the credential-probe workflow's own
    // setting. A token this close to expiry must turn the daily run red, not
    // merely warn, so the rotation happens before an e2e run finds it dead.
    const fake = fakeGithubExpiringIn(5);
    try {
      const result = await runProbe(["GH_TOKEN", "--owner", "nemarAdmin", "--fail-days", "14"], {
        GH_TOKEN: "fake-token",
        GITHUB_API_BASE_URL: fake.url,
      });
      expect(result.stdout).toContain("::error::GH_TOKEN expires in 5.0 day(s)");
      expect(result.stdout).toContain("--fail-days 14");
      expect(result.stdout).toContain("gh secret set GH_TOKEN --repo nemarOrg/nemar-cli");
      expect(result.exitCode).toBe(1);
    } finally {
      fake.stop();
    }
  });

  test("--fail-days: an expiry outside the threshold passes", async () => {
    // 20 days out against --fail-days 14: the default 30-day warning fires,
    // but the run stays green. Pairs with the case above, so a condition that
    // failed every token, or none, cannot satisfy both.
    const fake = fakeGithubExpiringIn(20);
    try {
      const result = await runProbe(["GH_TOKEN", "--owner", "nemarAdmin", "--fail-days", "14"], {
        GH_TOKEN: "fake-token",
        GITHUB_API_BASE_URL: fake.url,
      });
      expect(result.stdout).toContain("(20.0 day(s) from now)");
      expect(result.stdout).not.toContain("::error::");
      expect(result.exitCode).toBe(0);
    } finally {
      fake.stop();
    }
  });

  test("200 missing a required scope fails even though the token authenticates", async () => {
    const fake = startFakeGithub({
      "GET /user": () =>
        new Response(JSON.stringify({ login: "nemarAdmin" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-oauth-scopes": "repo",
          },
        }),
    });
    try {
      const result = await runProbe(
        ["GH_TOKEN", "--owner", "nemarAdmin", "--require-scopes", "repo,workflow"],
        { GH_TOKEN: "fake-token", GITHUB_API_BASE_URL: fake.url },
      );
      expect(result.stdout).toContain("::error::");
      expect(result.stdout).toContain("missing required scope(s): workflow");
      expect(result.exitCode).toBe(1);
    } finally {
      fake.stop();
    }
  });

  test("200 with no expiry header reports no expiry and passes", async () => {
    const fake = startFakeGithub({
      "GET /user": () =>
        new Response(JSON.stringify({ login: "docs-bot" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-oauth-scopes": "repo",
          },
        }),
    });
    try {
      const result = await runProbe(["DOCS_READ_TOKEN", "--owner", "unknown"], {
        DOCS_READ_TOKEN: "fake-token",
        GITHUB_API_BASE_URL: fake.url,
      });
      expect(result.stdout).toContain("no expiry (token does not expire)");
      expect(result.stdout).not.toContain("::error::");
      expect(result.stdout).not.toContain("::warning::");
      expect(result.exitCode).toBe(0);
    } finally {
      fake.stop();
    }
  });

  test("500 fails and says it could not verify, never a pass", async () => {
    const fake = startFakeGithub({
      "GET /user": () => json(500, { message: "internal error" }),
    });
    try {
      const result = await runProbe(["GH_TOKEN", "--owner", "nemarAdmin"], {
        GH_TOKEN: "fake-token",
        GITHUB_API_BASE_URL: fake.url,
      });
      expect(result.stdout).toContain("::error::");
      expect(result.stdout.toLowerCase()).toContain("could not verify");
      expect(result.stdout.toLowerCase()).toContain("http 500");
      expect(result.exitCode).toBe(1);
    } finally {
      fake.stop();
    }
  });

  test("expiry header in GitHub's real space-separated UTC format computes the correct day count", async () => {
    const days = 40; // well clear of the default --warn-days 30, so this test is not also exercising the warning path
    const expiryHeader = formatGithubExpiry(new Date(Date.now() + days * 24 * 60 * 60 * 1000));
    const fake = startFakeGithub({
      "GET /user": () =>
        new Response(JSON.stringify({ login: "nemarAdmin" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-oauth-scopes": "repo",
            "github-authentication-token-expiration": expiryHeader,
          },
        }),
    });
    try {
      const result = await runProbe(["GH_TOKEN"], {
        GH_TOKEN: "fake-token",
        GITHUB_API_BASE_URL: fake.url,
      });
      expect(result.stdout).toContain(`expires ${expiryHeader} (${days}.0 day(s) from now)`);
      expect(result.stdout).not.toContain("::error::");
      expect(result.stdout).not.toContain("::warning::");
      expect(result.exitCode).toBe(0);
    } finally {
      fake.stop();
    }
  });

  test("an unreachable host fails as a network error and never leaks the token", async () => {
    // Port 1 is a reserved low port nothing listens on; the connection is
    // refused immediately rather than hanging, so this stays fast.
    const result = await runProbe(["GH_TOKEN"], {
      GH_TOKEN: "fake-token-should-never-appear",
      GITHUB_API_BASE_URL: "http://127.0.0.1:1",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("::error::");
    expect(result.stdout.toLowerCase()).toContain("network error");
    expect(result.stdout).not.toContain("fake-token-should-never-appear");
    expect(result.stderr).not.toContain("fake-token-should-never-appear");
  });

  test("--owner is compared case-insensitively: mismatch warns, case-only difference does not", async () => {
    const mismatched = startFakeGithub({
      "GET /user": () =>
        new Response(JSON.stringify({ login: "someone-else" }), {
          status: 200,
          headers: { "Content-Type": "application/json", "x-oauth-scopes": "repo" },
        }),
    });
    try {
      const result = await runProbe(["GH_TOKEN", "--owner", "nemarAdmin"], {
        GH_TOKEN: "fake-token",
        GITHUB_API_BASE_URL: mismatched.url,
      });
      expect(result.stdout).toContain("::warning::");
      expect(result.stdout).toContain("someone-else");
      expect(result.stdout).toContain("nemarAdmin");
      expect(result.stdout).not.toContain("::error::");
      expect(result.exitCode).toBe(0);
    } finally {
      mismatched.stop();
    }

    const caseOnlyDifference = startFakeGithub({
      "GET /user": () =>
        new Response(JSON.stringify({ login: "NemarAdmin" }), {
          status: 200,
          headers: { "Content-Type": "application/json", "x-oauth-scopes": "repo" },
        }),
    });
    try {
      const result = await runProbe(["GH_TOKEN", "--owner", "nemaradmin"], {
        GH_TOKEN: "fake-token",
        GITHUB_API_BASE_URL: caseOnlyDifference.url,
      });
      expect(result.stdout).not.toContain("::warning::");
      expect(result.stdout).not.toContain("::error::");
      expect(result.exitCode).toBe(0);
    } finally {
      caseOnlyDifference.stop();
    }
  });

  test("a connection that never answers times out, fails, and never leaks the token", async () => {
    const hung = Bun.serve({
      port: 0,
      // Well above the script's 10s fetch timeout: this test exists to prove
      // the SCRIPT's own AbortSignal ends the hang, so the server's idle
      // connection must outlive it. Bun.serve's default idleTimeout is only
      // 10s, which would otherwise cut the connection first and mask a
      // regression that dropped the script's timeout entirely.
      idleTimeout: 60,
      // The "stand-in that never answers": accepts the connection but the
      // handler's promise never resolves, so the client is left hanging
      // until its own timeout fires.
      fetch: () => new Promise(() => {}),
    });
    try {
      const result = await runProbe(["GH_TOKEN"], {
        GH_TOKEN: "fake-token-should-never-appear",
        GITHUB_API_BASE_URL: `http://localhost:${hung.port}`,
      });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain("::error::");
      expect(result.stdout.toLowerCase()).toContain("network error");
      expect(result.stdout).not.toContain("fake-token-should-never-appear");
      expect(result.stderr).not.toContain("fake-token-should-never-appear");
    } finally {
      hung.stop(true);
    }
  }, 15_000);
});
