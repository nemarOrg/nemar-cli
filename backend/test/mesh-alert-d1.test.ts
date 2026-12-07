/**
 * The MeSH mirror's admin alert (`evaluateMeshAlert`) on Miniflare D1 with every migration
 * applied, seeded admin accounts and the local Resend stand-in (`helpers/resend.ts`): the real
 * mail module builds and sends each message, only `api.resend.com` is redirected to loopback.
 * Admin mail is opted in for the test environment the way the storage-policy alert's test does it
 * (`DEV_ADMIN_NOTIFICATIONS=1` plus an allowlist of the seeded addresses), except in the test that
 * proves a non-production Worker sends nothing.
 *
 * The mirror is brought into each state through the store's own writes: `loadMeshFixture` serves
 * the committed excerpt as MeSH 2026, and `writeMeshSyncState` records what the last check saw.
 *
 * Each window is tested at its boundary, matching its comparison as written: `behind_year` from
 * 4 January 00:00 UTC, `newer_release_unloaded` from exactly 3 days, `check_failing` past exactly
 * 35 days, a repeat held for 7 days at the second's resolution of `audit_log.timestamp`, and
 * `empty` quiet while a load advances (no error recorded, written to within 48 hours, started
 * within 72).
 *
 * MUTATIONS (each fails a test below): make the weekly claim's NOT EXISTS always true (the repeat
 * test); drop the 3-day grace on `newer_release_unloaded`; drop the 4 January start of
 * `behind_year`; drop the release of a claim nobody received; delete the alert's own production
 * guard (the non-production test); drop any clause of the `empty` rule.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { Miniflare } from "miniflare";
import {
  MESH_ALERT_ACTION,
  type MeshAlertEvaluation,
  evaluateMeshAlert,
} from "../src/services/mesh/alert";
import {
  beginMeshGeneration,
  recordMeshLoadError,
  writeMeshSyncState,
} from "../src/services/mesh/store";
import type { Bindings } from "../src/types/bindings";
import { MESH_SOURCE_2026, loadMeshFixture } from "./helpers/mesh-mirror";
import { applyMigrations, migrationFiles } from "./helpers/miniflare-d1";
import { keepMiniflareForFile, selectOne } from "./helpers/miniflare-lifecycle";
import {
  type CapturedEmail,
  type FakeResendOptions,
  subjects,
  withFakeResend,
} from "./helpers/resend";

const ADMIN_A = "mesh-admin-a@example.org";
const ADMIN_B = "mesh-admin-b@example.org";
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-03-02T12:00:00Z");
const SERVED = {
  year: MESH_SOURCE_2026.meshYear,
  lastModified: MESH_SOURCE_2026.lastModified,
  etag: MESH_SOURCE_2026.etag,
};
const NEWER = { year: 2026, lastModified: "Mon, 01 Feb 2027 10:00:00 GMT", etag: '"newer"' };

let counter = 0;
const DB_COUNT = 20;
let db: D1Database;

/**
 * The file's Miniflare with twenty databases. Each test takes the next one in its `beforeEach`; the
 * start resets the count, because a replacement instance has all twenty untouched.
 */
const kept = keepMiniflareForFile({
  start: async () => {
    counter = 0;
    return {
      mf: new Miniflare({
        modules: true,
        script: "export default { fetch() { return new Response('ok'); } }",
        d1Databases: Object.fromEntries(
          Array.from({ length: DB_COUNT }, (_, i) => [`DB${i + 1}`, `mesh-alert-${i + 1}`]),
        ),
      }),
    };
  },
  probe: async ({ mf }) => selectOne(await mf.getD1Database("DB1")),
});

/**
 * Applying every migration to a fresh database can take well past Bun's 5 s hook default on a loaded
 * CI runner.
 */
const SETUP_TIMEOUT_MS = 180_000;
let setup: Promise<void> | undefined;

