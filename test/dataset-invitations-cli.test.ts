/**
 * `nemar dataset invitations`: a person lists and accepts their own pending GitHub invitations to
 * dataset repositories (#2196). An expired invitation is listed and never sent to accept; a failed
 * accept is exit 1; nothing is sent to NEMAR.
 *
 * Driven through the real entry point (`bun run src/index.ts ...`). GitHub is a recording
 * Bun.serve stand-in on 127.0.0.1, reached through the CLI's loopback-only GitHub origin override,
 * with a token that is not one; the NEMAR backend is the recording stand-in of
 * test/helpers/isolated-cli.ts, which must see no request. The repositories the stand-in names
 * use reserved test dataset ids, and no login GitHub could issue.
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
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextTestDatasetId } from "../backend/test/helpers/fixture-ids";
import { accountCopy, fillCopy } from "../shared/contract/account-copy";
import { DATASETS_ORG } from "../src/lib/pr-review-approve";
import { type CliRun, type IsolatedCli, startIsolatedCli, stripAnsi } from "./helpers/isolated-cli";

setDefaultTimeout(60_000);

const STANDIN_TOKEN = "standin-not-a-token";
const OPEN_DATASET = nextTestDatasetId();
const EXPIRED_DATASET = nextTestDatasetId();
const SECOND_OPEN_DATASET = nextTestDatasetId();
const OPEN_ID = 9101;
const EXPIRED_ID = 9102;
const SECOND_OPEN_ID = 9103;
const ELSEWHERE_ID = 9104;

interface Invitation {
  id: number;
  created_at: string;
  expired: boolean;
  repository: { name: string; full_name: string; owner: { login: string } };
}

function invitation(
  id: number,
  dataset: string,
  expired: boolean,
  owner = DATASETS_ORG,
): Invitation {
  return {
    id,
    created_at: expired ? "2026-11-01T08:00:00Z" : "2026-12-01T08:00:00Z",
    expired,
    repository: { name: dataset, full_name: `${owner}/${dataset}`, owner: { login: owner } },
  };
}

/** An invitation to a repository outside the datasets organization: not NEMAR's to show. */
const ELSEWHERE = invitation(ELSEWHERE_ID, "standin-elsewhere", false, "standin-other-org-");

interface GitHubSeen {
  method: string;
  path: string;
  token: string | null;
}

let pending: Invitation[];
/** The status the stand-in answers an accept with; 204 is GitHub's success. */
let acceptStatus: (id: number) => number;
let listStatus: number;
let seen: GitHubSeen[];
/** What reached the second origin a redirect points at: it must stay empty. */
let seenElsewhere: GitHubSeen[];
let github: ReturnType<typeof Bun.serve>;
let elsewhere: ReturnType<typeof Bun.serve>;
let cli: IsolatedCli;
let scratch: string;

function record(into: GitHubSeen[], req: Request): string | null {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
  into.push({ method: req.method, path: new URL(req.url).pathname, token });
  return token;
}

beforeAll(() => {
  elsewhere = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      record(seenElsewhere, req);
      return req.method === "GET" ? Response.json([]) : new Response(null, { status: 204 });
    },
  });
  github = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const token = record(seen, req);
      if (token !== STANDIN_TOKEN) {
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      }
      const redirect = (status: number) =>
        new Response(null, {
          status,
          headers: { Location: `http://127.0.0.1:${elsewhere.port}${url.pathname}` },
        });
      if (req.method === "GET" && url.pathname === "/user/repository_invitations") {
        if (listStatus >= 300 && listStatus < 400) return redirect(listStatus);
        if (listStatus !== 200) return Response.json({ message: "no" }, { status: listStatus });
        const size = Number(url.searchParams.get("per_page"));
        const page = Number(url.searchParams.get("page"));
        return Response.json(pending.slice((page - 1) * size, page * size));
      }
      const accept = /^\/user\/repository_invitations\/(\d+)$/.exec(url.pathname);
      if (req.method === "PATCH" && accept) {
        const status = acceptStatus(Number(accept[1]));
        if (status >= 300 && status < 400) return redirect(status);
        return status === 204
          ? new Response(null, { status })
          : Response.json({ message: "no" }, { status });
      }
      return Response.json({ message: "Not Found" }, { status: 404 });
    },
  });
  cli = startIsolatedCli();
  scratch = mkdtempSync(join(tmpdir(), "nemar-invitations-cli-"));
});
afterAll(() => {
  cli.stop();
  github.stop(true);
  elsewhere.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  cli.reset();
  seen = [];
  seenElsewhere = [];
  listStatus = 200;
  acceptStatus = () => 204;
  pending = [
    invitation(OPEN_ID, OPEN_DATASET, false),
    invitation(EXPIRED_ID, EXPIRED_DATASET, true),
    ELSEWHERE,
  ];
});

/**
 * Run `dataset invitations` with the stand-in as GitHub. No output of the command may hold a
 * brace: a sentence is never printed with a placeholder left in it.
 */
