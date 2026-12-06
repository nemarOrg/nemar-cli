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
import { nextTestDatasetId } from "../backend/test/helpers/fixture-ids";
import { accountCopy } from "../shared/contract/account-copy";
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
let github: ReturnType<typeof Bun.serve>;
let cli: IsolatedCli;

beforeAll(() => {
  github = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
      seen.push({ method: req.method, path: url.pathname, token });
      if (token !== STANDIN_TOKEN)
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      if (req.method === "GET" && url.pathname === "/user/repository_invitations") {
        if (listStatus !== 200) return Response.json({ message: "no" }, { status: listStatus });
        return Response.json(url.searchParams.get("page") === "1" ? pending : []);
      }
      const accept = /^\/user\/repository_invitations\/(\d+)$/.exec(url.pathname);
      if (req.method === "PATCH" && accept) {
        const status = acceptStatus(Number(accept[1]));
        return status === 204
          ? new Response(null, { status })
          : Response.json({ message: "no" }, { status });
      }
      return Response.json({ message: "Not Found" }, { status: 404 });
    },
  });
  cli = startIsolatedCli();
});
afterAll(() => {
  cli.stop();
  github.stop(true);
});
beforeEach(() => {
  cli.reset();
  seen = [];
  listStatus = 200;
  acceptStatus = () => 204;
  pending = [
    invitation(OPEN_ID, OPEN_DATASET, false),
    invitation(EXPIRED_ID, EXPIRED_DATASET, true),
    ELSEWHERE,
  ];
});

async function run(args: string[]): Promise<CliRun> {
  const r = await cli.runRaw(["dataset", "invitations", ...args], {
    NEMAR_GITHUB_API_URL: `http://127.0.0.1:${github.port}`,
    GH_TOKEN: STANDIN_TOKEN,
  });
  return { ...r, stdout: stripAnsi(r.stdout), stderr: stripAnsi(r.stderr) };
}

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

  test("--help prints the usage", async () => {
    const r = await run(["--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Usage: nemar dataset invitations [options]");
    expect(seen).toEqual([]);
  });
});
