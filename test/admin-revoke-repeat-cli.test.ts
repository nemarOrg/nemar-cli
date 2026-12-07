/**
 * `nemar admin users revoke` when the revocation did not finish at once (#2929).
 *
 * A revoke of an already revoked account runs what the first one left and answers 200 with
 * `already_revoked`; the command prints the server's sentence (what is true after it ran) instead of
 * "Revoked access", and the GitHub removals still owed, on a first revoke too. A revoke whose
 * dataset-grant batch failed answers 500 on the revoked account; the command prints what is left
 * and any IAM cleanup still pending.
 *
 * Driven through the real entry point against a recording Bun.serve stand-in whose answers are
 * parsed with the contract's own schemas before they are served.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
 */

import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  githubRemovalStillOwedSchema,
  revokeAccessCountsSchema,
} from "../shared/contract/github-removals";
import { iamCleanupRevokePendingSchema } from "../shared/contract/iam-cleanup";
import { type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";

setDefaultTimeout(60_000);

/** A fixture repository name of no real dataset. */
const OWED = githubRemovalStillOwedSchema
  .array()
  .parse([{ repo: "nm099950", reason: "unavailable" }]);
const USER = { id: 501, username: "repeat-tester", status: "revoked" };

let revokeReply: () => Response;

const cli = startIsolatedCli((req: RecordedRequest) => {
  if (req.method === "POST" && req.path === "/admin/revoke/repeat-tester") return revokeReply();
  return Response.json({ error: "not stood in" }, { status: 500 });
});
afterAll(() => cli.stop());
beforeEach(() => {
  cli.reset();
});

const revoke = () => cli.run(["admin", "users", "revoke", "repeat-tester", "--yes"]);

describe("admin users revoke: a repeat", () => {
  test("prints the server's sentence and the removals still owed, never 'Revoked access'", async () => {
    const message =
      "User repeat-tester was already revoked; the rest of the revocation was run, and 1 GitHub removal is still owed";
    revokeReply = () =>
      Response.json({
        message,
        already_revoked: true,
        user: USER,
        remained: revokeAccessCountsSchema.parse({
          dataset_collaborators: 0,
          s3_permissions: 0,
          github_removals_owed: 1,
        }),
        removed: revokeAccessCountsSchema.parse({ dataset_collaborators: 0, s3_permissions: 0 }),
        repos_removed: 0,
        owed: OWED,
        revocation_recorded_late: false,
        email_sent: false,
      });

    const r = await revoke();
    const out = r.stdout + r.stderr;

    expect(cli.requests.map((q) => `${q.method} ${q.path}`)).toEqual([
      "POST /admin/revoke/repeat-tester",
    ]);
    expect(out).toContain(message);
    expect(out).not.toContain("Revoked access for");
    expect(out).toContain("1 GitHub removal is still owed");
    expect(out).toContain("nm099950  (unavailable)");
    expect(r.exitCode).toBe(0);
  });

  test("the confirmation says the email is sent once", async () => {
    revokeReply = () =>
      Response.json({
        message: "User repeat-tester was already revoked; nothing of the revocation was left",
        already_revoked: true,
        user: USER,
        email_sent: false,
      });
    const r = await revoke();
    expect(r.stdout).toContain(
      "Send them a notification email (once: a repeat sends it only if the first revoke never did)",
    );
    expect(r.stdout + r.stderr).toContain("nothing of the revocation was left");
    expect(r.stdout + r.stderr).not.toContain("still owed");
  });
});

describe("admin users revoke: a first revoke", () => {
  test("prints 'Revoked access' and the removals still owed", async () => {
    revokeReply = () =>
      Response.json({
        message: "User repeat-tester access has been fully revoked",
        user: USER,
        repos_removed: 2,
        owed: OWED,
        email_sent: true,
        iam_revoked: true,
      });
    const r = await revoke();
    const out = r.stdout + r.stderr;
    expect(out).toContain("Revoked access for repeat-tester");
    expect(out).toContain("1 GitHub removal is still owed");
    expect(out).toContain("nm099950  (unavailable)");
    expect(r.exitCode).toBe(0);
  });

  test("owed that does not parse is said, never printed as undefined", async () => {
    revokeReply = () =>
      Response.json({
        message: "User repeat-tester access has been fully revoked",
        user: USER,
        owed: [{ repository: 7 }],
      });
    const r = await revoke();
    expect(r.stdout).toContain("could not be read from the answer");
    expect(r.stdout + r.stderr).not.toContain("undefined");
  });
});

describe("admin users revoke: the dataset-grant batch failed", () => {
  test("prints the error, what is left, and the IAM cleanup still pending", async () => {
    const error =
      "User repeat-tester is revoked, but their dataset access could not be removed and GitHub was not asked. Revoke repeat-tester again to finish the revocation. Its IAM cleanup is pending too (record 12): User can still upload/download S3 data until manual cleanup completes";
    revokeReply = () =>
      Response.json(
        {
          error,
          user: USER,
          already_revoked: false,
          left: revokeAccessCountsSchema.parse({
            dataset_collaborators: 2,
            s3_permissions: 3,
            github_removals_owed: 0,
          }),
          email_sent: true,
          iam_revoked: false,
          iam_cleanup: iamCleanupRevokePendingSchema.parse({
            success: false,
            reason: "failed",
            pending_id: 12,
            errors: "Failed to delete access key AKIATESTKEY: request failed",
            steps_attempted: [],
            aws_iam_username: "nemar-user-repeat-tester",
          }),
          action_required: [],
          security_impact: "User can still upload/download S3 data until manual cleanup completes",
        },
        { status: 500 },
      );

    const r = await revoke();
    const out = r.stdout + r.stderr;

    expect(out).toContain("Revoke repeat-tester again to finish the revocation");
    expect(out).toContain(
      "Still recorded: 2 collaborator grants, 3 upload permissions, 0 GitHub removals owed",
    );
    expect(out).toContain("Pending IAM cleanup record: 12");
    expect(out).toContain("IAM user: nemar-user-repeat-tester  reason: failed");
    expect(out).toContain("User can still upload/download S3 data until manual cleanup completes");
    expect(out).not.toContain("Revoked access for");
    // A revoke that did not finish is a failure, even though the account IS revoked.
    expect(r.exitCode).toBe(1);
  });

  test("the server could not count what is left: says so, and exits 1", async () => {
    revokeReply = () =>
      Response.json(
        {
          error:
            "User repeat-tester is revoked, but their dataset access could not be removed and GitHub was not asked. Revoke repeat-tester again to finish the revocation.",
          user: USER,
          already_revoked: true,
          left: null,
          email_sent: false,
        },
        { status: 500 },
      );
    const r = await revoke();
    expect(r.stdout).toContain("The server could not count what is left.");
    expect(r.stdout).not.toContain("could not be read from the answer");
    expect(r.exitCode).toBe(1);
  });

  test("a count of one is singular", async () => {
    revokeReply = () =>
      Response.json(
        {
          error: "User repeat-tester is revoked, but their dataset access could not be removed.",
          user: USER,
          left: revokeAccessCountsSchema.parse({
            dataset_collaborators: 1,
            s3_permissions: 1,
            github_removals_owed: 1,
          }),
        },
        { status: 500 },
      );
    const r = await revoke();
    expect(r.stdout).toContain(
      "Still recorded: 1 collaborator grant, 1 upload permission, 1 GitHub removal owed",
    );
  });
});