beforeEach(() => {
  setup = (async () => {
    counter += 1;
    if (counter > DB_COUNT) throw new Error("raise DB_COUNT");
    db = (await kept.current.mf.getD1Database(`DB${counter}`)) as unknown as D1Database;
    await applyMigrations(db, migrationFiles());
    for (const email of [ADMIN_A, ADMIN_B]) {
      await db
        .prepare(
          `INSERT INTO users (username, email, password_hash, status, role, email_verified)
           VALUES (?, ?, 'x', 'approved', 'admin', 1)`,
        )
        .bind(email.split("@")[0], email)
        .run();
    }
  })();
  return setup;
}, SETUP_TIMEOUT_MS);

function env(extra: Partial<Bindings> = {}): Bindings {
  return {
    DB: db,
    ENVIRONMENT: "test",
    DEV_ADMIN_NOTIFICATIONS: "1",
    DEV_EMAIL_ALLOWLIST: `${ADMIN_A},${ADMIN_B}`,
    RESEND_API_KEY: "re_test",
    FROM_EMAIL: "NEMAR <noreply@nemar.org>",
    ...extra,
  } as Bindings;
}

/** Evaluate at `now` against the Resend stand-in; the evaluation and the subjects sent. */
async function evaluate(
  now: Date,
  opts: { env?: Partial<Bindings>; resend?: FakeResendOptions } = {},
): Promise<{ evaluation: MeshAlertEvaluation; sent: string[]; calls: CapturedEmail[] }> {
  return withFakeResend(async (calls) => {
    const evaluation = await evaluateMeshAlert(env(opts.env), now);
    return { evaluation, sent: subjects(calls), calls };
  }, opts.resend);
}

async function stamps(condition?: string): Promise<number> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND (? IS NULL OR resource_id = ?)",
    )
    .bind(MESH_ALERT_ACTION, condition ?? null, condition ?? null)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

/** Serve MeSH 2026, and record a check at `checkedAt` that saw `seen` first at `seenAt`. */
async function servedMirror(opts: {
  checkedAt: Date;
  seen?: { year: number; lastModified: string | null; etag: string | null };
  seenAt?: Date;
}): Promise<void> {
  await loadMeshFixture(db, new Date("2026-02-01T00:00:00Z"));
  await writeMeshSyncState(
    db,
    {
      lastCheckAt: opts.checkedAt.toISOString(),
      lastCheckOkAt: opts.checkedAt.toISOString(),
      newestSeen: {
        ...(opts.seen ?? SERVED),
        at: (opts.seenAt ?? opts.checkedAt).toISOString(),
      },
    },
    opts.checkedAt,
  );
}

/** Record a check attempted at `at` that failed, as the sync's check step records one. */
async function failedCheck(at: Date): Promise<void> {
  await writeMeshSyncState(
    db,
    { lastCheckAt: at.toISOString(), lastCheckError: "NLM could not be read: HTTP 503" },
    at,
  );
}

