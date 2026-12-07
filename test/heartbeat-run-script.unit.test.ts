/**
 * The host crontab wrapper `scripts/ops/heartbeat-run.sh` and the token minter
 * `scripts/ops/mint-heartbeat-token.ts`, run for real (the ADR "Every scheduled job reports to one
 * heartbeat ledger").
 *
 * The minter writes a header file from a test secret; the wrapper runs a command and POSTs its outcome
 * with that file to a `Bun.serve` stand-in on 127.0.0.1 (through the script's own `HEARTBEAT_URL`),
 * which records each request and hands it to the real Worker entry point (`worker.fetch`) over a real
 * migrated D1, so the ledger row is the proof that the minter, the wrapper and the route agree. Each
 * spawned process gets an environment built from nothing: PATH, a temporary HOME and the variables
 * the case names.
 *
 * What it holds: the wrapper exits with the command's own status (0, 3, 124, 137) and posts the
 * matching outcome; a report that cannot be sent or is refused writes one line to stderr and still
 * returns the command's status; a header file that is missing or readable by group or others is
 * refused before the command runs; the token never appears in either script's output except the
 * minter's piped stdout.
 *
 * MUTATIONS (each fails a case below, applied and run): exit with curl's status instead of the
 * command's; drop the header file's mode check; map 124 to `failed`.
 *
 * CI TIER: process. It spawns bash, curl and bun, and serves the Worker on a loopback port.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import worker from "../backend/src/index";
import type { JobHeartbeatRow } from "../backend/src/services/heartbeat";
import type { Bindings } from "../backend/src/types/bindings";
import { freshDb, realD1 } from "../backend/test/helpers/d1";

const ROOT = join(import.meta.dir, "..");
const WRAPPER = join(ROOT, "scripts/ops/heartbeat-run.sh");
const MINTER = join(ROOT, "scripts/ops/mint-heartbeat-token.ts");
const SECRET = "heartbeat-run-test-secret-0123456789abcdef";
const OTHER_SECRET = "heartbeat-run-other-secret-0123456789abcdef";

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as Parameters<typeof worker.fetch>[2];

let dir: string;
let headerFile: string;
let token: string;
let db: Database;
/** The bodies the stand-in received, in order. */
let received: Record<string, unknown>[] = [];
/** Every stdout and stderr either script wrote, but the minter's piped token. */
const outputs: string[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (req) => {
    received.push(JSON.parse(await req.clone().text()) as Record<string, unknown>);
    const env = { DB: realD1(db), ENVIRONMENT: "development", HEARTBEAT_PUSH_SECRET: SECRET };
    return worker.fetch(req, env as unknown as Bindings, ctx);
  },
});
const URL_BASE = `http://127.0.0.1:${server.port}`;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** Spawns asynchronously: the stand-in answers on this process's event loop. */
async function spawn(args: string[], env: Record<string, string>): Promise<Run> {
  const child = Bun.spawn(args, {
    cwd: dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

async function mint(source: string, secret: string, format?: string): Promise<Run> {
  const args = [process.execPath, MINTER, source, ...(format ? ["--format", format] : [])];
  return spawn(args, { HEARTBEAT_PUSH_SECRET: secret });
}

async function wrap(
  job: string,
  command: string,
  opts: { url?: string; header?: string } = {},
): Promise<Run> {
  const r = await spawn(["bash", WRAPPER, job, "--", "bash", "-c", command], {
    HEARTBEAT_URL: opts.url ?? URL_BASE,
    HEARTBEAT_HEADER_FILE: opts.header ?? headerFile,
  });
  outputs.push(r.stdout, r.stderr);
  return r;
}

function row(id: string): JobHeartbeatRow | null {
  return db
    .query<JobHeartbeatRow, [string]>("SELECT * FROM job_heartbeats WHERE job_id = ?")
    .get(id);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "heartbeat-run-"));
  headerFile = join(dir, "heartbeat.header");
  const minted = await mint("host:hallu", SECRET);
  outputs.push(minted.stderr);
  expect([minted.code, minted.stderr]).toEqual([0, ""]);
  expect(minted.stdout).toMatch(/^Authorization: Bearer host:hallu\.[0-9a-f]{64}\n$/);
  token = minted.stdout.slice("Authorization: Bearer ".length).trim();
  writeFileSync(headerFile, minted.stdout, { mode: 0o600 });
  chmodSync(headerFile, 0o600);
});

afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  db = freshDb();
  received = [];
});

