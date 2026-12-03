/**
 * The server publishes a held OpenNeuro mirror import when its verdict arrives (ADR 0152, #2714).
 *
 * Real engine only: bun:sqlite behind realD1 with every migration applied, the real services
 * (`releaseHeldImport`, `sweepHeldImports`, `claimAndDispatchApproval`), the real identifier-screen
 * callback and the real `/admin/publish/:id/approve` through Hono's `app.request()`. GitHub is a
 * `Bun.serve()` stand-in for api.github.com (NEMAR_GITHUB_API_URL) that answers `main`'s head, a
 * comparison, the BIDS validation runs, and records every `repository_dispatch` by its event type.
 * Nothing reaches GitHub, EZID, S3 or a mail service.
 */

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { Hono } from "hono";
import { adminRoutes } from "../src/routes/admin";
import webhooks from "../src/routes/webhooks";
import { signIdentifierScreenCallbackToken } from "../src/services/github";
import {
  RELEASE_AUDIT_ACTION,
  dataCoversHead,
  recheckCiPendingMirrors,
  releaseHeldImport,
  sweepHeldImports,
} from "../src/services/import-release";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { SCREENED_HEAD, cleanScreenReportBody, markScreen } from "./helpers/identifier-screen";

const SECRET = "import-release-secret";
const IMPORTER_KEY = "import-release-importer-key-0123456789abcdef0123456789";
const DATASET = "on000501";
const MOVED_HEAD = "fedcba9876543210fedcba9876543210fedcba98";
const VERIFIED = "1111111111111111111111111111111111111111";

interface Dispatch {
  event_type: string;
  client_payload: Record<string, unknown>;
}

let server: Server;
let dispatches: Dispatch[] = [];
let mainHead = SCREENED_HEAD;
/** The BIDS validation conclusion each repository's runs answer; `none` is no run. */
let runs: Record<string, "success" | "failure" | "running" | "none"> = {};
/** What `GET /compare/<a>...<b>` answers: the files it lists and its status. */
let compare: { status: string; files: { filename: string }[]; total_commits: number } | null = null;

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let importerId: number;
let ackAdminId: number;
let envOverrides: Partial<Bindings> = {};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (req.method === "POST" && p === "/repos/nemarDatasets/.github/dispatches") {
        dispatches.push((await req.json()) as Dispatch);
        return new Response(null, { status: 204 });
      }
      if (/^\/repos\/nemarDatasets\/[^/]+\/git\/ref\/heads\/main$/.test(p)) {
        return Response.json({ ref: "refs/heads/main", object: { sha: mainHead, type: "commit" } });
      }
      if (/^\/repos\/nemarDatasets\/[^/]+\/compare\//.test(p)) {
        if (!compare) return new Response("not found", { status: 404 });
        return Response.json(compare);
      }
      if (/\/contents\/\.github\/workflows\/bids-validation\.yml$/.test(p)) {
        return Response.json({ name: "bids-validation.yml" });
      }
      const runsOf =
        /^\/repos\/nemarDatasets\/([^/]+)\/actions\/workflows\/bids-validation\.yml\/runs$/.exec(p);
      if (runsOf) {
        // An approval's ci_check fails here unless a case says otherwise, so the admin's own
        // approval below stops at its first step and never reaches a DOI.
        const state = runs[runsOf[1] as string] ?? "failure";
        return Response.json({
          workflow_runs:
            state === "none"
              ? []
              : [
                  {
                    status: state === "running" ? "in_progress" : "completed",
                    conclusion: state === "running" ? null : state,
                    html_url: "x",
                  },
                ],
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL =
    `http://127.0.0.1:${server.port}`;
});

// Nothing leaves this machine. The administrators' mail (a screen's result) is answered here as
// accepted, the way the fake Resend of `helpers/resend.ts` answers it; a request to any other host
// is refused and recorded, and fails the test that made it.
const realFetch = globalThis.fetch;
let offHost: string[] = [];
let mails = 0;
beforeAll(() => {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const host = new URL(req.url).hostname;
    if (host === "api.resend.com") {
      mails++;
      return Promise.resolve(Response.json({ id: "email-ok" }));
    }
    if (host !== "127.0.0.1" && host !== "localhost") {
      offHost.push(host);
      return Promise.resolve(new Response("refused by the test", { status: 503 }));
    }
    return realFetch(req);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = undefined;
  server.stop(true);
});

afterEach(() => {
  const left = offHost;
  offHost = [];
  mails = 0;
  expect(left).toEqual([]);
  dispatches = [];
  mainHead = SCREENED_HEAD;
  runs = {};
  compare = null;
  envOverrides = {};
});

function env(): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "production",
    GITHUB_ADMIN_PAT: "ghp_import_release_test",
    PRESCREEN_CALLBACK_SECRET: SECRET,
    API_BASE_URL: "https://api.test.nemar.org",
    RESEND_API_KEY: "re_test",
    FROM_EMAIL: "NEMAR <noreply@nemar.org>",
    ...envOverrides,
  } as Bindings;
}

