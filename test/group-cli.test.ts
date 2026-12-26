/**
 * `nemar group`, run as the CLI runs: a child process with a stored account, against loopback servers
 * that describe themselves as the NEMAR API and as a backend that serves groups (contract 1.1.0). What a
 * command sends, what it says of the answer, and above all what it does not send: no change without a
 * confirmation, no request to a backend that nobody chose, no key to a host that is not on the list.
 *
 * The host is a stand-in for an outside service (test/helpers/group-host-standin.ts), and it is held to
 * the contract by the contract's own suite, below. `nemar grant` is test/grant-cli.test.ts.
 *
 * Every child goes through a recording proxy, and the file ends by asserting that nothing asked for a
 * host outside this machine.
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
import { BACKEND_DESCRIPTOR_PATH } from "../shared/contract/backend";
import {
  type ConformanceCredential,
  runBackendConformance,
} from "../shared/contract/backend-conformance/run";
import { createTeam, fetchGroup } from "../src/lib/backend-access";
import { BackendError, type UsableBackend } from "../src/lib/backends";
import { hostDescriptor } from "./helpers/backend-standins";
import {
  ACCESS_ROUTES,
  AccessRuns,
  DATASET,
  GroupHostStandin,
  NO_DATASET,
  accessDescriptor,
} from "./helpers/group-host-standin";
import { makeConfigDir } from "./helpers/nemar-account";

// Each test starts the CLI, some of them many times.
setDefaultTimeout(120_000);

const ORCID = "0000-0002-1825-0097";

let runs: AccessRuns;
beforeAll(() => {
  runs = new AccessRuns();
});
afterEach(() => runs.reset());
afterAll(() => expect(runs.stop()).toEqual([]));

/** Every command that changes something, with its arguments. */
const WRITES: readonly (readonly string[])[] = [
  ["group", "invite", "12", "--orcid", ORCID],
  ["group", "team", "create", "12", "Modeling"],
  ["group", "team", "add", "12", "7", "3"],
  ["group", "team", "remove", "12", "7", "42"],
  ["group", "team", "delete", "12", "7"],
];
const READS: readonly (readonly string[])[] = [
  ["group", "list"],
  ["group", "show", "12"],
  ["group", "team", "list", "12"],
  ["group", "team", "show", "12", "7"],
];

const line = (text: string, pattern: string) =>
  expect(text).toMatch(new RegExp(`^${pattern}$`, "m"));

describe("the stand-in host answers as the contract says", () => {
  test("it passes the conformance cases of groups and grants, as two accounts", async () => {
    const outsider = "outsider-key-0123456789abcdef";
    const host = new GroupHostStandin({ admin: runs.key, outsider });
    host.isInSecond = true;
    const account = (key: string): ConformanceCredential => ({
      header: "Authorization",
      value: `Bearer ${key}`,
    });
    const conform = async () => {
      const results = await runBackendConformance({
        base: host.origin,
        fetch: (request) => fetch(request),
        dataset: DATASET,
        unknown: NO_DATASET,
        credential: account(runs.key),
        otherCredential: account(outsider),
      });
      return Object.fromEntries(
        results
          .filter(({ id }) => /group|grant/.test(id))
          .map(({ id, outcome, detail }) => [id, `${outcome}: ${detail}`]),
      );
    };
    try {
      expect(await conform()).toEqual({
        "groups.list": "pass: 200, 2 groups",
        "groups.item": "pass: 200, 3 members and 2 teams",
        "groups.team": "pass: 200, 1 people",
        "groups.foreign-team": "pass: 404",
        "groups.unknown": "pass: 404",
        "groups.no-credential": "pass: 401",
        "grants.list": "pass: 200, 3 entries",
        "grants.unknown": "pass: 404",
        "errors.group": "pass: 404 to another account, 401 to no credential",
        "errors.grants": "pass: 404 to another account, 401 to no credential",
      });
      host.override = (route, method) =>
        route === "group_item" && method === "GET"
          ? Response.json({ group: { id: 12, name: "" }, members: [{ userId: 3 }], teams: [] })
          : undefined;
      expect((await conform())["groups.item"]).toStartWith("fail: 200 at group_item, but a client");
    } finally {
      host.stop();
    }
  });
});

