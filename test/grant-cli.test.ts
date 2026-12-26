/**
 * `nemar grant`, run as the CLI runs, against the same stand-in host as `nemar group`
 * (test/helpers/group-host-standin.ts, held to the contract in test/group-cli.test.ts). A grant decides who
 * reads a dataset that not everybody may, so what these tests hold is that each one names exactly whom it
 * is for: the team is of the group that was typed, the dataset is one of the backend's, the end is the one
 * that was typed, and what is claimed is what the backend answered.
 *
 * How a backend is chosen, a change confirmed and a refusal said is shared with `nemar group`, and tested
 * there for every way it can go; here once for each command.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { hostDescriptor } from "./helpers/backend-standins";
import {
  ACCESS_ROUTES,
  AccessRuns,
  DATASET,
  NO_DATASET,
  accessDescriptor,
} from "./helpers/group-host-standin";

// Each test starts the CLI, some of them many times.
setDefaultTimeout(120_000);

let runs: AccessRuns;
beforeAll(() => {
  runs = new AccessRuns();
});
afterEach(() => runs.reset());
afterAll(() => expect(runs.stop()).toEqual([]));

const GRANTS = `/api/datasets/${DATASET}/grants`;
const ADD_USER = ["grant", "add", DATASET, "--user", "42", "--permission", "read"];
const ADD_TEAM = ["grant", "add", DATASET, "--team", "12/7", "--permission", "write"];
const REVOKE_USER = ["grant", "revoke", DATASET, "--user", "77"];
const REVOKE_TEAM = ["grant", "revoke", DATASET, "--team", "12/7"];
const REVOKE_NUMBER = ["grant", "revoke", DATASET, "--team", "7"];

const sent = (requests: readonly { method: string; path: string; body: unknown }[]) =>
  requests.map(({ method, path, body }) => [method, path, body]);

describe("what each command sends", () => {
  const GROUP_READ = ["GET", "/api/groups/12", undefined];
  // What somebody has now is read before it is changed.
  const GRANTS_READ = ["GET", GRANTS, undefined];
  const given = (kind: string, id: number, permission: string, more = {}) => [
    "PUT",
    GRANTS,
    { principal: { kind, id }, permission, ...more },
  ];

  test.each([
    [["grant", "list", DATASET], [GRANTS_READ]],
    [ADD_USER, [GRANTS_READ, given("user", 42, "read")]],
    [
      [...ADD_USER, "--until", "2090-01-31"],
      [GRANTS_READ, given("user", 42, "read", { expiresAt: "2090-01-31T23:59:59Z" })],
    ],
    [ADD_TEAM, [GROUP_READ, GRANTS_READ, given("team", 7, "write")]],
    [REVOKE_USER, [GRANTS_READ, ["DELETE", `${GRANTS}/user/77`, undefined]]],
    [REVOKE_TEAM, [GROUP_READ, GRANTS_READ, ["DELETE", `${GRANTS}/team/7`, undefined]]],
    // Whoever keeps a dataset need not be in the team's group, so the number alone asks nothing of it.
    [REVOKE_NUMBER, [GRANTS_READ, ["DELETE", `${GRANTS}/team/7`, undefined]]],
  ])("%j", async (args, requests) => {
    const host = runs.host();
    const run = await runs.cli(args[1] === "list" ? args : [...args, "--yes"], [host]);
    expect(run.stderr).not.toContain("Error");
    expect(run.code).toBe(0);
    expect(sent(host.asked)).toEqual(requests);
    expect(new Set(host.asked.map(({ authorization }) => authorization))).toEqual(
      new Set([`Bearer ${runs.key}`]),
    );
  });

  test("the paths are the descriptor's, wherever they are", async () => {
    const moved = {
      ...ACCESS_ROUTES,
      grant_list: "/v9/{id}",
      grant_item: "/v9/{principal}/{kind}/{id}",
    };
    const host = runs.host(accessDescriptor(moved));
    await runs.cli([...REVOKE_USER, "--yes"], [host]);
    await runs.cli(["grant", "list", DATASET], [host]);
    expect(host.asked.map(({ path }) => path)).toEqual([
      `/v9/${DATASET}`,
      `/v9/77/user/${DATASET}`,
      `/v9/${DATASET}`,
    ]);
  });

  test("a host that is not on the CLI's list is sent nothing", async () => {
    const [listed, unlisted] = [runs.host(), runs.host()];
    for (const args of [
      ["grant", "list", DATASET],
      [...ADD_USER, "--yes"],
    ]) {
      const run = await runs.cli([...args, "--backend", unlisted.origin], [listed]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain("is not a backend of this CLI");
    }
    expect(unlisted.seen).toEqual([]);
  });
});

describe("whom a grant is for", () => {
  test.each([
    [[...ADD_USER, "--team", "12/7"], "cannot be used with option"],
    [
      ["grant", "add", DATASET, "--user", "Bo", "--permission", "read"],
      "a person is given by their",
    ],
    [["grant", "add", DATASET, "--user", "42"], "required option '--permission <permission>'"],
    [
      ["grant", "add", DATASET, "--user", "42", "--permission", "admin"],
      "Allowed choices are read, write",
    ],
    ...["12", "7", "12/", "/7", "12/7/3", "Test lab/7", "12/007", "12-7", "0/7"].map(
      (team): [string[], string] => [
        ["grant", "add", DATASET, "--team", team, "--permission", "read"],
        "is given",
      ],
    ),
    ...["Analysts", "12/", "12/7/3", "0", "007"].map((team): [string[], string] => [
      ["grant", "revoke", DATASET, "--team", team],
      "is given",
    ]),
    ...["2026-01-31", "2026-01-31T00:00:00Z"].map((until): [string[], string] => [
      [...ADD_USER, "--until", until],
      "that time has passed",
    ]),
    ...[
      "tomorrow",
      "2090-02-30",
      "2090-13-01",
      "2090-1-1",
      "2090-01-31T12:00",
      "2090-01-31T25:00:00Z",
    ].map((until): [string[], string] => [
      [...ADD_USER, "--until", until],
      "a day is written as 2027-01-31",
    ]),
  ])("%j is refused as it is read, before any request", async (args, says) => {
    const host = runs.host();
    const run = await runs.cli([...args, "--yes"], [host]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(says);
    expect(host.seen).toEqual([]);
    expect(runs.api.seen).toEqual([]);
  });

  test("nobody at all is refused before any backend is asked", async () => {
    const host = runs.host();
    for (const args of [
      ["grant", "add", DATASET, "--permission", "read"],
      ["grant", "revoke", DATASET],
    ]) {
      const run = await runs.cli([...args, "--yes"], [host]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain("one of --user and --team is required");
    }
    expect(host.seen).toEqual([]);
    expect(runs.api.paths).toEqual([]);
  });

  test("a team by its name, and never one of another group or one that is not there", async () => {
    const host = runs.host();
    const add = (team: string) =>
      runs.cli(["grant", "add", DATASET, "--team", team, "--permission", "read", "--yes"], [host]);
    // The number of a team is all that a grant holds, so only the group can show that it is a mistake.
    const other = await add("13/7");
    expect(other.code).toBe(1);
    expect(other.stderr).toContain("answered not_found (status 404): it has no group 13");
    const none = await add("12/9");
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("Group 12 at host-b");
    expect(none.stderr).toContain("has no team 9.");
    expect(host.writes).toEqual([]);
    expect((await add("12/Recording")).code).toBe(0);
    expect(host.writes.map(({ body }) => body)).toEqual([
      { principal: { kind: "team", id: 8 }, permission: "read" },
    ]);
  });

  test("a backend with grants and no groups takes a person, and has no team to name", async () => {
    const { grant_list, grant_item } = ACCESS_ROUTES;
    const host = runs.host(
      hostDescriptor({ capabilities: ["grants"], routes: { grant_list, grant_item } }),
    );
    const team = await runs.cli([...ADD_TEAM, "--yes"], [host]);
    expect(team.code).toBe(1);
    expect(team.stderr).toContain("serves no groups, so it has no team to name.");
    expect(host.asked).toEqual([]);
    expect((await runs.cli([...ADD_USER, "--yes"], [host])).code).toBe(0);
    expect((await runs.cli([...REVOKE_NUMBER, "--yes"], [host])).code).toBe(0);
  });

  test("a grant that the dataset's own list does not have is not ended", async () => {
    const host = runs.host();
    host.grants.push({
      source: "holder",
      principal: { kind: "user", id: 3 },
      permission: "admin",
      expiresAt: null,
    });
    for (const [whom, says] of [
      [["--team", "8"], "team 8"],
      [["--team", "12/8"], 'team 8 ("Recording") of group 12 ("Test lab")'],
      [["--user", "5"], "user 5"],
      // Who holds the dataset was given nothing that could be ended.
      [["--user", "3"], "user 3"],
    ] as const) {
      const run = await runs.cli(
        ["grant", "revoke", DATASET, ...whom, "--drop-admin", "--yes"],
        [host],
      );
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        `${DATASET} at host-b (${host.origin}) has no grant for ${says}. Nothing was changed.`,
      );
      expect(run.stderr).toContain(`'nemar grant list ${DATASET} --backend ${host.origin}'`);
    }
    expect(host.writes).toEqual([]);
  });

  test("a team whose group cannot be read can be ended by its number alone, and the stop says so", async () => {
    for (const [answer, team, says] of [
      [
        Response.json({ error: "forbidden" }, { status: 403 }),
        "12/7",
        "--team 7 alone needs no group.",
      ],
      [
        Response.json({ error: "not_found" }, { status: 404 }),
        "12/7",
        "--team 7 alone needs no group.",
      ],
      [
        Response.json({ error: "broken" }, { status: 500 }),
        "12/7",
        "--team 7 alone needs no group.",
      ],
      [
        Response.json({ error: "not_found" }, { status: 404 }),
        "12/Analysts",
        "--team with the team's number alone needs no group; 'nemar grant list",
      ],
    ] as const) {
      const host = runs.host();
      host.override = (route) => (route === "group_item" ? answer.clone() : undefined);
      const run = await runs.cli(["grant", "revoke", DATASET, "--team", team, "--yes"], [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(says);
      expect(host.writes).toEqual([]);
      const give = ["grant", "add", DATASET, "--team", team, "--permission", "read", "--yes"];
      expect((await runs.cli(give, [host])).stderr).not.toContain("needs no group");
    }
    // Neither a key that is not accepted nor a group without that team is helped by it.
    const host = runs.host();
    const wrong = await runs.cli(["grant", "revoke", DATASET, "--team", "12/9", "--yes"], [host]);
    expect(wrong.stderr).toContain("has no team 9.");
    expect(wrong.stderr).not.toContain("needs no group");
    host.override = () => Response.json({ error: "unauthenticated" }, { status: 401 });
    const out = await runs.cli([...REVOKE_TEAM, "--yes"], [host]);
    expect(out.stderr).toContain("sign in again");
    expect(out.stderr).not.toContain("needs no group");
  });

  test("an id that cannot be the backend's is not asked about", async () => {
    const host = runs.host();
    for (const [dataset, says] of [
      ["nm000104", "nm000104 is not a dataset id of host-b"],
      ["../groups/12", "../groups/12 is not a dataset id of host-b"],
    ]) {
      for (const args of [
        ["grant", "list", dataset ?? ""],
        ["grant", "add", dataset ?? "", "--team", "12/7", "--permission", "read", "--yes"],
        ["grant", "revoke", dataset ?? "", "--user", "77", "--yes"],
      ]) {
        const run = await runs.cli(args, [host]);
        expect(run).toMatchObject({ code: 1, stdout: "" });
        expect(run.stderr).toContain(says ?? "");
      }
    }
    expect(host.asked).toEqual([]);
  });
});

describe("a change is confirmed, or not made", () => {
  test.each([[ADD_USER], [ADD_TEAM], [REVOKE_USER], [REVOKE_TEAM], [REVOKE_NUMBER]])(
    "%j without --yes and without a terminal asks nothing of anybody",
    async (args) => {
      const host = runs.host();
      const run = await runs.cli(args, [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain("Nothing was changed: there is no terminal to confirm this at.");
      expect(host.seen).toEqual([]);
      expect(runs.api.paths).toEqual([]);
    },
  );

  test.each([
    [
      [...ADD_TEAM, "--until", "2090-01-31"],
      `Give team 7 ("Analysts") of group 12 ("Test lab") write on ${DATASET} at HOST, until 2090-01-31T23:59:59Z? It takes the place of write, no end.`,
    ],
    [ADD_USER, `Give user 42 read on ${DATASET} at HOST, no end? They have no grant on it now.`],
    [
      REVOKE_USER,
      `End what user 77 was given on ${DATASET} at HOST: read, until 2026-01-31T23:59:59Z (passed)?`,
    ],
    [
      REVOKE_TEAM,
      `End what team 7 ("Analysts") of group 12 ("Test lab") was given on ${DATASET} at HOST: write, no end?`,
    ],
    [REVOKE_NUMBER, `End what team 7 was given on ${DATASET} at HOST: write, no end?`],
  ])(
    "on a terminal, %j says whom, what, where and until when, and a no changes nothing",
    async (args, asks) => {
      const host = runs.host();
      const no = await runs.onTerminal(args, [host], "n");
      expect(no.screen).toContain(asks.replace("HOST", `host-b (${host.origin})`));
      expect(no.screen).toContain("Canceled. Nothing was changed.");
      expect(host.writes).toEqual([]);
      expect((await runs.onTerminal(args, [host], "y")).code).toBe(0);
      expect(host.writes).toHaveLength(1);
    },
  );
});

describe("admin, which this CLI cannot give back", () => {
  const withAdmin = () => {
    const host = runs.host();
    const principal = { kind: "user", id: 42 };
    host.grants.push({ source: "grant", principal, permission: "admin", expiresAt: null });
    return host;
  };
  const REVOKE_ADMIN = ["grant", "revoke", DATASET, "--user", "42"];

  test("is not lowered or ended without the word for it, at a terminal or with --yes", async () => {
    const host = withAdmin();
    for (const args of [ADD_USER, REVOKE_ADMIN]) {
      const run = await runs.cli([...args, "--yes"], [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        `user 42 has admin on ${DATASET} at host-b (${host.origin}), no end, and this CLI cannot give that back. Nothing was changed.`,
      );
      expect(run.stderr).toContain("--drop-admin");
      const asked = await runs.onTerminal(args, [host], "y");
      expect(asked.code).toBe(1);
      expect(asked.screen).not.toContain("(y/N)");
    }
    expect(host.writes).toEqual([]);
  });

  test("goes with --drop-admin, which the question and the result say", async () => {
    const host = withAdmin();
    const lowered = await runs.cli([...ADD_USER, "--drop-admin", "--yes"], [host]);
    expect(lowered).toMatchObject({
      code: 0,
      stdout: `Gave user 42 read on ${DATASET} at host-b (${host.origin}), no end (was admin, no end, when read).\n`,
    });
    const other = withAdmin();
    const no = await runs.onTerminal([...REVOKE_ADMIN, "--drop-admin"], [other], "n");
    expect(no.screen).toContain(`at host-b (${other.origin}): admin, no end?`);
    expect(other.writes).toEqual([]);
    const ended = await runs.cli([...REVOKE_ADMIN, "--drop-admin", "--yes"], [other]);
    expect(ended.stdout).toContain("(was admin, no end, when read).");
  });

  test("gives nothing once its end has passed, so it needs no word for it", async () => {
    const past = "2026-01-31T23:59:59Z";
    const host = runs.host();
    const principal = { kind: "user", id: 42 };
    const ended = { source: "grant" as const, principal, permission: "admin", expiresAt: past };
    host.grants = [ended];
    const no = await runs.onTerminal(ADD_USER, [host], "n");
    expect(no.screen).toContain(`It takes the place of admin, until ${past} (passed).`);
    const given = await runs.cli([...ADD_USER, "--yes"], [host]);
    expect(given.stdout).toContain(`(was admin, until ${past} (passed), when read).`);
    host.grants = [ended];
    const asked = await runs.onTerminal(REVOKE_ADMIN, [host], "n");
    expect(asked.screen).toContain(`: admin, until ${past} (passed)?`);
    const revoked = await runs.cli([...REVOKE_ADMIN, "--yes"], [host]);
    expect(revoked.stdout).toContain(`(was admin, until ${past} (passed), when read).`);

    // Beside one that holds, it is not what they have; and a stop marks it as well.
    host.grants = [ended, { ...ended, permission: "write", expiresAt: null }];
    expect((await runs.cli([...REVOKE_ADMIN, "--yes"], [host])).stdout).toContain(
      "(was write, no end, when read).",
    );
    host.grants = [{ ...ended, permission: "write", expiresAt: null }];
    const stop = await runs.onTerminal(REVOKE_ADMIN, [host], "y", () => {
      host.grants = [ended];
    });
    expect(stop.screen).toContain(`has admin, until ${past} (passed), on`);
    expect(stop.code).toBe(1);
  });

  test("a permission that a later version names is one of those", async () => {
    const host = runs.host();
    const principal = { kind: "user", id: 42 };
    host.grants.push({ source: "grant", principal, permission: "audit", expiresAt: null });
    const run = await runs.cli([...ADD_USER, "--yes"], [host]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("user 42 has audit on");
    expect(host.writes).toEqual([]);
  });
});

describe("what they have, when it cannot be read", () => {
  const principal = { kind: "user", id: 77 };
  const theirs = { source: "grant", principal, permission: "read", expiresAt: null };
  const badEnd = (of: object) => ({ ...theirs, principal: of, expiresAt: "next year" });
  const UNREAD: readonly (readonly [string, () => Response, string])[] = [
    [
      "a list that was cut short without them",
      () => Response.json({ entries: [], truncated: true }),
      "cut the list of grants short, and what came has none for user 77.",
    ],
    [
      "their own entry with an end that is no time",
      () => Response.json({ entries: [badEnd(principal)] }),
      "gave an entry for user 77 that this CLI cannot read.",
    ],
    [
      "one of two entries of theirs with such an end",
      () => Response.json({ entries: [theirs, badEnd(principal)] }),
      "gave an entry for user 77 that this CLI cannot read.",
    ],
    [
      "an entry that does not say for whom it is",
      () => Response.json({ entries: [badEnd({ kind: "user" })] }),
      "gave an entry that this CLI cannot read, and that may be for user 77.",
    ],
    [
      "a 503",
      () => Response.json({ error: "unavailable" }, { status: 503 }),
      "answered unavailable (status 503).",
    ],
    ["no list at all", () => new Response("<html>"), "that this CLI cannot read."],
  ];
  const instead = (list: () => Response) => {
    const host = runs.host();
    host.override = (_route, method) => (method === "GET" ? list() : undefined);
    return host;
  };

  test.each(UNREAD)(
    "%s: ending it needs --drop-admin, which the stop names",
    async (_, list, why) => {
      const host = instead(list);
      const stop = await runs.cli([...REVOKE_USER, "--yes"], [host]);
      expect(stop).toMatchObject({ code: 1, stdout: "" });
      expect(stop.stderr).toContain(why);
      expect(stop.stderr).toContain("What they have could not be read. Nothing was changed.");
      expect(stop.stderr).toContain("--drop-admin ends it all the same, admin included");
      expect(host.writes).toEqual([]);

      const ended = await runs.cli([...REVOKE_USER, "--drop-admin", "--yes"], [host]);
      expect(ended.stderr).not.toContain("Error");
      expect(ended).toMatchObject({
        code: 0,
        stdout: `Ended what user 77 was given on ${DATASET} at host-b (${host.origin}) (what they have could not be read).\n`,
      });
      expect(host.writes.map(({ method, path }) => [method, path])).toEqual([
        ["DELETE", `${GRANTS}/user/77`],
      ]);
    },
  );

  test.each(UNREAD)(
    "%s: nothing is given in its place, whatever is passed",
    async (_, list, why) => {
      const host = instead(list);
      const give = ["grant", "add", DATASET, "--user", "77", "--permission", "read"];
      for (const args of [give, [...give, "--drop-admin"]]) {
        const run = await runs.cli([...args, "--yes"], [host]);
        expect(run).toMatchObject({ code: 1, stdout: "" });
        expect(run.stderr).toContain(why);
        expect(run.stderr).not.toContain("--drop-admin");
      }
      expect(host.writes).toEqual([]);
    },
  );

  test("the question says it too, and then the list is not asked again", async () => {
    const host = instead(() => Response.json({ entries: [], truncated: true }));
    const no = await runs.onTerminal([...REVOKE_USER, "--drop-admin"], [host], "n");
    expect(no.screen).toContain(
      `End what user 77 was given on ${DATASET} at host-b (${host.origin})? What they have could not be read.`,
    );
    expect(host.writes).toEqual([]);
    const before = host.asked.length;
    const yes = await runs.onTerminal([...REVOKE_USER, "--drop-admin"], [host], "y");
    expect(yes.screen).toContain("(what they have could not be read).");
    expect(host.asked.slice(before).map(({ method }) => method)).toEqual(["GET", "DELETE"]);
  });

  test("a backend that says 401, 403 or 404 is obeyed, with the flag too", async () => {
    for (const status of [401, 403, 404]) {
      const host = instead(() => Response.json({ error: "no" }, { status }));
      const run = await runs.cli([...REVOKE_USER, "--drop-admin", "--yes"], [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(`(status ${status})`);
      expect(run.stderr).not.toContain("--drop-admin");
      expect(host.writes).toEqual([]);
    }
  });

  test("an entry of somebody else's that cannot be read is in nobody's way", async () => {
    const other = badEnd({ kind: "team", id: 8 });
    const host = instead(() => Response.json({ entries: [other, theirs] }));
    const ended = await runs.cli([...REVOKE_USER, "--yes"], [host]);
    expect(ended).toMatchObject({ code: 0 });
    expect(ended.stdout).toContain("(was read, no end, when read).");
    const given = await runs.cli([...ADD_USER, "--yes"], [host]);
    expect(given).toMatchObject({ code: 0 });
    expect(given.stdout).toContain("(had no grant on it when read).");

    // The list shows the rest, and says for whom one is missing.
    for (const more of [[], ["--json"]]) {
      const list = await runs.cli(["grant", "list", DATASET, ...more], [host]);
      expect(list.code).toBe(1);
      expect(list.stdout).toContain("77");
      expect(list.stderr).toContain(
        `host-b (${host.origin}) gave 1 entry that this CLI cannot read, for team 8.`,
      );
      expect(list.stderr).not.toContain("attach the log");
    }
    const alone = instead(() => Response.json({ entries: [other, badEnd({ kind: "user" })] }));
    const list = await runs.cli(["grant", "list", DATASET], [alone]);
    expect(list).toMatchObject({ code: 1, stdout: "" });
    expect(list.stderr).toContain(
      "gave 2 entries that this CLI cannot read, for team 8 and for somebody it does not name.",
    );
  });
});

describe("what they have, when it changes while the question stands", () => {
  const give = (permission: string, expiresAt: string | null = null) => ({
    source: "grant" as const,
    principal: { kind: "user", id: 77 },
    permission,
    expiresAt,
  });
  const ADD_77 = ["grant", "add", DATASET, "--user", "77", "--permission", "read"];
  const REVOKE_77 = [...REVOKE_USER];
  const END = "2090-01-31T23:59:59Z";

  test.each([
    [ADD_77, give("write"), give("read"), "has read, no end, on", "said write, no end."],
    [
      ADD_77,
      give("write"),
      give("write", END),
      `has write, until ${END}, on`,
      "said write, no end.",
    ],
    [ADD_77, undefined, give("write"), "has write, no end, on", "said no grant."],
    [ADD_77, give("write"), undefined, "has no grant on", "said write, no end."],
    [ADD_77, give("write"), give("admin"), "has admin on", "--drop-admin"],
    [
      [...REVOKE_77, "--drop-admin"],
      give("read"),
      give("admin"),
      "has admin, no end, on",
      "said read",
    ],
    [REVOKE_77, give("read"), give("write"), "has write, no end, on", "said read, no end."],
    [REVOKE_77, give("read"), give("admin"), "has admin on", "--drop-admin"],
    [REVOKE_77, give("read"), undefined, "has no grant for user 77.", "Nothing was changed."],
  ])("%j, from %j to %j, is not made", async (args, before, after, ...says) => {
    const host = runs.host();
    host.grants = before === undefined ? [] : [before];
    const run = await runs.onTerminal(args, [host], "y", () => {
      host.grants = after === undefined ? [] : [after];
    });
    expect(run.code).toBe(1);
    const said = run.screen.slice(run.screen.lastIndexOf("(y/N)"));
    for (const words of [...says, "Nothing was changed."]) expect(said).toContain(words);
    expect(host.writes).toEqual([]);
  });

  test("a list that is gone by then needs the flag as well", async () => {
    for (const [args, code] of [
      [REVOKE_77, 1],
      [[...REVOKE_77, "--drop-admin"], 0],
      [[...ADD_77, "--drop-admin"], 1],
    ] as const) {
      const host = runs.host();
      host.grants = [give("read")];
      const run = await runs.onTerminal(args, [host], "y", () => {
        host.override = (_route, method) =>
          method === "GET" ? Response.json({ error: "unavailable" }, { status: 503 }) : undefined;
      });
      expect(run.code, args.join(" ")).toBe(code);
      expect(host.writes).toHaveLength(1 - code);
    }
  });

  test("what somebody else is given in the meantime stops nothing", async () => {
    const host = runs.host();
    host.grants = [give("read")];
    const run = await runs.onTerminal(REVOKE_77, [host], "y", () => {
      host.grants = [give("read"), { ...give("admin"), principal: { kind: "user", id: 5 } }];
    });
    expect(run.code).toBe(0);
    expect(run.screen).toContain("(was read, no end, when read).");
    expect(host.asked.map(({ method }) => method)).toEqual(["GET", "GET", "DELETE"]);
  });
});

describe("what is printed", () => {
  test("every entry, with those this CLI cannot change, and an end that has passed", async () => {
    const host = runs.host();
    const run = await runs.cli(["grant", "list", DATASET], [host]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      [
        "KIND   NUMBER  PERMISSION  SOURCE  UNTIL",
        "group  12      admin       holder  no end",
        "user   77      read        grant   2026-01-31T23:59:59Z (passed)",
        "team   7       write       grant   no end",
        "",
      ].join("\n"),
    );
    expect(run.stderr).toContain(`From host-b (${host.origin})`);
    expect(run.stderr).toContain(
      "A group whose source is holder has it for its owners and admins; one whose source is grant or group-wide, for everybody in it.",
    );
    const json = await runs.cli(["grant", "list", DATASET, "--json"], [host]);
    expect(JSON.parse(json.stdout)).toEqual([
      { kind: "group", id: 12, permission: "admin", source: "holder", expiresAt: null },
      {
        kind: "user",
        id: 77,
        permission: "read",
        source: "grant",
        expiresAt: "2026-01-31T23:59:59Z",
      },
      { kind: "team", id: 7, permission: "write", source: "grant", expiresAt: null },
    ]);
  });

  test("an entry of a kind that a later version names is shown with its word, not left out", async () => {
    const host = runs.host();
    host.override = () =>
      Response.json({
        entries: [
          { principal: { kind: "robot", id: 5 }, permission: "audit", source: "treaty" },
          { principal: { kind: "group", id: 12 }, permission: "read" },
        ],
      });
    const run = await runs.cli(["grant", "list", DATASET], [host]);
    expect(run.stdout).toMatch(/^robot +5 +audit +treaty +no end$/m);
    expect(run.stdout).toMatch(/^group +12 +read +- +no end$/m);
    expect(run.stderr).toContain(
      "An entry for a group with no source does not say which of its people it is for.",
    );
  });

  test("no entry at all, and a list that was cut short", async () => {
    const host = runs.host();
    host.grants = [];
    expect((await runs.cli(["grant", "list", DATASET], [host])).stdout).toBe(
      `${DATASET} has no grants.\n`,
    );
    host.override = () => Response.json({ entries: [], truncated: true });
    const cut = await runs.cli(["grant", "list", DATASET, "--json"], [host]);
    expect(cut).toMatchObject({ code: 1, stdout: "[]\n" });
    expect(cut.stderr).toContain("cut the list short: there are more grants.");
  });

  test("a change says what the backend says of it, and the backend holds it", async () => {
    const host = runs.host();
    const at = `on ${DATASET} at host-b (${host.origin})`;
    const says = async (args: readonly string[]) =>
      (await runs.cli([...args, "--yes"], [host])).stdout;
    expect(await says([...ADD_USER, "--until", "2090-01-31T12:00:00Z"])).toBe(
      `Gave user 42 read ${at}, until 2090-01-31T12:00:00Z (had no grant on it when read).\n`,
    );
    // Again without an end: it takes the place of the one before.
    expect(await says(ADD_USER)).toBe(
      `Gave user 42 read ${at}, no end (was read, until 2090-01-31T12:00:00Z, when read).\n`,
    );
    expect(await says(REVOKE_TEAM)).toBe(
      `Ended what team 7 ("Analysts") of group 12 ("Test lab") was given ${at} (was write, no end, when read).\n`,
    );
    expect(
      host.grants.map(({ principal, expiresAt }) => [principal.kind, principal.id, expiresAt]),
    ).toEqual([
      ["group", 12, undefined],
      ["user", 77, "2026-01-31T23:59:59Z"],
      ["user", 42, null],
    ]);
  });
});

describe("an answer that is not a success", () => {
  test("a 404 and a 403 print the backend's code and exit 1", async () => {
    const host = runs.host();
    for (const args of [
      ["grant", "list", NO_DATASET],
      ["grant", "revoke", NO_DATASET, "--user", "5", "--yes"],
    ]) {
      const run = await runs.cli(args, [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        `answered not_found (status 404): it has no dataset ${NO_DATASET}, or your account may not see it.`,
      );
    }
    // Ended by somebody else since the list was read.
    host.override = (_route, method) =>
      method === "DELETE"
        ? Response.json({ ok: false, error: "not_found" }, { status: 404 })
        : undefined;
    const gone = await runs.cli([...REVOKE_USER, "--yes"], [host]);
    expect(gone).toMatchObject({ code: 1, stdout: "" });
    expect(gone.stderr).toContain(
      `it has no dataset ${DATASET}, or the dataset has no grant for user 77, or your account may not see it.`,
    );
    host.override = () => Response.json({ ok: false, error: "forbidden" }, { status: 403 });
    for (const args of [
      ["grant", "list", DATASET],
      [...ADD_USER, "--yes"],
      [...REVOKE_USER, "--yes"],
    ]) {
      const run = await runs.cli(args, [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        "answered forbidden (status 403): your account may not do this.",
      );
    }
  });

  test("a grant is claimed only when the answer is the one that was asked for", async () => {
    const host = runs.host();
    const asked = { principal: { kind: "user", id: 42 }, permission: "read", expiresAt: null };
    const answers = [
      { grant: { ...asked, permission: "write" } },
      { grant: { ...asked, expiresAt: "2090-01-31T23:59:59Z" } },
      { grant: { ...asked, principal: { kind: "user", id: 43 } } },
      { grant: { ...asked, principal: { kind: "team", id: 42 } } },
      { ok: true },
    ];
    for (const answer of answers) {
      host.override = (_route, method) => (method === "GET" ? undefined : Response.json(answer));
      const run = await runs.cli([...ADD_USER, "--yes"], [host]);
      expect(run, JSON.stringify(answer)).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        "answered status 200 without saying that it did this, so it is not known whether the change was made.",
      );
      expect(run.stderr).toContain(
        `'nemar grant list ${DATASET} --backend ${host.origin}' shows what holds now.`,
      );
    }
    host.override = (_route, method) =>
      method === "GET"
        ? undefined
        : Response.json({ ok: false, error: "internal_error" }, { status: 500 });
    const failed = await runs.cli([...REVOKE_USER, "--yes"], [host]);
    expect(failed).toMatchObject({ code: 1, stdout: "" });
    expect(failed.stderr).toContain("answered internal_error (status 500), so it is not known");
    expect(host.writes).toHaveLength(answers.length + 1);
  });

  test("a change goes out once, though the connection it would have shared drops", async () => {
    const host = runs.breaking("");
    for (const args of [ADD_USER, REVOKE_USER]) {
      const before = host.changes;
      const run = await runs.cli([...args, "--yes"], [host]);
      expect(host.changes - before, args.join(" ")).toBe(1);
      expect(run.stderr).toContain("so it is not known whether the change was made.");
    }
  });

  test("with none that serves grants, one sentence says so", async () => {
    const run = await runs.cli([...ADD_USER, "--yes"], [runs.host(hostDescriptor())]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("No backend of this CLI serves dataset grants. Asked: nemar (");
  });
});
