/**
 * A loopback stand-in for a backend that serves groups and grants (contract 1.1.0), under the neutral
 * name `host-b`, and the runner of the CLI against it. An outside service here: it answers as such a
 * backend's own routes do, with the fields the contract does not name beside those it does, it keeps
 * what is written to it, and it refuses what the account may not do. It serves the routes at whatever
 * paths its descriptor gives them, so a test can move them. `test/group-cli.test.ts` runs the contract's
 * conformance suite against it, which is what makes it a fair one.
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Server, TCPSocketListener } from "bun";
import {
  BACKEND_DESCRIPTOR_PATH,
  type BackendPath,
  type BackendRouteName,
} from "../../shared/contract/backend";
import {
  type DescriptorAnswer,
  NemarApiStandin,
  answerDescriptor,
  hostDescriptor,
} from "./backend-standins";
import { startEgressSpy } from "./egress-spy";
import { cliBaseEnv, fakeApiKey, makeConfigDir } from "./nemar-account";

const CLI = `${import.meta.dir}/../../src/index.ts`;

/** Where the group and grant routes are, unless a test moves them. */
export const ACCESS_ROUTES = {
  group_list: "/api/groups",
  group_item: "/api/groups/{group}",
  group_invitations: "/api/groups/{group}/invitations",
  group_teams: "/api/groups/{group}/teams",
  team_item: "/api/groups/{group}/teams/{team}",
  team_member: "/api/groups/{group}/teams/{team}/members/{user}",
  grant_list: "/api/datasets/{id}/grants",
  grant_item: "/api/datasets/{id}/grants/{kind}/{principal}",
} as const satisfies Partial<Record<BackendRouteName, BackendPath>>;
export type AccessRoute = keyof typeof ACCESS_ROUTES;

/** What `host-b` says of itself when it serves groups and grants, at `routes`, and nothing else. */
export const accessDescriptor = (
  routes: Partial<Record<AccessRoute, string>> = ACCESS_ROUTES,
  parts: Record<string, unknown> = {},
): Record<string, unknown> =>
  hostDescriptor({ capabilities: ["groups", "grants"], routes, ...parts });

export interface SeenAccess {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  /** The parsed body, or undefined when there was none. */
  readonly body: unknown;
}

interface Team {
  readonly id: number;
  name: string;
  readonly memberIds: number[];
}
interface Grant {
  /** Where it comes from; only a `grant` is one that a request gave, and that a request ends. */
  readonly source: "holder" | "grant" | "group-wide";
  readonly principal: { readonly kind: string; readonly id: number };
  readonly permission: string;
  readonly expiresAt?: string | null;
}

/** The dataset whose grants it keeps, and an id of its form that it does not hold. */
export const DATASET = "hb000001";
export const NO_DATASET = "hb099900";

/** The group, its people and its teams, as they are when a test starts. */
export const GROUP = 12;
export const SECOND_GROUP = 14;
const PEOPLE = [
  { userId: 3, role: "owner", name: "Ana Example" },
  { userId: 41, role: "admin", name: null },
  { userId: 42, role: "member", name: "Bo Example" },
];

/** What a backend's own answers hold beside what the contract names, which a client must leave alone. */
const OTHERS = { since: "2026-12-01T00:00:00Z", by: 41 };

const refuse = (status: number, error: string): Response =>
  Response.json({ ok: false, error }, { status });

type Values = Readonly<Record<string, string | undefined>>;

/** What `path` holds for each placeholder of a template, or null when it is another route's. */
function valuesIn(template: string, path: string): Values | null {
  const pattern = template.replace(/\{([a-z]+)\}/g, (_, name) => `(?<${name}>[^/]+)`);
  const found = new RegExp(`^${pattern}$`).exec(path);
  return found === null ? null : { ...found.groups };
}