describe("what each command sends", () => {
  const BEARER = () => `Bearer ${runs.key}`;
  const GET_GROUP = ["GET", ACCESS_ROUTES.group_item.replace("{group}", "12"), undefined];
  const TEAM = "/api/groups/12/teams/7";

  test.each([
    [["group", "list"], [["GET", "/api/groups", undefined]]],
    [["group", "show", "12"], [GET_GROUP]],
    [["group", "team", "list", "12"], [GET_GROUP]],
    [
      ["group", "team", "show", "12", "7"],
      [GET_GROUP, ["GET", TEAM, undefined]],
    ],
    [
      ["group", "invite", "12", "--orcid", ORCID, "--yes"],
      [
        GET_GROUP,
        [
          "POST",
          "/api/groups/12/invitations",
          { target: { kind: "orcid", id: ORCID }, role: "member" },
        ],
      ],
    ],
    [
      ["group", "invite", "12", "--orcid", ORCID, "--role", "admin", "-y"],
      [
        GET_GROUP,
        [
          "POST",
          "/api/groups/12/invitations",
          { target: { kind: "orcid", id: ORCID }, role: "admin" },
        ],
      ],
    ],
    [
      ["group", "team", "create", "12", "Modeling", "--yes"],
      [GET_GROUP, ["POST", "/api/groups/12/teams", { name: "Modeling" }]],
    ],
    [
      ["group", "team", "add", "12", "7", "3", "--yes"],
      [GET_GROUP, ["PUT", `${TEAM}/members/3`, undefined]],
    ],
    [
      ["group", "team", "remove", "12", "7", "42", "--yes"],
      [GET_GROUP, ["DELETE", `${TEAM}/members/42`, undefined]],
    ],
    [
      ["group", "team", "delete", "12", "7", "--yes"],
      [GET_GROUP, ["DELETE", TEAM, undefined]],
    ],
  ])("%j", async (args, sent) => {
    const host = runs.host();
    const run = await runs.cli(args, [host]);
    expect(run.stderr).not.toContain("Error");
    expect(run.code).toBe(0);
    expect(host.asked).toEqual(
      sent.map(([method, path, body]) => ({
        method: String(method),
        path: String(path),
        authorization: BEARER(),
        body,
      })),
    );
    // Its descriptor is read once, by a request that carries no key.
    expect(host.seen.filter(({ path }) => path === BACKEND_DESCRIPTOR_PATH)).toMatchObject([
      { method: "GET", authorization: null },
    ]);
    // The API is asked what it is, and nothing about a group.
    expect(runs.api.paths).toEqual([BACKEND_DESCRIPTOR_PATH]);
  });

  test("the paths are the descriptor's, wherever they are", async () => {
    const moved = {
      group_list: "/v9/circles",
      group_item: "/v9/circle-{group}",
      group_invitations: "/v9/{group}/letters",
      group_teams: "/v9/{group}/crews",
      team_item: "/v9/crew/{team}/of/{group}",
      team_member: "/v9/{user}/in/{team}/of/{group}",
      grant_list: "/v9/{id}",
      grant_item: "/v9/{id}/{kind}/{principal}",
    };
    const host = runs.host(accessDescriptor(moved));
    for (const args of [...READS, ...WRITES.map((write) => [...write, "--yes"])]) {
      const run = await runs.cli(args, [host]);
      expect(run.stderr, args.join(" ")).not.toContain("Error");
      expect(run.code).toBe(0);
    }
    expect([...new Set(host.asked.map(({ method, path }) => `${method} ${path}`))].sort()).toEqual([
      "DELETE /v9/42/in/7/of/12",
      "DELETE /v9/crew/7/of/12",
      "GET /v9/circle-12",
      "GET /v9/circles",
      "GET /v9/crew/7/of/12",
      "POST /v9/12/crews",
      "POST /v9/12/letters",
      "PUT /v9/3/in/7/of/12",
    ]);
  });

  test("a host that is not on the CLI's list is sent nothing, a key least of all", async () => {
    const [listed, unlisted] = [runs.host(), runs.host()];
    for (const args of [READS[0] ?? [], [...(WRITES[1] ?? []), "--yes"]]) {
      const run = await runs.cli([...args, "--backend", unlisted.origin], [listed]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(`${unlisted.origin} is not a backend of this CLI`);
    }
    expect(unlisted.seen).toEqual([]);
    expect(listed.asked).toEqual([]);
  });

  test("nor does a caller that kept such a backend get the key sent there", async () => {
    const host = runs.host();
    const config = makeConfigDir(runs.key, runs.api.origin);
    const previous = process.env.NEMAR_CONFIG_DIR;
    process.env.NEMAR_CONFIG_DIR = config;
    try {
      const backend = {
        origin: host.origin,
        name: "host-b",
        api: false,
        firstParty: false,
        descriptor: accessDescriptor(),
        received: null,
        refusal: null,
      } as unknown as UsableBackend;
      await expect(createTeam(backend, { id: 12, teams: [] }, "Modeling")).rejects.toThrow(
        BackendError,
      );
      expect(host.seen).toEqual([]);
      await expect(fetchGroup(backend, 12)).rejects.toThrow("unauthenticated (status 401)");
      expect(host.seen.map(({ authorization }) => authorization)).toEqual([null]);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
      else process.env.NEMAR_CONFIG_DIR = previous;
    }
  });

  test("a redirect is not followed, by a read or by a change", async () => {
    const [target, host] = [runs.host(), runs.host()];
    host.override = (route, method) =>
      route === "group_list" || method === "POST"
        ? Response.redirect(`${target.origin}/api/groups`, 307)
        : undefined;
    const read = await runs.cli(["group", "list"], [host]);
    expect(read.code).toBe(1);
    expect(read.stderr).toContain("answered status 307");
    const write = await runs.cli([...(WRITES[1] ?? []), "--yes"], [host]);
    expect(write.code).toBe(1);
    expect(write.stderr).toContain(
      "answered status 307, so it is not known whether the change was made",
    );
    expect(target.seen).toEqual([]);
  });
});

describe("a change is confirmed, or not made", () => {
  test.each(WRITES.map((args) => [args]))(
    "%j without --yes and without a terminal asks nothing of anybody",
    async (args) => {
      const host = runs.host();
      const run = await runs.cli(args, [host]);
      expect(run.code).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("Nothing was changed: there is no terminal to confirm this at.");
      expect(run.stderr).toContain("--yes");
      expect(host.seen).toEqual([]);
      expect(runs.api.paths).toEqual([]);
    },
  );

  test.each([
    [WRITES[0], `Invite ORCID iD ${ORCID} to group 12 ("Test lab") at HOST as a member?`],
    [WRITES[1], 'Make a team called "Modeling" in group 12 ("Test lab") at HOST?'],
    [
      WRITES[2],
      'Add user 3 ("Ana Example") to team 7 ("Analysts") of group 12 ("Test lab") at HOST?',
    ],
    [
      WRITES[3],
      'Take user 42 ("Bo Example") out of team 7 ("Analysts") of group 12 ("Test lab") at HOST?',
    ],
    [
      WRITES[4],
      'Delete team 7 ("Analysts") of group 12 ("Test lab") at HOST, with 1 person in it?',
    ],
  ])(
    "on a terminal, %j asks by number, name and backend, and a no changes nothing",
    async (args, asks) => {
      const host = runs.host();
      const no = await runs.onTerminal(args ?? [], [host], "n");
      expect(no.screen).toContain(asks.replace("HOST", `host-b (${host.origin})`));
      expect(no.screen).toContain("Canceled. Nothing was changed.");
      expect(no.code).toBe(0);
      expect(host.writes).toEqual([]);
      const yes = await runs.onTerminal(args ?? [], [host], "y");
      expect(yes.code).toBe(0);
      expect(host.writes).toHaveLength(1);
    },
  );

  test.each([
    [["group", "show", "twelve"], "a group is given by its number"],
    [["group", "show", "0"], "a group is given by its number"],
    [["group", "show", "012"], "a group is given by its number"],
    [["group", "show", "1e3"], "a group is given by its number"],
    [["group", "show", "../7"], "a group is given by its number"],
    [["group", "show", "1000000000000000"], "a group is given by its number"],
    [["group", "team", "add", "12", "7", "Bo", "--yes"], "a person is given by their number"],
    [["group", "team", "delete", "12", "007", "--yes"], "a team is given by its number"],
    [["group", "team", "delete", "12", " ", "--yes"], "a team is given by its number or its name"],
    [["group", "team", "create", "12", "", "--yes"], "a team needs a name"],
    [["group", "team", "create", "12", "2027", "--yes"], "would be taken for a team's number"],
    // One digit is wrong, so it is nobody's or somebody else's.
    [["group", "invite", "12", "--orcid", "0000-0002-1825-0098", "--yes"], "is not an ORCID iD"],
    [["group", "invite", "12", "--orcid", "0000-0002-1825-009X", "--yes"], "is not an ORCID iD"],
    [["group", "invite", "12", "--orcid", "0000-0002-1825", "--yes"], "an ORCID iD is written as"],
    [
      ["group", "invite", "12", "--orcid", ORCID, "--role", "owner", "--yes"],
      "Allowed choices are",
    ],
    [["group", "invite", "12", "--yes"], "required option '--orcid <iD>' not specified"],
  ])("%j is refused as it is read, before any request", async (args, says) => {
    const host = runs.host();
    const run = await runs.cli(args, [host]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(says);
    expect(host.seen).toEqual([]);
    expect(runs.api.seen).toEqual([]);
  });

  test("signed out, nothing is asked of any backend", async () => {
    const host = runs.host();
    for (const args of [READS[0] ?? [], [...(WRITES[4] ?? []), "--yes"]]) {
      const run = await runs.cli(args, [host], { signedOut: true });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain("Not authenticated");
    }
    expect(host.seen).toEqual([]);
    expect(runs.api.paths).toEqual([]);
  });
});

describe("which backend is asked", () => {
  test("with none that serves groups, one sentence says so and names who was asked", async () => {
    const host = runs.host(hostDescriptor());
    const run = await runs.cli(["group", "list"], [host]);
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(
      `No backend of this CLI serves groups. Asked: nemar (${runs.api.origin}), host-b (${host.origin}).`,
    );
    expect(host.asked).toEqual([]);
    // The backend's silence is the answer: nothing to file a bug about.
    expect(run.stderr).not.toContain("attach the log");
  });

  test("with one whose descriptor cannot be read, there is no default, and --backend names one", async () => {
    const absent = runs.host(null);
    const host = runs.host();
    const write = [...(WRITES[1] ?? []), "--yes"];
    for (const args of [["group", "list"], write]) {
      const run = await runs.cli(args, [host, absent]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(
        `The backend ${new URL(absent.origin).host} at ${absent.origin} is unavailable: it has no descriptor (status 404); so this command does not choose a backend by itself, and --backend <name or origin> names one.`,
      );
    }
    expect(host.asked).toEqual([]);
    for (const named of ["host-b", host.origin]) {
      expect((await runs.cli(["group", "list", "--backend", named], [host, absent])).code).toBe(0);
    }
    expect((await runs.cli([...write, "--backend", "host-b"], [host, absent])).code).toBe(0);
    expect(host.writes).toHaveLength(1);
  });

  test("the NEMAR API is such a backend too, and one of another major", async () => {
    const host = runs.host();
    const other = hostDescriptor({ contract_version: "2.0.0" });
    for (const [answer, says] of [
      [null, "it has no descriptor (status 404)"],
      [other, "speaks major version 2"],
    ] as const) {
      runs.api.descriptor = answer;
      const run = await runs.cli(["group", "list"], [host]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(`The backend nemar at ${runs.api.origin}`);
      expect(run.stderr).toContain(says);
      expect(run.stderr).toContain("--backend <name or origin> names one");
    }
    expect(host.asked).toEqual([]);
  });

  test("with two that serve groups, it asks for --backend and lists them", async () => {
    const first = runs.host();
    const second = runs.host(accessDescriptor(undefined, { name: "host-c" }));
    const run = await runs.cli([...(WRITES[4] ?? []), "--yes"], [first, second]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      `2 backends serve groups, host-b (${first.origin}), host-c (${second.origin}); --backend <name or origin> names one.`,
    );
    expect([...first.asked, ...second.asked]).toEqual([]);
    const named = await runs.cli(["group", "list", "--backend", "host-c"], [first, second]);
    expect(named.stderr).toContain(`From host-c (${second.origin})`);
    expect(first.asked).toEqual([]);
  });

  test("a named backend that serves none says so, and is asked nothing more", async () => {
    const host = runs.host();
    const run = await runs.cli(["group", "list", "--backend", "nemar"], [host]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(`The backend nemar at ${runs.api.origin} serves no groups.`);
    expect(host.seen).toEqual([]);
  });
});

describe("what is printed", () => {
  test("the groups, a group, its teams and a team, in columns", async () => {
    const host = runs.host();
    const list = await runs.cli(["group", "list"], [host]);
    expect(list.stdout).toBe("GROUP  ROLE   NAME\n12     admin  Test lab\n");
    expect(list.stderr).toContain(`From host-b (${host.origin})`);
    const show = await runs.cli(["group", "show", "12"], [host]);
    expect(show.stdout).toBe(
      [
        'Group 12 ("Test lab")',
        "",
        "USER  ROLE    NAME",
        "3     owner   Ana Example",
        "41    admin",
        "42    member  Bo Example",
        "",
        "TEAM  PEOPLE  NAME",
        "7     1       Analysts",
        "8     0       Recording",
        "",
      ].join("\n"),
    );
    const teams = await runs.cli(["group", "team", "list", "12"], [host]);
    line(teams.stdout, "7     1       Analysts");
    const team = await runs.cli(["group", "team", "show", "12", "7"], [host]);
    expect(team.stdout).toBe(
      'Team 7 ("Analysts") of group 12 ("Test lab")\n\nUSER  NAME\n42    Bo Example\n',
    );
    const empty = await runs.cli(["group", "team", "show", "12", "Recording"], [host]);
    line(empty.stdout, "Nobody is in it\\.");
  });

  test("--json prints what the contract names of the answer, and nothing else on that stream", async () => {
    const host = runs.host();
    const read = async (args: readonly string[]) => {
      const run = await runs.cli([...args, "--json"], [host]);
      expect(run.code).toBe(0);
      return JSON.parse(run.stdout);
    };
    const analysts = { id: 7, name: "Analysts", memberIds: [42] };
    const recording = { id: 8, name: "Recording", memberIds: [] };
    expect(await read(["group", "list"])).toEqual([{ id: 12, name: "Test lab", role: "admin" }]);
    expect(await read(["group", "show", "12"])).toEqual({
      id: 12,
      name: "Test lab",
      members: [
        { userId: 3, role: "owner", name: "Ana Example" },
        { userId: 41, role: "admin", name: null },
        { userId: 42, role: "member", name: "Bo Example" },
      ],
      teams: [analysts, recording],
    });
    expect(await read(["group", "team", "list", "12"])).toEqual([analysts, recording]);
    expect(await read(["group", "team", "show", "12", "Analysts"])).toEqual(analysts);
  });

  test("a name cannot act on the terminal, in columns, in a question or in JSON", async () => {
    const host = runs.host();
    host.groupName = "Lab\u001b[2J\u202e\u009b31m\nrow";
    const show = await runs.cli(["group", "show", "12"], [host]);
    line(show.stdout, 'Group 12 \\("Lab\\[2J31mrow"\\)');
    expect(show.stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    const json = await runs.cli(["group", "show", "12", "--json"], [host]);
    expect(json.stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(JSON.parse(json.stdout).name).toBe(host.groupName);
    const asked = await runs.onTerminal(WRITES[1] ?? [], [host], "n");
    expect(asked.screen).toContain('in group 12 ("Lab[2J31mrow") at');
    // Nor can it say where it ends: a quote in it is shown as one.
    host.groupName = 'Lab") at host-c (https://host-c.example';
    const posing = await runs.onTerminal(WRITES[1] ?? [], [host], "n");
    expect(posing.screen).toContain(
      'in group 12 ("Lab\\") at host-c (https://host-c.example") at host-b (',
    );
  });

  test("a list that the backend cut short prints, says so and exits 1", async () => {
    const host = runs.host();
    host.override = () =>
      Response.json({ groups: [{ id: 12, name: "Test lab", role: "admin" }], truncated: true });
    for (const flags of [[], ["--json"]]) {
      const run = await runs.cli(["group", "list", ...flags], [host]);
      expect(run.code).toBe(1);
      expect(run.stdout).toContain("Test lab");
      expect(run.stderr).toContain(`host-b (${host.origin}) cut the list short`);
      // The backend's answer is the command's: nothing to file a bug about.
      expect(run.stderr).not.toContain("attach the log");
      if (flags.length > 0) expect(JSON.parse(run.stdout)).toHaveLength(1);
    }
  });

  test("nobody's groups are said to be none", async () => {
    const host = runs.host();
    host.override = () => Response.json({ groups: [] });
    const run = await runs.cli(["group", "list"], [host]);
    expect(run).toMatchObject({ code: 0, stdout: "You are in no group.\n" });
  });

  test("a change says what the backend says of it", async () => {
    const host = runs.host();
    const where = `group 12 ("Test lab") at host-b (${host.origin})`;
    const says = async (args: readonly string[]) =>
      (await runs.cli([...args, "--yes"], [host])).stdout;
    expect(await says(["group", "invite", "12", "--orcid", ORCID, "--role", "admin"])).toBe(
      `Invited ORCID iD ${ORCID} to ${where} as an admin. They join when they accept.\n`,
    );
    expect(await says(["group", "team", "create", "12", "Modeling"])).toBe(
      `Made team 9 ("Modeling") in ${where}.\n`,
    );
    expect(await says(["group", "team", "add", "12", "Modeling", "42"])).toBe(
      `user 42 ("Bo Example") is in team 9 ("Modeling") of ${where}, which has 1 person now.\n`,
    );
    expect(await says(["group", "team", "add", "12", "9", "41"])).toBe(
      `user 41 is in team 9 ("Modeling") of ${where}, which has 2 people now.\n`,
    );
    expect(await says(["group", "team", "remove", "12", "9", "42"])).toBe(
      `user 42 ("Bo Example") is not in team 9 ("Modeling") of ${where}, which has 1 person now.\n`,
    );
    expect(await says(["group", "team", "delete", "12", "Modeling"])).toBe(
      `Deleted team 9 ("Modeling") of ${where}.\n`,
    );
    expect(host.teams.map(({ id }) => id)).toEqual([7, 8]);
  });

  test("an ORCID iD whose check character is an X is one", async () => {
    const host = runs.host();
    const orcid = "0000-0002-1694-233X";
    const run = await runs.cli(["group", "invite", "12", "--orcid", orcid, "--yes"], [host]);
    expect(run.code).toBe(0);
    expect(host.writes.map(({ body }) => body)).toEqual([
      { target: { kind: "orcid", id: orcid }, role: "member" },
    ]);
  });

  test("a team is called what the answer calls it", async () => {
    const host = runs.host();
    host.override = (_route, method) =>
      method === "GET"
        ? undefined
        : Response.json({ team: { id: 7, name: "Analysts, renamed", memberIds: [3, 42] } });
    const run = await runs.cli(["group", "team", "add", "12", "7", "3", "--yes"], [host]);
    expect(run.stdout).toContain('is in team 7 ("Analysts, renamed") of group 12');
  });
});

describe("a team by its name", () => {
  test("is the one that is called exactly that, and a change never goes to another", async () => {
    const host = runs.host();
    for (const [name, says] of [
      ["analysts", "has no team called analysts"],
      ["9", "has no team 9"],
    ]) {
      const run = await runs.cli(["group", "team", "delete", "12", name ?? "", "--yes"], [host]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(`Group 12 at host-b (${host.origin}) ${says}.`);
      expect(run.stderr).toContain(`'nemar group team list 12 --backend ${host.origin}'`);
    }
    host.teams.push(
      { id: 10, name: "Analysts", memberIds: [] },
      { id: 11, name: "7", memberIds: [] },
    );
    const twice = await runs.cli(["group", "team", "delete", "12", "Analysts", "--yes"], [host]);
    expect(twice.code).toBe(1);
    expect(twice.stderr).toContain(
      "has more than one team called Analysts; give the team's number",
    );
    expect(host.writes).toEqual([]);
    // Digits are a number, but not when a team is called so: which of the two is meant is a guess.
    const either = await runs.cli(["group", "team", "delete", "12", "7", "--yes"], [host]);
    expect(either.code).toBe(1);
    expect(either.stderr).toContain(
      '7 is the number of team 7 ("Analysts") and the name of team 11',
    );
    expect(host.writes).toEqual([]);
    await runs.cli(["group", "team", "delete", "12", "11", "--yes"], [host]);
    expect(host.writes.map(({ path }) => path)).toEqual(["/api/groups/12/teams/11"]);
  });
});

describe("what is said beside an answer", () => {
  test("an entry of NEMAR_DATA_HOSTS that is ignored is reported", async () => {
    const run = await runs.cli(
      ["group", "list"],
      [{ origin: "http://plain.example" }, runs.host()],
    );
    expect(run.code).toBe(0);
    expect(run.stderr).toContain("Ignoring NEMAR_DATA_HOSTS entry http://plain.example");
  });

  test("the debug log has each request and its status, and not what was sent in it", async () => {
    const host = runs.host();
    const env = { NEMAR_DEBUG: "1" };
    const run = await runs.cli([...(WRITES[0] ?? []), "--yes"], [host], { env });
    expect(run.code).toBe(0);
    const log = runs.debugLog();
    expect(log).toContain(`POST ${host.origin}/api/groups/12/invitations -> 201`);
    expect(log).not.toContain(runs.key);
    const [, change = ""] = log.split(/^ +\[\d+\] POST /m);
    for (const word of ['"target"', '"kind"', "Request body", "Response body"]) {
      expect(change).not.toContain(word);
    }
    // An answer that broke off keeps the status it had, and says why.
    const breaking = runs.breaking("HTTP/1.1 503 Busy\r\nContent-Length: 9\r\n\r\nno");
    await runs.cli([...(WRITES[4] ?? []), "--yes"], [breaking], { env });
    expect(runs.debugLog()).toMatch(/DELETE \S+\/teams\/7 -> 503 .*\n +Error: \S/);
  });
});

describe("an answer that is not a success", () => {
  const code =
    (status: number, error: string, headers: Record<string, string> = {}) =>
    () =>
      Response.json({ ok: false, error }, { status, headers });

  test("a 404 and a 403 print the backend's code and what they can mean, and exit 1", async () => {
    const host = runs.host();
    const missing = await runs.cli(["group", "show", "13"], [host]);
    expect(missing).toMatchObject({ code: 1, stdout: "" });
    expect(missing.stderr).toContain(
      `The backend host-b at ${host.origin} answered not_found (status 404): it has no group 13, or your account may not see it.`,
    );
    const nobody = await runs.cli(["group", "team", "add", "12", "7", "99", "--yes"], [host]);
    expect(nobody).toMatchObject({ code: 1, stdout: "" });
    expect(nobody.stderr).toContain(
      "answered not_found (status 404): it has no team 7 in group 12, or the group has no user 99, or your account may not see it.",
    );
    host.override = (route) => (route === "group_item" ? undefined : code(403, "forbidden")());
    for (const args of WRITES) {
      const run = await runs.cli([...args, "--yes"], [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        `The backend host-b at ${host.origin} answered forbidden (status 403): your account may not do this.`,
      );
      expect(run.stderr).not.toContain("attach the log");
    }
  });

  test("so does any other refusal, with its wait when it gives one", async () => {
    const host = runs.host();
    const taken = await runs.cli(["group", "team", "create", "12", "analysts", "--yes"], [host]);
    expect(taken).toMatchObject({ code: 1, stdout: "" });
    expect(taken.stderr).toContain("answered conflict (status 409).");
    for (const [answer, says] of [
      [
        code(429, "rate_limited", { "Retry-After": "7" }),
        "rate_limited (status 429); try again in 7 s.",
      ],
      [
        code(401, "invalid_credential"),
        "invalid_credential (status 401): it did not accept your API key.\n  Run 'nemar auth login' to sign in again.",
      ],
      [() => new Response("\u001b[2JNo", { status: 400 }), "answered status 400."],
      [code(400, "No\u001b[2J such thing"), "answered status 400."],
    ] as const) {
      host.override = answer;
      for (const args of [
        ["group", "show", "12"],
        [...(WRITES[1] ?? []), "--yes"],
      ]) {
        const run = await runs.cli(args, [host]);
        expect(run).toMatchObject({ code: 1, stdout: "" });
        expect(run.stderr).toContain(says);
        expect(run.stderr).not.toContain("\u001b");
      }
    }
    // Asked once each: a refusal is not asked again.
    expect(host.writes).toHaveLength(1);
  });

  test("an answer to a read that is no group is not printed as one", async () => {
    const host = runs.host();
    const group = { id: 12, name: "Test lab" };
    for (const answer of [
      { group, members: [{ userId: 3 }], teams: [] },
      { group: { ...group, id: 13 }, members: [], teams: [] },
      "<html>",
    ]) {
      host.override = () =>
        new Response(typeof answer === "string" ? answer : JSON.stringify(answer));
      const run = await runs.cli(["group", "show", "12"], [host]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain("gave an answer about group 12 that this CLI cannot read.");
    }
    host.override = (route) =>
      route === "team_item"
        ? Response.json({ team: { id: 8, name: "Recording", memberIds: [] } })
        : undefined;
    const other = await runs.cli(["group", "team", "show", "12", "7"], [host]);
    expect(other).toMatchObject({ code: 1, stdout: "" });
    expect(other.stderr).toContain("gave an answer about team 7 that this CLI cannot read.");
  });

  test("a change is claimed only when the answer says that it was made", async () => {
    const host = runs.host();
    const team = { id: 7, name: "Analysts", memberIds: [42] };
    const add = ["group", "team", "add", "12", "7", "3", "--yes"];
    const answers: readonly [readonly string[], () => Response, string][] = [
      [add, () => Response.json({ team }), "answered status 200 without saying that it did this"],
      [
        add,
        () => Response.json({ team: { ...team, id: 8, memberIds: [3] } }),
        "without saying that",
      ],
      [add, () => new Response("<html>"), "answered status 200 without saying that it did this"],
      [add, () => new Response(null, { status: 204 }), "answered status 204"],
      [add, code(500, "internal_error"), "answered internal_error (status 500)"],
      [
        ["group", "team", "remove", "12", "7", "42", "--yes"],
        () => Response.json({ team }),
        "without",
      ],
      [
        ["group", "team", "create", "12", "M", "--yes"],
        () => Response.json({}, { status: 201 }),
        "without",
      ],
      [["group", "team", "delete", "12", "7", "--yes"], () => Response.json([]), "without saying"],
      // An answer that says of itself that something went wrong, in whatever words it does.
      ...[
        { ok: false, error: "conflict" },
        { ok: false },
        { error: "Something went wrong." },
        { error: { status: 500 } },
        { ok: "yes" },
      ].flatMap((answer): [readonly string[], () => Response, string][] => [
        [["group", "team", "delete", "12", "7", "--yes"], () => Response.json(answer), "without"],
        [
          ["group", "invite", "12", "--orcid", ORCID, "--yes"],
          () => Response.json(answer, { status: 201 }),
          "answered status 201 without saying that it did this",
        ],
      ]),
      // A team that the group had before is not the one that was asked for.
      [
        ["group", "team", "create", "12", "M", "--yes"],
        () => Response.json({ team }, { status: 201 }),
        "answered status 201 without saying that it did this",
      ],
      [["group", "invite", "12", "--orcid", ORCID, "--yes"], () => new Response("ok"), "without"],
    ];
    for (const [args, answer, says] of answers) {
      host.override = (_route, method) => (method === "GET" ? undefined : answer());
      const run = await runs.cli(args, [host]);
      expect(run, args.join(" ")).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(says);
      expect(run.stderr).toContain("so it is not known whether the change was made.");
      expect(run.stderr).toContain(
        args[1] === "invite"
          ? "This CLI cannot show open invitations: look on the backend before you invite this person again."
          : `--backend ${host.origin}' shows what holds now.`,
      );
    }
    expect(host.writes).toHaveLength(answers.length);
  });

  test("a change goes out once, though the connection it would have shared drops", async () => {
    const host = runs.breaking("");
    for (const args of WRITES) {
      const before = host.changes;
      const run = await runs.cli([...args, "--yes"], [host]);
      expect(host.changes - before, args.join(" ")).toBe(1);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain("so it is not known whether the change was made.");
    }
  });

  test("a refusal is one by its status, though its words break off", async () => {
    const host = runs.breaking(
      'HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"error":',
    );
    const run = await runs.cli([...(WRITES[4] ?? []), "--yes"], [host]);
    expect(run).toMatchObject({ code: 1, stdout: "" });
    expect(run.stderr).toContain("answered status 403: your account may not do this.");
  });

  test("a change that is never answered, or without an end, is given up on and claimed neither way", async () => {
    const host = runs.host();
    const silent = () => new Response(new ReadableStream({ pull: () => {} }));
    const endless = () =>
      new Response(
        new ReadableStream({
          pull: (stream) => stream.enqueue(new Uint8Array(1024 * 1024).fill(0x20)),
        }),
      );
    for (const [answer, why, env] of [
      [silent, "TimeoutError", { NEMAR_DATA_HOST_TIMEOUT_MS: "500" }],
      [endless, "the answer is longer than 16777216 bytes", {}],
    ] as const) {
      host.override = (_route, method) => (method === "GET" ? undefined : answer());
      const run = await runs.cli([...(WRITES[1] ?? []), "--yes"], [host], { env });
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toContain(
        `gave no whole answer (${why}), so it is not known whether the change was made.`,
      );
    }
    expect(host.writes).toHaveLength(2);
  });
});