describe("an empty mirror", () => {
  test("is quiet before any check has been attempted", async () => {
    const r = await evaluate(NOW);
    expect(r.evaluation).toEqual({ conditions: [], mailed: [] });
    expect(r.calls).toHaveLength(0);
  });

  test("is quiet while a load written to 1 day ago is in progress, and mails once it stalls 3 days", async () => {
    await failedCheck(new Date(NOW.getTime() - 3 * DAY));
    await beginMeshGeneration(db, MESH_SOURCE_2026, new Date(NOW.getTime() - DAY));
    const inProgress = await evaluate(NOW);
    expect(inProgress.evaluation).toEqual({ conditions: [], mailed: [] });

    const stalled = await evaluate(new Date(NOW.getTime() + 2 * DAY));
    expect(stalled.evaluation).toEqual({ conditions: ["empty"], mailed: ["empty"] });
  });

  test("the 48-hour load window: quiet at 48 hours minus 1 ms, mails at exactly 48 hours", async () => {
    await failedCheck(NOW);
    await beginMeshGeneration(db, MESH_SOURCE_2026, NOW);
    const quiet = await evaluate(new Date(NOW.getTime() + 2 * DAY - 1));
    expect(quiet.evaluation.conditions).toEqual([]);
    const due = await evaluate(new Date(NOW.getTime() + 2 * DAY));
    expect(due.evaluation.conditions).toEqual(["empty"]);
  });

  /** Open a load at `startedAt`; then, at `writtenAt`, record `error` on it as a step does. */
  async function loadOpened(startedAt: Date, writtenAt: Date, error: string | null): Promise<void> {
    const begun = await beginMeshGeneration(db, MESH_SOURCE_2026, startedAt);
    if (!("generation" in begun)) throw new Error(`no generation: ${JSON.stringify(begun)}`);
    await recordMeshLoadError(db, begun.generation, error, writtenAt);
  }

  test("a clean load started 1 day ago and written to 1 day ago is in progress: quiet", async () => {
    await failedCheck(new Date(NOW.getTime() - DAY));
    await loadOpened(new Date(NOW.getTime() - DAY), new Date(NOW.getTime() - DAY), null);
    const r = await evaluate(NOW);
    expect(r.evaluation).toEqual({ conditions: [], mailed: [] });
  });

  test("a load whose last step failed is not in progress, though written to 1 day ago: mails empty", async () => {
    // Started 2 days ago, inside the 72-hour overrun, so only the recorded error decides.
    await failedCheck(new Date(NOW.getTime() - 2 * DAY));
    await loadOpened(
      new Date(NOW.getTime() - 2 * DAY),
      new Date(NOW.getTime() - DAY),
      "HTTP 503 reading desc2026.gz",
    );
    const r = await evaluate(NOW);
    expect(r.evaluation).toEqual({ conditions: ["empty"], mailed: ["empty"] });
  });

  test("a clean load written to 1 day ago but started 4 days ago has overrun: mails empty", async () => {
    await failedCheck(new Date(NOW.getTime() - 4 * DAY));
    await loadOpened(new Date(NOW.getTime() - 4 * DAY), new Date(NOW.getTime() - DAY), null);
    const r = await evaluate(NOW);
    expect(r.evaluation).toEqual({ conditions: ["empty"], mailed: ["empty"] });
  });

  test("after a failed first check with nothing loading: mails both admins once, held for 7 days, mails again after", async () => {
    await failedCheck(NOW);
    const first = await evaluate(NOW);
    expect(first.evaluation).toEqual({ conditions: ["empty"], mailed: ["empty"] });
    expect(first.sent).toHaveLength(2);
    expect(first.sent[0]).toBe("[NEMAR] MeSH mirror: The MeSH mirror serves no release");
    const to = first.calls.map((c) => (c.body as { to: string[] }).to[0]).sort();
    expect(to).toEqual([ADMIN_A, ADMIN_B]);
    const html = (first.calls[0].body as { html: string }).html;
    expect(html).toContain("Condition: empty.");
    expect(html).toContain("Served release: none.");
    expect(html).toContain("nemar admin mesh status");
    expect(html).toContain("nemar admin mesh sync");
    expect(await stamps("empty")).toBe(1);

    const repeat = await evaluate(new Date(NOW.getTime() + 7 * DAY - 1000));
    expect(repeat.evaluation).toEqual({ conditions: ["empty"], mailed: [] });
    expect(repeat.sent).toHaveLength(0);

    // Exactly 7 days: the held stamp is no longer later than now minus 7 days.
    const later = await evaluate(new Date(NOW.getTime() + 7 * DAY));
    expect(later.evaluation.mailed).toEqual(["empty"]);
    expect(later.sent).toHaveLength(2);
    expect(await stamps("empty")).toBe(2);
  });

  test("a claim whose send reached nobody is released, so the next run mails", async () => {
    await failedCheck(NOW);
    const failed = await evaluate(NOW, { resend: { status: 500 } });
    expect(failed.calls).toHaveLength(2);
    expect(failed.evaluation.mailed).toEqual([]);
    expect(await stamps()).toBe(0);

    const retried = await evaluate(new Date(NOW.getTime() + DAY));
    expect(retried.evaluation.mailed).toEqual(["empty"]);
    expect(retried.sent).toHaveLength(2);
  });

  test("a non-production Worker evaluates nothing, sends nothing and claims nothing", async () => {
    await failedCheck(NOW);
    const r = await evaluate(NOW, {
      env: { ENVIRONMENT: "staging", DEV_ADMIN_NOTIFICATIONS: undefined },
    });
    expect(r.calls).toHaveLength(0);
    expect(r.evaluation).toEqual({ conditions: [], mailed: [] });
    expect(await stamps()).toBe(0);
  });
});