export class GroupHostStandin {
  readonly seen: SeenAccess[] = [];
  readonly origin: string;
  readonly teams: Team[] = [
    { id: 7, name: "Analysts", memberIds: [42] },
    { id: 8, name: "Recording", memberIds: [] },
  ];
  grants: Grant[] = [
    { source: "holder", principal: { kind: "group", id: GROUP }, permission: "admin" },
    {
      source: "grant",
      principal: { kind: "user", id: 77 },
      permission: "read",
      expiresAt: "2026-01-31T23:59:59Z",
    },
    {
      source: "grant",
      principal: { kind: "team", id: 7 },
      permission: "write",
      expiresAt: null,
    },
  ];
  groupName = "Test lab";
  /** Whether the account is in {@link SECOND_GROUP} too, which has no team. */
  isInSecond = false;
  /** Answers in the place of a route; undefined lets the route answer. */
  override: ((route: AccessRoute, method: string) => Response | undefined) | undefined;
  private readonly server: Server<undefined>;

  constructor(
    private readonly keys: { readonly admin: string; readonly outsider?: string },
    readonly descriptor: DescriptorAnswer = accessDescriptor(),
  ) {
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => this.answer(request),
    });
    this.origin = `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }

  /** What it was asked, but for its descriptor. */
  get asked(): SeenAccess[] {
    return this.seen.filter(({ path }) => path !== BACKEND_DESCRIPTOR_PATH);
  }

  /** What it was asked to change. */
  get writes(): SeenAccess[] {
    return this.asked.filter(({ method }) => method !== "GET" && method !== "HEAD");
  }

  private async answer(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const authorization = request.headers.get("Authorization");
    const text = await request.text();
    // A body that does not say that it is JSON is not read as JSON, as many a server has it.
    const isJson = request.headers.get("Content-Type") === "application/json";
    const body = text === "" ? undefined : isJson ? JSON.parse(text) : text;
    this.seen.push({ method: request.method, path: pathname, authorization, body });
    if (pathname === BACKEND_DESCRIPTOR_PATH) return answerDescriptor(this.descriptor);

    const { routes } = this.descriptor as { routes: Partial<Record<AccessRoute, string>> };
    for (const [route, template] of Object.entries(routes) as [AccessRoute, string][]) {
      const values = valuesIn(template, pathname);
      if (values === null) continue;
      if (typeof body === "string") return refuse(415, "unsupported_media_type");
      const instead = this.override?.(route, request.method);
      if (instead !== undefined) return instead;
      if (authorization === `Bearer ${this.keys.admin}`) {
        const method = request.method === "HEAD" ? "GET" : request.method;
        return this.route(`${method} ${route}`, values, body);
      }
      const isOutsider =
        this.keys.outsider !== undefined && authorization === `Bearer ${this.keys.outsider}`;
      if (!isOutsider) return refuse(401, "unauthenticated");
      return route === "group_list"
        ? Response.json({ ok: true, groups: [], truncated: false })
        : refuse(404, "not_found");
    }
    return refuse(404, "not_found");
  }

  private route(route: string, values: Values, body: unknown): Response {
    const ok = (parts: Record<string, unknown>, status = 200) =>
      Response.json({ ok: true, ...parts }, { status });
    if (route === "GET group_list") {
      const group = { id: GROUP, name: this.groupName, more: OTHERS };
      const second = { id: SECOND_GROUP, name: "Second lab", role: "member" };
      const groups = [{ ...group, role: "admin" }, ...(this.isInSecond ? [second] : [])];
      return ok({ groups, truncated: false });
    }
    if (route.endsWith("grant_list") || route.endsWith("grant_item")) {
      return this.grantRoute(route, values, body, ok);
    }
    if (this.isInSecond && values.group === String(SECOND_GROUP) && route === "GET group_item") {
      const members = [{ userId: 41, role: "member" }];
      return ok({ group: { id: SECOND_GROUP, name: "Second lab" }, members, teams: [] });
    }
    if (values.group !== String(GROUP)) return refuse(404, "not_found");
    const team = this.teams.find(({ id }) => String(id) === values.team);
    const wire = (one: Team) => ({ ...one, more: OTHERS });
    switch (route) {
      case "GET group_item":
        return ok({
          group: { id: GROUP, name: this.groupName, more: OTHERS },
          members: PEOPLE.map(({ userId, role, name }) => ({
            userId,
            role,
            ...(name === null ? {} : { account: { name, more: OTHERS } }),
          })),
          more: OTHERS,
          teams: this.teams.map(wire),
        });
      case "POST group_invitations": {
        const { target, role } = body as { target: unknown; role: unknown };
        const invitation = { id: 5, target, role };
        return ok({ invitation }, 201);
      }
      case "POST group_teams": {
        const { name } = body as { name: string };
        if (this.teams.some((one) => one.name.toLowerCase() === name.toLowerCase())) {
          return refuse(409, "conflict");
        }
        const made = { id: 9, name, memberIds: [] };
        this.teams.push(made);
        return ok({ team: wire(made) }, 201);
      }
    }
    if (team === undefined) return refuse(404, "not_found");
    const user = Number(values.user);
    switch (route) {
      case "GET team_item":
        return ok({ team: wire(team), more: OTHERS });
      case "DELETE team_item":
        this.teams.splice(this.teams.indexOf(team), 1);
        return ok({});
      case "PUT team_member":
        if (!PEOPLE.some(({ userId }) => userId === user)) return refuse(404, "not_found");
        if (team.memberIds.includes(user)) return ok({ team: wire(team) });
        team.memberIds.push(user);
        return ok({ team: wire(team) }, 201);
      case "DELETE team_member":
        if (!team.memberIds.includes(user)) return refuse(404, "not_found");
        team.memberIds.splice(team.memberIds.indexOf(user), 1);
        return ok({ team: wire(team) });
    }
    return refuse(405, "method_not_allowed");
  }

  private grantRoute(
    route: string,
    { id: dataset, kind = "", principal }: Values,
    body: unknown,
    ok: (parts: Record<string, unknown>, status?: number) => Response,
  ): Response {
    if (dataset !== DATASET) return refuse(404, "not_found");
    const without = (whose: { kind: string; id: number }) =>
      this.grants.filter(
        ({ source, principal }) =>
          source !== "grant" || principal.kind !== whose.kind || principal.id !== whose.id,
      );
    if (route === "GET grant_list") return ok({ dataset, entries: this.grants, truncated: false });
    if (route === "PUT grant_list") {
      const { expiresAt = null, ...given } = body as Omit<Grant, "source">;
      const rest = without(given.principal);
      const isNew = rest.length === this.grants.length;
      const grant = { ...given, expiresAt };
      this.grants = [...rest, { source: "grant", ...grant }];
      return ok({ grant: { ...grant, more: OTHERS } }, isNew ? 201 : 200);
    }
    if (route !== "DELETE grant_item") return refuse(405, "method_not_allowed");
    const rest = without({ kind, id: Number(principal) });
    if (rest.length === this.grants.length) return refuse(404, "not_found");
    this.grants = rest;
    return ok({});
  }
}

/**
 * A host that speaks HTTP by hand in front of a stand-in, so that a connection can break in the middle of
 * a change. A read is answered as `behind` answers it, on a connection that stays open; at anything else
 * it writes `answer`, which may be nothing or the start of one, and hangs up. It counts the changes that
 * reached it, which a client that sends one again by itself does not know of.
 */
export class BreakingHost {
  readonly origin: string;
  changes = 0;
  private readonly server: TCPSocketListener<{ received: string }>;

  constructor(behind: GroupHostStandin, answer: string) {
    this.server = Bun.listen<{ received: string }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          socket.data = { received: "" };
        },
        data: async (socket, chunk) => {
          socket.data.received += chunk.toString("latin1");
          const [head = "", body] = socket.data.received.split("\r\n\r\n");
          const length = Number(/^content-length: (\d+)/im.exec(head)?.[1] ?? 0);
          if (body === undefined || body.length < length) return;
          socket.data.received = "";
          const [method, path] = head.split(" ");
          if (method !== "GET") {
            this.changes += 1;
            socket.end(answer);
            return;
          }
          const authorization = /^authorization: (.+)$/im.exec(head)?.[1];
          const read = await fetch(`${behind.origin}${path}`, {
            headers: authorization === undefined ? {} : { Authorization: authorization },
          });
          const text = await read.text();
          socket.write(
            `HTTP/1.1 ${read.status} OK\r\nContent-Type: application/json\r\nContent-Length: ${text.length}\r\nConnection: keep-alive\r\n\r\n${text}`,
          );
        },
      },
    });
    this.origin = `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }
}