async function seedUser(username: string, role: string, key?: string): Promise<number> {
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES (?, ?, 'x', 'approved', ?, 1)`,
    [username, `${username}@example.org`, role],
  );
  const id = db
    .query<{ id: number }, [string]>("SELECT id FROM users WHERE username = ?")
    .get(username)?.id as number;
  if (key) {
    db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
      id,
      await hashApiKey(key),
      key.slice(0, 8),
    );
  }
  return id;
}

interface Seed {
  dataset?: string;
  status?: string;
  jobStatus?: string;
  verified?: string | null;
  screen?: string | null;
  screenHead?: string;
  blockReason?: string;
}

/** A mirror import as finalize leaves it now: the job complete, its data check, a request. */
function seed(s: Seed = {}): number {
  const id = s.dataset ?? DATASET;
  db.run(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox,
                           github_repo, source)
     VALUES (?, 'A mirrored dataset', ?, 'active', 'private', 0, ?, 'openneuro')`,
    [id, importerId, `nemarDatasets/${id}`],
  );
  db.run(
    `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, attempt_started_at,
                              data_verified_at, data_verified_commit, data_verified_keys)
     VALUES (?, 'openneuro', ?, 'finalize', ?, datetime('now', '-1 hour'), datetime('now'), ?, 3)`,
    [
      id,
      `ds${id.slice(2)}`,
      s.jobStatus ?? "complete",
      s.verified === undefined ? SCREENED_HEAD : s.verified,
    ],
  );
  db.run(
    `INSERT INTO publication_requests (dataset_id, requested_by, status, block_reason, requested_at,
                                       updated_at)
     VALUES (?, ?, ?, ?, datetime('now', '-30 minutes'), datetime('now', '-30 minutes'))`,
    [id, importerId, s.status ?? "requested", s.blockReason ?? null],
  );
  const requestId = db
    .query<{ id: number }, []>("SELECT MAX(id) AS id FROM publication_requests")
    .get()?.id as number;
  if (s.screen !== null) {
    markScreen(db, requestId, id, {
      status: s.screen ?? "clean",
      head: s.screenHead ?? SCREENED_HEAD,
    });
  }
  return requestId;
}

const approvals = () => dispatches.filter((d) => d.event_type === "approve-publication");
const screens = () => dispatches.filter((d) => d.event_type === "run-identifier-screen");
const request = (id: number) =>
  db
    .query(
      "SELECT status, approval_requested_by, approval_dispatched_at, approved_by, identifier_screen_status FROM publication_requests WHERE id = ?",
    )
    .get(id) as {
    status: string;
    approval_requested_by: number | null;
    approval_dispatched_at: string | null;
    approved_by: number | null;
    identifier_screen_status: string | null;
  };

beforeEach(async () => {
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  app.route("/webhooks", webhooks);
  importerId = await seedUser("nemaradmin", "admin", IMPORTER_KEY);
  ackAdminId = await seedUser("reviewer", "admin");
});

