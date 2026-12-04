/**
 * The server acknowledges an OpenNeuro mirror's unread formats and image or document files, and
 * every held mirror carries one cause (ADR 0153, epic #2713, #2715).
 *
 * Real engine only: bun:sqlite behind realD1 with every migration applied, and the real entry
 * points (`releaseHeldImport`, `sweepHeldImports`, `recheckCiPendingMirrors`, the batch route and
 * `GET /admin/imports/held` through Hono's `app.request()`). GitHub is a `Bun.serve()` stand-in
 * (NEMAR_GITHUB_API_URL) that answers `main`'s head, the screened commit's recursive tree, the
 * repository files, the BIDS validation runs, and records every `repository_dispatch`. The license
 * registries are the RECORDED responses of `test/fixtures/license-lineage/` (OpenNeuro's
 * ds003645 v2.0.2, CC0). Any other host is refused and fails the test that reached it.
 */

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { Hono } from "hono";
import type { HeldImportsResponse } from "../../shared/contract/publish-metrics";
import { type ScreenReport, parseScreenReport } from "../../shared/identifier-screen-report";
import {
  type StandIn,
  standInUrlFor,
  startStandIn,
} from "../../test/fixtures/license-lineage/stand-in";
import { adminRoutes } from "../src/routes/admin";
import { screenEmailSection } from "../src/services/identifier-screen";
import { MIRROR_AUTO_ACK_LINE } from "../src/services/identifier-screen";
import { recordMirrorAcknowledgment } from "../src/services/import-auto-ack";
import {
  IMPORTER_HOLD_PREFIX,
  recheckCiPendingMirrors,
  releaseHeldImport,
  sweepHeldImports,
} from "../src/services/import-release";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const MOVED = "fedcba9876543210fedcba9876543210fedcba98";
const ADMIN_KEY = "import-auto-ack-admin-key-0123456789abcdef0123456789";
/** A mirror of ds003645, whose v2.0.2 snapshot the registries' recordings hold (CC0). */
const MIRROR = "on003645";
const UPSTREAM = "10.18112/openneuro.ds003645.v2.0.2";
const POLICY =
  "https://docs.nemar.org/platform/identifier-screening/#public-upstream-acknowledgment";
const DESCRIPTION_NO_SOURCE = JSON.stringify({ Name: "x", License: "CC0" });
const DESCRIPTION_WITH_SOURCE = JSON.stringify({
  Name: "x",
  License: "CC0",
  SourceDatasets: [{ DOI: `doi:${UPSTREAM}`, Version: "2.0.2" }],
});
const PLAIN_TREE = ["dataset_description.json", "sub-01/eeg/sub-01_task-x_eeg.set"];

interface Dispatch {
  event_type: string;
  client_payload: Record<string, unknown>;
}

let dispatches: Dispatch[] = [];
const heads = new Map<string, string>();
const trees = new Map<string, string[] | "fail">();
const files = new Map<string, Record<string, string>>();
let runs: Record<string, "success" | "failure" | "running"> = {};

const github: Server = Bun.serve({
  port: 0,
  async fetch(req) {
    const p = new URL(req.url).pathname;
    if (req.method === "POST" && p === "/repos/nemarDatasets/.github/dispatches") {
      dispatches.push((await req.json()) as Dispatch);
      return new Response(null, { status: 204 });
    }
    const ref = /^\/repos\/nemarDatasets\/([^/]+)\/git\/ref\/heads\/main$/.exec(p);
    if (ref) {
      return Response.json({
        object: { sha: heads.get(ref[1] as string) ?? HEAD, type: "commit" },
      });
    }
    const tree = /^\/repos\/nemarDatasets\/([^/]+)\/git\/trees\/([0-9a-f]{40})$/.exec(p);
    if (tree) {
      const t = trees.get(tree[1] as string) ?? PLAIN_TREE;
      if (t === "fail") return Response.json({ message: "Server Error" }, { status: 500 });
      return Response.json({
        sha: tree[2],
        tree: t.map((path) => ({ path, type: "blob" })),
        truncated: false,
      });
    }
    const runsOf =
      /^\/repos\/nemarDatasets\/([^/]+)\/actions\/workflows\/bids-validation\.yml\/runs$/.exec(p);
    if (runsOf) {
      const state = runs[runsOf[1] as string] ?? "running";
      return Response.json({
        workflow_runs: [
          {
            status: state === "running" ? "in_progress" : "completed",
            conclusion: state === "running" ? null : state,
            html_url: "x",
          },
        ],
      });
    }
    const content = /^\/repos\/nemarDatasets\/([^/]+)\/contents\/(.+)$/.exec(p);
    const text = content
      ? files.get(content[1] as string)?.[decodeURIComponent(content[2] as string)]
      : undefined;
    if (text === undefined) return Response.json({ message: "Not Found" }, { status: 404 });
    return Response.json({ encoding: "base64", content: Buffer.from(text).toString("base64") });
  },
});

