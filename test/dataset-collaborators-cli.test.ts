/**
 * `nemar dataset collaborators`, `invite` and `uninvite` against the collaborator contract
 * (#2196): the table prints what GitHub confirmed for each grant, an invite prints the server's
 * sentence and exits by its outcome, and a removal is confirmed before one DELETE is sent.
 *
 * Driven through the real entry point (`bun run src/index.ts ...`) against a recording Bun.serve
 * stand-in that answers with the shapes of shared/contract/collaborators.ts. Every expected
 * sentence is read from shared/contract/account-copy.ts, never retyped here.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { nextTestDatasetId } from "../backend/test/helpers/fixture-ids";
import { accountCopy, fillCopy } from "../shared/contract/account-copy";
import {
  COLLABORATOR_INVITE_COPY,
  COLLABORATOR_INVITE_REFUSAL_STATUS,
  type CollaboratorInviteCode,
  type CollaboratorListItem,
  collaboratorListItemSchema,
} from "../shared/contract/collaborators";
import { type IsolatedCli, type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";

setDefaultTimeout(60_000);

const DATASET = nextTestDatasetId();

/** A row of the list route; the handles end in a hyphen, which GitHub issues to nobody. */
function row(username: string, over: Partial<CollaboratorListItem>): CollaboratorListItem {
  return collaboratorListItemSchema.parse({
    username,
    github_username: `${username}-gh-`,
    access_type: "invited",
    granted_at: "2026-11-20 10:00:00",
    granted_by_username: "root",
    github_state: null,
    github_checked_at: null,
    github_invitation_id: null,
    github_invited_at: null,
    github_user_id: null,
    github_login: null,
    ...over,
  });
}

const ROWS: CollaboratorListItem[] = [
  row("accepted-one", { github_state: "accepted", github_login: "accepted-one-gh-" }),
  row("pending-one", {
    github_state: "pending",
    github_invitation_id: 7001,
    github_invited_at: "2026-11-28 09:30:00",
  }),
  row("expired-one", { github_state: "expired" }),
  row("absent-one", { github_state: "absent" }),
  row("unchecked-one", {}),
  row("nohandle-one", { github_username: null }),
  row("renamed-one", { github_state: "accepted", github_login: "renamed-later-gh-" }),
];

/** What the stand-in answers next; each test sets what it needs. */
let listBody: Record<string, unknown>;
let inviteAnswer: () => Response;
let deleteAnswer: () => Response;

function inviteBody(code: CollaboratorInviteCode, values: Record<string, string> = {}) {
  const message = fillCopy(accountCopy(COLLABORATOR_INVITE_COPY[code]), values);
  return { code, message, github_state: null, dataset_id: DATASET, invitee: "invitee-one" };
}

function answer(req: RecordedRequest): Response {
  if (req.method === "GET" && req.path === `/datasets/${DATASET}/collaborators`) {
    return Response.json(listBody);
  }
  if (req.method === "POST" && req.path === `/datasets/${DATASET}/invite`) return inviteAnswer();
  if (req.method === "DELETE" && req.path.startsWith(`/datasets/${DATASET}/collaborators/`)) {
    return deleteAnswer();
  }
  return Response.json({ error: "not stood in" }, { status: 500 });
}

let cli: IsolatedCli;
beforeAll(() => {
  cli = startIsolatedCli(answer);
});
afterAll(() => cli.stop());
beforeEach(() => {
  cli.reset();
  listBody = { dataset_id: DATASET, collaborators: ROWS, count: ROWS.length };
  inviteAnswer = () => Response.json({ error: "not stood in" }, { status: 500 });
  deleteAnswer = () => Response.json({ error: "not stood in" }, { status: 500 });
});

/** The table line of one collaborator. */
function lineOf(stdout: string, username: string): string {
  const line = stdout.split("\n").find((l) => l.trimStart().startsWith(`${username} `));
  if (line === undefined) throw new Error(`no row for ${username} in:\n${stdout}`);
  return line;
}

