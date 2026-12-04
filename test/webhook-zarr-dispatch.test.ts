/**
 * Tests for the Zarr requeue decision on a push (epic #684, #1803).
 *
 * `shouldDispatchZarr` (and its path matcher `isZarrTriggerPath`) once fanned a
 * `push` delivery out to a Zarr Actions workflow; #1109 retired that, and
 * conversion runs on the SDSC Hallu cron. Since #1803 the push handler acts on
 * the same decision by stamping the dataset's Zarr requeue request, which the
 * cron's queue honors once. The first half of this file pins the pure filter
 * table (the raw-only path rules of ADR 0027, which
 * `zarr-gate-superset.unit.test.ts` asserts against the converter's own
 * constants, #1103); the last block drives the real route with signed
 * deliveries and reads the stamp back from a real bun:sqlite database.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import "./setup";
import { Hono } from "hono";
import {
  isZarrTriggerPath,
  registerGithubWebhookRoutes,
  shouldDispatchZarr,
} from "../backend/src/routes/webhooks/github";
import { ZARR_REQUEUE_AT_PATH } from "../backend/src/services/sweep-stamps";
import type { Bindings } from "../backend/src/types/bindings";
import { freshDb, realD1 } from "../backend/test/helpers/d1";

type PushPayload = Parameters<typeof shouldDispatchZarr>[0];

function dataPush(overrides: Partial<PushPayload> = {}): PushPayload {
  return {
    ref: "refs/heads/main",
    repository: {
      name: "nm099999",
      owner: { login: "nemarDatasets" },
    },
    commits: [{ modified: ["sub-01/eeg/sub-01_task-rest_eeg.set"] }],
    head_commit: { modified: ["sub-01/eeg/sub-01_task-rest_eeg.set"] },
    deleted: false,
    ...overrides,
  };
}

describe("isZarrTriggerPath", () => {
  test("matches primary recording containers", () => {
    for (const p of [
      "sub-01/eeg/sub-01_task-x_eeg.set",
      "sub-01/emg/sub-01_task-x_emg.edf",
      "sub-01/ieeg/sub-01_task-x_ieeg.bdf",
      "sub-01/eeg/sub-01_eeg.vhdr",
      "sub-01/meg/sub-01_task-x_meg.fif",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(true);
    }
  });

  test("matches the KIT/Yokogawa/RICOH MEG extensions (bug fix, on007763)", () => {
    // generate_zarr.py's PRIMARY_EXTS has always included these three; the
    // gate was missing them, so a push touching a KIT/Yokogawa/RICOH MEG
    // recording never re-dispatched conversion. on007763 has 35 affected
    // `.con` recordings.
    for (const p of [
      "sub-01/meg/sub-01_task-x_meg.con", // KIT/Yokogawa
      "sub-01/meg/sub-01_task-x_meg.sqd", // KIT/Yokogawa
      "sub-01/meg/sub-01_task-x_meg.kdf", // RICOH
    ]) {
      expect(isZarrTriggerPath(p)).toBe(true);
    }
  });

  test("matches companion files (a change confined to them still reconverts)", () => {
    for (const p of [
      "sub-01/eeg/sub-01_task-x_eeg.fdt", // EEGLAB samples
      "sub-01/eeg/sub-01_eeg.eeg", // BrainVision samples
      "sub-01/eeg/sub-01_eeg.vmrk", // BrainVision markers
    ]) {
      expect(isZarrTriggerPath(p)).toBe(true);
    }
  });

  test("matches the curated BIDS events sidecar", () => {
    expect(isZarrTriggerPath("sub-01/eeg/sub-01_task-x_events.tsv")).toBe(true);
  });

  test("matches any file inside a CTF .ds recording directory", () => {
    expect(isZarrTriggerPath("sub-01/meg/sub-01_task-x_meg.ds/sub-01_task-x_meg.meg4")).toBe(true);
  });

  test("does NOT match a bare .ds directory entry with no trailing slash", () => {
    // GitHub push events list files, not directories, so a `.ds` recording
    // surfaces as the files under it (which carry `.ds/`). Pin the bare-dir
    // path's current behavior (false) so a change to the `.ds/` check is
    // explicit rather than silent.
    expect(isZarrTriggerPath("sub-01/meg/sub-01_task-x_meg.ds")).toBe(false);
  });

  test("matches any file inside a MEF3 .mefd recording directory", () => {
    // MEF3 mirrors CTF .ds: <name>.mefd/<CH>.timd/<CH>-000000.segd/*.tdat etc.
    for (const p of [
      "sub-01/ieeg/sub-01_task-x_ieeg.mefd/Ch1.timd/Ch1-000000.segd/Ch1-000000.tdat",
      "sub-01/ieeg/sub-01_task-x_ieeg.mefd/Ch1.timd/Ch1-000000.segd/Ch1-000000.tidx",
      "sub-01/ieeg/sub-01_task-x_ieeg.mefd/Ch1.timd/Ch1-000000.segd/Ch1-000000.tmet",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(true);
    }
  });

  test("matches a 4D/BTi directory member via the c,rf* basename", () => {
    // 4D/BTi is directory-based like .ds/.mefd, but BIDS gives the directory
    // NO extension, so extension matching can't see it; match content-wise
    // on the conventional `c,rfDC` basename instead.
    expect(isZarrTriggerPath("sub-01/meg/sub-01_task-x_meg/c,rfDC")).toBe(true);
    // Other real BTi PDF spellings share the `c,rf` prefix.
    expect(isZarrTriggerPath("sub-01/meg/sub-01_task-x_run-01_meg/c,rfhp0.1Hz")).toBe(true);
  });

  test("c,rf* matches at any depth, NOT only under a `_meg` directory", () => {
    // This gate must stay a SUPERSET of the converter, whose `bti_recordings`
    // keys a BTi dir on `c,rf*` plus a sibling `config` with no constraint on
    // the directory name. Requiring `_meg` here would make the gate narrower
    // than the converter, so a BTi dir named anything else would convert but
    // never re-dispatch, going stale silently -- the KIT failure mode again.
    for (const p of [
      "sub-01/meg/sub-01_task-x_meg/c,rfDC",
      "sub-01/meg/sub-01_task-x_eeg/c,rfDC", // odd datatype name, still a recording
      "misc/c,rfDC",
      "sub-01/meg/notes/c,rfDC",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(true);
    }
    // A top-level file sits inside no directory, so it cannot be a member.
    expect(isZarrTriggerPath("c,rfDC")).toBe(false);
  });

  test("never matches 'config'/'hs_file' outside a BIDS `_meg` directory", () => {
    // Matching these basenames at any depth would false-positive on
    // `.datalad/config`, present in essentially every dataset repo (verified:
    // 50 of 51 datasets during analysis), firing on nearly every metadata-only
    // push across ~785 repos.
    for (const p of [
      ".datalad/config",
      "config", // top level
      "code/config",
      "sub-01/meg/notes/config",
      "sub-01/meg/sub-01_task-x_eeg/hs_file", // wrong datatype segment
    ]) {
      expect(isZarrTriggerPath(p)).toBe(false);
    }
  });

  test("DOES match 'config'/'hs_file' inside a BIDS `_meg` directory", () => {
    // The converter rebuilds a BTi recording on any touched member, and has
    // tests for a config-only edit and an hs_file deletion both rebuilding. So
    // the gate must fire for them too or those pushes go stale. Requiring the
    // `..._meg/` parent is the narrowest rule that covers them without the
    // `.datalad/config` blast radius. Additive to the `c,rf*` match, so it
    // cannot re-narrow the gate.
    for (const p of [
      "sub-01/meg/sub-01_task-x_meg/config",
      "sub-01/meg/sub-01_task-x_meg/hs_file",
      "sub-01/ses-01/meg/sub-01_ses-01_task-x_run-01_meg/config",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(true);
    }
  });

  test("does NOT match metadata / sidecar JSON / README / other tsv", () => {
    for (const p of [
      "dataset_description.json",
      "README.md",
      "sub-01/eeg/sub-01_task-x_eeg.json",
      "sub-01/eeg/sub-01_task-x_channels.tsv",
      "participants.tsv",
      "CHANGES",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(false);
    }
  });

  test("does NOT match derivatives/, sourcedata/, or code/ at top level", () => {
    for (const p of [
      "derivatives/pipeline-x/sub-01/eeg/sub-01_task-x_eeg.set",
      "sourcedata/sub-01/eeg/sub-01_task-x_eeg.edf",
      "code/preprocess.py",
      // Directory-based formats are excluded the same way.
      "derivatives/pipeline-x/sub-01/meg/sub-01_task-x_meg.ds/sub-01_task-x_meg.meg4",
      "sourcedata/sub-01/ieeg/sub-01_task-x_ieeg.mefd/Ch1.timd/Ch1-000000.segd/x.tdat",
      "derivatives/pipeline-x/sub-01/meg/sub-01_task-x_meg/c,rfDC",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(false);
    }
  });

  test("does NOT match derivatives/, sourcedata/, or code/ nested under another path", () => {
    for (const p of [
      "sub-01/derivatives/pipeline-x/sub-01_task-x_eeg.set",
      "sub-01/sourcedata/sub-01_task-x_eeg.edf",
      "sub-01/code/analyze.py",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(false);
    }
  });

  test("excludes on a path SEGMENT, not a bare substring", () => {
    // isInExcludedTree matches `${dir}/` at a segment boundary. Pin that, so
    // collapsing it to a bare `p.includes(dir)` fails here instead of silently
    // dropping every recording whose path merely CONTAINS an excluded word.
    for (const p of [
      "mycode/sub-01/eeg/sub-01_task-x_eeg.set",
      "derivatives_old/sub-01/eeg/sub-01_task-x_eeg.set",
      "sourcedatafoo/sub-01/eeg/sub-01_task-x_eeg.set",
      "sub-01/sourcedata-backup/sub-01_task-x_eeg.set",
      "sub-01/eeg/sub-01_task-code_eeg.set",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(true);
    }
  });

  test("excluded-tree match is case-insensitive", () => {
    // BIDS mandates lowercase for these trees, so a capitalized one is already
    // malformed -- but a non-raw tree must not become servable just because it
    // was misnamed, and the extension match is case-insensitive too.
    for (const p of [
      "Derivatives/pipeline-x/sub-01/eeg/sub-01_task-x_eeg.set",
      "SourceData/sub-01/eeg/sub-01_task-x_eeg.edf",
      "sub-01/CODE/analyze.py",
    ]) {
      expect(isZarrTriggerPath(p)).toBe(false);
    }
  });

  test("does NOT match a derivatives _events.tsv (exclusion beats the early return)", () => {
    // The _events.tsv check used to short-circuit before every other check;
    // the raw-only exclusion must be applied first so this stays excluded.
    expect(isZarrTriggerPath("derivatives/pipeline-x/sub-01/sub-01_task-x_events.tsv")).toBe(false);
  });

  test("extension match is case-insensitive", () => {
    expect(isZarrTriggerPath("sub-01/eeg/sub-01_eeg.EDF")).toBe(true);
  });
});

describe("shouldDispatchZarr", () => {
  test("dispatches when a main push modifies a recording", () => {
    const d = shouldDispatchZarr(dataPush());
    expect(d.dispatch).toBe(true);
    if (d.dispatch) {
      expect(d.datasetId).toBe("nm099999");
      expect(d.ref).toBe("main");
    }
  });

  test("dispatches when a recording is added", () => {
    const d = shouldDispatchZarr(
      dataPush({
        commits: [{ added: ["sub-02/eeg/sub-02_task-x_eeg.set"] }],
        head_commit: { added: ["sub-02/eeg/sub-02_task-x_eeg.set"] },
      }),
    );
    expect(d.dispatch).toBe(true);
  });

  test("dispatches when a recording is removed (store must be deleted)", () => {
    const d = shouldDispatchZarr(
      dataPush({
        commits: [{ removed: ["sub-02/eeg/sub-02_task-x_eeg.set"] }],
        head_commit: { removed: ["sub-02/eeg/sub-02_task-x_eeg.set"] },
      }),
    );
    expect(d.dispatch).toBe(true);
  });

  test("dispatches when only an events.tsv changes (refresh embedded events)", () => {
    const d = shouldDispatchZarr(
      dataPush({
        commits: [{ modified: ["sub-01/eeg/sub-01_task-x_events.tsv"] }],
        head_commit: { modified: ["sub-01/eeg/sub-01_task-x_events.tsv"] },
      }),
    );
    expect(d.dispatch).toBe(true);
  });

  test("does NOT dispatch when only metadata/README changed", () => {
    const d = shouldDispatchZarr(
      dataPush({
        commits: [{ modified: ["README.md", "dataset_description.json"] }],
        head_commit: { modified: ["README.md", "dataset_description.json"] },
      }),
    );
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("no_data_or_events_paths_touched");
  });

  test("unions across commits and head_commit (force-push tip path)", () => {
    const d = shouldDispatchZarr(
      dataPush({
        commits: [{ modified: ["README.md"] }],
        head_commit: { modified: ["sub-01/eeg/sub-01_task-x_eeg.set"] },
      }),
    );
    expect(d.dispatch).toBe(true);
  });

  test("does NOT dispatch on a tag push (zarr tracks main HEAD only)", () => {
    const d = shouldDispatchZarr(dataPush({ ref: "refs/tags/v1.0.0" }));
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("ref_not_main");
  });

  test("does NOT dispatch on a release branch push", () => {
    const d = shouldDispatchZarr(dataPush({ ref: "refs/heads/release/1.0.0" }));
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("ref_not_main");
  });

  test("does NOT dispatch on a branch delete", () => {
    const d = shouldDispatchZarr(dataPush({ deleted: true }));
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("branch_deleted");
  });

  test("rejects non-nemarDatasets owner", () => {
    const d = shouldDispatchZarr(
      dataPush({ repository: { name: "nm099999", owner: { login: "someoneElse" } } }),
    );
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("wrong_owner");
  });

  test("rejects a non-dataset repo name", () => {
    const d = shouldDispatchZarr(
      dataPush({ repository: { name: "nemar-cli", owner: { login: "nemarDatasets" } } }),
    );
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("not_a_dataset_repo");
  });

  test("rejects when repository is missing entirely (malformed payload guard)", () => {
    const d = shouldDispatchZarr(dataPush({ repository: undefined }));
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("wrong_owner");
  });

  test("rejects when repository object lacks an owner field", () => {
    const d = shouldDispatchZarr(dataPush({ repository: { name: "nm099999" } }));
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("wrong_owner");
  });

  test("does NOT dispatch when commits is empty and head_commit is null", () => {
    // GitHub edge case (webhook re-delivery / no-diff push): the path union
    // must short-circuit cleanly to no-dispatch, never throw on the null tip.
    const d = shouldDispatchZarr(dataPush({ commits: [], head_commit: null }));
    expect(d.dispatch).toBe(false);
    if (!d.dispatch) expect(d.reason).toBe("no_data_or_events_paths_touched");
  });
});

// ─── The push handler stamps the Zarr requeue request (#1803) ──────────────────
//
// Real Hono app, real WebCrypto HMAC, real bun:sqlite with every migration. A
// push that ALSO feeds enrichment goes on to dispatch it, so the GitHub API is a
// Bun.serve stand-in on 127.0.0.1 (the `NEMAR_GITHUB_API_URL` seam every
// GitHub-facing suite uses) that records each request and answers 204. Dev-owned
// `xx09` ids, because a non-production worker refuses any other repository
// before the decisions run (`prod_range_repo_on_dev_worker`).

const SECRET = "test-webhook-secret";
const RECORDING = "sub-01/eeg/sub-01_task-x_eeg.edf";
/** A non-empty stamp written by another sweep, so "byte-identical" has bytes to compare. */
const PRIOR_STAMPS = JSON.stringify({ zarr_verify_status: "verified" });

