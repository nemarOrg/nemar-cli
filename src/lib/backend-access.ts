/**
 * Groups, teams and grants on a backend that declares them (ADR 0197, contract 1.1.0): which backend a
 * command asks, what it reads there, and what it changes. `nemar group` and `nemar grant` print what
 * this module returns, and nothing of them is asked for anywhere else.
 *
 * Every address is one of the descriptor's routes on the backend's own origin, and the key goes where
 * `apiKeyFor` says and nowhere else (ADR 0114). The backend decides what a person may do: this module
 * asks, and reports a refusal with the backend's own code.
 *
 * A WRITE CHANGES WHO MAY READ DATA. It is sent once and never again by itself, on a connection of its
 * own, it follows no redirect, and it counts as done only when the backend says so in an answer that the
 * contract describes. When there is no such answer and no refusal either, the stop says that nobody
 * knows, and how to find out.
 */

import {
  type BackendDescriptor,
  type BackendGrant,
  type BackendGrantList,
  type BackendGroup,
  type BackendGroupSummary,
  type BackendPath,
  type BackendRouteName,
  type BackendRouteValues,
  type BackendTeam,
  type BackendUnreadGrant,
  expandBackendRoute,
  matchesDatasetId,
  readErrorCode,
  readGrant,
  readGrantList,
  readGroup,
  readGroupList,
  readTeam,
  saysDone,
} from "../../shared/contract/backend.js";
import { retryAfterSecondsOf } from "./api/client.js";
import {
  BACKEND_ANSWER_MAX_BYTES,
  type Backend,
  BackendError,
  type UsableBackend,
  apiKeyFor,
  backendLabel,
  readFromBackend,
  requireUsable,
  resolveBackends,
  selectBackend,
} from "./backends.js";
import { BodyTooLongError, readBoundedText } from "./bounded-body.js";
import { dataHostTimeoutMs, describeError } from "./data-hosts.js";
import { recordHttpExchange } from "./debug-log.js";
import { clip } from "./terminal-text.js";

/** How long a backend may take to give its whole answer to a write. */
const WRITE_TIMEOUT_MS = 15_000;

const NAME_ONE = "--backend <name or origin> names one.";

/** The capabilities these commands need, and what a person calls them. */
const SERVED = { groups: "groups", grants: "dataset grants" } as const;
export type AccessCapability = keyof typeof SERVED;

/** `host-b (https://...)`. */
export const backendAt = (backend: Backend): string =>
  `${backendLabel(backend)} (${backend.origin})`;

/**
 * A command to run next, for a hint: with the backend that this one asked, by its origin, because the
 * number in it is another group elsewhere and a name may be two backends'.
 */
export const nextCommand = (backend: Backend, command: string): string =>
  `'${command} --backend ${backend.origin}'`;

/** The longest name that is printed whole. */
export const NAME_WIDTH = 60;

/** A name that somebody typed, cleaned and in quotes, so that it cannot pass for the words around it. */
export const quoted = (name: string): string => JSON.stringify(clip(name, NAME_WIDTH));

/** `12 ("Test lab")`, or the number alone when there is no name. */
export const named = (id: number, name: string | null | undefined): string =>
  clip(name ?? "", NAME_WIDTH) === "" ? String(id) : `${id} (${quoted(name ?? "")})`;

const theBackend = (backend: Backend): string =>
  `The backend ${backendLabel(backend)} at ${backend.origin}`;

const declares = (descriptor: BackendDescriptor, capability: AccessCapability): boolean =>
  descriptor.capabilities.includes(capability);

/**
 * The backend that a command about groups or grants asks: the one `--backend` names, else the only one
 * of the CLI's list that declares the capability. There is no default while a backend of the list could
 * not be read, the NEMAR API included, because it may serve groups too, and a group's number is another
 * group there.
 */
