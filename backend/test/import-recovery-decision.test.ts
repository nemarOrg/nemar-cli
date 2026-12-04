/**
 * Tests for decideImportRecovery (epic #749, Phase 5 / #754): rollback ONLY for
 * the unambiguous orphan; every other case quarantines (safety-critical — pin
 * every branch). Pure function, no I/O, no mocks.
 */

import { describe, expect, spyOn, test } from "bun:test";
import { SYSTEM_USER_ID } from "../src/lib/constants";
import {
  AWAITING_PUBLICATION_NOTE,
  FINALIZE_NO_FAILURE_LINE,
  type ImportGuardState,
  OPENNEURO_UPSTREAM_MARKER,
  classifyRecovery,
  decideImportRecovery,
  runImportRecovery,
} from "../src/services/import-recovery";
import type { Bindings } from "../src/types/bindings";
import { freshDb, interceptingD1, realD1 } from "./helpers/d1";

// The on004395 orphan signature: private, no DOI, no versions, never completed.
function orphan(): ImportGuardState {
  return {
    exists: true,
    visibility: "private",
    conceptDoi: null,
    latestVersionDoi: null,
    versionCount: 0,
    ownerUserId: 42,
    importReachedComplete: false,
  };
}

describe("decideImportRecovery", () => {
  test("unambiguous orphan -> rollback", () => {
    expect(decideImportRecovery(orphan())).toEqual({
      action: "rollback",
      reason: "unambiguous_orphan",
    });
  });

  test("dataset row already gone -> quarantine (not_found_dataset)", () => {
    expect(decideImportRecovery({ ...orphan(), exists: false }).reason).toBe("not_found_dataset");
  });

  test("system-owned catalog row -> quarantine (system_owned), never delete", () => {
    const d = decideImportRecovery({ ...orphan(), ownerUserId: SYSTEM_USER_ID });
    expect(d).toEqual({ action: "quarantine", reason: "system_owned" });
  });

  test("import reached complete -> quarantine (reached_complete)", () => {
    expect(decideImportRecovery({ ...orphan(), importReachedComplete: true }).reason).toBe(
      "reached_complete",
    );
  });

  test("has a concept DOI -> quarantine (has_doi)", () => {
    expect(decideImportRecovery({ ...orphan(), conceptDoi: "10.x/abc" }).reason).toBe("has_doi");
  });

  test("has a version DOI -> quarantine (has_doi)", () => {
    expect(decideImportRecovery({ ...orphan(), latestVersionDoi: "10.x/v1" }).reason).toBe(
      "has_doi",
    );
  });

  test("made public -> quarantine (made_public)", () => {
    expect(decideImportRecovery({ ...orphan(), visibility: "public" }).reason).toBe("made_public");
  });

  test("has a published version -> quarantine (has_version)", () => {
    expect(decideImportRecovery({ ...orphan(), versionCount: 1 }).reason).toBe("has_version");
  });

  test("every quarantine branch returns action=quarantine", () => {
    const states: ImportGuardState[] = [
      { ...orphan(), exists: false },
      { ...orphan(), ownerUserId: SYSTEM_USER_ID },
      { ...orphan(), importReachedComplete: true },
      { ...orphan(), conceptDoi: "x" },
      { ...orphan(), latestVersionDoi: "x" },
      { ...orphan(), visibility: "public" },
      { ...orphan(), versionCount: 3 },
    ];
    for (const s of states) expect(decideImportRecovery(s).action).toBe("quarantine");
  });
});