let registries: StandIn;
const refused: string[] = [];
const realFetch = globalThis.fetch;

beforeAll(() => {
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL =
    `http://127.0.0.1:${github.port}`;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "api.resend.com") return Promise.resolve(Response.json({ id: "ok" }));
    const target = standInUrlFor(url, registries.bases);
    if (target !== null) return realFetch(new Request(target, req));
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return realFetch(req);
    refused.push(url.hostname);
    return Promise.reject(new Error(`this test file does not reach ${url.hostname}`));
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = undefined;
  github.stop(true);
});

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let importerId: number;
let otherAdminId: number;

beforeEach(async () => {
  registries = startStandIn();
  refused.length = 0;
  dispatches = [];
  heads.clear();
  trees.clear();
  files.clear();
  runs = {};
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  importerId = seedUser("nemaradmin", "admin");
  otherAdminId = seedUser("reviewer", "admin");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    importerId,
    await hashApiKey(ADMIN_KEY),
    ADMIN_KEY.slice(0, 8),
  );
});

afterEach(() => {
  registries.stop();
  expect(refused).toEqual([]);
  expect(registries.misses).toEqual([]);
});

function env(production = true): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: production ? "production" : "test",
    GITHUB_ADMIN_PAT: "ghp_import_auto_ack_test",
    PRESCREEN_CALLBACK_SECRET: "import-auto-ack-secret",
    API_BASE_URL: "https://api.test.nemar.org",
    RESEND_API_KEY: "re_test",
    FROM_EMAIL: "NEMAR <noreply@nemar.org>",
  } as Bindings;
}

function seedUser(username: string, role: string): number {
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES (?, ?, 'x', 'approved', ?, 1)`,
    [username, `${username}@example.org`, role],
  );
  return db.query<{ id: number }, [string]>("SELECT id FROM users WHERE username = ?").get(username)
    ?.id as number;
}

/** A report the production parser accepts. */
function report(
  datasetId: string,
  status: string,
  o: { kinds?: Record<string, number>; formats?: Record<string, number> } = {},
): ScreenReport {
  return parseScreenReport({
    version: 1,
    scanner: "identifier-scan@abcdef1",
    head: HEAD,
    scan: {
      id: datasetId,
      version: null,
      scanned_at: "2026-12-03T12:00:00.000Z",
      manifest_source: "clone",
      status,
      incomplete: false,
      incomplete_reasons: [],
      files: { total: 20, edf_bdf: 0, header_read: 0, header_read_failed: 0 },
      ...(o.kinds ? { findings_by_kind: o.kinds } : {}),
      unscreened_formats: o.formats ?? { ".set": 2 },
    },
  });
}

interface Seed {
  dataset?: string;
  status?: string;
  blockReason?: string | null;
  screen?: ScreenReport | null;
  description?: string;
  versionTag?: string | null;
  source?: string;
}

/** A mirror import as finalize leaves it: complete, its data check of the screened commit, a request. */
function seed(s: Seed = {}): number {
  const id = s.dataset ?? MIRROR;
  db.run(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox,
                           github_repo, source, source_id)
     VALUES (?, 'A mirrored dataset', ?, 'active', 'private', 0, ?, ?, ?)`,
    [id, importerId, `nemarDatasets/${id}`, s.source ?? "openneuro", `ds${id.slice(2)}`],
  );
  db.run(
    `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, attempt_started_at,
                              data_verified_at, data_verified_commit, data_verified_keys)
     VALUES (?, 'openneuro', ?, 'finalize', 'complete', datetime('now', '-1 hour'), datetime('now'), ?, 3)`,
    [id, `ds${id.slice(2)}`, HEAD],
  );
  if (s.versionTag) {
    db.run(
      `INSERT INTO dataset_versions (dataset_id, version, doi, source_version, source_version_basis)
       VALUES (?, '1.0.0', ?, ?, 'doi')`,
      [id, `10.82901/nemar.${id}.v1.0.0`, s.versionTag],
    );
  }
  db.run(
    `INSERT INTO publication_requests (dataset_id, requested_by, status, block_reason, requested_at,
                                       updated_at)
     VALUES (?, ?, ?, ?, datetime('now', '-30 minutes'), datetime('now', '-30 minutes'))`,
    [id, importerId, s.status ?? "requested", s.blockReason ?? null],
  );
  const requestId = db
    .query<{ id: number }, []>("SELECT MAX(id) AS id FROM publication_requests")
    .get()?.id as number;
  const r = s.screen === undefined ? report(id, "not-screened") : s.screen;
  if (r !== null) {
    db.run(
      `UPDATE publication_requests SET identifier_screen_status = ?, identifier_screen_report = ?,
              identifier_screen_at = datetime('now'), identifier_screen_emailed_at = datetime('now')
        WHERE id = ?`,
      [r.scan?.status ?? "error", JSON.stringify(r), requestId],
    );
  }
  files.set(id, { "dataset_description.json": s.description ?? DESCRIPTION_WITH_SOURCE });
  return requestId;
}

