/**
 * The `last_error` invariant (epic #1306, ADR 0051):
 *
 *   A SPECIFIC error message must never be overwritten by a GENERIC one.
 *
 * Two layers:
 *   - the pure rule (isGenericImportError / resolveImportError), and
 *   - the regression it exists to prevent, driven through the REAL recovery
 *     path against real in-memory SQLite with every migration applied.
 *
 * The regression test is the point of this file. `runImportRecovery` used to
 * overwrite `last_error` with `quarantined: <reason>`, which does not contain
 * the literal `[openneuro-upstream-inaccessible]` marker that
 * IMPORT_RETRY_CANDIDATES_QUERY requires to re-select a quarantined row. So a
 * dataset quarantined for being upstream-inaccessible could never be retried.
 *
 * The pre-existing test for that query (import-retry.test.ts) missed it by
 * hand-building its fixture as `quarantined: ${OPENNEURO_UPSTREAM_MARKER}` -- a
 * string production never writes -- so it asserted the intent rather than the
 * behaviour. Here the fixture is produced BY the production code path.
 */

import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { registerImportStateRoutes } from "../src/routes/callbacks/import-state";
import type { WebhookRouter } from "../src/routes/webhooks/shared";
import {
  GENERIC_IMPORT_ERROR_PREFIXES,
  isCascadingFinalizeError,
  isGenericImportError,
  resolveImportError,
  storedErrorIsSpecificSql,
} from "../src/services/import-error";
import { classifyImportFailure } from "../src/services/import-failure-cause";
import { OPENNEURO_UPSTREAM_MARKER, runImportRecovery } from "../src/services/import-recovery";
import {
  IMPORT_RETRY_CANDIDATES_QUERY,
  retryCandidateInput,
  runRetryTick,
} from "../src/services/import-retry";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

// The real message the CLI emits for an upstream-inaccessible prepare, marker
// included. Mirrors src/lib/import-openneuro.ts.
const UPSTREAM_MESSAGE = `${OPENNEURO_UPSTREAM_MARKER} OpenNeuro objects not anonymously readable; NEMAR has no signed OpenNeuro login (see run log)`;

// ---------------------------------------------------------------------------
// The pure rule
// ---------------------------------------------------------------------------

describe("isGenericImportError", () => {
  test("absence of information counts as generic", () => {
    expect(isGenericImportError(null)).toBe(true);
    expect(isGenericImportError(undefined)).toBe(true);
    expect(isGenericImportError("")).toBe(true);
    expect(isGenericImportError("   ")).toBe(true);
  });

  test("every declared bookkeeping prefix is generic", () => {
    for (const prefix of GENERIC_IMPORT_ERROR_PREFIXES) {
      expect(isGenericImportError(`${prefix}whatever`)).toBe(true);
    }
  });

  test("the strings the pipeline actually writes are generic", () => {
    expect(isGenericImportError("terminal: prepare=failure copy=failure finalize=failure")).toBe(
      true,
    );
    expect(isGenericImportError("quarantined: upstream_inaccessible")).toBe(true);
    expect(isGenericImportError("auto-rollback: unambiguous_orphan")).toBe(true);
    expect(isGenericImportError("stuck > 6h (scheduled sweep)")).toBe(true);
  });

  test("a real diagnosis is specific", () => {
    expect(isGenericImportError(UPSTREAM_MESSAGE)).toBe(false);
    expect(
      isGenericImportError(
        "Failed to push: remote: Invalid username or token. Password authentication is not supported for Git operations.",
      ),
    ).toBe(false);
    expect(
      isGenericImportError(
        "Failed to configure S3 remote: The bucket already exists, and its annex-uuid file indicates it is used by a different special remote.",
      ),
    ).toBe(false);
  });
});

describe("resolveImportError", () => {
  test("a generic incoming never overwrites a specific stored", () => {
    expect(resolveImportError(UPSTREAM_MESSAGE, "terminal: prepare=failure")).toBe(
      UPSTREAM_MESSAGE,
    );
    expect(resolveImportError(UPSTREAM_MESSAGE, "quarantined: upstream_inaccessible")).toBe(
      UPSTREAM_MESSAGE,
    );
    expect(resolveImportError(UPSTREAM_MESSAGE, null)).toBe(UPSTREAM_MESSAGE);
  });

  test("a specific incoming always wins -- a better diagnosis replaces an earlier one", () => {
    expect(resolveImportError("terminal: prepare=failure", UPSTREAM_MESSAGE)).toBe(
      UPSTREAM_MESSAGE,
    );
    expect(resolveImportError(UPSTREAM_MESSAGE, "Failed to push: GH013")).toBe(
      "Failed to push: GH013",
    );
  });

  test("generic replaces generic, so bookkeeping still updates", () => {
    expect(resolveImportError("terminal: prepare=failure", "quarantined: has_doi")).toBe(
      "quarantined: has_doi",
    );
    expect(resolveImportError(null, "terminal: prepare=failure")).toBe("terminal: prepare=failure");
  });
});