export interface CliRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

/** What a run may be given beside its arguments and the hosts on its list. */
interface RunOptions {
  readonly signedOut?: boolean;
  readonly env?: Record<string, string>;
}

/**
 * The CLI run as a child process for one test file: a stored account, a NEMAR API that describes itself
 * as the Worker does, and a proxy that records anything asked of a host outside this machine.
 */
export class AccessRuns {
  readonly key = fakeApiKey();
  readonly api = new NemarApiStandin();
  private readonly spy = startEgressSpy();
  private readonly signedIn = makeConfigDir(this.key, this.api.origin);
  private readonly signedOut = makeConfigDir(null, this.api.origin);
  private readonly hosts: { stop(): void }[] = [];

  /** A host that serves groups and grants to the stored account; `null` for one with no descriptor. */
  host(descriptor: DescriptorAnswer = accessDescriptor()): GroupHostStandin {
    const host = new GroupHostStandin({ admin: this.key }, descriptor);
    this.hosts.push(host);
    return host;
  }

  /** A host whose connection breaks at every change, after it has written `answer`. */
  breaking(answer: string): BreakingHost {
    const host = new BreakingHost(this.host(), answer);
    this.hosts.push(host);
    return host;
  }

  /** Puts everything back between two tests. */
  reset(): void {
    this.api.descriptor = undefined;
    this.api.seen.length = 0;
    for (const host of this.hosts.splice(0)) host.stop();
  }