export async function accessBackend(
  capability: AccessCapability,
  named: string | undefined,
): Promise<UsableBackend> {
  if (named !== undefined) {
    const backend = requireUsable(await selectBackend(named));
    if (declares(backend.descriptor, capability)) return backend;
    throw new BackendError(`${theBackend(backend)} serves no ${SERVED[capability]}.`);
  }
  const backends = await resolveBackends();
  const unread = backends.flatMap(({ descriptor, refusal }) =>
    descriptor === null && refusal !== null ? [refusal.sentence.replace(/\.$/, "")] : [],
  );
  if (unread.length > 0) {
    throw new BackendError(
      `${unread.join("; ")}; so this command does not choose a backend by itself, and ${NAME_ONE}`,
      ["A group's number is another group on another backend."],
    );
  }
  const serving = backends.filter(
    ({ descriptor }) => descriptor !== null && declares(descriptor, capability),
  );
  const [only, ...others] = serving;
  if (only === undefined) {
    throw new BackendError(
      `No backend of this CLI serves ${SERVED[capability]}. Asked: ${backends.map(backendAt).join(", ")}.`,
    );
  }
  if (others.length > 0) {
    throw new BackendError(
      `${serving.length} backends serve ${SERVED[capability]}, ${serving.map(backendAt).join(", ")}; ${NAME_ONE}`,
    );
  }
  return requireUsable(only);
}

/** The address of a route for `values`: the parser made sure that a declared capability has its routes. */
function routeTo(
  backend: UsableBackend,
  route: BackendRouteName,
  values: BackendRouteValues,
): BackendPath {
  const template = backend.descriptor.routes[route];
  const path = template === undefined ? null : expandBackendRoute(template, values);
  if (path === null) throw new BackendError(`${theBackend(backend)} has no ${route} route.`);
  return path;
}

