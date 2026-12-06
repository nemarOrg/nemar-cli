/**
 * `nemar admin users iam-cleanup` and the IAM half of `nemar admin users revoke` (#1267).
 *
 * A revoke whose IAM cleanup failed answers 207 with the id of one `iam_cleanup_pending` record;
 * the revoke command prints that id and where open records are listed, never an instruction to edit
 * the database. `iam-cleanup` lists the records (`--all` for resolved ones too) and `--resolve ID`
 * records an owner's statement: it is confirmed first, refused without a terminal unless `--yes` is
 * given (before any request), and a 403 prints the server's own sentence and exits 1.
 *
 * Driven through the real entry point against a recording Bun.serve stand-in whose answers are
 * parsed with the contract's own schemas (shared/contract/iam-cleanup.ts) before they are served.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
 */

import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  IAM_CLEANUP_ATTESTATION,
  IAM_CLEANUP_NAME_REMOVED,
  type IamCleanupRecord,
  iamCleanupListResponseSchema,
  iamCleanupRecordSchema,
  iamCleanupResolveResponseSchema,
} from "../shared/contract/iam-cleanup";
import { type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";

setDefaultTimeout(60_000);

/** IAM user names of no real account. */
const OPEN: IamCleanupRecord = iamCleanupRecordSchema.parse({
  id: 12,
  user_id: 501,
  iam_username: "nemar-user-iam-tester",
  source: "revoke",
  reason: "failed",
  detail: "Failed to delete access key AKIATESTKEY: request failed",
  created_at: "2026-12-01 10:00:00",
  resolved_at: null,
  resolved_by: null,
});
const RESOLVED: IamCleanupRecord = iamCleanupRecordSchema.parse({
  id: 9,
  user_id: 502,
  iam_username: IAM_CLEANUP_NAME_REMOVED,
  source: "delete",
  reason: "partial",
  detail: null,
  created_at: "2026-11-20 08:00:00",
  resolved_at: "2026-11-21 09:00:00",
  resolved_by: 1,
});

/** The 207 body of `POST /admin/revoke/:username` when the IAM user could not be deleted. */
function revoke207(pendingId: number | null) {
  return {
    warning: "User revoked with IAM cleanup failure",
    message:
      "User's API tokens and database access revoked, but S3 credentials may still be active",
    user: { id: 501, username: "iam-tester", status: "revoked" },
    iam_cleanup: {
      success: false,
      reason: "failed",
      pending_id: pendingId,
      errors: "Failed to delete access key AKIATESTKEY: request failed",
      steps_attempted: [],
      aws_iam_username: "nemar-user-iam-tester",
    },
    action_required: [],
    security_impact: "User can still upload/download S3 data until manual cleanup completes",
    repos_removed: 0,
    email_sent: false,
    iam_revoked: false,
  };
}

/** What the stand-in answers to a resolve; each test may replace it. */
let resolveReply: () => Response;
let revokeReply: () => Response;

const cli = startIsolatedCli((req: RecordedRequest) => {
  if (req.method === "GET" && req.path === "/admin/users/iam-cleanup") {
    const all = req.query === "?all=1";
    return Response.json(
      iamCleanupListResponseSchema.parse({ records: all ? [RESOLVED, OPEN] : [OPEN], open: 1 }),
    );
  }
  if (req.method === "POST" && req.path === `/admin/users/iam-cleanup/${OPEN.id}/resolve`) {
    return resolveReply();
  }
  if (req.method === "POST" && req.path === "/admin/revoke/iam-tester") return revokeReply();
  return Response.json({ error: "not stood in" }, { status: 500 });
});
afterAll(() => cli.stop());
beforeEach(() => {
  cli.reset();
  resolveReply = () =>
    Response.json(
      iamCleanupResolveResponseSchema.parse({
        resolved: true,
        record: { ...OPEN, resolved_at: "2026-12-06 10:00:00", resolved_by: 1 },
        attestation: IAM_CLEANUP_ATTESTATION,
        verified_in_aws: false,
      }),
    );
  revokeReply = () => Response.json(revoke207(OPEN.id), { status: 207 });
});

describe("admin users iam-cleanup: the list", () => {
  test("lists the open records with id, account, IAM user, source, reason and date", async () => {
    const r = await cli.run(["admin", "users", "iam-cleanup"]);
    expect(cli.requests).toEqual([{ method: "GET", path: "/admin/users/iam-cleanup", body: null }]);
    expect(r.stdout).toContain("1 open IAM cleanup record(s)");
    expect(r.stdout).toMatch(
      /12\s+501\s+nemar-user-iam-tester\s+revoke\s+failed\s+2026-12-01 10:00:00/,
    );
    expect(r.stdout).not.toContain("RESOLVED");
    expect(r.exitCode).toBe(0);
  });

  test("--all asks for every record and shows when each was resolved", async () => {
    const r = await cli.run(["admin", "users", "iam-cleanup", "--all"]);
    expect(cli.requests).toEqual([
      { method: "GET", path: "/admin/users/iam-cleanup", body: null, query: "?all=1" },
    ]);
    expect(r.stdout).toMatch(/9\s+502\s+removed\s+delete\s+partial\s+.*2026-11-21 09:00:00/);
    expect(r.stdout).toMatch(/12\s+501\s+nemar-user-iam-tester\s+.*\s+open$/m);
    expect(r.exitCode).toBe(0);
  });

  test("--json prints the server's answer", async () => {
    const r = await cli.run(["admin", "users", "iam-cleanup", "--json"]);
    expect(JSON.parse(r.stdout)).toEqual({ records: [OPEN], open: 1 });
  });
});

describe("admin users iam-cleanup --resolve", () => {
  test("--yes resolves and prints the server's answer", async () => {
    const r = await cli.run([
      "admin",
      "users",
      "iam-cleanup",
      "--resolve",
      String(OPEN.id),
      "--yes",
    ]);
    expect(cli.requests.map((q) => `${q.method} ${q.path}`)).toEqual([
      `POST /admin/users/iam-cleanup/${OPEN.id}/resolve`,
    ]);
    expect(r.stdout).toContain(`Resolved IAM cleanup record ${OPEN.id}.`);
    expect(r.stdout).toContain(IAM_CLEANUP_ATTESTATION);
    expect(r.stdout).toContain("verified_in_aws: false");
    expect(r.exitCode).toBe(0);
  });

  test("without a terminal and without --yes it refuses before any request", async () => {
    const r = await cli.run(["admin", "users", "iam-cleanup", "--resolve", String(OPEN.id)]);
    expect(cli.requests).toHaveLength(0);
    expect(r.stderr).toContain("pass --yes");
    expect(r.exitCode).toBe(1);
  });

  test("--resolve with --all is a usage refusal, before any request", async () => {
    const r = await cli.run([
      "admin",
      "users",
      "iam-cleanup",
      "--resolve",
      String(OPEN.id),
      "--all",
      "--yes",
    ]);
    expect(cli.requests).toHaveLength(0);
    expect(r.stderr).toContain("--resolve and --all cannot be combined");
    expect(r.exitCode).toBe(1);
  });

  test("under --json with no terminal and no --yes it refuses and stdout stays empty", async () => {
    const r = await cli.run([
      "admin",
      "users",
      "iam-cleanup",
      "--resolve",
      String(OPEN.id),
      "--json",
    ]);
    expect(cli.requests).toHaveLength(0);
    expect(r.stdout).toBe("");
    expect(r.exitCode).toBe(1);
  });

  test("an id that is not a positive whole number is refused before any request", async () => {
    const r = await cli.run(["admin", "users", "iam-cleanup", "--resolve", "12abc", "--yes"]);
    expect(cli.requests).toHaveLength(0);
    expect(r.stderr).toContain("Invalid record id: 12abc");
    expect(r.exitCode).toBe(1);
  });

  test("a 403 for a non-owner prints the server's sentence and exits 1", async () => {
    resolveReply = () => Response.json({ error: "Owner access required" }, { status: 403 });
    const r = await cli.run([
      "admin",
      "users",
      "iam-cleanup",
      "--resolve",
      String(OPEN.id),
      "--yes",
    ]);
    expect(r.stderr).toContain("Not resolved: Owner access required");
    // A refusal the command reported is not a bug: no invitation to file one.
    expect(r.stderr).not.toContain("attach the log to a new issue");
    expect(r.exitCode).toBe(1);
  });

  test("a 403 with a message prints the message, not the code word", async () => {
    const message = "This record is about your own account; another owner has to resolve it";
    resolveReply = () => Response.json({ error: "own_record", message }, { status: 403 });
    const r = await cli.run([
      "admin",
      "users",
      "iam-cleanup",
      "--resolve",
      String(OPEN.id),
      "--yes",
    ]);
    expect(r.stderr).toContain(`Not resolved: ${message}`);
    expect(r.exitCode).toBe(1);
  });
});

describe("admin users revoke: the 207 of a deferred IAM cleanup", () => {
  test("prints the pending record's id and where to list open cleanups, and no database edit", async () => {
    const r = await cli.run(["admin", "users", "revoke", "iam-tester", "--yes"]);
    expect(cli.requests.map((q) => `${q.method} ${q.path}`)).toEqual([
      "POST /admin/revoke/iam-tester",
    ]);
    expect(r.stdout).toContain(`Pending IAM cleanup record: ${OPEN.id}`);
    expect(r.stdout).toContain("list open cleanups with `nemar admin users iam-cleanup`");
    expect(r.stdout).toContain("IAM user: nemar-user-iam-tester  reason: failed");
    expect(r.stdout + r.stderr).not.toMatch(/\b(UPDATE|INSERT|DELETE FROM|SQL|D1|wrangler)\b/);
    expect(r.exitCode).toBe(0);
  });

  test("a record id that could not be read back is said, not invented", async () => {
    revokeReply = () => Response.json(revoke207(null), { status: 207 });
    const r = await cli.run(["admin", "users", "revoke", "iam-tester", "--yes"]);
    expect(r.stdout).toContain("record's id could not be read back");
    expect(r.stdout).not.toContain("Pending IAM cleanup record:");
    expect(r.stdout).toContain("list open cleanups with `nemar admin users iam-cleanup`");
  });

  test("an iam_cleanup that does not parse says the record could not be read, never undefined", async () => {
    revokeReply = () =>
      Response.json(
        { ...revoke207(OPEN.id), iam_cleanup: { pending_id: "twelve" } },
        { status: 207 },
      );
    const r = await cli.run(["admin", "users", "revoke", "iam-tester", "--yes"]);
    expect(r.stdout).toContain("The pending IAM cleanup record could not be read from the answer.");
    expect(r.stdout).toContain("list open cleanups with `nemar admin users iam-cleanup`");
    expect(r.stdout + r.stderr).not.toContain("undefined");
    expect(r.exitCode).toBe(0);
  });

  test("a full revoke prints no IAM cleanup lines", async () => {
    revokeReply = () =>
      Response.json({
        message: "User iam-tester access has been fully revoked",
        user: { id: 501, username: "iam-tester", status: "revoked" },
        repos_removed: 0,
        email_sent: false,
        iam_revoked: true,
      });
    const r = await cli.run(["admin", "users", "revoke", "iam-tester", "--yes"]);
    expect(r.stdout).not.toContain("iam-cleanup");
    expect(r.exitCode).toBe(0);
  });
});