  /** The debug log of the last run that wrote one (`NEMAR_DEBUG=1`). */
  debugLog(): string {
    const logs = join(this.signedIn, "logs");
    return readFileSync(join(logs, readdirSync(logs).sort().at(-1) ?? ""), "utf8");
  }

  /** Stops the servers, and returns what was asked of a host outside this machine. */
  stop(): readonly string[] {
    this.reset();
    this.api.stop();
    this.spy.stop();
    for (const dir of [this.signedIn, this.signedOut])
      rmSync(dir, { recursive: true, force: true });
    return this.spy.seen;
  }

  private env(hosts: readonly { origin: string }[], options: RunOptions): Record<string, string> {
    return {
      ...cliBaseEnv(),
      ...this.spy.env,
      NEMAR_CONFIG_DIR: options.signedOut === true ? this.signedOut : this.signedIn,
      NEMAR_DATA_HOSTS: hosts.map(({ origin }) => origin).join(","),
      NEMAR_DATA_HOSTS_ONLY: "1",
      NEMAR_NO_UPDATE_CHECK: "1",
      FORCE_COLOR: "0",
      ...options.env,
    };
  }

  /** One run with no terminal. */
  async cli(
    args: readonly string[],
    hosts: readonly { origin: string }[],
    options: RunOptions = {},
  ): Promise<CliRun> {
    const proc = Bun.spawn([process.execPath, "run", CLI, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: this.env(hosts, options),
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { stdout, stderr, code: await proc.exited };
  }

  /**
   * One run on a pseudo-terminal, where the CLI asks before it changes anything: types `answer` once
   * the screen shows `(y/N)`. Returns what the screen showed.
   */
  async onTerminal(
    args: readonly string[],
    hosts: readonly { origin: string }[],
    answer: "y" | "n",
    /** What happens elsewhere while the question stands. */
    meanwhile: () => void = () => {},
  ): Promise<{ readonly screen: string; readonly code: number }> {
    const decoder = new TextDecoder();
    let screen = "";
    let isAnswered = false;
    const proc = Bun.spawn([process.execPath, "run", CLI, ...args], {
      env: { ...this.env(hosts, {}), TERM: "xterm-256color" },
      terminal: {
        cols: 400,
        rows: 50,
        data(terminal, chunk) {
          screen += decoder.decode(chunk, { stream: true });
          if (isAnswered || !screen.includes("(y/N)")) return;
          isAnswered = true;
          meanwhile();
          terminal.write(`${answer}\r`);
        },
      },
    });
    const hung = setTimeout(() => proc.kill(), 30_000);
    const code = await proc.exited;
    clearTimeout(hung);
    return { screen, code };
  }
}