function parseAnswer(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** `not_found (status 404)`, or the status alone when the answer has no code. */
function saidBy(status: number, text: string): string {
  const code = readErrorCode(parseAnswer(text));
  return code === null ? `status ${status}` : `${code} (status ${status})`;
}

/** The stop for a refusal that is about the caller: a 401, a 403 or a 404. */
export class AccessRefusedError extends BackendError {
  constructor(
    readonly status: number,
    message: string,
    hints: readonly string[] = [],
  ) {
    super(message, hints);
  }
}

/** The stop for a refusal. `missing` is what a 404 says is not there. */
function refusal(
  backend: UsableBackend,
  answer: { status: number; text: string; retryAfterSeconds: number | undefined },
  missing: string,
): BackendError {
  const { status, text, retryAfterSeconds } = answer;
  const answered = `${theBackend(backend)} answered ${saidBy(status, text)}`;
  if (status === 401) {
    return new AccessRefusedError(status, `${answered}: it did not accept your API key.`, [
      "Run 'nemar auth login' to sign in again.",
    ]);
  }
  if (status === 403) {
    return new AccessRefusedError(status, `${answered}: your account may not do this.`);
  }
  if (status === 404) {
    const sentence = `${answered}: ${missing}, or your account may not see it.`;
    return new AccessRefusedError(status, sentence);
  }
  const later = retryAfterSeconds === undefined ? "" : `; try again in ${retryAfterSeconds} s`;
  return new BackendError(`${answered}${later}.`);
}

/** What `read` makes of a 200, or the stop. `what` is what the answer is about. */
async function readAccess<T>(
  backend: UsableBackend,
  path: BackendPath,
  what: string,
  missing: string,
  read: (answer: unknown) => T | null,
): Promise<T> {
  const answer = await readFromBackend(backend, path);
  if (answer.status !== 200) throw refusal(backend, answer, missing);
  const value = read(parseAnswer(answer.text));
  if (value !== null) return value;
  throw new BackendError(
    `${theBackend(backend)} gave an answer about ${what} that this CLI cannot read.`,
  );
}

/** A list, and whether the backend cut it short. */
export interface AccessList<T> {
  readonly entries: readonly T[];
  readonly truncated: boolean;
}

/** The groups that the signed-in person is in. */
export async function listGroups(backend: UsableBackend): Promise<AccessList<BackendGroupSummary>> {
  const path = routeTo(backend, "group_list", {});
  const list = await readAccess(backend, path, "your groups", "it has no list", readGroupList);
  return { entries: list.groups, truncated: list.truncated };
}

/** One group, with its members and its teams. */
export function fetchGroup(backend: UsableBackend, group: number): Promise<BackendGroup> {
  const path = routeTo(backend, "group_item", { group });
  return readAccess(backend, path, `group ${group}`, `it has no group ${group}`, (answer) => {
    const read = readGroup(answer);
    return read?.id === group ? read : null;
  });
}

/** One team of a group. */
export function fetchTeam(
  backend: UsableBackend,
  group: number,
  team: number,
): Promise<BackendTeam> {
  const path = routeTo(backend, "team_item", { group, team });
  const missing = `it has no team ${team} in group ${group}`;
  return readAccess(backend, path, `team ${team}`, missing, (answer) => {
    const read = readTeam(answer);
    return read?.id === team ? read : null;
  });
}

/** How a person names a team: by its number, or by its exact name. */
export type TeamReference = { readonly id: number } | { readonly name: string };

/**
 * The team of `group` that `reference` names, or a stop: a write never goes to a team by a guess. Digits
 * that are the number of one team and the name of another name neither.
 */
export function teamOf(
  backend: UsableBackend,
  group: BackendGroup,
  reference: TeamReference,
): BackendTeam {
  const where = `Group ${group.id} at ${backendAt(backend)}`;
  const hint = `${nextCommand(backend, `nemar group team list ${group.id}`)} shows its teams.`;
  if ("id" in reference) {
    const { id } = reference;
    const team = group.teams.find((one) => one.id === id);
    if (team === undefined) throw new BackendError(`${where} has no team ${id}.`, [hint]);
    const namesake = group.teams.find((one) => one !== team && one.name === String(id));
    if (namesake === undefined) return team;
    throw new BackendError(
      `In group ${group.id} at ${backendAt(backend)}, ${id} is the number of team ${named(id, team.name)} and the name of team ${namesake.id}, so it is not known which is meant.`,
      [
        `Team ${namesake.id} can be given by its number; for team ${id}, rename the other one first.`,
      ],
    );
  }
  const called = `team called ${clip(reference.name, NAME_WIDTH)}`;
  const [team, ...others] = group.teams.filter(({ name }) => name === reference.name);
  if (team === undefined) throw new BackendError(`${where} has no ${called}.`, [hint]);
  if (others.length === 0) return team;
  throw new BackendError(`${where} has more than one ${called}; give the team's number.`, [hint]);
}

/** `dataset`, or a stop when it cannot be an id of this backend, before anything is asked about it. */
export function requireDatasetId(backend: UsableBackend, dataset: string): string {
  if (matchesDatasetId(backend.descriptor, dataset)) return dataset;
  throw new BackendError(`${clip(dataset, 40)} is not a dataset id of ${backendAt(backend)}.`);
}

/** Who may do what with a dataset, by the backend's own list. */
export function listGrants(backend: UsableBackend, dataset: string): Promise<BackendGrantList> {
  const path = routeTo(backend, "grant_list", { id: requireDatasetId(backend, dataset) });
  const missing = `it has no dataset ${dataset}`;
  const about = `the grants of ${dataset}`;
  return readAccess(backend, path, about, missing, readGrantList);
}

/** Whom these commands give a dataset to. */
export interface Principal {
  readonly kind: "user" | "team";
  readonly id: number;
}

export type GivenPermission = "read" | "write";

/** Whether this CLI can give a permission, and so give it back. */
const isGivable = (permission: string): permission is GivenPermission =>
  permission === "read" || permission === "write";

/** Whether a grant has ended: it gives nothing, though a list may still have it. */
export const hasPassed = ({ expiresAt }: Pick<BackendGrant, "expiresAt">): boolean =>
  expiresAt !== null && Date.parse(expiresAt) <= Date.now();

/** Whether a grant gives what this CLI cannot give back once it is gone. */
export const isLostForGood = (grant: BackendGrant): boolean =>
  !isGivable(grant.permission) && !hasPassed(grant);

/** What a principal was given on a dataset, null for nothing, or why that could not be read. */
export type Held = { readonly grant: BackendGrant | null } | { readonly unread: BackendError };

/**
 * What a principal was given on a dataset, by the dataset's own list. That it holds the dataset is no
 * grant, and no request ends it. An entry that cannot be read matters when it is this principal's, or may
 * be, and so does what a list that was cut short leaves out. A backend that refuses the list to this
 * account throws, as it would refuse the change.
 */
export async function heldBy(
  backend: UsableBackend,
  dataset: string,
  { kind, id }: Principal,
): Promise<Held> {
  const unread = (why: string, hints: readonly string[]): Held => ({
    unread: new BackendError(
      `${why} What they have could not be read. Nothing was changed.`,
      hints,
    ),
  });
  let list: BackendGrantList;
  try {
    list = await listGrants(backend, dataset);
  } catch (error) {
    if (!(error instanceof BackendError) || error instanceof AccessRefusedError) throw error;
    return unread(error.message, error.hints);
  }
  const at = backendAt(backend);
  const elsewhere = ["Make this change on the backend itself."];
  if (list.unread.some((entry) => entry.kind === kind && entry.id === id)) {
    return unread(`${at} gave an entry for ${kind} ${id} that this CLI cannot read.`, elsewhere);
  }
  const own = list.grants.filter(
    (entry) =>
      entry.kind === kind && entry.id === id && (entry.source === null || entry.source === "grant"),
  );
  // Where there are two, what a change must not lose unsaid is the one that is lost for good, and then
  // one that still holds.
  const grant = own.find(isLostForGood) ?? own.find((entry) => !hasPassed(entry)) ?? own[0];
  if (grant !== undefined) return { grant };
  const mayBeTheirs = (entry: BackendUnreadGrant): boolean =>
    (entry.kind ?? kind) === kind && (entry.id ?? id) === id;
  if (list.unread.some(mayBeTheirs)) {
    const why = `${at} gave an entry that this CLI cannot read, and that may be for ${kind} ${id}.`;
    return unread(why, elsewhere);
  }
  if (list.truncated) {
    const why = `${at} cut the list of grants short, and what came has none for ${kind} ${id}.`;
    return unread(why, elsewhere);
  }
  return { grant: null };
}

/** A change to make on a backend. */
interface Change<T> {
  readonly method: "POST" | "PUT" | "DELETE";
  readonly path: BackendPath;
  readonly body?: Readonly<Record<string, unknown>>;
  /** What a 404 says is not there. */
  readonly missing: string;
  /** How a person finds out what holds now, for when no answer says it. */
  readonly look: string;
  /** What the answer to a change that was made holds, or null when it is not about what was asked for. */
  readonly read: (answer: unknown) => T | null;
}

/**
 * Makes one change, and returns what the backend says of it. Throws a {@link BackendError}: for a
 * refusal, which says that nothing was changed, and for anything that says neither, a broken or late
 * answer, a redirect, a server error, or a success that is about something else.
 */
async function change<T>(backend: UsableBackend, wanted: Change<T>): Promise<T> {
  const { method, path, body, missing, look, read } = wanted;
  const key = apiKeyFor(backend);
  if (key === null) {
    throw new BackendError(
      `${theBackend(backend)} is sent no API key, so nothing was asked of it.`,
    );
  }
  const unknown = (what: string): BackendError =>
    new BackendError(
      `${theBackend(backend)} ${what}, so it is not known whether the change was made.`,
      [look],
    );
  const url = `${backend.origin}${path}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${key}`,
    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
  };
  const startedAt = Date.now();
  // Neither body goes into the debug log, which people attach to public issues: they say who has what.
  const record = (status: number | null, error?: string): void =>
    recordHttpExchange({
      method,
      url,
      status,
      durationMs: Date.now() - startedAt,
      requestHeaders: headers,
      ...(error === undefined ? {} : { error }),
    });
  let status: number | null = null;
  let text: string;
  let retryAfterSeconds: number | undefined;
  try {
    const response = await fetch(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      // Bun sends a PUT or a DELETE again when a connection it reused drops before the answer, and the
      // second one can meet what the first one did.
      keepalive: false,
      signal: AbortSignal.timeout(dataHostTimeoutMs(WRITE_TIMEOUT_MS)),
    });
    status = response.status;
    retryAfterSeconds = retryAfterSecondsOf(response);
    text = await readBoundedText(response, BACKEND_ANSWER_MAX_BYTES);
    record(status);
  } catch (error) {
    const why = error instanceof BodyTooLongError ? error.message : describeError(error);
    record(status, why);
    // A refusal is one by its status, whatever became of its words.
    if (status !== null && isRefusal(status)) {
      throw refusal(backend, { status, text: "", retryAfterSeconds }, missing);
    }
    throw unknown(`gave no whole answer (${why})`);
  }
  if (isRefusal(status)) throw refusal(backend, { status, text, retryAfterSeconds }, missing);
  if (status !== 200 && status !== 201) throw unknown(`answered ${saidBy(status, text)}`);
  const answer = parseAnswer(text);
  const made = saysDone(answer) ? read(answer) : null;
  if (made === null) throw unknown(`answered status ${status} without saying that it did this`);
  return made;
}