describe("classifyRecovery (#808 upstream-inaccessible override)", () => {
  test("upstream marker in last_error -> quarantine upstream_inaccessible (overrides rollback)", () => {
    // The orphan would normally roll back; the upstream marker forces a distinct,
    // listable quarantine instead (OpenNeuro-side problem, not a NEMAR bug).
    const lastErr = `${OPENNEURO_UPSTREAM_MARKER} cannot fetch metadata from OpenNeuro: README (HTTP 403)`;
    expect(classifyRecovery(lastErr, orphan())).toEqual({
      action: "quarantine",
      reason: "upstream_inaccessible",
    });
  });

  test("no marker -> defers to decideImportRecovery", () => {
    expect(classifyRecovery("terminal: prepare=failure copy=skipped", orphan())).toEqual(
      decideImportRecovery(orphan()),
    );
    expect(classifyRecovery(null, { ...orphan(), exists: false }).reason).toBe("not_found_dataset");
  });
});

// ADR 0152: a job that failed only after this attempt requested publication is the server's to
// release, never quarantined (and never, with auto-rollback on, deleted).
const ATTEMPT = "2026-12-03 03:00:00";
const awaiting = (
  over: Partial<NonNullable<ImportGuardState["awaiting"]>> = {},
): ImportGuardState => ({
  ...orphan(),
  awaiting: {
    stage: "finalize",
    lastError: "stuck > 6h (scheduled sweep)",
    attemptStartedAt: ATTEMPT,
    openRequestAt: "2026-12-03 03:09:30",
    ...over,
  },
});

describe("awaiting_publication (ADR 0152)", () => {
  test("a finalize-stage generic orphan whose request was filed in this attempt awaits publication", () => {
    for (const lastError of [
      "stuck > 6h (scheduled sweep)",
      "terminal: prepare=success copy=success finalize=cancelled",
      null,
      `${FINALIZE_NO_FAILURE_LINE} (see run log)`,
    ]) {
      expect(decideImportRecovery(awaiting({ lastError }))).toEqual({
        action: "awaiting_publication",
        reason: "awaiting_publication",
      });
    }
    // Filed in the attempt's first second counts as this attempt.
    expect(decideImportRecovery(awaiting({ openRequestAt: ATTEMPT })).action).toBe(
      "awaiting_publication",
    );
  });

  test("a copy- or prepare-stage failure with an open request is not touched by the rule", () => {
    for (const stage of ["copy", "prepare"]) {
      expect(decideImportRecovery(awaiting({ stage }))).toEqual({
        action: "rollback",
        reason: "unambiguous_orphan",
      });
    }
  });

  test("a request older than the attempt, no request, or no attempt stamp is not this attempt's", () => {
    expect(decideImportRecovery(awaiting({ openRequestAt: "2026-11-01 00:00:00" })).action).toBe(
      "rollback",
    );
    expect(decideImportRecovery(awaiting({ openRequestAt: null })).action).toBe("rollback");
    expect(decideImportRecovery(awaiting({ attemptStartedAt: null })).action).toBe("rollback");
  });

  test("a specific error is a real failure, not a run that only lost its exit", () => {
    expect(
      decideImportRecovery(awaiting({ lastError: "Failed to clone on000001: Permission denied" }))
        .action,
    ).toBe("rollback");
  });
});

