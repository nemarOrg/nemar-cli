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

const sent = (requests: readonly { method: string; path: string; body: unknown }[]) =>
  requests.map(({ method, path, body }) => [method, path, body]);

describe("what each command sends", () => {
  const GROUP_READ = ["GET", "/api/groups/12", undefined];

  test.each([
    [["grant", "list", DATASET], [["GET", GRANTS, undefined]]],
    [ADD_USER, [["PUT", GRANTS, { principal: { kind: "user", id: 42 }, permission: "read" }]]],
    [
      [...ADD_USER, "--until", "2090-01-31"],
      [
        [
          "PUT",
          GRANTS,
          {
            principal: { kind: "user", id: 42 },
            permission: "read",
            expiresAt: "2090-01-31T23:59:59Z",
          },
        ],
      ],
    ],
    [
      ADD_TEAM,
      [GROUP_READ, ["PUT", GRANTS, { principal: { kind: "team", id: 7 }, permission: "write" }]],
    ],
    [REVOKE_USER, [["DELETE", `${GRANTS}/user/77`, undefined]]],
    [REVOKE_TEAM, [GROUP_READ, ["DELETE", `${GRANTS}/team/7`, undefined]]],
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
    [["grant", "revoke", DATASET, "--team", "7"], "a team is given as <group>/<team>"],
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
      expect(run.stderr).toContain("one of --user <user> and --team <group>/<team> is required");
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
  test.each([[ADD_USER], [ADD_TEAM], [REVOKE_USER], [REVOKE_TEAM]])(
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
      `Give team 7 (Analysts) of group 12 (Test lab) write on ${DATASET} at HOST, until 2090-01-31T23:59:59Z? It takes the place of anything they were given on it before.`,
    ],
    [ADD_USER, `Give user 42 read on ${DATASET} at HOST, with no end?`],
    [REVOKE_USER, `End what user 77 was given on ${DATASET} at HOST?`],
    [
      REVOKE_TEAM,
      `End what team 7 (Analysts) of group 12 (Test lab) was given on ${DATASET} at HOST?`,
    ],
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

describe("what is printed", () => {
  test("every entry, with those this CLI cannot change, and an end that has passed", async () => {
    const host = runs.host();
    const run = await runs.cli(["grant", "list", DATASET], [host]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      [
        "KIND   NUMBER  PERMISSION  UNTIL",
        "group  12      admin       no end",
        "user   77      read        2026-01-31T23:59:59Z (passed)",
        "team   7       write       no end",
        "",
      ].join("\n"),
    );
    expect(run.stderr).toContain(`From host-b (${host.origin})`);
    expect(run.stderr).toContain(
      "An entry for a group does not say which of its people it reaches.",
    );
    const json = await runs.cli(["grant", "list", DATASET, "--json"], [host]);
    expect(JSON.parse(json.stdout)).toEqual([
      { kind: "group", id: 12, permission: "admin", expiresAt: null },
      { kind: "user", id: 77, permission: "read", expiresAt: "2026-01-31T23:59:59Z" },
      { kind: "team", id: 7, permission: "write", expiresAt: null },
    ]);
  });

  test("an entry of a kind that a later version names is shown with its word, not left out", async () => {
    const host = runs.host();
    host.grants = [
      {
        principal: { kind: "robot", id: 5 },
        permission: "audit",
        expiresAt: null,
      },
    ];
    const run = await runs.cli(["grant", "list", DATASET], [host]);
    expect(run.stdout).toMatch(/^robot +5 +audit +no end$/m);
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
      `Gave user 42 read ${at}, until 2090-01-31T12:00:00Z.\n`,
    );
    // Again without an end: it takes the place of the one before.
    expect(await says(ADD_USER)).toBe(`Gave user 42 read ${at}, with no end.\n`);
    expect(await says(REVOKE_TEAM)).toBe(
      `Ended what team 7 (Analysts) of group 12 (Test lab) was given ${at}.\n`,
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
    for (const [args, says] of [
      [
        ["grant", "list", NO_DATASET],
        `it has no dataset ${NO_DATASET}, or your account may not see it.`,
      ],
      [
        ["grant", "revoke", DATASET, "--user", "5", "--yes"],
        `it has no dataset ${DATASET}, or the dataset has no grant for user 5, or your account may not see it.`,
      ],
    ] as const) {
      const run = await runs.cli(args, [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(`answered not_found (status 404): ${says}`);
    }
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
      host.override = () => Response.json(answer);
      const run = await runs.cli([...ADD_USER, "--yes"], [host]);
      expect(run, JSON.stringify(answer)).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        "answered status 200 without saying that it did this, so it is not known whether the change was made.",
      );
      expect(run.stderr).toContain(`'nemar grant list ${DATASET}' shows what holds now.`);
    }
    host.override = () => Response.json({ ok: false, error: "internal_error" }, { status: 500 });
    const failed = await runs.cli([...REVOKE_USER, "--yes"], [host]);
    expect(failed).toMatchObject({ code: 1, stdout: "" });
    expect(failed.stderr).toContain("answered internal_error (status 500), so it is not known");
    expect(host.writes).toHaveLength(answers.length + 1);
  });

  test("with none that serves grants, one sentence says so", async () => {
    const run = await runs.cli([...ADD_USER, "--yes"], [runs.host(hostDescriptor())]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("No backend of this CLI serves dataset grants. Asked: nemar (");
  });
});