describe("dataset collaborators", () => {
  test("prints the declared label for each GitHub state, NULL and no handle", async () => {
    const r = await cli.run(["dataset", "collaborators", DATASET]);
    expect(r.exitCode).toBe(0);
    expect(lineOf(r.stdout, "accepted-one")).toEndWith(accountCopy("collaborator.github.accepted"));
    expect(lineOf(r.stdout, "pending-one")).toEndWith(
      fillCopy(accountCopy("collaborator.github.pending"), { date: "2026-11-28" }),
    );
    expect(lineOf(r.stdout, "expired-one")).toEndWith(accountCopy("collaborator.github.expired"));
    expect(lineOf(r.stdout, "absent-one")).toEndWith(accountCopy("collaborator.github.absent"));
    expect(lineOf(r.stdout, "unchecked-one")).toEndWith(
      accountCopy("collaborator.github.unchecked"),
    );
    expect(lineOf(r.stdout, "nohandle-one")).toEndWith(
      accountCopy("collaborator.github.no_handle"),
    );
    // A NULL state is its own label: it is not printed as access, and not as absence.
    expect(lineOf(r.stdout, "unchecked-one")).not.toContain(
      accountCopy("collaborator.github.accepted"),
    );
    expect(r.stdout).not.toContain(accountCopy("collaborator.github.stale_note"));
  });

  test("prints the login GitHub confirmed beside a profile handle that differs", async () => {
    const r = await cli.run(["dataset", "collaborators", DATASET]);
    expect(lineOf(r.stdout, "renamed-one")).toContain("@renamed-one-gh- (@renamed-later-gh-)");
    // The same login as the profile's is printed once.
    expect(lineOf(r.stdout, "accepted-one")).toContain("@accepted-one-gh- ");
    expect(lineOf(r.stdout, "accepted-one")).not.toContain("(@");
  });

  test("says the states are the stored ones when the server marks them stale", async () => {
    listBody = { ...listBody, github_state_stale: true };
    const r = await cli.run(["dataset", "collaborators", DATASET]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(accountCopy("collaborator.github.stale_note"));
    expect(lineOf(r.stdout, "expired-one")).toEndWith(accountCopy("collaborator.github.expired"));
  });

  test("--json passes the server's body through unchanged", async () => {
    listBody = { ...listBody, github_state_stale: true, a_later_field: { kept: 1 } };
    const r = await cli.run(["dataset", "collaborators", DATASET, "--json"]);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(listBody);
  });
});

describe("dataset invite", () => {
  test("resent: exit 0, the server's sentence and the hint for the owner", async () => {
    inviteAnswer = () => Response.json(inviteBody("resent"));
    const r = await cli.run(["dataset", "invite", "invitee-one", DATASET]);
    expect(r.exitCode).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toContain(accountCopy("collaborator.invite.resent"));
    expect(out).toContain(accountCopy("cli.collaborator.invitee_hint"));
    expect(cli.requests).toEqual([
      { method: "POST", path: `/datasets/${DATASET}/invite`, body: { username: "invitee-one" } },
    ]);
  });

  test("still_pending: exit 0, the server's sentence, and no hint because nothing was sent", async () => {
    inviteAnswer = () => Response.json(inviteBody("still_pending", { date: "2026-11-28" }));
    const r = await cli.run(["dataset", "invite", "invitee-one", DATASET]);
    expect(r.exitCode).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toContain(
      fillCopy(accountCopy("collaborator.invite.still_pending"), { date: "2026-11-28" }),
    );
    expect(out).not.toContain(accountCopy("cli.collaborator.invitee_hint"));
  });

  test("github_unavailable: exit 1 with the server's sentence and nothing else claimed", async () => {
    const body = inviteBody("github_unavailable");
    inviteAnswer = () =>
      Response.json(
        { ...body, error: body.message },
        { status: COLLABORATOR_INVITE_REFUSAL_STATUS.github_unavailable },
      );
    const r = await cli.run(["dataset", "invite", "invitee-one", DATASET]);
    expect(r.exitCode).toBe(1);
    const out = r.stdout + r.stderr;
    expect(out).toContain(accountCopy("collaborator.invite.github_unavailable"));
    expect(out).not.toContain(accountCopy("cli.collaborator.invitee_hint"));
    expect(out).not.toContain(accountCopy("collaborator.invite.sent"));
  });
});

describe("dataset uninvite", () => {
  test("--yes sends one DELETE and prints the declared line", async () => {
    deleteAnswer = () => new Response(null, { status: 204 });
    const r = await cli.run(["dataset", "uninvite", "pending-one", DATASET, "--yes"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout + r.stderr).toContain(accountCopy("cli.collaborator.removed"));
    expect(cli.requests).toEqual([
      { method: "DELETE", path: `/datasets/${DATASET}/collaborators/pending-one`, body: null },
    ]);
  });

  test("takes the dataset id and the username in either order", async () => {
    deleteAnswer = () => new Response(null, { status: 204 });
    const r = await cli.run(["dataset", "uninvite", DATASET, "pending-one", "-y"]);
    expect(r.exitCode).toBe(0);
    expect(cli.requests.map((q) => `${q.method} ${q.path}`)).toEqual([
      `DELETE /datasets/${DATASET}/collaborators/pending-one`,
    ]);
  });

  test("without a terminal and without --yes it refuses and sends nothing", async () => {
    deleteAnswer = () => new Response(null, { status: 204 });
    // The helper spawns with stdin ignored, so there is no terminal to confirm at.
    const r = await cli.run(["dataset", "uninvite", "pending-one", DATASET]);
    expect(r.exitCode).toBe(1);
    expect(cli.requests).toEqual([]);
    expect(r.stdout + r.stderr).not.toContain(accountCopy("cli.collaborator.removed"));
    expect(r.stderr).toContain("--yes");
  });

  test("a 404 prints the server's message and exits 1", async () => {
    const message = "User 'pending-one' is not a collaborator on this dataset";
    deleteAnswer = () => Response.json({ error: "not_found", message }, { status: 404 });
    const r = await cli.run(["dataset", "uninvite", "pending-one", DATASET, "--yes"]);
    expect(r.exitCode).toBe(1);
    const out = r.stdout + r.stderr;
    expect(out).toContain(message);
    expect(out).not.toContain(accountCopy("cli.collaborator.removed"));
    expect(cli.requests).toHaveLength(1);
  });

  test("--help prints the usage", async () => {
    const r = await cli.run(["dataset", "uninvite", "--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Usage: nemar dataset uninvite [options] <username> <dataset-id>");
    expect(cli.requests).toEqual([]);
  });
});
