/**
 * `nemar admin users collaborations USERNAME` (#2196): one account's collaborator grants as GitHub
 * shows them, through `POST /admin/collaborators/reconcile`.
 *
 * What is under test is what the command SENDS and how it EXITS: a dry run must reach the server
 * with `apply` false whatever else is given, `--reinvite` alone must never be sent as an apply
 * (a renewal makes GitHub mail a person), a bad `--limit` is refused before any request, and the
 * exit code is 0 only when nothing was unavailable and nothing remains, so a shell loop can repeat
 * the command until it is done.
 *
 * Driven through the real entry point against a recording Bun.serve stand-in whose answers are
 * parsed with the contract's own schema (shared/contract/collaborators.ts) before they are served.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
 */

import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { nextTestDatasetId } from "../backend/test/helpers/fixture-ids";
import {
  COLLABORATOR_RECONCILE_DEFAULT_LIMIT,
  type CollaboratorReconcileResponse,
  collaboratorReconcileResponseSchema,
} from "../shared/contract/collaborators";
import { type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";

setDefaultTimeout(60_000);

const DATASET_A = nextTestDatasetId();
const DATASET_B = nextTestDatasetId();
const DATASET_C = nextTestDatasetId();
/** A NEMAR username of no real person. */
const USERNAME = "collab-tester";

const ROUTE = "/admin/collaborators/reconcile";

/** A reconcile answer, checked against the contract before it is served. */
function reconcileBody(
  over: Partial<CollaboratorReconcileResponse>,
): CollaboratorReconcileResponse {
  return collaboratorReconcileResponseSchema.parse({
    apply: false,
    reinvite: false,
    grants: [
      { dataset_id: DATASET_A, username: USERNAME, github_state: "accepted", outcome: "read" },
      { dataset_id: DATASET_B, username: USERNAME, github_state: "expired", outcome: "read" },
      { dataset_id: DATASET_C, username: USERNAME, github_state: "absent", outcome: "read" },
    ],
    states: { accepted: 1, pending: 0, expired: 1, absent: 1 },
    renewed: 0,
    renewals_attempted: 0,
    would_renew: 0,
    remaining: 0,
    stopped: null,
    unavailable: [],
    accepted_without_push: { count: 0, dataset_ids: [] },
    stray_invitations: 0,
    ...over,
  });
}

/** What the stand-in answers next; each test sets it. */
let reply: CollaboratorReconcileResponse;

const cli = startIsolatedCli((req: RecordedRequest) => {
  if (req.method === "POST" && req.path === ROUTE) return Response.json(reply);
  return Response.json({ error: "not stood in" }, { status: 500 });
});
afterAll(() => cli.stop());
beforeEach(() => {
  cli.reset();
  reply = reconcileBody({});
});

/** The one reconcile body the command sent. */
function sentBody(): Record<string, unknown> {
  const calls = cli.requests.filter((r) => r.path === ROUTE);
  expect(calls).toHaveLength(1);
  return calls[0]?.body ?? {};
}

describe("admin users collaborations: what is sent", () => {
  test("no flag is a dry run: apply and reinvite are sent false, for the named account only", async () => {
    const r = await cli.run(["admin", "users", "collaborations", USERNAME]);
    expect(sentBody()).toEqual({
      username: USERNAME,
      reinvite: false,
      apply: false,
      limit: COLLABORATOR_RECONCILE_DEFAULT_LIMIT,
    });
    expect(r.stdout).toContain("DRY RUN: nothing was written.");
    // One row per grant: dataset, the state GitHub shows now, and what happened to it.
    expect(r.stdout).toMatch(new RegExp(`${DATASET_B}\\s+${USERNAME}\\s+expired\\s+read`));
    expect(r.stdout).toContain("states: accepted=1 pending=0 expired=1 absent=1");
    expect(r.exitCode).toBe(0);
  });

  test("--reinvite alone sends apply false and only reports what would be renewed", async () => {
    reply = reconcileBody({
      reinvite: true,
      would_renew: 2,
      grants: [
        {
          dataset_id: DATASET_B,
          username: USERNAME,
          github_state: "expired",
          outcome: "would_renew",
        },
        {
          dataset_id: DATASET_C,
          username: USERNAME,
          github_state: "absent",
          outcome: "would_renew",
        },
      ],
    });
    const r = await cli.run(["admin", "users", "collaborations", USERNAME, "--reinvite"]);
    const body = sentBody();
    expect(body.apply).toBe(false);
    expect(body.reinvite).toBe(true);
    expect(r.stdout).toContain("no invitation was sent");
    expect(r.stdout).toContain("would_renew=2");
    expect(r.exitCode).toBe(0);
  });

  test("--apply alone stamps: apply true, reinvite false", async () => {
    reply = reconcileBody({ apply: true });
    const r = await cli.run(["admin", "users", "collaborations", USERNAME, "--apply"]);
    const body = sentBody();
    expect(body.apply).toBe(true);
    expect(body.reinvite).toBe(false);
    expect(r.stdout).not.toContain("DRY RUN");
    expect(r.exitCode).toBe(0);
  });

  test("--dataset and --limit reach the server as dataset_id and limit", async () => {
    await cli.run([
      "admin",
      "users",
      "collaborations",
      USERNAME,
      "--dataset",
      DATASET_A,
      "--limit",
      "7",
    ]);
    const body = sentBody();
    expect(body.dataset_id).toBe(DATASET_A);
    expect(body.limit).toBe(7);
    expect(body.username).toBe(USERNAME);
  });

  test.each(["500", "0", "abc", "1.5"])(
    "--limit %s is refused before any request",
    async (limit) => {
      const r = await cli.run(["admin", "users", "collaborations", USERNAME, "--limit", limit]);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(`Invalid --limit '${limit}'`);
      expect(cli.requests).toHaveLength(0);
    },
  );
});

describe("admin users collaborations: the exit code a shell loop reads", () => {
  test("--reinvite --apply with datasets remaining exits 1 and says to run it again", async () => {
    // Past the limit: the call ended normally (stopped is null) with datasets left over.
    reply = reconcileBody({
      apply: true,
      reinvite: true,
      renewed: 2,
      renewals_attempted: 2,
      remaining: 40,
      grants: [
        { dataset_id: DATASET_B, username: USERNAME, github_state: "pending", outcome: "resent" },
        { dataset_id: DATASET_C, username: USERNAME, github_state: "pending", outcome: "sent" },
      ],
    });
    const r = await cli.run([
      "admin",
      "users",
      "collaborations",
      USERNAME,
      "--reinvite",
      "--apply",
      "--limit",
      "50",
    ]);
    const body = sentBody();
    expect(body.apply).toBe(true);
    expect(body.reinvite).toBe(true);
    expect(body.limit).toBe(50);
    expect(r.stdout).toContain("renewed=2");
    expect(r.stdout).toContain("remaining=40");
    expect(r.stdout).toContain("run the same command again while 'remaining' is above zero");
    expect(r.exitCode).toBe(1);
  });

  test("--reinvite --apply with nothing remaining exits 0", async () => {
    reply = reconcileBody({
      apply: true,
      reinvite: true,
      renewed: 1,
      renewals_attempted: 1,
      remaining: 0,
    });
    const r = await cli.run([
      "admin",
      "users",
      "collaborations",
      USERNAME,
      "--reinvite",
      "--apply",
    ]);
    expect(r.stdout).toContain("renewed=1");
    expect(r.stdout).toContain("remaining=0");
    expect(r.stdout).not.toContain("run the same command again");
    expect(r.exitCode).toBe(0);
  });

  test("a repository GitHub could not be read exits 1 and names it", async () => {
    reply = reconcileBody({
      unavailable: [DATASET_C],
      grants: [
        { dataset_id: DATASET_A, username: USERNAME, github_state: "accepted", outcome: "read" },
        {
          dataset_id: DATASET_C,
          username: USERNAME,
          github_state: null,
          outcome: "github_unavailable",
        },
      ],
      states: { accepted: 1, pending: 0, expired: 0, absent: 0 },
    });
    const r = await cli.run(["admin", "users", "collaborations", USERNAME]);
    expect(r.stdout).toContain(`GitHub could not be read for: ${DATASET_C}`);
    // A grant with no complete read prints no state, never one GitHub did not show.
    expect(r.stdout).toMatch(new RegExp(`${DATASET_C}\\s+${USERNAME}\\s+-\\s+github_unavailable`));
    expect(r.exitCode).toBe(1);
  });

  test("--json prints the server's answer and keeps the same exit code", async () => {
    reply = reconcileBody({ remaining: 3 });
    const r = await cli.run(["admin", "users", "collaborations", USERNAME, "--json"]);
    expect(JSON.parse(r.stdout)).toEqual(reply);
    expect(r.exitCode).toBe(1);
  });

  test("a refusal prints the server's sentence and exits 1", async () => {
    // The stand-in's 400 for a reconcile outside production with no dataset.
    const refusing = startIsolatedCli(() =>
      Response.json({ error: "Outside production a dataset_id is required" }, { status: 400 }),
    );
    try {
      const r = await refusing.run(["admin", "users", "collaborations", USERNAME]);
      expect(r.stderr).toContain("Outside production a dataset_id is required");
      expect(r.exitCode).toBe(1);
    } finally {
      refusing.stop();
    }
  });
});
