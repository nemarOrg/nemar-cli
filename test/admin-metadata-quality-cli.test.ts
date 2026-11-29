/**
 * CLI `nemar admin fleet sweep metadata-quality` (ADR 0146, epic #2524 phase 1a.2; ADR 0135 for the
 * place and the one write flag), driven through the real entry point (`bun run src/index.ts ...`) against
 * a real local HTTP server via TEST_API_URL, as test/zarr-fidelity-sweep-cli.test.ts does: the recorded
 * request is what the CLI's own `fetch()` sent. A real config.json with an API key is seeded into an
 * isolated NEMAR_CONFIG_DIR, so authentication is the real check, not a stub.
 *
 * What is pinned: the command lives under `admin fleet sweep`; a dry run sends no `apply`; `--apply`
 * sends `apply: true` and `--dataset` sends `dataset_id`; `--limit` is checked before any request; the
 * exit code is non-zero on any applied dispatch that did not go out, on a named dataset that was not
 * found, and on a failed request.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";

const CLI_ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const REPO_ROOT = join(import.meta.dir, "..");
const PATH = "/admin/datasets/metadata-quality-sweep";

interface Seen {
  method: string;
  path: string;
  body: unknown;
}

function startServer(body: unknown, status = 200) {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/notices") return Response.json({ notices: [] });
      if (url.pathname === "/datasets/facets") return Response.json({});
      const text = await req.text();
      seen.push({ method: req.method, path: url.pathname, body: text ? JSON.parse(text) : null });
      return Response.json(body, { status });
    },
  });
  return { url: `http://localhost:${server.port}`, seen, stop: () => server.stop(true) };
}

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "nemar-mq-sweep-cli-"));
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({ activeAccount: "mqcli", accounts: { mqcli: { apiKey: "test-admin-key" } } }),
  );
});
afterEach(() => rmSync(configDir, { recursive: true, force: true }));

async function runCli(args: string[], testApiUrl: string) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    NEMAR_CONFIG_DIR: configDir,
    TEST_API_URL: testApiUrl,
    NEMAR_NO_UPDATE_CHECK: "1",
    NO_COLOR: "1",
  };
  env.FORCE_COLOR = undefined;
  env.CLICOLOR_FORCE = undefined;
  const proc = spawn({
    cmd: ["bun", "run", CLI_ENTRY, ...args],
    cwd: REPO_ROOT,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  return { stdout, stderr, exitCode: await proc.exited };
}

const base = {
  dispatch_enabled: true,
  checker_version: "1.0.0",
  cap: 300,
  cap_left: 300,
};
const DRY = {
  ...base,
  apply: false,
  candidates: [{ dataset_id: "on099991", version: "1.0.0" }],
  results: [],
};
const APPLIED = {
  ...base,
  apply: true,
  candidates: [{ dataset_id: "nm099999", version: "1.2.0" }],
  results: [{ dataset_id: "nm099999", version: "1.2.0", outcome: "dispatched" }],
};
const CMD = ["admin", "fleet", "sweep", "metadata-quality"];

describe("nemar admin fleet sweep metadata-quality", () => {
  test("a dry run sends the limit and no apply, lists the candidates and exits 0", async () => {
    const server = startServer(DRY);
    try {
      const r = await runCli([...CMD, "--limit", "5"], server.url);
      expect(r.exitCode, r.stderr).toBe(0);
      expect(server.seen).toEqual([{ method: "POST", path: PATH, body: { limit: 5 } }]);
      expect(r.stdout).toContain("on099991  1.0.0");
      expect(r.stdout).toContain("Dry run, pass --apply to dispatch.");
    } finally {
      server.stop();
    }
  });

  test("--apply --dataset sends both; a dispatched outcome exits 0", async () => {
    const server = startServer(APPLIED);
    try {
      const r = await runCli([...CMD, "--apply", "--dataset", "nm099999", "--json"], server.url);
      expect(r.exitCode, r.stderr).toBe(0);
      expect(server.seen[0]?.body).toEqual({ dataset_id: "nm099999", apply: true });
      expect(JSON.parse(r.stdout)).toEqual(APPLIED);
    } finally {
      server.stop();
    }
  });

  test.each([
    [
      "an applied dispatch that did not go out",
      { ...APPLIED, results: [{ ...APPLIED.results[0], outcome: "in_flight" }] },
      ["--apply"],
    ],
    ["a named dataset that was not found", { ...DRY, candidates: [] }, ["--dataset", "nm099999"]],
  ])("exits 1 on %s", async (_name, body, extra) => {
    const server = startServer(body);
    try {
      const r = await runCli([...CMD, ...extra], server.url);
      expect(r.exitCode).toBe(1);
    } finally {
      server.stop();
    }
  });

  test("a failed request exits 1", async () => {
    const server = startServer(
      { error: "The metadata-quality sweep could not read its candidates" },
      500,
    );
    try {
      const r = await runCli(CMD, server.url);
      expect(r.exitCode).toBe(1);
    } finally {
      server.stop();
    }
  });

  test.each([["30"], ["0"], ["10abc"], ["2.5"], ["-1"], [" 5"]])(
    "--limit %p is refused before any request",
    async (value: string) => {
      const server = startServer(DRY);
      try {
        const r = await runCli([...CMD, `--limit=${value}`], server.url);
        expect(r.exitCode).toBe(1);
        expect(r.stderr).toContain("--limit must be an integer from 1 to 25");
        expect(server.seen).toEqual([]);
      } finally {
        server.stop();
      }
    },
  );

  test("--limit together with --dataset is refused before any request, not ignored", async () => {
    const server = startServer(APPLIED);
    try {
      const r = await runCli([...CMD, "--dataset", "nm099999", "--limit", "5"], server.url);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain("Pass one of them");
      expect(server.seen).toEqual([]);
    } finally {
      server.stop();
    }
  });

  test("without --limit the catalog run sends the default of 10", async () => {
    const server = startServer(DRY);
    try {
      const r = await runCli(CMD, server.url);
      expect(r.exitCode, r.stderr).toBe(0);
      expect(server.seen[0]?.body).toEqual({ limit: 10 });
    } finally {
      server.stop();
    }
  });

  test("it is listed under admin fleet sweep", async () => {
    const server = startServer(DRY);
    try {
      const r = await runCli(["admin", "fleet", "sweep", "--help"], server.url);
      expect(r.stdout).toMatch(/\bmetadata-quality\b/);
    } finally {
      server.stop();
    }
  });
});