describe("a held mirror import is released through the approve-dispatch path", () => {
  test("a clean screen releases by dispatch, once, attributed to the importer", async () => {
    const id = seed();
    expect(await releaseHeldImport(env(), DATASET, "screen-callback")).toBe("released");
    expect(approvals()).toHaveLength(1);
    expect(approvals()[0]?.client_payload).toMatchObject({
      dataset_id: DATASET,
      request_id: id,
      resume: false,
      environment: "production",
    });
    expect(request(id).approval_requested_by).toBe(importerId);
    const audit = db
      .query("SELECT details FROM audit_log WHERE action = ?")
      .get(RELEASE_AUDIT_ACTION) as { details: string };
    expect(JSON.parse(audit.details)).toMatchObject({ request_id: id, trigger: "screen-callback" });
    // A second trigger finds the lease live: no second dispatch.
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("in-flight");
    expect(approvals()).toHaveLength(1);
  });

  test("acquisition dates only is clear, and releases", async () => {
    seed({ screen: "dates-only" });
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("released");
    expect(approvals()).toHaveLength(1);
  });

  test("a screen that needs a person is not released without an acknowledgment", async () => {
    seed({ screen: "review" });
    expect(await releaseHeldImport(env(), DATASET, "screen-callback")).toBe(
      "acknowledgment-needed",
    );
    expect(dispatches).toEqual([]);
  });

  test("an acknowledged screen releases, attributed to the administrator who acknowledged", async () => {
    const id = seed({ screen: "not-screened" });
    db.run(
      `UPDATE publication_requests SET identifier_screen_ack_by = ?, identifier_screen_ack_at = datetime('now'),
              identifier_screen_ack_reason = 'byte-identical to the public upstream snapshot' WHERE id = ?`,
      [ackAdminId, id],
    );
    expect(await releaseHeldImport(env(), DATASET, "acknowledgment")).toBe("released");
    expect(approvals()).toHaveLength(1);
    // The orchestrator honors an acknowledgment only for its recorder, so the run is the reviewer's.
    expect(request(id).approval_requested_by).toBe(ackAdminId);
  });

  test("direct identifiers, a running screen and a blocked request are never released", async () => {
    seed({ screen: "direct-identifiers" });
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("screen-blocks");
    db.run("UPDATE publication_requests SET identifier_screen_status = 'pending'");
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("screen-pending");
    db.run(
      "UPDATE publication_requests SET identifier_screen_status = 'clean', status = 'blocked'",
    );
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("not-requested");
    expect(dispatches).toEqual([]);
  });

  test("an importer account that is no longer an active administrator is not released under", async () => {
    seed();
    db.run("UPDATE users SET role = 'member' WHERE id = ?", [importerId]);
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("clicker-not-admin");
    expect(dispatches).toEqual([]);
  });
});

