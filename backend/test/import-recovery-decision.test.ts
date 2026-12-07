/**
 * Tests for decideImportRecovery (epic #749, Phase 5 / #754): rollback ONLY for
 * the unambiguous orphan; every other case quarantines (safety-critical — pin
 * every branch). Pure function, no I/O, no mocks.
 */

import { describe, expect, spyOn, test } from "bun:test";
import { OPENNEURO_MIRROR_LAG_MARKER } from "../../shared/import-markers";
import { SYSTEM_USER_ID } from "../src/lib/constants";
import {
  AWAITING_PUBLICATION_NOTE,
  DATA_UNVERIFIED_NOTE,
  FINALIZE_NO_FAILURE_LINE,
  FINALIZE_UNVERIFIED_AUDIT_ACTION,
  type ImportGuardState,
  OPENNEURO_UPSTREAM_MARKER,
  UPSTREAM_OBJECT_REFUSAL,
  UPSTREAM_OBJECT_REFUSAL_TEXTS,
  classifyQuarantineCause,
  classifyRecovery,
  decideImportRecovery,
  isUpstreamObjectRefusal,
  runImportRecovery,
  shouldMailQuarantine,
} from "../src/services/import-recovery";
import {
  FAST_FIRST_RETRY_DELAY_MS,
  FAST_FIRST_RETRY_QUERY,
  IMPORT_RETRY_CANDIDATES_QUERY,
} from "../src/services/import-retry";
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

// ADR 0156: a job that failed only after this attempt requested publication is the server's to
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
    dataVerifiedCommit: "c".repeat(40),
    finalizeUnverifiedAt: null,
    ...over,
  },
});