async function run(args: string[], env?: Record<string, string>): Promise<CliRun> {
  const r = await cli.runRaw(
    ["dataset", "invitations", ...args],
    env ?? {
      NEMAR_GITHUB_API_URL: `http://127.0.0.1:${github.port}`,
      GH_TOKEN: STANDIN_TOKEN,
    },
  );
  const out = { ...r, stdout: stripAnsi(r.stdout), stderr: stripAnsi(r.stderr) };
  expect(out.stdout + out.stderr).not.toMatch(/[{}]/);
  return out;
}

/** The line the bug-report hint starts with; an expected failure must not print it. */
const BUG_HINT = /new issue|--debug/i;

function lineOf(stdout: string, dataset: string): string {
  const line = stdout.split("\n").find((l) => l.trimStart().startsWith(dataset));
  if (line === undefined) throw new Error(`no line for ${dataset} in:\n${stdout}`);
  return line;
}

const accepts = (): string[] => seen.filter((s) => s.method === "PATCH").map((s) => s.path);

describe("dataset invitations", () => {
  test("lists one open and one expired invitation, with the day each was sent", async () => {
    const r = await run([]);
    expect(r.exitCode).toBe(0);
    expect(lineOf(r.stdout, OPEN_DATASET)).toContain("2026-12-01");
    expect(lineOf(r.stdout, OPEN_DATASET)).not.toContain(
      accountCopy("cli.collaborator.invitations.expired"),
    );
    expect(lineOf(r.stdout, EXPIRED_DATASET)).toContain("2026-11-01");
    expect(lineOf(r.stdout, EXPIRED_DATASET)).toEndWith(
      accountCopy("cli.collaborator.invitations.expired"),
    );
    expect(r.stdout).toContain(accountCopy("cli.collaborator.accept_hint"));
    // Another organization's repository is not listed, and listing accepts nothing.
    expect(r.stdout).not.toContain("standin-elsewhere");
    expect(accepts()).toEqual([]);
    expect(seen.every((s) => s.token === STANDIN_TOKEN)).toBe(true);
    // Nothing goes to NEMAR.
    expect(cli.requests).toEqual([]);
  });

  test("--accept accepts only the open one; the expired one is never sent", async () => {
    const r = await run(["--accept"]);
    expect(r.exitCode).toBe(0);
    expect(accepts()).toEqual([`/user/repository_invitations/${OPEN_ID}`]);
    expect(lineOf(r.stdout, OPEN_DATASET)).toEndWith(
      accountCopy("cli.collaborator.invitations.accepted"),
    );
    expect(lineOf(r.stdout, EXPIRED_DATASET)).toEndWith(
      accountCopy("cli.collaborator.invitations.expired"),
    );
    expect(cli.requests).toEqual([]);
  });

  test("--accept --dataset accepts only the named one", async () => {
    pending = [...pending, invitation(SECOND_OPEN_ID, SECOND_OPEN_DATASET, false)];
    const r = await run(["--accept", "--dataset", SECOND_OPEN_DATASET]);
    expect(r.exitCode).toBe(0);
    expect(accepts()).toEqual([`/user/repository_invitations/${SECOND_OPEN_ID}`]);
    expect(r.stdout).not.toContain(OPEN_DATASET);
  });

  test("an accept that fails is exit 1, and the others are still accepted", async () => {
    pending = [...pending, invitation(SECOND_OPEN_ID, SECOND_OPEN_DATASET, false)];
    acceptStatus = (id) => (id === OPEN_ID ? 502 : 204);
    const r = await run(["--accept"]);
    expect(r.exitCode).toBe(1);
    expect(lineOf(r.stdout, OPEN_DATASET)).toContain(
      accountCopy("cli.collaborator.invitations.accept_failed"),
    );
    expect(lineOf(r.stdout, SECOND_OPEN_DATASET)).toEndWith(
      accountCopy("cli.collaborator.invitations.accepted"),
    );
    expect(accepts()).toEqual([
      `/user/repository_invitations/${OPEN_ID}`,
      `/user/repository_invitations/${SECOND_OPEN_ID}`,
    ]);
  });

  test("with no invitation it says so and exits 0", async () => {
    pending = [ELSEWHERE];
    const r = await run(["--accept"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(accountCopy("cli.collaborator.invitations.none"));
    expect(accepts()).toEqual([]);
  });

  test("a list GitHub did not answer is exit 1, never 'no invitations'", async () => {
    listStatus = 502;
    const r = await run(["--accept"]);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).not.toContain(accountCopy("cli.collaborator.invitations.none"));
    expect(r.stderr).toContain("HTTP 502");
    expect(accepts()).toEqual([]);
  });

  test("--dataset with no match says so for that dataset", async () => {
    const r = await run(["--accept", "--dataset", SECOND_OPEN_DATASET]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(
      fillCopy(accountCopy("cli.collaborator.invitations.none_for_dataset"), {
        id: SECOND_OPEN_DATASET,
      }),
    );
    expect(accepts()).toEqual([]);
  });

  for (const blank of ["", "   ", "not-a-dataset"]) {
    test(`--accept --dataset ${JSON.stringify(blank)} is refused and asks GitHub nothing`, async () => {
      const r = await run(["--accept", "--dataset", blank]);
      expect(r.exitCode).toBe(1);
      expect(seen).toEqual([]);
      expect(r.stdout).not.toContain(accountCopy("cli.collaborator.invitations.accepted"));
    });
  }

  test("only the datasets organization's own invitations are listed or accepted", async () => {
    // Owners named to pass a loosened match, each holding a repository with the target's name.
    pending = [
      invitation(9201, OPEN_DATASET, false, `${DATASETS_ORG}-evil`),
      invitation(9202, OPEN_DATASET, false, `x${DATASETS_ORG}`),
      invitation(9203, SECOND_OPEN_DATASET, false, `${DATASETS_ORG}-evil`),
      invitation(OPEN_ID, OPEN_DATASET, false),
    ];
    const named = await run(["--accept", "--dataset", OPEN_DATASET]);
    expect(named.exitCode).toBe(0);
    expect(accepts()).toEqual([`/user/repository_invitations/${OPEN_ID}`]);

    seen = [];
    const all = await run(["--accept"]);
    expect(all.exitCode).toBe(0);
    expect(accepts()).toEqual([`/user/repository_invitations/${OPEN_ID}`]);
    expect(all.stdout).not.toContain(SECOND_OPEN_DATASET);

    // The same name under a foreign owner only: nothing for that dataset.
    seen = [];
    const foreignOnly = await run(["--accept", "--dataset", SECOND_OPEN_DATASET]);
    expect(foreignOnly.exitCode).toBe(0);
    expect(accepts()).toEqual([]);
  });

  test("an organization repository that is not a dataset is never listed or accepted", async () => {
    pending = [invitation(9301, ".github", false), invitation(9302, "standin-tooling", false)];
    const r = await run(["--accept"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(accountCopy("cli.collaborator.invitations.none"));
    expect(accepts()).toEqual([]);
  });

  test("an invitation on the second page is found behind a full page of others", async () => {
    pending = [
      ...Array.from({ length: 100 }, (_, i) =>
        invitation(9400 + i, `standin-repo-${i}`, false, "standin-other-org-"),
      ),
      invitation(OPEN_ID, OPEN_DATASET, false),
    ];
    const r = await run(["--accept"]);
    expect(r.exitCode).toBe(0);
    expect(seen.filter((s) => s.method === "GET")).toHaveLength(2);
    expect(accepts()).toEqual([`/user/repository_invitations/${OPEN_ID}`]);
  });

  test("the token is resolved once and sent to no other origin on a redirect", async () => {
    listStatus = 307;
    const list = await run(["--accept"]);
    expect(list.exitCode).toBe(1);
    expect(list.stdout).not.toContain(accountCopy("cli.collaborator.invitations.none"));
    expect(seenElsewhere).toEqual([]);

    listStatus = 200;
    acceptStatus = () => 307;
    const accept = await run(["--accept"]);
    expect(accept.exitCode).toBe(1);
    expect(lineOf(accept.stdout, OPEN_DATASET)).toContain(
      accountCopy("cli.collaborator.invitations.accept_failed"),
    );
    expect(seenElsewhere).toEqual([]);
  });

  test("a 403 is exit 1 with what to check about the token, and no bug-report hint", async () => {
    listStatus = 403;
    const r = await run(["--accept"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("HTTP 403");
    expect(r.stderr).toContain("repo:invite");
    expect(r.stdout + r.stderr).not.toMatch(BUG_HINT);
    expect(accepts()).toEqual([]);
  });

  test("a rejected token is exit 1 with how to sign in again", async () => {
    const r = await run(["--accept"], {
      NEMAR_GITHUB_API_URL: `http://127.0.0.1:${github.port}`,
      GH_TOKEN: "standin-another-not-a-token",
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("HTTP 401");
    expect(r.stderr).toContain("gh auth login");
    expect(r.stdout + r.stderr).not.toMatch(BUG_HINT);
  });

  test("with no token and no gh it is exit 1, asks GitHub nothing, and prints no bug-report hint", async () => {
    // A PATH that holds bun and nothing else, so there is no `gh` to ask for a token.
    const bin = mkdtempSync(join(scratch, "bin-"));
    symlinkSync(process.execPath, join(bin, "bun"));
    const r = await run(["--accept"], {
      NEMAR_GITHUB_API_URL: `http://127.0.0.1:${github.port}`,
      PATH: bin,
    });
    expect(r.exitCode).toBe(1);
    expect(seen).toEqual([]);
    expect(r.stderr).toContain("gh");
    expect(r.stdout + r.stderr).not.toMatch(BUG_HINT);
    expect(r.stdout).not.toContain(accountCopy("cli.collaborator.invitations.none"));
  });

  test("--help prints the usage", async () => {
    const r = await run(["--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Usage: nemar dataset invitations [options]");
    expect(r.stdout + r.stderr).not.toMatch(BUG_HINT);
    expect(seen).toEqual([]);
  });
});