const isRefusal = (status: number): boolean => status >= 400 && status < 500;

/** The hint for a change that nobody knows the outcome of, where a command can show it. */
const showsNow = (backend: Backend, command: string): string =>
  `${nextCommand(backend, command)} shows what holds now.`;

export type InvitedRole = "member" | "admin";

/** Invites the person with an ORCID iD to a group. They are a member once they accept. */
export async function invite(
  backend: UsableBackend,
  group: number,
  orcid: string,
  role: InvitedRole,
): Promise<void> {
  await change(backend, {
    method: "POST",
    path: routeTo(backend, "group_invitations", { group }),
    body: { target: { kind: "orcid", id: orcid }, role },
    missing: `it has no group ${group}`,
    look: "This CLI cannot show open invitations: look on the backend before you invite this person again.",
    read: () => true,
  });
}

/** Makes a team of a group, with nobody in it. The answer must name one that the group did not have. */
export function createTeam(
  backend: UsableBackend,
  { id: group, teams }: Pick<BackendGroup, "id" | "teams">,
  name: string,
): Promise<BackendTeam> {
  return change(backend, {
    method: "POST",
    path: routeTo(backend, "group_teams", { group }),
    body: { name },
    missing: `it has no group ${group}`,
    look: showsNow(backend, `nemar group team list ${group}`),
    read: (answer) => {
      const made = readTeam(answer);
      return made !== null && teams.every(({ id }) => id !== made.id) ? made : null;
    },
  });
}