describe("awaiting_publication (ADR 0156)", () => {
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

  test("no data check recorded in this attempt: left failed for the retry lane, never awaiting", () => {
    expect(decideImportRecovery(awaiting({ dataVerifiedCommit: null }))).toEqual({
      action: "retry_finalize",
      reason: "data_unverified",
    });
    // Not this attempt's request: decided as before.
    expect(
      decideImportRecovery(
        awaiting({ dataVerifiedCommit: null, openRequestAt: "2026-11-01 00:00:00" }),
      ).action,
    ).toBe("rollback");
  });

  test("the retry of a job left failed without a data check: its reused request stays the server's", () => {
    // The first death: recovery left it failed (the audit row) an hour after the request. The retry
    // started later and reuses that request, so the request predates the attempt.
    const retry = (over: Partial<NonNullable<ImportGuardState["awaiting"]>>) =>
      awaiting({
        attemptStartedAt: "2026-12-03 05:00:00",
        openRequestAt: "2026-12-03 03:09:30",
        finalizeUnverifiedAt: "2026-12-03 04:00:00",
        dataVerifiedCommit: null,
        ...over,
      });
    for (const [stage, lastError] of [
      ["prepare", "terminal: prepare=failure copy=skipped finalize=skipped"],
      ["copy", "[copy 2/8] 3 of 40 files failed SHA256E-s1--a.edf: curl exit 7"],
      ["finalize", "stuck > 6h (scheduled sweep)"],
    ] as const) {
      expect(decideImportRecovery(retry({ stage, lastError })), stage).toEqual({
        action: "retry_finalize",
        reason: "data_unverified",
      });
    }
    // Its finalize recorded the check this time, then died: the release takes it.
    expect(decideImportRecovery(retry({ dataVerifiedCommit: "c".repeat(40) })).action).toBe(
      "awaiting_publication",
    );
    // An audit row older than the request belongs to another request: decided as before.
    expect(
      decideImportRecovery(retry({ stage: "copy", finalizeUnverifiedAt: "2026-12-03 03:00:00" }))
        .action,
    ).toBe("rollback");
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
    opts: {
      stage: string;
      lastError: string;
      requestedAt: string;
      /** This attempt's recorded data check; null when finalize never reported one. */
      dataVerifiedCommit?: string | null;
    },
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
                                attempt_started_at, integrity_checked_at, data_verified_commit)
       VALUES ('on000001', 'openneuro', 'ds000001', ?, 'failed', ?, ?, '2026-12-03 04:00:00', ?)`,
      [
        opts.stage,
        opts.lastError,
        ATTEMPT,
        opts.dataVerifiedCommit === undefined ? "c".repeat(40) : opts.dataVerifiedCommit,
      ],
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

  test("a second failure after a retry_finalize, in prepare, copy or finalize, is retry_finalize again and keeps its backoff", async () => {
    for (const [stage, lastError] of [
      ["prepare", "terminal: prepare=failure copy=skipped finalize=skipped"],
      ["copy", "terminal: prepare=success copy=failure finalize=skipped"],
      ["finalize", "stuck > 6h (scheduled sweep)"],
    ] as const) {
      const db = freshDb();
      // The first death: finalize requested publication, then died before its data check.
      seed(db, {
        stage: "finalize",
        lastError: "stuck > 6h (scheduled sweep)",
        requestedAt: "2026-12-03 03:09:30",
        dataVerifiedCommit: null,
      });
      expect(await runImportRecovery(realD1(db), env(db), "on000001")).toBe("failed");
      db.run("UPDATE audit_log SET timestamp = '2026-12-03 04:00:00' WHERE action = ?", [
        FINALIZE_UNVERIFIED_AUDIT_ACTION,
      ]);
      // The retry engine claimed it (one attempt, its backoff a day away) and re-ran the import,
      // which started a new attempt and failed again.
      db.run(
        `UPDATE import_jobs SET status = 'failed', stage = ?, last_error = ?,
                attempt_started_at = '2026-12-03 05:00:00', data_verified_commit = NULL,
                recovery_attempts = 1, next_retry_at = datetime('now', '+1 day')
          WHERE dataset_id = 'on000001'`,
        [stage, lastError],
      );
      // Auto-rollback on: the reused request is this dataset's, so it is never deleted.
      expect(await runImportRecovery(realD1(db), env(db), "on000001"), stage).toBe("failed");
      const j = job(db);
      expect(j.status, stage).toBe("failed");
      expect(j.last_error, stage).toBe(`${lastError}; ${DATA_UNVERIFIED_NOTE}`);
      expect(db.query("SELECT COUNT(*) AS n FROM datasets").get()).toEqual({ n: 1 });
      // The backoff still applies: not before `next_retry_at`, and never the fast first retry.
      const sqlite = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);
      const now = Date.now();
      const lane = (at: number) =>
        db.query(IMPORT_RETRY_CANDIDATES_QUERY).all(sqlite(at), 25) as { dataset_id: string }[];
      const fast = (at: number) =>
        db
          .query(FAST_FIRST_RETRY_QUERY)
          .all(sqlite(at), 25, sqlite(at - FAST_FIRST_RETRY_DELAY_MS)) as unknown[];
      expect(lane(now + 60_000)).toEqual([]);
      expect(fast(now + 2 * FAST_FIRST_RETRY_DELAY_MS)).toEqual([]);
      expect(lane(now + 2 * 86_400_000).map((r) => r.dataset_id)).toEqual(["on000001"]);
    }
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

// ---------------------------------------------------------------------------
// ADR 0158: what the quarantine-recovery pass reads a quarantine's cause from
// ---------------------------------------------------------------------------

/** The copy failure line of nemarDatasets/.github run 45103382851 (ds009133), as posted: 600
 *  characters, cut inside its third object. */
const REFUSED =
  "[copy 3/8] 228 of 228 files failed SHA256E-s468832--c5dc2ba880c7fee5f4aa10669efa7d02b91d273599965dd8d7158ee31efc0b8e.txt: server-side failed (fatal error: An error occurred (403) when calling the HeadObject operation: Forbidden); fallback failed (curl exit 22) SHA256E-s473467--589580c59ed8d40ab4021f80002874a1d748b77d147826715e82eb497d1c3b3e.txt: server-side failed (fatal error: An error occurred (403) when calling the HeadObject operation: Forbidden); fallback failed (curl exit 22) SHA256E-s468648--5fd8dca5b9a660ea55c94c93e66d9d5a3c10d93cb95a396760ac1edf7eaaf99e.txt: server-side failed (fatal ";

describe("isUpstreamObjectRefusal", () => {
  test("a copy line whose every object OpenNeuro refused, cut or whole", () => {
    expect(REFUSED.length).toBe(600);
    expect(isUpstreamObjectRefusal(REFUSED)).toBe(true);
    expect(
      isUpstreamObjectRefusal(
        `[copy 2/8] 1 of 12 files failed SHA256E-s1--a.py: ${UPSTREAM_OBJECT_REFUSAL}`,
      ),
    ).toBe(true);
  });

  test("any other failure among them, another stage, or no refused object at all is not", () => {
    const other = `[copy 1/8] 2 of 9 files failed K1: ${UPSTREAM_OBJECT_REFUSAL} K2: server-side failed (fatal error: An error occurred (500) when calling the HeadObject operation: Internal Error); fallback failed (curl exit 22)`;
    expect(isUpstreamObjectRefusal(other)).toBe(false);
    expect(isUpstreamObjectRefusal("[copy 1/8] 1 of 9 files failed K1: no S3 source")).toBe(false);
    expect(isUpstreamObjectRefusal(`prepare failed: K1: ${UPSTREAM_OBJECT_REFUSAL}`)).toBe(false);
    expect(isUpstreamObjectRefusal(null)).toBe(false);
  });
});

describe("isUpstreamObjectRefusal reads the legacy text and the texts that name the status", () => {
  // CLIs before nemar-cli #2641 ran `curl -sf` and wrote "curl exit 22" for any HTTP error; from
  // nemar-cli #2641 on `curl -sfS` names the status. test/curl-stream-copy.unit.test.ts pins these texts to
  // what the real curl prints.
  const SIGNED =
    "server-side failed (fatal error: An error occurred (403) when calling the HeadObject operation: Forbidden)";
  const fallback = (text: string) => `${SIGNED}; fallback failed (${text})`;
  const LEGACY = fallback("curl exit 22");
  const ANON_403 = fallback("curl: (22) The requested URL returned error: 403");
  const ANON_404 = fallback("curl: (22) The requested URL returned error: 404");
  const line = (...objects: string[]) =>
    `[copy 2/8] ${objects.length} of 12 files failed ${objects.map((o, i) => `SHA256E-s${i}--k.edf: ${o}`).join(" ")}`;

  test("the declared texts are exactly the legacy one, the 403 one and the 404 one", () => {
    expect(UPSTREAM_OBJECT_REFUSAL).toBe(LEGACY);
    expect([...UPSTREAM_OBJECT_REFUSAL_TEXTS]).toEqual([LEGACY, ANON_403, ANON_404]);
  });

  test("each text alone, and a line that mixes them, is a refusal", () => {
    expect(isUpstreamObjectRefusal(line(LEGACY))).toBe(true);
    expect(isUpstreamObjectRefusal(line(ANON_403))).toBe(true);
    expect(isUpstreamObjectRefusal(line(ANON_404))).toBe(true);
    expect(isUpstreamObjectRefusal(line(ANON_403, ANON_404, LEGACY))).toBe(true);
  });

  test("a 5xx, a timeout or a connection error on the anonymous read is not, alone or among refusals", () => {
    const notRefusals = [
      fallback("curl: (22) The requested URL returned error: 503"),
      fallback("curl: (22) The requested URL returned error: 500"),
      fallback("curl: (28) Operation timed out after 300000 milliseconds with 0 bytes received"),
      fallback("curl: (7) Failed to connect to s3.amazonaws.com port 443 after 12 ms"),
      // Another status that only shares its first digits with a refusal.
      fallback("curl: (22) The requested URL returned error: 4040"),
      fallback("curl: (22) The requested URL returned error: 401"),
    ];
    for (const text of notRefusals) {
      expect(isUpstreamObjectRefusal(line(text))).toBe(false);
      expect(isUpstreamObjectRefusal(line(ANON_403, text))).toBe(false);
      expect(isUpstreamObjectRefusal(line(text, ANON_404))).toBe(false);
    }
  });

  test("the reporter's 600-character cut inside a new-text object still counts, after a whole one", () => {
    const cut = line(ANON_403, ANON_404).slice(0, -20);
    expect(cut.endsWith("returned error: 404)")).toBe(false);
    expect(isUpstreamObjectRefusal(cut)).toBe(true);
    // A cut object alone proves nothing: at least one whole refusal is required.
    expect(isUpstreamObjectRefusal(line(ANON_403).slice(0, -20))).toBe(false);
  });

  test("classifyQuarantineCause sends the new texts to the refused-copy cause and a 503 to a person", () => {
    const cause = (lastError: string) => classifyQuarantineCause({ stage: "copy", lastError });
    expect(cause(line(ANON_403))).toBe("upstream_object_refused");
    expect(cause(line(ANON_404))).toBe("upstream_object_refused");
    expect(cause(line(fallback("curl: (22) The requested URL returned error: 503")))).toBe(
      "listed",
    );
  });
});

describe("classifyQuarantineCause", () => {
  const cause = (stage: string, lastError: string | null) =>
    classifyQuarantineCause({ stage, lastError });

  test("one case per cause on 2026-12-03", () => {
    expect(cause("prepare", "quarantined: reached_complete")).toBe("reached_complete");
    expect(cause("prepare", "quarantined: not_found_dataset")).toBe("not_found_dataset");
    expect(cause("copy", REFUSED)).toBe("upstream_object_refused");
    expect(cause("prepare", "prepare failed with no CLI failure line captured (see run log)")).toBe(
      "no_failure_line",
    );
    expect(cause("copy", "quarantined: unambiguous_orphan")).toBe("no_failure_line");
    expect(cause("prepare", `${OPENNEURO_UPSTREAM_MARKER} not anonymously readable`)).toBe("stays");
    expect(cause("prepare", `${OPENNEURO_MIRROR_LAG_MARKER} ds1: 1.0.0 not mirrored yet`)).toBe(
      "stays",
    );
  });

  test("a finalize-stage orphan, a noted not-found, a refusal already listed, or a specific error is a person's", () => {
    expect(cause("finalize", "quarantined: unambiguous_orphan")).toBe("listed");
    expect(cause("finalize", "finalize failed with no CLI failure line captured")).toBe("listed");
    expect(
      cause(
        "prepare",
        "quarantined: not_found_dataset (not listed by OpenNeuro's in-scope discovery on 2026-12-03)",
      ),
    ).toBe("listed");
    expect(cause("copy", `${REFUSED}; ${OPENNEURO_UPSTREAM_MARKER} OpenNeuro refuses`)).toBe(
      "stays",
    );
    expect(cause("finalize", "[nemar-data-unavailable] 99.3% of data keys available")).toBe(
      "listed",
    );
    expect(cause("prepare", "quarantined: has_doi")).toBe("listed");
    expect(cause("prepare", null)).toBe("listed");
  });

  test("reads the note runImportRecovery writes: a published dataset's failed re-run is reached_complete", async () => {
    const db = freshDb();
    db.run(
      "INSERT INTO users (id, username, email, status, role) VALUES (42, 'importer', 'importer@example.org', 'approved', 'admin')",
    );
    db.run(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, visibility, is_sandbox, github_repo)
       VALUES ('on000001', 'A mirror', 42, 'public', 0, 'nemarDatasets/on000001')`,
    );
    db.run(
      `INSERT INTO publication_requests (dataset_id, requested_by, status, requested_at)
       VALUES ('on000001', 42, 'published', '2026-11-01 00:00:00')`,
    );
    db.run(
      `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, last_error)
       VALUES ('on000001', 'openneuro', 'ds000001', 'prepare', 'failed', 'terminal: prepare=failure copy=skipped finalize=skipped')`,
    );
    const env = { DB: realD1(db), ENVIRONMENT: "test" } as unknown as Bindings;
    expect(await runImportRecovery(realD1(db), env, "on000001")).toBe("quarantined");
    const j = db.query("SELECT stage, last_error FROM import_jobs").get() as {
      stage: string;
      last_error: string;
    };
    expect(classifyQuarantineCause({ stage: j.stage, lastError: j.last_error })).toBe(
      "reached_complete",
    );
  });
});

describe("shouldMailQuarantine (ADR 0158)", () => {
  test("an upstream retry of an upstream failure is quiet; a first one, or any other cause, mails", () => {
    expect(shouldMailQuarantine("upstream_inaccessible", false)).toBe(true);
    expect(shouldMailQuarantine("upstream_inaccessible", true)).toBe(false);
    expect(shouldMailQuarantine("not_found_dataset", true)).toBe(true);
    expect(shouldMailQuarantine("mirror_lag", false)).toBe(false);
  });
});