describe("exactly once", () => {
  test("two triggers racing on one request give one dispatch", async () => {
    seed();
    const outcomes = await Promise.all([
      releaseHeldImport(env(), DATASET, "screen-callback"),
      releaseHeldImport(env(), DATASET, "sweep"),
    ]);
    expect(outcomes.filter((o) => o === "released")).toHaveLength(1);
    expect(approvals()).toHaveLength(1);
  });

  test("the callback, the sweep and an administrator's own /approve give one dispatch and one approval", async () => {
    const id = seed();
    const approve = app.request(
      `/admin/publish/${DATASET}/approve`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${IMPORTER_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      env(),
    );
    const [, , answer] = await Promise.all([
      releaseHeldImport(env(), DATASET, "screen-callback"),
      sweepHeldImports(env()),
      approve,
    ]);
    // The administrator's call is their own act: it marks the request (and takes over any claim
    // a release made, so that run's executor is refused at its first call). Its first step fails
    // here by the stand-in's design, after the mark.
    expect([200, 409, 422]).toContain(answer.status);
    expect(approvals().length).toBeLessThanOrEqual(1);
    const r = request(id);
    expect(r.approved_by).toBe(importerId);
    expect(r.status).toBe("approving");
    expect(r.approval_requested_by).toBeNull();
  });

  test("a lapsed, errored run left approving is re-dispatched once, and resumes", async () => {
    const id = seed({ status: "approving" });
    db.run(
      `UPDATE publication_requests
          SET approved_by = ?, last_error = 'Step update_metadata failed: GitHub 502',
              steps_completed = '["ci_check","enrichment_check","s3_public_read","repo_public"]',
              updated_at = datetime('now', '-40 minutes'),
              approval_requested_by = ?, approval_dispatched_at = datetime('now', '-40 minutes')
        WHERE id = ?`,
      [importerId, importerId, id],
    );
    const first = await sweepHeldImports(env());
    expect(first.redispatched).toBe(1);
    expect(approvals()).toHaveLength(1);
    expect(approvals()[0]?.client_payload).toMatchObject({ request_id: id, resume: true });
    // The new run lapses on an error too: it is not re-dispatched a second time.
    db.run(
      `UPDATE publication_requests SET last_error = 'again', updated_at = datetime('now', '-40 minutes'),
              approval_dispatched_at = datetime('now', '-40 minutes') WHERE id = ?`,
      [id],
    );
    const second = await sweepHeldImports(env());
    expect(second.redispatched).toBe(0);
    expect(approvals()).toHaveLength(1);
  });
});

describe("the job and its data", () => {
  test("a job still finalizing is not eligible", async () => {
    seed({ jobStatus: "finalizing" });
    expect(await releaseHeldImport(env(), DATASET, "screen-callback")).toBe("job-not-complete");
    expect(dispatches).toEqual([]);
  });

  test("no data check means no release", async () => {
    seed({ verified: null });
    expect(await releaseHeldImport(env(), DATASET, "screen-callback")).toBe("data-unverified");
    expect(dispatches).toEqual([]);
  });

  test("a check of another commit than the screened one means no release, unless only NEMAR's own files moved", async () => {
    seed({ verified: VERIFIED });
    // A commit after the check that touched a recording: the check says nothing about it.
    compare = {
      status: "ahead",
      total_commits: 2,
      files: [
        { filename: ".github/workflows/bids-validation.yml" },
        { filename: "sub-01/eeg/x.edf" },
      ],
    };
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("data-moved");
    // Diverged history, or a comparison GitHub would not give: no release either.
    compare = {
      status: "diverged",
      total_commits: 1,
      files: [{ filename: ".nemar/metadata.json" }],
    };
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("data-moved");
    compare = null;
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("data-moved");
    expect(dispatches).toEqual([]);
    // Only the CI workflows and enrichment moved: the check holds for the screened commit.
    compare = {
      status: "ahead",
      total_commits: 2,
      files: [
        { filename: ".github/workflows/bids-validation.yml" },
        { filename: ".nemar/metadata.json" },
        { filename: "participants.tsv" },
      ],
    };
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("released");
  });

  test("the privacy ledger is not enrichment's", async () => {
    compare = {
      status: "ahead",
      total_commits: 1,
      files: [{ filename: ".nemar/corrections.jsonl" }],
    };
    expect(await dataCoversHead(env(), DATASET, VERIFIED, SCREENED_HEAD)).toBe(false);
  });
});

describe("the screen", () => {
  test("a stale screen is re-run once, and a clean callback on the new head releases", async () => {
    const id = seed();
    mainHead = MOVED_HEAD;
    // The release is checked against the re-run's head, which moved only by NEMAR's own files.
    compare = { status: "ahead", total_commits: 1, files: [{ filename: ".nemar/metadata.json" }] };
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("rescreened");
    expect(screens()).toHaveLength(1);
    expect(approvals()).toEqual([]);
    expect(request(id).identifier_screen_status).toBe("pending");
    // A second trigger before the callback waits for it, and never starts a second re-run.
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("screen-pending");

    // The re-run reports clean on the new head, through the real callback.
    const nonce = (
      db
        .query("SELECT identifier_screen_nonce AS n FROM publication_requests WHERE id = ?")
        .get(id) as { n: string }
    ).n;
    const token = await signIdentifierScreenCallbackToken(
      { datasetId: DATASET, requestId: id, nonce },
      SECRET,
    );
    const res = await app.request(
      "/webhooks/identifier-screen-result",
      {
        method: "POST",
        headers: { "X-Webhook-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({
          dataset_id: DATASET,
          request_id: id,
          report: cleanScreenReportBody(DATASET, MOVED_HEAD),
        }),
      },
      env(),
    );
    expect(res.status).toBe(200);
    expect(approvals()).toHaveLength(1);
    expect(screens()).toHaveLength(1);
  });

  test("a second stale verdict stays held: one re-run per request, never a loop", async () => {
    seed();
    mainHead = MOVED_HEAD;
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("rescreened");
    // The re-run read a head that has moved on again.
    db.run("UPDATE publication_requests SET identifier_screen_status = 'clean'");
    markScreen(
      db,
      db.query<{ id: number }, []>("SELECT id FROM publication_requests").get()?.id as number,
      DATASET,
      {
        head: MOVED_HEAD,
      },
    );
    mainHead = "2222222222222222222222222222222222222222";
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("rescreen-spent");
    expect(screens()).toHaveLength(1);
    expect(approvals()).toEqual([]);
  });

  test("a screen that did not report is re-run once", async () => {
    // The watchdog's mark: no scan, only the state (the report is the Worker's own).
    seed({ screen: null });
    db.run("UPDATE publication_requests SET identifier_screen_status = 'unreported'");
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("rescreened");
    db.run("UPDATE publication_requests SET identifier_screen_status = 'error'");
    expect(await releaseHeldImport(env(), DATASET, "sweep")).toBe("rescreen-spent");
    expect(screens()).toHaveLength(1);
  });
});