function row(id: number) {
  return db
    .query(
      `SELECT status, identifier_screen_ack_by, identifier_screen_ack_reason,
              identifier_screen_ack_at, identifier_screen_ack_automated, held_cause, held_since,
              approval_requested_by
         FROM publication_requests WHERE id = ?`,
    )
    .get(id) as {
    status: string;
    identifier_screen_ack_by: number | null;
    identifier_screen_ack_reason: string | null;
    identifier_screen_ack_at: string | null;
    identifier_screen_ack_automated: number;
    held_cause: string | null;
    held_since: string | null;
    approval_requested_by: number | null;
  };
}

const approvals = () => dispatches.filter((d) => d.event_type === "approve-publication");
const screens = () => dispatches.filter((d) => d.event_type === "run-identifier-screen");

async function held(): Promise<HeldImportsResponse> {
  const res = await app.request(
    "/admin/imports/held",
    { headers: { Authorization: `Bearer ${ADMIN_KEY}`, "X-CLI-Version": "99.0.0" } },
    env(),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as HeldImportsResponse;
}

describe("the server acknowledges a mirror's unread formats and releases it", () => {
  test("an unread-format mirror, CC0 upstream from its derived OpenNeuro DOI: acknowledged under the importer, released once", async () => {
    // No SourceDatasets: the upstream is derived from source_id and the version's recorded tag.
    const id = seed({ description: DESCRIPTION_NO_SOURCE, versionTag: "2.0.2" });
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("released");
    const r = row(id);
    expect(r.identifier_screen_ack_by).toBe(importerId);
    expect(r.identifier_screen_ack_automated).toBe(1);
    expect(r.identifier_screen_ack_reason).toBe(
      `public-upstream: same recordings as ${UPSTREAM} (cc0 1.0, read from openneuro); not read by NEMAR: .set; policy ${POLICY}`,
    );
    expect(r.held_cause).toBe("unread-format");
    expect(r.approval_requested_by).toBe(importerId);
    expect(approvals()).toHaveLength(1);
    expect(approvals()[0]?.client_payload).toMatchObject({ dataset_id: MIRROR, request_id: id });
    const audit = db
      .query(
        "SELECT user_id, details FROM audit_log WHERE action = 'identifier_screen_acknowledged'",
      )
      .all() as { user_id: number; details: string }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]?.user_id).toBe(importerId);
    const details = JSON.parse(audit[0]?.details as string);
    expect(details).toMatchObject({ via: "import-auto-ack", automated: true, upstream: UPSTREAM });
    expect(details.lineage.sources[0]).toMatchObject({ id: UPSTREAM, origin: "mirror" });
    // Once: a second trigger finds the run claimed, and records no second acknowledgment.
    expect(await releaseHeldImport(env(), MIRROR, "sweep")).toBe("in-flight");
    expect(approvals()).toHaveLength(1);
    expect(
      db
        .query(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'identifier_screen_acknowledged'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  test("the tag the mirror's own SourceDatasets names; image and document files acknowledged", async () => {
    trees.set(MIRROR, [...PLAIN_TREE, "code/plot_erp.png"]);
    const id = seed({
      screen: report(MIRROR, "review", { kinds: { "image-or-document-file": 1 }, formats: {} }),
    });
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("released");
    const r = row(id);
    expect(r.held_cause).toBe("image-or-document");
    expect(r.identifier_screen_ack_reason).toBe(
      `public-upstream: same recordings as ${UPSTREAM} (cc0 1.0, read from openneuro); not read by NEMAR: none; images/documents acknowledged; policy ${POLICY}`,
    );
    expect(approvals()).toHaveLength(1);
  });

  test("the commit's own SourceDatasets tag wins over an older recorded version's", async () => {
    // A re-import of a newer snapshot: the version row still records the first one.
    const id = seed({ versionTag: "1.0.0" });
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("released");
    expect(row(id).identifier_screen_ack_reason).toContain(`same recordings as ${UPSTREAM} `);
  });

  test("the tick acknowledges a mirror whose callback never decided it", async () => {
    const id = seed();
    const result = await sweepHeldImports(env());
    expect(result.released).toBe(1);
    expect(row(id).identifier_screen_ack_automated).toBe(1);
    expect(approvals()).toHaveLength(1);
  });

  test("a person's acknowledgment wins over nothing: it is theirs, never marked automated", async () => {
    const id = seed();
    db.run(
      `UPDATE publication_requests SET identifier_screen_ack_by = ?, identifier_screen_ack_at = datetime('now'),
              identifier_screen_ack_reason = 'read by hand' WHERE id = ?`,
      [otherAdminId, id],
    );
    expect(await releaseHeldImport(env(), MIRROR, "acknowledgment")).toBe("released");
    expect(row(id).identifier_screen_ack_automated).toBe(0);
    expect(row(id).approval_requested_by).toBe(otherAdminId);
  });
});

describe("what is never acknowledged, and the cause it is held for", () => {
  test("a BIDS photograph is photo-or-face, held for a person", async () => {
    trees.set(MIRROR, [...PLAIN_TREE, "sub-01/eeg/sub-01_photo.jpg"]);
    const id = seed();
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("acknowledgment-needed");
    expect(row(id).identifier_screen_ack_at).toBeNull();
    expect(row(id).held_cause).toBe("photo-or-face");
    expect(dispatches).toEqual([]);
  });

  test("a face file by name is photo-or-face", async () => {
    trees.set(MIRROR, [...PLAIN_TREE, "stimuli/face_01.png"]);
    const id = seed({
      screen: report(MIRROR, "review", { kinds: { "image-or-document-file": 1 } }),
    });
    expect(await releaseHeldImport(env(), MIRROR, "sweep")).toBe("acknowledgment-needed");
    expect(row(id).held_cause).toBe("photo-or-face");
    expect(row(id).identifier_screen_ack_at).toBeNull();
  });

  test("an image or document file only in the history, which the server cannot name, is photo-or-face", async () => {
    trees.set(MIRROR, [...PLAIN_TREE, "code/plot_erp.png"]);
    // The screen counted two image or document files, tree and history; the tree holds one.
    const id = seed({
      screen: report(MIRROR, "review", { kinds: { "image-or-document-file": 2 } }),
    });
    expect(await releaseHeldImport(env(), MIRROR, "sweep")).toBe("acknowledgment-needed");
    expect(row(id).held_cause).toBe("photo-or-face");
    expect(row(id).identifier_screen_ack_at).toBeNull();
  });

  test("no known upstream snapshot is license-unknown, never acknowledged", async () => {
    // No SourceDatasets entry and no recorded version: no tag, so no lineage for the mirror.
    const id = seed({ description: DESCRIPTION_NO_SOURCE });
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("acknowledgment-needed");
    expect(row(id).held_cause).toBe("license-unknown");
    expect(row(id).identifier_screen_ack_at).toBeNull();
    expect(dispatches).toEqual([]);
  });

  test("an upstream whose license is not the snapshot's own is license-unknown", async () => {
    // The dataset names a Dataverse record (CC0, compatible, read from its own record) before its
    // own snapshot: the rule would name that record, so the server does not acknowledge.
    const id = seed({
      description: JSON.stringify({
        Name: "x",
        License: "CC0",
        SourceDatasets: [{ DOI: "10.7910/DVN/29379" }],
      }),
      versionTag: "2.0.2",
    });
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("acknowledgment-needed");
    expect(row(id).held_cause).toBe("license-unknown");
    expect(row(id).identifier_screen_ack_at).toBeNull();
  });

  test("a direct identifier is never acknowledged: direct-identifier", async () => {
    const id = seed({
      screen: report(MIRROR, "direct-identifiers", { kinds: { "edf-patient-name": 1 } }),
    });
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("screen-blocks");
    expect(row(id).held_cause).toBe("direct-identifier");
    expect(row(id).identifier_screen_ack_at).toBeNull();
    expect(dispatches).toEqual([]);
  });

  test("findings: no rule, a scrub fix, a date slot with text", async () => {
    const cases: [Record<string, number>, string][] = [
      [{ "local-user-path": 1, "image-or-document-file": 1 }, "no-rule"],
      [{ "json-identifier-key": 2 }, "scrub-needed"],
      [{ "edf-startdate-unparsed": 1 }, "dates"],
    ];
    for (const [kinds, cause] of cases) {
      db.run("DELETE FROM publication_requests");
      db.run("DELETE FROM import_jobs");
      db.run("DELETE FROM datasets");
      const id = seed({ screen: report(MIRROR, "review", { kinds }) });
      expect(await releaseHeldImport(env(), MIRROR, "sweep")).toBe("acknowledgment-needed");
      expect([kinds, row(id).held_cause]).toEqual([kinds, cause]);
      expect(row(id).identifier_screen_ack_at).toBeNull();
    }
    expect(dispatches).toEqual([]);
  });

  test("a stale screen is re-run once, screen-missing until it reports", async () => {
    heads.set(MIRROR, MOVED);
    const id = seed();
    expect(await releaseHeldImport(env(), MIRROR, "screen-callback")).toBe("rescreened");
    expect(screens()).toHaveLength(1);
    expect(row(id).held_cause).toBe("screen-missing");
    expect(row(id).identifier_screen_ack_at).toBeNull();
  });

  test("an import the importer held is scrub-needed in the queue", async () => {
    const id = seed({ status: "denied" });
    db.run("UPDATE publication_requests SET denied_reason = ? WHERE id = ?", [
      `${IMPORTER_HOLD_PREFIX} a recording header could not be scrubbed`,
      id,
    ]);
    const q = await held();
    expect(q.held.map((h) => [h.dataset_id, h.status, h.cause])).toEqual([
      [MIRROR, "denied", "scrub-needed"],
    ]);
  });

  test("BIDS validation: pending and failed are stamped by the tick's re-check", async () => {
    const pending = seed({
      status: "blocked",
      blockReason: "bids_validation_pending",
      screen: null,
    });
    seed({
      dataset: "on000777",
      status: "blocked",
      blockReason: "bids_validation_in_progress",
      screen: null,
    });
    runs.on000777 = "failure";
    const tally = await recheckCiPendingMirrors(env());
    expect(tally.failed).toBe(1);
    expect(row(pending).held_cause).toBe("bids-pending");
    expect(row(pending).held_since).not.toBeNull();
    const q = await held();
    expect(Object.fromEntries(q.held.map((h) => [h.dataset_id, h.cause]))).toEqual({
      [MIRROR]: "bids-pending",
      on000777: "bids-failed",
    });
  });
});

describe("a batch acknowledgment releases a mirror at once", () => {
  test("the route records the administrator's acknowledgment and the release dispatches it", async () => {
    // A mirror the publication-queue measurement read (the batch's own rule needs that).
    const MEASURED = "on008081";
    const id = seed({ dataset: MEASURED });
    const res = await app.request(
      "/admin/publish/acknowledge-batch",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_KEY}`,
          "X-CLI-Version": "99.0.0",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          apply: true,
          expect: [
            {
              dataset_id: MEASURED,
              request_id: id,
              screen_state: "not-screened",
              screen_head: HEAD,
            },
          ],
        }),
      },
      env(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: { outcome: string }[] };
    expect(body.results.map((r) => r.outcome)).toEqual(["acknowledged"]);
    // A person's act: never marked automated, and the run is that administrator's.
    expect(row(id).identifier_screen_ack_automated).toBe(0);
    expect(approvals()).toHaveLength(1);
    expect(approvals()[0]?.client_payload).toMatchObject({ dataset_id: MEASURED, request_id: id });
    expect(row(id).approval_requested_by).toBe(importerId);
  });
});

describe("only an OpenNeuro mirror is ever touched", () => {
  test("a non-mirror request is never acknowledged or stamped", async () => {
    const id = seed({ dataset: "nm000331", source: "upload" });
    expect(await releaseHeldImport(env(), "nm000331", "screen-callback")).toBe("not-mirror");
    expect(row(id).identifier_screen_ack_at).toBeNull();
    expect(row(id).held_cause).toBeNull();
    // Even asked directly, the record's own guard refuses it.
    const r = db
      .query(
        "SELECT id, status, requested_by, identifier_screen_status, identifier_screen_report, identifier_screen_ack_at FROM publication_requests WHERE id = ?",
      )
      .get(id) as Parameters<typeof recordMirrorAcknowledgment>[1]["row"];
    const recorded = await recordMirrorAcknowledgment(realD1(db), {
      datasetId: "nm000331",
      row: r,
      clickerId: importerId,
      reason: "x",
      cause: "unread-format",
      details: {},
    });
    expect(recorded).toBe(false);
    expect(row(id).identifier_screen_ack_at).toBeNull();
    expect(dispatches).toEqual([]);
  });

  test("the record's guard refuses a mirror id on a non-mirror request row", async () => {
    const id = seed({ dataset: "nm000331", source: "upload" });
    const r = db
      .query(
        "SELECT id, status, requested_by, identifier_screen_status, identifier_screen_report, identifier_screen_ack_at FROM publication_requests WHERE id = ?",
      )
      .get(id) as Parameters<typeof recordMirrorAcknowledgment>[1]["row"];
    // A caller that names a mirror id but points at another request: the SQL guard is on the row.
    expect(
      await recordMirrorAcknowledgment(realD1(db), {
        datasetId: MIRROR,
        row: r,
        clickerId: importerId,
        reason: "x",
        cause: "unread-format",
        details: {},
      }),
    ).toBe(false);
    expect(row(id).identifier_screen_ack_at).toBeNull();
  });

  test("outside production nothing is acknowledged", async () => {
    const id = seed();
    expect(await releaseHeldImport(env(false), MIRROR, "screen-callback")).toBe("non-production");
    expect(row(id).identifier_screen_ack_at).toBeNull();
    expect(dispatches).toEqual([]);
  });
});

describe("the queue and the mail", () => {
  test("GET /admin/imports/held lists cause, hours held and hours since the snapshot", async () => {
    trees.set(MIRROR, [...PLAIN_TREE, "sub-01/eeg/sub-01_photo.jpg"]);
    const id = seed();
    db.run(
      "INSERT INTO openneuro_snapshot_times (source_id, tag, created_at, first_seen_at) VALUES ('ds003645', '2.0.2', ?, ?)",
      [
        new Date(Date.now() - 50 * 3_600_000).toISOString(),
        new Date(Date.now() - 49 * 3_600_000).toISOString(),
      ],
    );
    await releaseHeldImport(env(), MIRROR, "sweep");
    db.run(
      "UPDATE publication_requests SET held_since = datetime('now', '-30 hours') WHERE id = ?",
      [id],
    );
    const q = await held();
    expect(q.held).toHaveLength(1);
    const h = q.held[0];
    expect(h).toMatchObject({
      dataset_id: MIRROR,
      request_id: id,
      source_id: "ds003645",
      status: "requested",
      cause: "photo-or-face",
      acknowledged: false,
      acknowledged_automatically: false,
      job_status: "complete",
      data_verified: true,
    });
    expect(h?.hours_held).toBeGreaterThanOrEqual(29.9);
    expect(h?.hours_held).toBeLessThan(30.2);
    expect(h?.hours_since_snapshot).toBeGreaterThanOrEqual(49.9);
    expect(h?.hours_since_snapshot).toBeLessThan(50.2);
  });

  test("the admin mail says a mirror will be published automatically only when the rule covers it", () => {
    const acked = report(MIRROR, "not-screened");
    expect(screenEmailSection(MIRROR, "not-screened", JSON.stringify(acked)).next).toBe(
      MIRROR_AUTO_ACK_LINE,
    );
    const freeText = report(MIRROR, "review", { kinds: { "local-user-path": 1 } });
    expect(screenEmailSection(MIRROR, "review", JSON.stringify(freeText)).next).not.toBe(
      MIRROR_AUTO_ACK_LINE,
    );
    // The same acknowledgeable screen on a deposit is not a mirror: no such line.
    expect(
      screenEmailSection(
        "nm000331",
        "not-screened",
        JSON.stringify(report("nm000331", "not-screened")),
      ).next,
    ).not.toBe(MIRROR_AUTO_ACK_LINE);
  });
});