describe("runImportRecovery leaves an awaiting import complete", () => {
  const env = (db: ReturnType<typeof freshDb>) =>
    ({ DB: realD1(db), ENVIRONMENT: "test", IMPORT_AUTO_ROLLBACK: "true" }) as unknown as Bindings;
  const seed = (
    db: ReturnType<typeof freshDb>,
    opts: { stage: string; lastError: string; requestedAt: string },
  ) => {
    db.run(
      "INSERT INTO users (id, username, email, status, role) VALUES (42, 'importer', 'importer@example.org', 'approved', 'admin')",
    );
    db.run(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, visibility, is_sandbox, github_repo)
       VALUES ('on000001', 'A mirror', 42, 'private', 0, 'nemarDatasets/on000001')`,
    );
    db.run(
      `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, last_error,
                                attempt_started_at, integrity_checked_at)
       VALUES ('on000001', 'openneuro', 'ds000001', ?, 'failed', ?, ?, '2026-12-03 04:00:00')`,
      [opts.stage, opts.lastError, ATTEMPT],
    );
    db.run(
      `INSERT INTO publication_requests (dataset_id, requested_by, status, requested_at)
       VALUES ('on000001', 42, 'requested', ?)`,
      [opts.requestedAt],
    );
  };
  const job = (db: ReturnType<typeof freshDb>) =>
    db
      .query(
        "SELECT status, stage, last_error, integrity_checked_at FROM import_jobs WHERE dataset_id = 'on000001'",
      )
      .get() as {
      status: string;
      stage: string;
      last_error: string;
      integrity_checked_at: string | null;
    };

  test("a finalize-stage orphan filed in this attempt: complete, last_error kept, integrity cleared", async () => {
    const db = freshDb();
    seed(db, {
      stage: "finalize",
      lastError: "stuck > 6h (scheduled sweep)",
      requestedAt: "2026-12-03 03:09:30",
    });
    expect(await runImportRecovery(realD1(db), env(db), "on000001")).toBe("awaiting_publication");
    const j = job(db);
    expect(j.status).toBe("complete");
    expect(j.stage).toBe("finalize");
    expect(j.last_error).toBe(`stuck > 6h (scheduled sweep); ${AWAITING_PUBLICATION_NOTE}`);
    expect(j.integrity_checked_at).toBeNull();
    // The dataset is still there: auto-rollback was on, and the rule came first.
    expect(db.query("SELECT COUNT(*) AS n FROM datasets").get()).toEqual({ n: 1 });
  });

  test("a job that cannot be left complete is quarantined, with no awaiting row", async () => {
    const db = freshDb();
    seed(db, {
      stage: "finalize",
      lastError: "stuck > 6h (scheduled sweep)",
      requestedAt: "2026-12-03 03:09:30",
    });
    const failing = interceptingD1(realD1(db), (sql) => {
      if (sql.includes("SET status = 'complete', stage = 'finalize'")) {
        throw new Error("D1 is down");
      }
    });
    const spy = spyOn(console, "error").mockImplementation(() => {});
    let landed: Awaited<ReturnType<typeof runImportRecovery>>;
    try {
      // Auto-rollback on: the request is this attempt's, so it is never rolled back.
      landed = await runImportRecovery(
        failing,
        { ...env(db), DB: failing } as Bindings,
        "on000001",
      );
    } finally {
      spy.mockRestore();
    }
    expect(landed).toBe("quarantined");
    expect(job(db).status).toBe("quarantined");
    expect(db.query("SELECT COUNT(*) AS n FROM datasets").get()).toEqual({ n: 1 });
    const actions = (
      db.query("SELECT action FROM audit_log ORDER BY id").all() as { action: string }[]
    ).map((r) => r.action);
    expect(actions).not.toContain("import_awaiting_publication");
    expect(actions).toContain("import_quarantined");
  });

  test("a copy-stage failure with an older open request is not changed by the rule", async () => {
    // Two leftovers of an EARLIER attempt's request, both quarantined as before: this attempt
    // failed in copy, and this attempt failed in finalize without filing a request of its own
    // (its finalize never reached the request). Only the attempt check tells the second apart.
    for (const stage of ["copy", "finalize"]) {
      const db = freshDb();
      seed(db, {
        stage,
        lastError: "terminal: prepare=success copy=failure finalize=skipped",
        requestedAt: "2026-11-01 00:00:00",
      });
      const landed = await runImportRecovery(
        realD1(db),
        { ...env(db), IMPORT_AUTO_ROLLBACK: "false" } as Bindings,
        "on000001",
      );
      expect(landed, stage).toBe("quarantined");
      const j = job(db);
      expect(j.status).toBe("quarantined");
      expect(j.last_error).not.toContain(AWAITING_PUBLICATION_NOTE);
      expect(j.integrity_checked_at).toBe("2026-12-03 04:00:00");
    }
  });
});