describe("heartbeat-run.sh", () => {
  test("exit 0: the command's output passes through, status 0, outcome ok", async () => {
    const r = await wrap("hallu-zarr", "printf converted; exit 0");
    expect(r).toEqual({ code: 0, stdout: "converted", stderr: "" });
    expect(received).toHaveLength(1);
    const body = received[0] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["finished_at", "job", "outcome", "started_at"]);
    expect(body).toMatchObject({ job: "hallu-zarr", outcome: "ok" });
    expect(body.started_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(row("hallu-zarr")).toMatchObject({ last_outcome: "ok", last_error: null });
  });

  test("exit 3: status 3, outcome failed with exit_3", async () => {
    const r = await wrap("hallu-sync", "echo oops >&2; exit 3");
    expect(r).toEqual({ code: 3, stdout: "", stderr: "oops\n" });
    expect(received[0]).toMatchObject({ job: "hallu-sync", outcome: "failed", error: "exit_3" });
    expect(row("hallu-sync")).toMatchObject({ last_outcome: "failed", last_error: "exit_3" });
  });

  test("exit 124 and a kill (137): the status is kept, outcome timed_out", async () => {
    const timedOut = await wrap("hallu-zarr", "exit 124");
    expect(timedOut).toEqual({ code: 124, stdout: "", stderr: "" });
    expect(received[0]).toMatchObject({ outcome: "timed_out" });
    expect(received[0]).not.toHaveProperty("error");
    expect(row("hallu-zarr")).toMatchObject({ last_outcome: "timed_out", last_error: "timed_out" });

    const killed = await wrap("hallu-zarr", "kill -9 $$");
    expect(killed.code).toBe(137);
    expect(received[1]).toMatchObject({ outcome: "timed_out" });
  });

  test("the stand-in down: the command's status is returned, one stderr line", async () => {
    const down = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
    const deadUrl = `http://127.0.0.1:${down.port}`;
    down.stop(true);
    const marker = join(dir, "ran-down");
    const r = await wrap("hallu-zarr", `touch '${marker}'; exit 3`, { url: deadUrl });
    expect(r.code).toBe(3);
    expect(existsSync(marker)).toBe(true);
    expect(r.stdout).toBe("");
    expect(r.stderr.split("\n").filter(Boolean)).toHaveLength(1);
    expect(r.stderr).toStartWith("heartbeat-run: report for hallu-zarr not sent (curl exit 7");

    const ok = await wrap("hallu-zarr", "exit 0", { url: deadUrl });
    expect([ok.code, ok.stderr.split("\n").filter(Boolean).length]).toEqual([0, 1]);
    expect(row("hallu-zarr")).toBeNull();
  });

  test("a refused report: the command's status is returned, one stderr line", async () => {
    const other = await mint("host:hallu", OTHER_SECRET);
    const otherFile = join(dir, "other.header");
    writeFileSync(otherFile, other.stdout, { mode: 0o600 });
    const r = await wrap("hallu-zarr", "exit 0", { header: otherFile });
    expect(r).toEqual({
      code: 0,
      stdout: "",
      stderr: "heartbeat-run: report for hallu-zarr refused (HTTP 401)\n",
    });
    // A line this source may not report is refused by the route, and the status still comes back.
    const notMine = await wrap("auto-import", "exit 5");
    expect(notMine).toEqual({
      code: 5,
      stdout: "",
      stderr: "heartbeat-run: report for auto-import refused (HTTP 400)\n",
    });
    expect(row("hallu-zarr")).toBeNull();
    expect(row("auto-import")).toBeNull();
  });

  test("a header file readable by others, by group, or missing: refused, the command not run", async () => {
    const cases: [string, number | null][] = [
      ["open.header", 0o644],
      ["group.header", 0o640],
      ["others.header", 0o604],
      ["missing.header", null],
    ];
    for (const [name, mode] of cases) {
      const file = join(dir, name);
      if (mode !== null) {
        writeFileSync(file, readFileSync(headerFile));
        chmodSync(file, mode);
      }
      const marker = join(dir, `ran-${name}`);
      const r = await wrap("hallu-zarr", `touch '${marker}'`, { header: file });
      expect({ name, code: r.code, ran: existsSync(marker) }).toEqual({
        name,
        code: 78,
        ran: false,
      });
      expect(r.stderr).toContain("refusing to run hallu-zarr");
    }
    const unset = await spawn(["bash", WRAPPER, "hallu-zarr", "--", "true"], {
      HEARTBEAT_URL: URL_BASE,
    });
    outputs.push(unset.stdout, unset.stderr);
    expect(unset.code).toBe(78);
    expect(received).toEqual([]);
  });

  test("a bad job id or a missing separator is a usage error", async () => {
    for (const args of [
      ["Hallu_Zarr", "--", "true"],
      ['x","outcome":"ok', "--", "true"],
      ["hallu-zarr", "true"],
      ["hallu-zarr", "--"],
    ]) {
      const r = await spawn(["bash", WRAPPER, ...args], {
        HEARTBEAT_URL: URL_BASE,
        HEARTBEAT_HEADER_FILE: headerFile,
      });
      outputs.push(r.stdout, r.stderr);
      expect({ args, code: r.code }).toEqual({ args, code: 2 });
    }
    expect(received).toEqual([]);
  });
});

describe("mint-heartbeat-token.ts", () => {
  test("--format token prints the token alone; it differs per source and per secret", async () => {
    const plain = await mint("host:hallu", SECRET, "token");
    expect([plain.code, plain.stdout, plain.stderr]).toEqual([0, token, ""]);
    const ci = await mint("ci:nemar-cli", SECRET, "token");
    expect(ci.stdout).toMatch(/^ci:nemar-cli\.[0-9a-f]{64}$/);
    expect(ci.stdout.slice(-64)).not.toBe(token.slice(-64));
  });

  test("an unknown source, a short secret or a bad format: exit 2, nothing on stdout", async () => {
    for (const [source, secret, format] of [
      ["host:nowhere", SECRET, undefined],
      ["hallu", SECRET, undefined],
      ["host:hallu", "", undefined],
      ["host:hallu", SECRET.slice(0, 31), undefined],
      ["host:hallu", SECRET, "json"],
    ] as const) {
      const r = await mint(source, secret, format);
      outputs.push(r.stdout, r.stderr);
      expect({ source, format, code: r.code, stdout: r.stdout }).toEqual({
        source,
        format,
        code: 2,
        stdout: "",
      });
    }
  });
});

describe("no output carries the token or the secret", () => {
  test("across every run above", () => {
    expect(outputs.length).toBeGreaterThan(20);
    const hex = token.slice(token.indexOf(".") + 1);
    for (const text of outputs) {
      for (const secret of [SECRET, OTHER_SECRET, hex]) expect(text.includes(secret)).toBe(false);
    }
  });
});