describe("BIDS validation", () => {
  test("a mirror request blocked while CI was pending is re-checked: green releases it to the screen", async () => {
    const id = seed({
      status: "blocked",
      blockReason: "bids_validation_in_progress",
      screen: null,
    });
    runs[DATASET] = "success";
    const tally = await recheckCiPendingMirrors(env());
    expect(tally).toMatchObject({ checked: 1, unblocked: 1, failed: 0 });
    expect(request(id).status).toBe("requested");
    expect(screens()).toHaveLength(1);
  });

  test("red CI leaves it held as failed; still running leaves it as it is", async () => {
    const id = seed({ status: "blocked", blockReason: "bids_validation_pending", screen: null });
    runs[DATASET] = "running";
    expect((await recheckCiPendingMirrors(env())).unblocked).toBe(0);
    expect(request(id).status).toBe("blocked");
    runs[DATASET] = "failure";
    expect((await recheckCiPendingMirrors(env())).failed).toBe(1);
    const r = db
      .query("SELECT status, block_reason FROM publication_requests WHERE id = ?")
      .get(id) as { status: string; block_reason: string };
    expect(r).toEqual({ status: "blocked", block_reason: "bids_validation_failed" });
    expect(dispatches).toEqual([]);
  });
});

describe("what is never touched", () => {
  test("a dataset that is not an OpenNeuro mirror", async () => {
    seed({ dataset: "nm000501" });
    expect(await releaseHeldImport(env(), "nm000501", "screen-callback")).toBe("not-mirror");
    const tally = await sweepHeldImports(env());
    expect(tally.tried).toBe(0);
    expect(dispatches).toEqual([]);
  });

  test("outside production every trigger does nothing", async () => {
    seed();
    for (const ENVIRONMENT of ["development", "staging", "test"]) {
      envOverrides = { ENVIRONMENT };
      expect(await releaseHeldImport(env(), DATASET, "screen-callback")).toBe("non-production");
      expect((await sweepHeldImports(env())).skipped).toBe(true);
      expect((await recheckCiPendingMirrors(env())).checked).toBe(0);
    }
    expect(dispatches).toEqual([]);
  });
});

describe("the approval's data gate", () => {
  test("an administrator's approval of a mirror without verified data is refused as data_unverified", async () => {
    const id = seed({ verified: null });
    const res = await app.request(
      `/admin/publish/${DATASET}/approve`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${IMPORTER_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      env(),
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("data_unverified");
    expect(body.error).toContain("was not verified");
    // Refused before anything was marked.
    expect(request(id).status).toBe("requested");
    expect(request(id).approved_by).toBeNull();
  });

  test("a job whose attempt predates the data check keeps today's manual approval", async () => {
    const id = seed({ verified: null });
    db.run("UPDATE import_jobs SET attempt_started_at = NULL");
    const res = await app.request(
      `/admin/publish/${DATASET}/approve`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${IMPORTER_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      env(),
    );
    // Past the data gate: marked, then stopped at ci_check by the stand-in.
    expect(res.status).not.toBe(409);
    expect(request(id).approved_by).toBe(importerId);
  });
});
