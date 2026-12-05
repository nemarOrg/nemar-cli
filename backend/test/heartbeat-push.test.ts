/**
 * The heartbeat ledger's push door and public read (the ADR "Every scheduled job reports to one
 * heartbeat ledger"): `POST /webhooks/heartbeat` and `GET /webhooks/heartbeat`, driven through the
 * Worker's entry point (`worker.fetch`) at BOTH mounts (`/webhooks/...` and `/nemar/webhooks/...`),
 * over a real migrated D1 (bun:sqlite with every migration applied, behind `realD1`). Tokens are made
 * by the route's own `heartbeatPushToken` under a test secret; the clock is injected, so no assertion
 * waits on time. A D1 fault is injected with `interceptingD1`, which throws D1's own text ahead of the
 * real statement.
 *
 * What it holds: a token speaks only for its own source (a host line whose `pushSource` it is, a
 * credential label listed for it), a token for another source or under another secret is the one 401,
 * `finished_at` lies within the last 24 hours and at most 5 minutes ahead, nothing is written unless
 * the whole report is valid, an unset or short secret is 503, a body over 8 KiB is 413, the read
 * answers only the daily check's last success and is never cached, and no log line or answer carries
 * a token or the secret.
 *
 * MUTATIONS (each fails a case below, applied and run): `pushedLineFor` returns a host line whatever
 * its source (cases 2 and 3); the `finished_at` window removed (case 2); `credentialLabelsFor` returns
 * every source's labels (case 3); the secret length floor removed (case 4); the constant-time
 * comparison made to compare the expected token with itself (case 2).
 *
 * CI TIER: unit-pure. A D1 in memory; no request leaves the process.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import worker from "../src/index";
import { __setD1GuardTimingForTests } from "../src/lib/d1-guard";
import {
  HEARTBEAT_CHECK_JOB_ID,
  MAX_HEARTBEAT_BODY_BYTES,
  __setHeartbeatPushClockForTests,
  heartbeatPushToken,
} from "../src/routes/callbacks/heartbeat";
import {
  type CredentialStateRow,
  type JobHeartbeatRow,
  UPSERT_HEARTBEAT_SQL,
} from "../src/services/heartbeat";
import {
  CREDENTIAL_SOURCES,
  HEARTBEAT_REGISTRY,
  HOST_PUSH_SOURCES,
  PUSH_SOURCES,
} from "../src/services/heartbeat-registry";
import type { Bindings } from "../src/types/bindings";
import { freshDb, interceptingD1, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";

const SECRET = "heartbeat-test-secret-0123456789abcdef";
const OTHER_SECRET = "heartbeat-other-secret-0123456789abcdef";
const MOUNTS = ["", "/nemar"] as const;
const NOW = Date.parse("2026-12-04T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const OVERLOADED = "D1_ERROR: D1 DB is overloaded. Requests queued for too long.";

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    p.catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let db: Database;
/** Every token minted in this file and every answer's body, for case 6. */
const tokens = new Set<string>();
const bodies: string[] = [];
const lines: string[] = [];

beforeEach(() => {
  db = freshDb();
  __setHeartbeatPushClockForTests(() => new Date(NOW));
  __setD1GuardTimingForTests({ sleep: async () => {}, random: () => 0 });
});

afterAll(() => {
  __setHeartbeatPushClockForTests();
  __setD1GuardTimingForTests();
});

function env(overrides: Partial<Bindings> = {}): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "development",
    API_BASE_URL: "https://api.nemar.org",
    HEARTBEAT_PUSH_SECRET: SECRET,
    ...overrides,
  } as unknown as Bindings;
}

async function tokenFor(source: string, secret = SECRET): Promise<string> {
  const token = await heartbeatPushToken(secret, source);
  tokens.add(token);
  return token;
}