/** Ends a team, with its memberships and what it was given. */
export async function deleteTeam(
  backend: UsableBackend,
  group: number,
  team: number,
): Promise<void> {
  await change(backend, {
    method: "DELETE",
    path: routeTo(backend, "team_item", { group, team }),
    missing: `it has no team ${team} in group ${group}`,
    look: showsNow(backend, `nemar group team list ${group}`),
    read: () => true,
  });
}

/** Puts a person in a team, or takes them out, and returns the team as the backend says it then is. */
export function setTeamMember(
  backend: UsableBackend,
  where: { readonly group: number; readonly team: number; readonly user: number },
  isIn: boolean,
): Promise<BackendTeam> {
  const { group, team, user } = where;
  return change(backend, {
    method: isIn ? "PUT" : "DELETE",
    path: routeTo(backend, "team_member", where),
    missing: isIn
      ? `it has no team ${team} in group ${group}, or the group has no user ${user}`
      : `it has no team ${team} in group ${group}, or the team has no user ${user}`,
    look: showsNow(backend, `nemar group team show ${group} ${team}`),
    read: (answer) => {
      const now = readTeam(answer);
      return now?.id === team && now.memberIds.includes(user) === isIn ? now : null;
    },
  });
}

/**
 * Gives a principal a permission on a dataset until `expiresAt`, or with no end, in place of whatever it
 * was given before. The answer must say exactly that, or the change does not count as made.
 */
export function giveGrant(
  backend: UsableBackend,
  dataset: string,
  principal: Principal,
  permission: GivenPermission,
  expiresAt: string | null,
): Promise<BackendGrant> {
  const { kind, id } = principal;
  return change(backend, {
    method: "PUT",
    path: routeTo(backend, "grant_list", { id: dataset }),
    body: {
      principal: { kind, id },
      permission,
      ...(expiresAt === null ? {} : { expiresAt }),
    },
    missing: `it has no dataset ${dataset}, or no ${kind} ${id} that you may give it to`,
    look: showsNow(backend, `nemar grant list ${dataset}`),
    read: (answer) => {
      const now = readGrant(answer);
      const isAsAsked =
        now?.kind === kind &&
        now.id === id &&
        now.permission === permission &&
        now.expiresAt === expiresAt;
      return isAsAsked ? now : null;
    },
  });
}

/** Ends what a principal was given on a dataset. */
export async function revokeGrant(
  backend: UsableBackend,
  dataset: string,
  principal: Principal,
): Promise<void> {
  const { kind, id } = principal;
  await change(backend, {
    method: "DELETE",
    path: routeTo(backend, "grant_item", { id: dataset, kind, principal: id }),
    missing: `it has no dataset ${dataset}, or the dataset has no grant for ${kind} ${id}`,
    look: showsNow(backend, `nemar grant list ${dataset}`),
    read: () => true,
  });
}