describe("a served mirror", () => {
  test("a current mirror sends nothing", async () => {
    await servedMirror({ checkedAt: NOW });
    const r = await evaluate(NOW);
    expect(r.evaluation).toEqual({ conditions: [], mailed: [] });
    expect(r.calls).toHaveLength(0);
    expect(await stamps()).toBe(0);
  });

  test("behind_year: quiet on 3 January at 23:59, mailed from 4 January at 00:00 UTC", async () => {
    await servedMirror({ checkedAt: new Date("2027-01-01T05:20:00Z") });
    const early = await evaluate(new Date("2027-01-03T23:59:00Z"));
    expect(early.evaluation).toEqual({ conditions: [], mailed: [] });
    expect(early.calls).toHaveLength(0);

    const due = await evaluate(new Date("2027-01-04T00:00:00Z"));
    expect(due.evaluation).toEqual({ conditions: ["behind_year"], mailed: ["behind_year"] });
    expect(due.sent[0]).toBe(
      "[NEMAR] MeSH mirror: The MeSH mirror serves a release from before 2027",
    );
    const html = (due.calls[0].body as { html: string }).html;
    expect(html).toContain(
      "Served release: MeSH 2026, Last-Modified Wed, 12 Aug 2026 18:33:47 GMT",
    );
    expect(html).toContain("14 descriptors and 88 terms");
  });

  test("newer_release_unloaded: quiet when seen 1 day ago or 3 days minus 1 ms ago, mailed at exactly 3 days", async () => {
    await servedMirror({ checkedAt: NOW, seen: NEWER, seenAt: NOW });
    const fresh = await evaluate(new Date(NOW.getTime() + DAY));
    expect(fresh.evaluation).toEqual({ conditions: [], mailed: [] });
    expect(fresh.calls).toHaveLength(0);
    const edge = await evaluate(new Date(NOW.getTime() + 3 * DAY - 1));
    expect(edge.evaluation).toEqual({ conditions: [], mailed: [] });

    const old = await evaluate(new Date(NOW.getTime() + 3 * DAY));
    expect(old.evaluation).toEqual({
      conditions: ["newer_release_unloaded"],
      mailed: ["newer_release_unloaded"],
    });
    expect((old.calls[0].body as { html: string }).html).toContain(
      "Newest file seen: desc2026.gz, Last-Modified Mon, 01 Feb 2027 10:00:00 GMT",
    );
  });

  test("check_failing: quiet at exactly 35 days without a successful check, mailed 1 ms later", async () => {
    await servedMirror({ checkedAt: NOW });
    await writeMeshSyncState(
      db,
      { lastCheckAt: NOW.toISOString(), lastCheckError: "NLM could not be read: HTTP 503" },
      NOW,
    );
    const at35 = await evaluate(new Date(NOW.getTime() + 35 * DAY));
    expect(at35.evaluation).toEqual({ conditions: [], mailed: [] });

    const at36 = await evaluate(new Date(NOW.getTime() + 35 * DAY + 1));
    expect(at36.evaluation).toEqual({ conditions: ["check_failing"], mailed: ["check_failing"] });
    expect((at36.calls[0].body as { html: string }).html).toContain(
      "error: NLM could not be read: HTTP 503",
    );
  });

  test("load_refused: the newest file seen is the refused one", async () => {
    await servedMirror({ checkedAt: NOW, seen: NEWER });
    await writeMeshSyncState(
      db,
      {
        refused: {
          ...NEWER,
          etag: NEWER.etag.replace(/^/, "W/"),
          reason: "below_floor",
          at: NOW.toISOString(),
        },
      },
      NOW,
    );
    const r = await evaluate(NOW);
    expect(r.evaluation).toEqual({ conditions: ["load_refused"], mailed: ["load_refused"] });
    expect(r.sent[0]).toBe(
      "[NEMAR] MeSH mirror: The MeSH mirror refused to load NLM's newest file",
    );
    expect((r.calls[0].body as { html: string }).html).toContain("reason below_floor");
  });
});