let github: ReturnType<typeof Bun.serve>;
const githubRequests: string[] = [];
const globalSeam = globalThis as { NEMAR_GITHUB_API_URL?: string };
let priorSeam: string | undefined;

beforeAll(() => {
  github = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      githubRequests.push(`${req.method} ${new URL(req.url).pathname}`);
      return new Response(null, { status: 204 });
    },
  });
  priorSeam = globalSeam.NEMAR_GITHUB_API_URL;
  globalSeam.NEMAR_GITHUB_API_URL = `http://127.0.0.1:${github.port}`;
});

afterAll(() => {
  if (priorSeam === undefined) Reflect.deleteProperty(globalSeam, "NEMAR_GITHUB_API_URL");
  else globalSeam.NEMAR_GITHUB_API_URL = priorSeam;
  github.stop(true);
});

async function sign(body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return `sha256=${Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")}`;
}

function seed(db: Database, datasetId: string): void {
  db.run(
    `INSERT INTO users (id, username, email, password_hash, status, role, email_verified)
     VALUES (11, 'pusher', 'pusher@example.org', 'x', 'approved', 'member', 1)
     ON CONFLICT(id) DO NOTHING`,
  );
  db.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox,
                           github_repo, anonymous, sweep_stamps)
     VALUES (?, 'A sufficiently descriptive dataset title', 11, 'active', 'public', 0, ?, 0, ?)`,
  ).run(datasetId, `nemarDatasets/${datasetId}`, PRIOR_STAMPS);
}

function sweepStamps(db: Database, datasetId: string): string | null {
  return (
    db
      .query<{ sweep_stamps: string | null }, [string]>(
        "SELECT sweep_stamps FROM datasets WHERE dataset_id = ?",
      )
      .get(datasetId)?.sweep_stamps ?? null
  );
}

function requeueStamp(db: Database, datasetId: string): string | null {
  return (
    db
      .query<{ at: string | null }, [string]>(
        `SELECT json_extract(sweep_stamps, '${ZARR_REQUEUE_AT_PATH}') AS at FROM datasets WHERE dataset_id = ?`,
      )
      .get(datasetId)?.at ?? null
  );
}

function push(datasetId: string, ref: string, paths: string[]) {
  return {
    ref,
    deleted: false,
    repository: { name: datasetId, owner: { login: "nemarDatasets" } },
    commits: [{ modified: paths }],
    head_commit: { modified: paths },
  };
}

interface PushAnswer {
  status: number;
  body: Record<string, unknown> & {
    zarr_requeue?: string;
    zarr_requeue_reason?: string;
    errors?: Record<string, string>;
    runs?: Record<string, unknown>;
  };
}

async function deliver(db: Database, payload: unknown): Promise<PushAnswer> {
  const app = new Hono<{ Bindings: Bindings }>();
  registerGithubWebhookRoutes(app);
  const body = JSON.stringify(payload);
  const res = await app.fetch(
    new Request("http://localhost/github", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-GitHub-Event": "push",
        "X-GitHub-Delivery": "zarr-requeue-on-push",
        "X-Hub-Signature-256": await sign(body),
      },
      body,
    }),
    {
      GITHUB_WEBHOOK_SECRET: SECRET,
      ENVIRONMENT: "test",
      // Reaches only the loopback stand-in above; never a real token.
      GITHUB_ADMIN_PAT: "standin-only",
      DB: realD1(db),
    } as Bindings,
    { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  );
  return { status: res.status, body: (await res.json()) as PushAnswer["body"] };
}

describe("a push to main that changes a recording requeues its dataset (#1803)", () => {
  test("a recording modified on main stamps zarr_requeue_at and answers requeued", async () => {
    const db = freshDb();
    seed(db, "xx090801");
    // A second dataset the push is not about. The stamp's WHERE clause is all that
    // keeps a recording push to one repository from requeuing the whole archive.
    seed(db, "xx090809");
    githubRequests.length = 0;

    const answer = await deliver(db, push("xx090801", "refs/heads/main", [RECORDING]));

    expect(answer.status).toBe(200);
    expect(answer.body.zarr_requeue).toBe("requeued");
    // SQLite's datetime('now'), the format zarr_queue.py compares as a string.
    expect(requeueStamp(db, "xx090801")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    // json_set adds the key beside the other sweeps' stamps; it does not replace them.
    expect(JSON.parse(sweepStamps(db, "xx090801") ?? "{}").zarr_verify_status).toBe("verified");
    expect(sweepStamps(db, "xx090809")).toBe(PRIOR_STAMPS);
    // A recording is not an enrichment source: nothing was dispatched to GitHub.
    expect(githubRequests).toEqual([]);
    db.close();
  });

  test("a metadata-only push leaves sweep_stamps byte-identical and answers not_applicable", async () => {
    // README.md and dataset_description.json feed enrichment, so this delivery
    // DOES act (one enrichment dispatch to the stand-in) and reports the Zarr
    // decision beside it. The guard under test is the one that keeps such a push
    // from requeuing a conversion: dropping it would rebuild every dataset's
    // stores on every README edit.
    const db = freshDb();
    seed(db, "xx090802");
    githubRequests.length = 0;

    const answer = await deliver(
      db,
      push("xx090802", "refs/heads/main", ["README.md", "dataset_description.json"]),
    );

    expect(answer.status).toBe(200);
    expect(answer.body.zarr_requeue).toBe("not_applicable");
    expect(answer.body.zarr_requeue_reason).toBe("no_data_or_events_paths_touched");
    expect(sweepStamps(db, "xx090802")).toBe(PRIOR_STAMPS);
    expect(answer.body.runs?.enrichment).toBeDefined();
    expect(githubRequests).toEqual(["POST /repos/nemarDatasets/.github/dispatches"]);
    db.close();
  });

  test("a push to a release branch neither stamps nor answers requeued", async () => {
    // The recording AND an enrichment source, so the release push is acted on
    // (a forced re-enrichment) and the Zarr decision is reported, not skipped.
    // The serving copy tracks main only: release branches carry no merged data.
    const db = freshDb();
    seed(db, "xx090803");
    githubRequests.length = 0;

    const answer = await deliver(
      db,
      push("xx090803", "refs/heads/release/1.0.0", [RECORDING, "dataset_description.json"]),
    );

    expect(answer.status).toBe(200);
    expect(answer.body.zarr_requeue).toBe("not_applicable");
    expect(answer.body.zarr_requeue_reason).toBe("ref_not_main");
    expect(sweepStamps(db, "xx090803")).toBe(PRIOR_STAMPS);
    db.close();
  });

  test("a push for a dataset with no row answers unknown_dataset", async () => {
    const db = freshDb();
    const answer = await deliver(db, push("xx090804", "refs/heads/main", [RECORDING]));
    expect(answer.status).toBe(200);
    expect(answer.body.zarr_requeue).toBe("unknown_dataset");
    expect(answer.body.errors).toEqual({});
    db.close();
  });

  test("a recording and a README in one push stamp AND dispatch enrichment", async () => {
    // The two decisions are independent: matching enrichment must not hide the
    // recording change, nor the other way round.
    const db = freshDb();
    seed(db, "xx090805");
    githubRequests.length = 0;

    const answer = await deliver(db, push("xx090805", "refs/heads/main", [RECORDING, "README.md"]));

    expect(answer.body.zarr_requeue).toBe("requeued");
    expect(requeueStamp(db, "xx090805")).not.toBeNull();
    expect(answer.body.runs?.enrichment).toBeDefined();
    expect(githubRequests).toEqual(["POST /repos/nemarDatasets/.github/dispatches"]);
    db.close();
  });

  test("a database error is reported in errors and never fails the delivery", async () => {
    // A real SQLite error: the table the stamp writes to is gone. Always 200,
    // the same rule as the dispatches: a retried delivery would not fix a
    // database, and the drift scan finds a dataset whose stamp was lost.
    const db = freshDb();
    db.run("DROP TABLE datasets");
    const answer = await deliver(db, push("xx090806", "refs/heads/main", [RECORDING]));
    expect(answer.status).toBe(200);
    expect(answer.body.errors?.zarr_requeue).toContain("datasets");
    expect(answer.body.zarr_requeue).toBeUndefined();
    db.close();
  });
});