/** Sends one request through the entry point, logging and answer captured for case 6. */
async function send(
  mount: string,
  init: {
    method: "GET" | "POST";
    token?: string;
    /** The whole `Authorization` value, in place of `Bearer <token>`. */
    authorization?: string;
    body?: string | ReadableStream<Uint8Array>;
    env?: Bindings;
  },
): Promise<{ status: number; text: string; headers: Headers }> {
  let res: Response | undefined;
  const authorization =
    init.authorization ?? (init.token === undefined ? undefined : `Bearer ${init.token}`);
  const logs = await logged(async () => {
    res = await worker.fetch(
      new Request(`https://api.nemar.org${mount}/webhooks/heartbeat`, {
        method: init.method,
        body: init.body,
        headers: {
          ...(authorization === undefined ? {} : { Authorization: authorization }),
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        duplex: "half",
      } as RequestInit),
      init.env ?? env(),
      ctx,
    );
  });
  lines.push(...logs);
  const answered = res as Response;
  const text = await answered.text();
  bodies.push(text);
  return { status: answered.status, text, headers: answered.headers };
}

const post = (mount: string, token: string | undefined, body: unknown, e?: Bindings) =>
  send(mount, {
    method: "POST",
    token,
    body: typeof body === "string" ? body : JSON.stringify(body),
    env: e,
  });

const iso = (ms: number) => new Date(ms).toISOString();

/** An answer's JSON, or its text when it is not JSON (a 204's empty body), so a failure shows it. */
function answer(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function row(id: string): JobHeartbeatRow | null {
  return db
    .query<JobHeartbeatRow, [string]>("SELECT * FROM job_heartbeats WHERE job_id = ?")
    .get(id);
}

function credentialRows(): CredentialStateRow[] {
  return db.query<CredentialStateRow, []>("SELECT * FROM credential_states ORDER BY label").all();
}

/** Everything the door can write. */
function snapshot(): string {
  return JSON.stringify({
    jobs: db.query("SELECT * FROM job_heartbeats ORDER BY job_id").all(),
    credentials: credentialRows(),
  });
}

const run = (over: Record<string, unknown> = {}) => ({
  job: "hallu-zarr",
  outcome: "ok",
  started_at: iso(NOW - 40 * MINUTE),
  finished_at: iso(NOW - MINUTE),
  ...over,
});

describe("the push sources in the registry", () => {
  test("every host line pushes for a declared host source; every label belongs to one source", () => {
    for (const e of HEARTBEAT_REGISTRY) {
      if (e.source === "host")
        expect(HOST_PUSH_SOURCES as readonly string[]).toContain(e.pushSource);
    }
    const labels = CREDENTIAL_SOURCES.flatMap((s) => s.labels);
    expect(new Set(labels).size).toBe(labels.length);
    expect(PUSH_SOURCES).toEqual(["host:hallu", "host:nemaring", "ci:nemar-cli"]);
    for (const source of PUSH_SOURCES) expect(source).toMatch(/^(host|ci):[a-z0-9-]{1,64}$/);
  });
});

describe.each([...MOUNTS])("POST /webhooks/heartbeat at mount %p", (mount: string) => {
  test("(1) a host:hallu token records ok, then failed with exit_3, then timed_out", async () => {
    const token = await tokenFor("host:hallu");
    const ok = await post(mount, token, run());
    expect([ok.status, ok.text]).toEqual([204, ""]);
    expect(row("hallu-zarr")).toMatchObject({
      source: "host",
      last_outcome: "ok",
      last_started_at: "2026-12-04 11:20:00",
      last_finished_at: "2026-12-04 11:59:00",
      last_ok_at: "2026-12-04 11:59:00",
      consecutive_failures: 0,
      last_error: null,
      last_d1_calls: null,
    });

    __setHeartbeatPushClockForTests(() => new Date(NOW + HOUR));
    const failed = await post(
      mount,
      token,
      run({ outcome: "failed", error: "exit_3", finished_at: iso(NOW + 59 * MINUTE) }),
    );
    expect(failed.status).toBe(204);
    expect(row("hallu-zarr")).toMatchObject({
      last_outcome: "failed",
      last_error: "exit_3",
      last_ok_at: "2026-12-04 11:59:00",
      last_failed_at: "2026-12-04 12:59:00",
      consecutive_failures: 1,
    });

    // A failure with no error word stores the outcome word; no started_at means it started at the end.
    const timedOut = await post(mount, token, {
      job: "hallu-sync",
      outcome: "timed_out",
      finished_at: iso(NOW + 30 * MINUTE),
    });
    expect(timedOut.status).toBe(204);
    expect(row("hallu-sync")).toMatchObject({
      last_outcome: "timed_out",
      last_error: "timed_out",
      last_started_at: "2026-12-04 12:30:00",
      consecutive_failures: 1,
    });
  });

  test("acknowledges older job reports and equal-time replays without changing the ledger", async () => {
    const hallu = await tokenFor("host:hallu");
    expect((await post(mount, hallu, run({ finished_at: iso(NOW - 3 * MINUTE) }))).status).toBe(
      204,
    );
    const failed = run({ outcome: "failed", error: "exit_3" });
    expect((await post(mount, hallu, failed)).status).toBe(204);
    const latest = row("hallu-zarr");
    expect(latest).toMatchObject({
      last_outcome: "failed",
      last_finished_at: "2026-12-04 11:59:00",
      last_ok_at: "2026-12-04 11:57:00",
      consecutive_failures: 1,
      last_error: "exit_3",
    });

    const olderOk = await post(mount, hallu, run({ finished_at: iso(NOW - 2 * MINUTE) }));
    expect([olderOk.status, olderOk.text]).toEqual([204, ""]);
    expect(row("hallu-zarr")).toEqual(latest);

    const replay = await post(mount, hallu, failed);
    expect([replay.status, replay.text]).toEqual([204, ""]);
    expect(row("hallu-zarr")).toEqual(latest);
  });

  test("(2) a token reports only its own source's lines, with the right key, inside the window", async () => {
    const hallu = await tokenFor("host:hallu");
    const nemaring = await tokenFor("host:nemaring");
    const before = snapshot();

    // Another host's token for a Hallu line, and a host token for a Worker job: refused, nothing written.
    // (No nemaring line exists until the owner lists its crontab, so the cross-host case runs this way.)
    for (const [token, job] of [
      [nemaring, "hallu-zarr"],
      [hallu, "auto-import"],
      [hallu, "tick-30m"],
      [hallu, "nightly-tests"],
      [hallu, "no-such-job"],
    ] as const) {
      const res = await post(mount, token, run({ job }));
      expect({ job, status: res.status, body: answer(res.text) }).toEqual({
        job,
        status: 400,
        body: { field: "job", error: "Not a job this token reports" },
      });
    }

    // Tokens that are not this source's: the right shape for another source, another secret, a
    // flipped digit, an unknown source, no token, a bare token with no scheme. One answer for all.
    const halluHex = hallu.slice(hallu.indexOf(".") + 1);
    const flipped = `${hallu.slice(0, -1)}${hallu.endsWith("0") ? "1" : "0"}`;
    const wrong = [
      `host:nemaring.${halluHex}`,
      `ci:nemar-cli.${halluHex}`,
      await tokenFor("host:hallu", OTHER_SECRET),
      flipped,
      `host:nowhere.${halluHex}`,
      `host:hallu.${halluHex.toUpperCase()}`,
      `host:hallu.${halluHex}0`,
      "",
    ];
    for (const token of wrong) {
      const res = await post(mount, token, run());
      expect(res.status).toBe(401);
      expect(res.text === JSON.stringify({ error: "Invalid heartbeat token" })).toBe(true);
    }
    for (const authorization of [hallu, `bearer ${hallu}`, `Bearer  ${hallu}`, `Basic ${hallu}`]) {
      const res = await send(mount, { method: "POST", authorization, body: JSON.stringify(run()) });
      expect(res.status).toBe(401);
    }
    expect((await post(mount, undefined, run())).status).toBe(401);

    // One millisecond outside each edge is refused, with a fixed message for each direction.
    const outside = [
      [NOW - 2 * DAY, "More than 24 hours ago"],
      [NOW - DAY - 1, "More than 24 hours ago"],
      [NOW + 5 * MINUTE + 1, "More than 5 minutes ahead"],
    ] as const;
    for (const [finished, error] of outside) {
      const window = { started_at: iso(finished - MINUTE), finished_at: iso(finished) };
      const res = await post(mount, hallu, run(window));
      expect([res.status, answer(res.text)]).toEqual([400, { field: "finished_at", error }]);
    }
    expect(snapshot()).toBe(before);

    // The window's edges are inside it.
    const oldest = { started_at: iso(NOW - 25 * HOUR), finished_at: iso(NOW - 24 * HOUR) };
    expect((await post(mount, hallu, run(oldest))).status).toBe(204);
    expect((await post(mount, hallu, run({ finished_at: iso(NOW + 5 * MINUTE) }))).status).toBe(
      204,
    );
  });

  test("accepts a job duration of seven days and refuses a start one millisecond earlier", async () => {
    const hallu = await tokenFor("host:hallu");
    const finished = NOW - MINUTE;
    const oldestStart = finished - 7 * DAY;
    const tooOld = await post(
      mount,
      hallu,
      run({ started_at: iso(oldestStart - 1), finished_at: iso(finished) }),
    );
    expect([tooOld.status, answer(tooOld.text)]).toEqual([
      400,
      { field: "started_at", error: "More than 7 days before finished_at" },
    ]);
    expect(row("hallu-zarr")).toBeNull();

    const atLimit = await post(
      mount,
      hallu,
      run({ started_at: iso(oldestStart), finished_at: iso(finished) }),
    );
    expect(atLimit.status).toBe(204);
    expect(row("hallu-zarr")).toMatchObject({ last_started_at: "2026-11-27 11:59:00" });
  });

  test("(2b) a report that is not one is refused by field, never echoing a value", async () => {
    const hallu = await tokenFor("host:hallu");
    const before = snapshot();
    const cases: [unknown, string][] = [
      [{ job: "hallu-zarr", finished_at: iso(NOW) }, "outcome"],
      [{ job: "hallu-zarr", outcome: "ok" }, "finished_at"],
      [run({ outcome: "disabled" }), "outcome"],
      [run({ outcome: "ok", error: "exit_1" }), "error"],
      [run({ outcome: "failed", error: "Exit 1 <b>" }), "error"],
      [run({ started_at: iso(NOW) }), "started_at"],
      [run({ finished_at: "yesterday-ish-SECRETVALUE" }), "finished_at"],
      [{ ...run(), SECRETKEY: 1 }, "body"],
      [{}, "job"],
      [{ outcome: "ok", credentials: [] }, "credentials"],
    ];
    for (const [body, field] of cases) {
      const res = await post(mount, hallu, body);
      expect({ field, status: res.status }).toEqual({ field, status: 400 });
      expect((answer(res.text) as { field?: string }).field).toBe(field);
      expect(res.text).not.toContain("SECRET");
      expect(res.text).not.toContain("<b>");
    }
    const notJson = await post(mount, hallu, "{not json");
    expect(notJson.status).toBe(400);
    const notObject = await post(mount, hallu, "[1]");
    expect(notObject.status).toBe(400);
    expect(snapshot()).toBe(before);
  });

  test("(3) ci:nemar-cli reports its credentials; an unregistered label writes nothing", async () => {
    const ci = await tokenFor("ci:nemar-cli");
    const res = await post(mount, ci, {
      credentials: [
        { label: "GH_TOKEN", state: "expiring", expires_at: "2026-12-20T00:00:00Z" },
        { label: "DOCS_READ_TOKEN", state: "no_expiry", expires_at: null },
      ],
    });
    expect([res.status, res.text]).toEqual([204, ""]);
    expect(credentialRows()).toEqual([
      {
        label: "DOCS_READ_TOKEN",
        source: "ci",
        state: "no_expiry",
        expires_at: null,
        checked_at: "2026-12-04 12:00:00",
      },
      {
        label: "GH_TOKEN",
        source: "ci",
        state: "expiring",
        expires_at: "2026-12-20 00:00:00",
        checked_at: "2026-12-04 12:00:00",
      },
    ]);

    const before = snapshot();
    const unregistered = await post(mount, ci, {
      credentials: [
        { label: "GH_TOKEN", state: "expired", expires_at: "2026-12-01T00:00:00Z" },
        { label: "GITHUB_ADMIN_PAT", state: "ok", expires_at: null },
      ],
    });
    expect([unregistered.status, answer(unregistered.text)]).toEqual([
      400,
      { field: "credentials.1.label", error: "Not a credential this token reports" },
    ]);
    // A host token may not report the CI source's labels, and a valid line beside them is not written.
    const hallu = await tokenFor("host:hallu");
    const crossed = await post(mount, hallu, {
      ...run(),
      credentials: [{ label: "GH_TOKEN", state: "ok", expires_at: null }],
    });
    expect([crossed.status, (answer(crossed.text) as { field?: string }).field]).toEqual([
      400,
      "credentials.0.label",
    ]);
    // The CI token reports no host line.
    const ciLine = await post(mount, ci, run());
    expect([ciLine.status, (answer(ciLine.text) as { field?: string }).field]).toEqual([
      400,
      "job",
    ]);
    const tooMany = await post(mount, ci, {
      credentials: Array.from({ length: 21 }, () => ({
        label: "GH_TOKEN",
        state: "ok",
        expires_at: null,
      })),
    });
    expect([tooMany.status, (answer(tooMany.text) as { field?: string }).field]).toEqual([
      400,
      "credentials",
    ]);
    expect(snapshot()).toBe(before);
  });

  test("(4) an unset or short secret is 503; a 9 KiB body is 413", async () => {
    const hallu = await tokenFor("host:hallu");
    for (const secret of [undefined, "", SECRET.slice(0, 31)]) {
      const res = await post(mount, hallu, run(), env({ HEARTBEAT_PUSH_SECRET: secret }));
      expect({ secret: secret?.length, status: res.status, body: res.text }).toEqual({
        secret: secret?.length,
        status: 503,
        body: JSON.stringify({ error: "Heartbeat push is not configured" }),
      });
    }
    const padded = JSON.stringify({ ...run(), pad: "x".repeat(9 * 1024) });
    expect(padded.length).toBeGreaterThan(MAX_HEARTBEAT_BODY_BYTES);
    const big = await post(mount, hallu, padded);
    expect(big.status).toBe(413);
    // Without a declared length the counted read still stops it.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(padded));
        controller.close();
      },
    });
    const chunked = await send(mount, { method: "POST", token: hallu, body: stream });
    expect(chunked.status).toBe(413);
    expect(row("hallu-zarr")).toBeNull();
  });
});

