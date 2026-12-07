/**
 * The admin commands that put a username in the request path send it as one step (#2966): a name
 * with a `/` is percent-encoded, and the empty string, `.` and `..`, which would address another
 * route, are refused by the command before any request leaves, as its own answer (no "attach the
 * log" invitation). The numeric-id forms of approve, revoke and compute access still go out by id.
 *
 * Driven through the real entry point (`bun run src/index.ts ...`) against the recording Bun.serve
 * stand-in of `test/helpers/isolated-cli.ts`.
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
import { type IsolatedCli, type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";

setDefaultTimeout(60_000);

const EMAIL = "stand-in@example.invalid";

/** The stand-in's answer for each route a command below reaches; anything else is a 500. */
function answer(req: RecordedRequest): Response {
  const p = req.path;
  const approved = /^\/admin\/approve\/([^/]+)$/.exec(p);
  if (req.method === "POST" && approved) {
    const username = decodeURIComponent(approved[1]);
    return Response.json({
      message: "stand-in: approved",
      user: { id: 7, username, email: EMAIL, status: "approved", service_access: true },
      email_sent: false,
    });
  }
  if (req.method === "POST" && /^\/admin\/approve\/by-id\/\d+$/.test(p)) {
    return Response.json({
      message: "stand-in: approved",
      user: { id: 7, username: null, email: EMAIL, status: "approved", service_access: true },
      email_sent: false,
    });
  }
  if (req.method === "POST" && /^\/admin\/revoke\/(by-id\/\d+|[^/]+)$/.test(p)) {
    return Response.json({ message: "stand-in: revoked", email_sent: false });
  }
  const changed = /^\/admin\/users\/([^/]+)\/(role|kind)$/.exec(p);
  if (req.method === "POST" && changed) {
    const username = decodeURIComponent(changed[1]);
    return Response.json({
      message: `stand-in: ${changed[2]} changed for ${username}`,
      user: { username, role: "admin", account_kind: "test" },
    });
  }
  if (/^\/admin\/users\/[^/]+\/keys$/.test(p)) {
    const key = {
      id: 3,
      name: "k1",
      prefix: "nmr_st",
      created_at: "2026-12-07T00:00:00Z",
      last_used_at: null,
      current: false,
    };
    if (req.method === "POST") return Response.json({ api_key: "nmr_standin_key", key });
    if (req.method === "GET") return Response.json({ keys: [] });
  }
  if (req.method === "DELETE" && /^\/admin\/users\/[^/]+\/keys\/\d+$/.test(p)) {
    return Response.json({ ok: true });
  }
  const granted = /^\/admin\/compute\/access\/grant\/(by-id\/\d+|[^/]+)$/.exec(p);
  if (req.method === "POST" && granted) {
    const username = granted[1].startsWith("by-id/") ? null : decodeURIComponent(granted[1]);
    return Response.json({
      decision: "grant",
      from: "requested",
      to: "granted",
      account: { id: 7, username, email: EMAIL, compute_access: "granted" },
    });
  }
  return Response.json({ error: "not stood in" }, { status: 500 });
}

let cli: IsolatedCli;
beforeAll(() => {
  cli = startIsolatedCli(answer);
});
afterAll(() => cli.stop());
beforeEach(() => cli.reset());

interface Case {
  /** The command as typed, without the username. */
  label: string;
  /** The argv for a username; the name comes after `--`, so it reaches the command as typed. */
  argv: (name: string) => string[];
  /** The one request a username's path step makes. */
  sent: (step: string) => string;
}

const CASES: Case[] = [
  {
    label: "admin users approve",
    argv: (n) => ["admin", "users", "approve", "--yes", "--", n],
    sent: (s) => `POST /admin/approve/${s}`,
  },
  {
    label: "admin users revoke",
    argv: (n) => ["admin", "users", "revoke", "--yes", "--", n],
    sent: (s) => `POST /admin/revoke/${s}`,
  },
  {
    label: "admin users role",
    argv: (n) => ["admin", "users", "role", "--yes", "--", n, "admin"],
    sent: (s) => `POST /admin/users/${s}/role`,
  },
  {
    label: "admin users kind",
    argv: (n) => ["admin", "users", "kind", "--yes", "--", n, "test"],
    sent: (s) => `POST /admin/users/${s}/kind`,
  },
  {
    label: "admin users keys create",
    argv: (n) => ["admin", "users", "keys", "create", "--", n, "k1"],
    sent: (s) => `POST /admin/users/${s}/keys`,
  },
  {
    label: "admin users keys list",
    argv: (n) => ["admin", "users", "keys", "list", "--", n],
    sent: (s) => `GET /admin/users/${s}/keys`,
  },
  {
    label: "admin users keys revoke",
    argv: (n) => ["admin", "users", "keys", "revoke", "--", n, "3"],
    sent: (s) => `DELETE /admin/users/${s}/keys/3`,
  },
  {
    label: "admin compute access grant",
    argv: (n) => ["admin", "compute", "access", "grant", "--", n],
    sent: (s) => `POST /admin/compute/access/grant/${s}`,
  },
];

const sentPaths = () => cli.requests.map((q) => `${q.method} ${q.path}`);

for (const c of CASES) {
  describe(c.label, () => {
    test("control: a plain username is sent as is", async () => {
      const r = await cli.run(c.argv("alice"));
      expect(sentPaths()).toEqual([c.sent("alice")]);
      expect(r.exitCode).toBe(0);
    });

    test("a name with a slash is sent percent-encoded, as one path step", async () => {
      const r = await cli.run(c.argv("a/b"));
      expect(sentPaths()).toEqual([c.sent("a%2Fb")]);
      expect(r.exitCode).toBe(0);
    });

    for (const bad of [".", "..", ""]) {
      test(`a username of ${JSON.stringify(bad)} is refused before any request`, async () => {
        const r = await cli.run(c.argv(bad));
        expect(cli.requests).toEqual([]);
        expect(r.exitCode).toBe(1);
        // Refused as the command's own answer, not reported as a failure that may be a bug.
        expect(r.stdout + r.stderr).toContain(`${JSON.stringify(bad)} is not a username.`);
        expect(r.stdout + r.stderr).not.toContain("attach the log");
      });
    }
  });
}

describe("the numeric-id forms still address the account by id", () => {
  for (const [label, argv, sent] of [
    [
      "approve --id",
      ["admin", "users", "approve", "--id", "7", "--yes"],
      "POST /admin/approve/by-id/7",
    ],
    [
      "revoke --id",
      ["admin", "users", "revoke", "--id", "7", "--yes"],
      "POST /admin/revoke/by-id/7",
    ],
    [
      "compute access grant --id",
      ["admin", "compute", "access", "grant", "--id", "7"],
      "POST /admin/compute/access/grant/by-id/7",
    ],
  ] as const) {
    test(label, async () => {
      const r = await cli.run([...argv]);
      expect(sentPaths()).toEqual([sent]);
      expect(r.exitCode).toBe(0);
    });
  }
});

test("compute access --json: the refusal goes to stderr, stdout stays clean, nothing is sent", async () => {
  const r = await cli.run(["admin", "compute", "access", "grant", "--json", "--", ".."]);
  expect(cli.requests).toEqual([]);
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toContain('".." is not a username.');
  expect(r.stdout).not.toContain("is not a username");
  expect(r.stdout + r.stderr).not.toContain("attach the log");
});