// ---------------------------------------------------------------------------
// The two halves of one rule must agree
// ---------------------------------------------------------------------------

/**
 * `isGenericImportError` (TypeScript, applied to the INCOMING message) and
 * `storedErrorIsSpecificSql` (SQL, applied to the STORED one) state the same rule
 * in two languages. Nothing in the type system makes them agree, so agreement is
 * asserted here, against real SQLite rather than against a re-typed pattern.
 *
 * The corpus deliberately includes the cases where SQLite's defaults diverge from
 * JS: `LIKE` is case-insensitive for ASCII, and bare `TRIM()` strips spaces but
 * not tabs or newlines. Both produced real divergences before the SQL side moved
 * to a `substr` comparison with an explicit trim character set.
 */
describe("the SQL half agrees with the TypeScript half", () => {
  const corpus: (string | null)[] = [
    // what the pipeline actually writes
    "terminal: prepare=failure copy=failure finalize=failure",
    "quarantined: upstream_inaccessible",
    "auto-rollback: unambiguous_orphan",
    "stuck > 6h (scheduled sweep)",
    // real diagnoses
    UPSTREAM_MESSAGE,
    "Failed to push: remote: Invalid username or token.",
    "fatal: Authentication failed for 'https://github.com/nemarDatasets/on000001.git/'",
    // case: LIKE would fold these into the generic bucket, startsWith does not
    "Terminal: prepare=failure",
    "TERMINAL: prepare=failure",
    "Quarantined: something",
    // leading whitespace: bare TRIM() strips only the spaces
    "\tterminal: prepare=failure",
    "\nterminal: prepare=failure",
    "\r\nquarantined: has_doi",
    "  terminal: prepare=failure",
    // boundaries
    "terminal:",
    "stuck > 6h",
    "",
    "   ",
    null,
  ];

  test("every message classifies identically on both sides", () => {
    const db = freshDb();
    // A named parameter, because storedErrorIsSpecificSql inlines its expression
    // once per prefix -- a positional `?` would multiply the binds.
    const query = db.query<{ generic: number }, { $e: string | null }>(
      `SELECT NOT (${storedErrorIsSpecificSql("$e")}) AS generic`,
    );

    for (const message of corpus) {
      const sqlSaysGeneric = Boolean(query.get({ $e: message })?.generic);
      expect({ message, generic: sqlSaysGeneric }).toEqual({
        message,
        generic: isGenericImportError(message),
      });
    }
  });

  test("each declared prefix is generic in SQL too, with its real body", () => {
    const db = freshDb();
    const query = db.query<{ generic: number }, { $e: string }>(
      `SELECT NOT (${storedErrorIsSpecificSql("$e")}) AS generic`,
    );
    for (const prefix of GENERIC_IMPORT_ERROR_PREFIXES) {
      expect(Boolean(query.get({ $e: `${prefix}whatever` })?.generic)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// The regression, driven through the real recovery path
// ---------------------------------------------------------------------------

/** Seed a `failed` import_jobs row plus the datasets row recovery reads. */
function seedFailedImport(db: Database, datasetId: string, lastError: string): void {
  db.query(
    `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, last_error)
     VALUES (?, 'openneuro', ?, 'prepare', 'failed', ?)`,
  ).run(datasetId, `ds${datasetId.slice(2)}`, lastError);
  db.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, visibility, status)
     VALUES (?, 'test', 1, 'private', 'active')`,
  ).run(datasetId);
}

function retryCandidateIds(db: Database): string[] {
  return (
    db.query(IMPORT_RETRY_CANDIDATES_QUERY).all("2099-01-01 00:00:00", 100) as {
      dataset_id: string;
    }[]
  ).map((r) => r.dataset_id);
}

describe("recovery preserves the marker the retry engine needs", () => {
  // No email config -> alertAdmins is a no-op. Auto-rollback off, so the
  // marker path goes straight to quarantine with no cascade.
  const env = { ENVIRONMENT: "test" } as unknown as Bindings;

  test("an upstream-inaccessible quarantine stays retryable", async () => {
    const db = freshDb();
    seedFailedImport(db, "on000001", UPSTREAM_MESSAGE);

    const status = await runImportRecovery(realD1(db), env, "on000001");
    expect(status).toBe("quarantined");

    const row = db
      .query("SELECT status, last_error FROM import_jobs WHERE dataset_id = ?")
      .get("on000001") as { status: string; last_error: string | null };

    expect(row.status).toBe("quarantined");
    // The marker must survive recovery, verbatim.
    expect(row.last_error).toContain(OPENNEURO_UPSTREAM_MARKER);
    // ...and therefore the row is still a retry candidate. This is the
    // assertion that fails without the fix: recovery used to write
    // "quarantined: upstream_inaccessible", which drops the bracketed marker
    // and makes the row invisible to the candidate query forever.
    expect(retryCandidateIds(db)).toContain("on000001");
  });

  test("a quarantine with no specific error still records the reason", async () => {
    const db = freshDb();
    // Generic stored error -> nothing to protect, so bookkeeping is written.
    seedFailedImport(db, "on000002", "terminal: prepare=failure copy=failure finalize=failure");

    await runImportRecovery(realD1(db), env, "on000002");

    const row = db
      .query("SELECT status, last_error FROM import_jobs WHERE dataset_id = ?")
      .get("on000002") as { status: string; last_error: string | null };

    expect(row.status).toBe("quarantined");
    expect(row.last_error).toStartWith("quarantined: ");
    // Not upstream-inaccessible, so correctly NOT a retry candidate.
    expect(retryCandidateIds(db)).not.toContain("on000002");
  });
});

// ---------------------------------------------------------------------------
// Real HTTP route: copy failure must survive finalize's cascading verify line
// ---------------------------------------------------------------------------

describe("POST /webhooks/import-state preserves copy diagnosis across cascading finalize", () => {
  const TOKEN = "test-import-state-token-0123456789";
  const FINALIZE_MISSING =
    "108 of 108 objects missing or wrong size at the destination. 108 copied from upstream: re-run the copy phase (a shard likely failed or was cancelled).";
  const COPY_UPSTREAM_403 = `${OPENNEURO_UPSTREAM_MARKER} [copy 0/8] 10 of 10 files failed (OpenNeuro refuses these objects: an anonymous read of each returned HTTP 403, or 404 after a signed 403)`;

  function makeApp() {
    const app = new Hono<{ Bindings: Bindings }>();
    registerImportStateRoutes(app as unknown as WebhookRouter);
    return app;
  }

  async function postState(
    app: ReturnType<typeof makeApp>,
    db: Database,
    body: Record<string, unknown>,
    pending: Promise<unknown>[],
    extraEnv: Partial<Bindings> = {},
  ): Promise<Response> {
    const env = {
      ENVIRONMENT: "test",
      DB: realD1(db),
      NEMAR_WEBHOOK_TOKEN: TOKEN,
      ...extraEnv,
    } as unknown as Bindings;
    const ctx = {
      waitUntil(p: Promise<unknown>) {
        pending.push(p);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;
    return app.fetch(
      new Request("https://api.nemar.org/import-state", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Token": TOKEN },
        body: JSON.stringify(body),
      }),
      env,
      ctx,
    );
  }

  test("isCascadingFinalizeError matches only finalize verifyManifestObjects lines", () => {
    expect(isCascadingFinalizeError("finalize", FINALIZE_MISSING)).toBe(true);
    expect(isCascadingFinalizeError("copy", FINALIZE_MISSING)).toBe(false);
    expect(isCascadingFinalizeError("finalize", "Failed to request publication: 500")).toBe(false);
    expect(isCascadingFinalizeError("finalize", null)).toBe(false);
  });

  test("cascading finalize failure cannot overwrite copy's upstream-403 marker before recovery runs", async () => {
    const db = freshDb();
    const app = makeApp();
    const pending: Promise<unknown>[] = [];
    // Seed the exact post-copy-failure state when copy's async waitUntil
    // recovery was dropped/delayed before finalize arrived (so the row is still
    // non-terminal `failed` with copy's upstream-403 diagnosis in last_error).
    seedFailedImport(db, "on008798", COPY_UPSTREAM_403);
    db.query("UPDATE import_jobs SET stage = 'copy' WHERE dataset_id = 'on008798'").run();

    // finalize still runs under `if: !cancelled()`, posts finalizing then
    // verifyManifestObjects's missing-objects line.
    expect(
      (
        await postState(
          app,
          db,
          {
            dataset_id: "on008798",
            source: "openneuro",
            source_id: "ds008798",
            stage: "finalize",
            status: "finalizing",
          },
          pending,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await postState(
          app,
          db,
          {
            dataset_id: "on008798",
            source: "openneuro",
            source_id: "ds008798",
            stage: "finalize",
            status: "failed",
            error_message: FINALIZE_MISSING,
          },
          pending,
          { IMPORT_AUTO_ROLLBACK: "true" },
        )
      ).status,
    ).toBe(200);

    await Promise.all(pending);

    const row = db
      .query("SELECT status, last_error FROM import_jobs WHERE dataset_id = ?")
      .get("on008798") as { status: string; last_error: string | null };
    // Copy's marker survived finalize, so even with IMPORT_AUTO_ROLLBACK=true
    // recovery quarantined (retryable) instead of rolling back.
    expect(row.status).toBe("quarantined");
    expect(row.last_error).toBe(COPY_UPSTREAM_403);
    expect(retryCandidateIds(db)).toContain("on008798");
  });

  test("when copy recorded nothing, finalize's missing-objects line is stored and protected from generic roll-ups", async () => {
    const db = freshDb();
    const app = makeApp();
    const pending: Promise<unknown>[] = [];

    await postState(
      app,
      db,
      {
        dataset_id: "on008544",
        source: "openneuro",
        source_id: "ds008544",
        stage: "prepare",
        status: "preparing",
      },
      pending,
    );
    await postState(
      app,
      db,
      {
        dataset_id: "on008544",
        source: "openneuro",
        source_id: "ds008544",
        stage: "finalize",
        status: "failed",
        error_message: FINALIZE_MISSING,
      },
      pending,
    );
    await postState(
      app,
      db,
      {
        dataset_id: "on008544",
        source: "openneuro",
        source_id: "ds008544",
        stage: "finalize",
        status: "failed",
        error_message: "terminal: prepare=success copy=failure finalize=failure",
      },
      pending,
    );
    await Promise.all(pending);

    const row = db
      .query("SELECT last_error FROM import_jobs WHERE dataset_id = ?")
      .get("on008544") as { last_error: string | null };
    expect(row.last_error).toBe(FINALIZE_MISSING);
  });

  // -------------------------------------------------------------------------
  // The cascade rule protects only an error of the CURRENT attempt (ADR 0158,
  // amendment of 2026-12-05). Nothing clears last_error between attempts: a
  // retry dispatch posts no `preparing`, so attempt 1's marker is still on the
  // row when attempt 2's finalize reports.
  // -------------------------------------------------------------------------

  const FINALIZE_ATTEMPT_2 =
    "2 of 108 objects missing or wrong size at the destination. 0 copied from upstream: re-run the copy phase (a shard likely failed or was cancelled).";
  const job = (id: string, stage: string, status: string, errorMessage?: string) => ({
    dataset_id: id,
    source: "openneuro",
    source_id: `ds${id.slice(2)}`,
    stage,
    status,
    ...(errorMessage === undefined ? {} : { error_message: errorMessage }),
  });
  const read = (db: Database, id: string) =>
    db.query("SELECT status, stage, last_error FROM import_jobs WHERE dataset_id = ?").get(id) as {
      status: string;
      stage: string;
      last_error: string | null;
    };

  test("attempt 2's finalize finding replaces attempt 1's upstream marker and does not classify upstream_inaccessible", async () => {
    const db = freshDb();
    const app = makeApp();
    const id = "on008799";
    db.query(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, visibility, status)
       VALUES (?, 'test', 1, 'private', 'active')`,
    ).run(id);

    // Attempt 1, through the route: the copy is refused, recovery quarantines with the marker.
    const first: Promise<unknown>[] = [];
    expect((await postState(app, db, job(id, "copy", "copying"), first)).status).toBe(200);
    expect(
      (await postState(app, db, job(id, "copy", "failed", COPY_UPSTREAM_403), first)).status,
    ).toBe(200);
    await Promise.all(first);
    expect(read(db, id)).toEqual({
      status: "quarantined",
      stage: "copy",
      last_error: COPY_UPSTREAM_403,
    });

    // Attempt 1 happened a day ago. The stamps have one-second resolution, so without this the
    // retry below would start in the very second the failure landed and the two attempts could
    // not be told apart; production waits at least 30 minutes between them.
    db.query(
      `UPDATE import_jobs
          SET completed_at = datetime(completed_at, '-1 day'),
              updated_at = datetime(updated_at, '-1 day'),
              attempt_started_at = datetime(attempt_started_at, '-1 day')
        WHERE dataset_id = ?`,
    ).run(id);

    // The retry engine's real claim and attempt stamp; only the GitHub transport is the seam.
    const now = Date.now();
    const sent: string[] = [];
    const candidates = db.query(IMPORT_RETRY_CANDIDATES_QUERY).all(
      new Date(now)
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d+Z$/, ""),
      25,
    ) as never[];
    expect(candidates).toHaveLength(1);
    const tick = await runRetryTick(
      { ENVIRONMENT: "test", DB: realD1(db) } as unknown as Bindings,
      candidates.map((r) => retryCandidateInput(r, { complete: false }, now)),
      now,
      {
        token: async () => "test-pat",
        dispatch: async (sourceId) => {
          sent.push(sourceId);
        },
      },
    );
    expect(tick.dispatched).toBe(1);
    expect(sent).toEqual(["ds008799"]);
    // The claim moved the quarantine to `failed` and left attempt 1's marker in place.
    expect(read(db, id)).toMatchObject({ status: "failed", last_error: COPY_UPSTREAM_403 });

    // Attempt 2: the copy succeeds, finalize finds two objects wrong at the destination.
    const second: Promise<unknown>[] = [];
    expect((await postState(app, db, job(id, "copy", "copying"), second)).status).toBe(200);
    expect((await postState(app, db, job(id, "finalize", "finalizing"), second)).status).toBe(200);
    expect(read(db, id).last_error).toBe(COPY_UPSTREAM_403);
    expect(
      (await postState(app, db, job(id, "finalize", "failed", FINALIZE_ATTEMPT_2), second)).status,
    ).toBe(200);
    await Promise.all(second);

    const row = read(db, id);
    expect(row.last_error).toStartWith(FINALIZE_ATTEMPT_2);
    expect(row.last_error).not.toContain(OPENNEURO_UPSTREAM_MARKER);
    expect(classifyImportFailure({ stage: row.stage, lastError: row.last_error }).cause).not.toBe(
      "upstream_inaccessible",
    );
    // A destination-side fault is not in the upstream lane: no marker, so no quarantine retry.
    expect(row.status).toBe("quarantined");
    expect(retryCandidateIds(db)).not.toContain(id);
    const reason = db
      .query(
        "SELECT json_extract(details, '$.reason') AS reason FROM audit_log WHERE action = 'import_quarantined' AND resource_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(id) as { reason: string } | null;
    expect(reason?.reason).not.toBe("upstream_inaccessible");
  });

  // The comparison itself, one row each side of it. `completed_at` equal to the stamp is the
  // current attempt (a failure can land in the second its attempt started); a stamp one second
  // later than the failure is the next attempt.
  for (const [name, completedAt, startedAt, kept] of [
    ["failure after the stamp: current attempt", "2026-12-05 10:00:05", "2026-12-05 10:00:00", 1],
    [
      "failure in the stamp's second: current attempt",
      "2026-12-05 10:00:00",
      "2026-12-05 10:00:00",
      1,
    ],
    [
      "stamp after the failure: an earlier attempt's error",
      "2026-12-05 10:00:00",
      "2026-12-05 10:00:01",
      0,
    ],
    ["no stamp (a row from before stamping): kept", "2026-12-05 10:00:00", null, 1],
  ] as const) {
    test(`within-attempt rule, ${name}`, async () => {
      const db = freshDb();
      const app = makeApp();
      const pending: Promise<unknown>[] = [];
      seedFailedImport(db, "on008800", COPY_UPSTREAM_403);
      db.query(
        `UPDATE import_jobs SET stage = 'copy', completed_at = ?, updated_at = ?,
                attempt_started_at = ? WHERE dataset_id = 'on008800'`,
      ).run(completedAt, completedAt, startedAt);
      expect(
        (await postState(app, db, job("on008800", "finalize", "failed", FINALIZE_MISSING), pending))
          .status,
      ).toBe(200);
      await Promise.all(pending);
      const stored = read(db, "on008800").last_error ?? "";
      expect(stored.startsWith(kept ? COPY_UPSTREAM_403 : FINALIZE_MISSING)).toBe(true);
      expect(stored.includes(OPENNEURO_UPSTREAM_MARKER)).toBe(kept === 1);
    });
  }
});