describe.each([...MOUNTS])("GET /webhooks/heartbeat at mount %p", (mount: string) => {
  test("(5) answers the daily check's last success and nothing else, never cached", async () => {
    const empty = await send(mount, { method: "GET" });
    expect([empty.status, answer(empty.text)]).toEqual([200, { last_check_at: null }]);
    expect(empty.headers.get("Cache-Control")).toBe("no-store");

    // A failing check that never succeeded is still null; another job's success is not the check's.
    db.query(UPSERT_HEARTBEAT_SQL).run(
      HEARTBEAT_CHECK_JOB_ID,
      "worker",
      "2026-12-04 12:00:00",
      "2026-12-04 12:00:05",
      "failed",
      "TypeError",
      1,
      1,
    );
    db.query(UPSERT_HEARTBEAT_SQL).run(
      "auto-import",
      "worker",
      "2026-12-04 12:00:00",
      "2026-12-04 12:00:09",
      "ok",
      null,
      1,
      1,
    );
    expect(JSON.parse((await send(mount, { method: "GET" })).text)).toEqual({
      last_check_at: null,
    });

    db.query(UPSERT_HEARTBEAT_SQL).run(
      HEARTBEAT_CHECK_JOB_ID,
      "worker",
      "2026-12-05 12:00:00",
      "2026-12-05 12:00:07",
      "ok",
      null,
      3,
      9,
    );
    const after = await send(mount, { method: "GET" });
    expect([after.status, after.text]).toEqual([
      200,
      JSON.stringify({ last_check_at: "2026-12-05T12:00:07Z" }),
    ]);
    expect(after.headers.get("Cache-Control")).toBe("no-store");
  });

  test("(5b) a D1 that refuses is the guard's 503, never a null", async () => {
    const refusing = interceptingD1(realD1(db), () => {
      throw new Error(OVERLOADED);
    });
    const res = await send(mount, { method: "GET", env: env({ DB: refusing }) });
    expect(res.status).toBe(503);
    expect(res.text).not.toContain("last_check_at");
  });
});

describe("(6) no token and no secret reaches a log line or an answer", () => {
  test("across every request above", () => {
    expect(tokens.size).toBeGreaterThan(3);
    expect(bodies.length).toBeGreaterThan(50);
    expect(lines.length).toBeGreaterThan(20);
    const hexes = [...tokens].map((t) => t.slice(t.indexOf(".") + 1));
    for (const text of [...bodies, ...lines]) {
      for (const secret of [SECRET, OTHER_SECRET, ...hexes]) {
        expect(text.includes(secret)).toBe(false);
      }
    }
  });
});
