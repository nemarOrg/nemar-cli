/**
 * `nemar grant`: who may read or write a dataset on a backend that serves grants (ADR 0197, contract
 * 1.1.0). It shares its confirmation, its choice of a backend and its tables with `nemar group`; what is
 * asked and what counts as done are `src/lib/backend-access.ts`'s.
 *
 * `list` shows every entry the backend gives, those that this CLI cannot change included: a list that
 * left one out would say that fewer people have the dataset than do. `add` and `revoke` read that list
 * first, and say what the change takes away: it is gone once they are done, and `admin` this CLI cannot
 * even give back, so that takes a word of its own. They read it again after the answer to the question,
 * which was about what it said before. When it cannot be read, nothing is given in the place of what
 * nobody saw; but access can be ended all the same, with that word, because a list that is broken must
 * not keep a dataset open.
 */

import chalk from "chalk";
import { Command, InvalidArgumentError, Option } from "commander";
import {
  BACKEND_GRANT_SOURCES,
  type BackendGrant,
  type BackendUnreadGrant,
} from "../../shared/contract/backend.js";
import {
  AccessRefusedError,
  type GivenPermission,
  type Principal,
  type TeamReference,
  backendAt,
  fetchGroup,
  giveGrant,
  hasPassed,
  heldBy,
  isLostForGood,
  listGrants,
  named,
  nextCommand,
  requireDatasetId,
  revokeGrant,
  teamOf,
} from "../lib/backend-access.js";
import { BackendError, type UsableBackend } from "../lib/backends.js";
import { YES_DESCRIPTION, YES_OPTION } from "../lib/confirm.js";
import { writeUntrustedJson } from "../lib/json-output.js";
import {
  type ReadOptions,
  type WriteOptions,
  backendOption,
  isConfirmed,
  parseGroup,
  parseTeam,
  parseUser,
  printRows,
  reportCutShort,
  reportNotWhole,
  sayBackend,
  withBackend,
  withBackendToChange,
} from "./group.js";

interface TeamOfGroup {
  readonly group: number;
  readonly team: TeamReference;
}

/** A team by its number alone, with no group to look it up in. */
interface TeamByNumber {
  readonly group?: undefined;
  readonly team: { readonly id: number };
}

interface PrincipalOptions {
  user?: number;
  team?: TeamOfGroup | TeamByNumber;
  dropAdmin?: boolean;
}

/** `<group>/<team>`: one slash, so a team whose name has one is given by its number. */
function parseTeamOfGroup(text: string): TeamOfGroup {
  const [group, team, ...more] = text.split("/");
  if (group === undefined || team === undefined || more.length > 0) {
    throw new InvalidArgumentError("a team is given as <group>/<team>, for example 12/7.");
  }
  return { group: parseGroup(group), team: parseTeam(team) };
}

/** The same, or a team's number alone, which is all that an entry of a dataset's grants says of it. */
function parseTeamToRevoke(text: string): TeamOfGroup | TeamByNumber {
  if (text.includes("/")) return parseTeamOfGroup(text);
  const team = parseTeam(text);
  if ("id" in team) return { team };
  throw new InvalidArgumentError("a team is given by its number, or as <group>/<team>.");
}

/**
 * The last second of what `--until` says, in UTC: a day includes itself, and a time is taken as it is. A
 * day or a time that does not exist, or that has passed, is refused.
 */
function parseUntil(text: string): string {
  const time = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text) ? `${text}T23:59:59Z` : text;
  const at = new Date(time);
  const exists =
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(time) &&
    !Number.isNaN(at.getTime()) &&
    at.toISOString() === time.replace("Z", ".000Z");
  if (!exists) {
    throw new InvalidArgumentError("a day is written as 2027-01-31, or as 2027-01-31T12:00:00Z.");
  }
  if (at.getTime() <= Date.now()) throw new InvalidArgumentError("that time has passed.");
  return time;
}

const userOption = (): Option =>
  new Option("--user <user>", "A person, by the number that 'nemar group show' lists")
    .argParser(parseUser)
    .conflicts("team");
const teamOption = (): Option =>
  new Option("--team <group>/<team>", "A team, by its group's number and its number or name")
    .argParser(parseTeamOfGroup)
    .conflicts("user");
const teamToRevokeOption = (): Option =>
  new Option("--team <team>", "A team, by its number in 'nemar grant list', or as <group>/<team>")
    .argParser(parseTeamToRevoke)
    .conflicts("user");
const DROP_ADMIN = "Go on though they lose admin, which this CLI cannot give back";
const dropAdminOption = (): Option => new Option("--drop-admin", DROP_ADMIN);
const dropUnreadOption = (): Option =>
  new Option("--drop-admin", `${DROP_ADMIN}, or though what they have cannot be read`);

/** Refuses a command that names nobody, before its action asks a backend anything. */
function requirePrincipal({ user, team }: PrincipalOptions, command: Command): void {
  if (user === undefined && team === undefined) {
    command.error("error: one of --user and --team is required");
  }
}

/** Whom a grant is for, and what the question and the result call them. */
type Whom = Principal & { readonly text: string };

/**
 * Whom the options name, and what they are called. A team of a group is looked up in it first: a grant
 * names a team by its number alone, so a wrong group would otherwise go unnoticed. A number alone is asked
 * of no group, because who keeps a dataset need not be in the team's; `instead` is what a stop says of
 * that, when the group cannot be read.
 */
async function principalOf(
  backend: UsableBackend,
  { user, team }: PrincipalOptions,
  instead: readonly string[] = [],
): Promise<Whom> {
  if (team === undefined) {
    if (user === undefined) throw new BackendError("Neither a user nor a team was named.");
    return { kind: "user", id: user, text: `user ${user}` };
  }
  if (team.group === undefined) {
    const { id } = team.team;
    return { kind: "team", id, text: `team ${id}` };
  }
  if (!backend.descriptor.capabilities.includes("groups")) {
    const sentence = `${backendAt(backend)} serves no groups, so it has no team to name.`;
    throw new BackendError(sentence, instead);
  }
  const group = await fetchGroup(backend, team.group).catch((error: unknown) => {
    // A key that is not accepted ends nothing by a number either.
    const isKey = error instanceof AccessRefusedError && error.status === 401;
    if (!(error instanceof BackendError) || isKey) throw error;
    throw new BackendError(error.message, [...error.hints, ...instead]);
  });
  const { id, name } = teamOf(backend, group, team.team);
  const text = `team ${named(id, name)} of group ${named(group.id, group.name)}`;
  return { kind: "team", id, text };
}

const passedText = (end: string): string =>
  hasPassed({ expiresAt: end }) ? `${end} (passed)` : end;
const endText = (end: string | null): string =>
  end === null ? "no end" : `until ${passedText(end)}`;
const heldText = (grant: BackendGrant | null): string =>
  grant === null ? "no grant" : `${grant.permission}, ${endText(grant.expiresAt)}`;

/** What a change is about: whom, on which dataset, and where. */
interface Target {
  readonly backend: UsableBackend;
  readonly dataset: string;
  readonly whom: Whom;
  /** `on hb000001 at host-b (https://host-b.example)`. */
  readonly on: string;
}

const targetOf = (backend: UsableBackend, dataset: string, whom: Whom): Target => ({
  backend,
  dataset,
  whom,
  on: `on ${dataset} at ${backendAt(backend)}`,
});

/** Stops a change that would take away what this CLI cannot give back, unless that was asked for. */
function requireGivable(
  grant: BackendGrant,
  { whom, on }: Target,
  { dropAdmin }: PrincipalOptions,
): void {
  if (!isLostForGood(grant) || dropAdmin === true) return;
  throw new BackendError(
    `${whom.text} has ${grant.permission} ${on}, ${endText(grant.expiresAt)}, and this CLI cannot give that back. Nothing was changed.`,
    ["--drop-admin goes on, and they lose it."],
  );
}

/** What they have before something takes its place, or null for nothing; a stop when nobody can say. */
async function grantToReplace(
  target: Target,
  options: PrincipalOptions,
): Promise<BackendGrant | null> {
  const held = await heldBy(target.backend, target.dataset, target.whom);
  if ("unread" in held) throw held.unread;
  if (held.grant !== null) requireGivable(held.grant, target, options);
  return held.grant;
}

/** What they have before it ends: there must be something, or the word for ending what nobody can see. */
async function grantToEnd(
  target: Target,
  options: PrincipalOptions,
): Promise<BackendGrant | "unread"> {
  const { backend, dataset, whom } = target;
  const held = await heldBy(backend, dataset, whom);
  if ("unread" in held) {
    if (options.dropAdmin === true) return "unread";
    throw new BackendError(held.unread.message, [
      "--drop-admin ends it all the same, admin included, which this CLI cannot give back.",
    ]);
  }
  if (held.grant === null) {
    throw new BackendError(
      `${dataset} at ${backendAt(backend)} has no grant for ${whom.text}. Nothing was changed.`,
      [`${nextCommand(backend, `nemar grant list ${dataset}`)} shows every entry.`],
    );
  }
  requireGivable(held.grant, target, options);
  return held.grant;
}

/** Stops when what they have is not what the question said: the answer to it was about that. */
function requireAsAsked(
  { whom, on }: Target,
  asked: BackendGrant | null,
  now: BackendGrant | null,
): void {
  if (asked?.permission === now?.permission && asked?.expiresAt === now?.expiresAt) return;
  throw new BackendError(
    `${whom.text} has ${heldText(now)}${now === null ? "" : ","} ${on} now, and the question said ${heldText(asked)}. Nothing was changed.`,
    ["Run the command again to decide on what they have now."],
  );
}

export const grantCommand = new Command("grant")
  .description("Who may read or write a dataset, on a backend that serves grants")
  .addHelpText(
    "after",
    `
Description:
  A grant gives one person or one team a permission on one dataset, with an end
  or without one. The backend decides who may see and change the grants of a
  dataset. For the collaborators of a dataset on NEMAR itself, see
  'nemar dataset collaborators'.

Examples:
  $ nemar grant list hb000001
  $ nemar grant add hb000001 --user 42 --permission read --until 2027-01-31
  $ nemar grant add hb000001 --team 12/7 --permission write
  $ nemar grant revoke hb000001 --user 42`,
  );

const SOURCES: readonly string[] = BACKEND_GRANT_SOURCES;
const GROUP_NOTE =
  "A group whose source is holder has it for its owners and admins; one whose source is grant or group-wide, for everybody in it.";
const NO_SOURCE_NOTE =
  "An entry for a group with no source does not say which of its people it is for.";

/** Says that entries are missing from what is shown, and for whom, and makes the exit code 1. */
function reportUnread(unread: readonly BackendUnreadGrant[], backend: UsableBackend): void {
  const whose = unread.map(({ kind, id }) =>
    kind === null || id === null ? "somebody it does not name" : `${kind} ${id}`,
  );
  const [first = "", ...others] = [...new Set(whose)];
  const last = others.pop();
  const all = last === undefined ? first : `${[first, ...others].join(", ")} and for ${last}`;
  const count = `${unread.length} ${unread.length === 1 ? "entry" : "entries"}`;
  reportNotWhole(`${backendAt(backend)} gave ${count} that this CLI cannot read, for ${all}.`);
}

grantCommand
  .command("list")
  .description("List who may do what with a dataset")
  .argument("<dataset>", "Dataset ID (e.g., hb000001)")
  .addOption(backendOption())
  .option("--json", "Print the list as JSON")
  .addHelpText(
    "after",
    `
Description:
  Every entry that the backend lists, one row each. A person can have a dataset
  through more than one of them. SOURCE says where an entry comes from: the
  holder of the dataset, a grant on it, or what a group gives everybody in it
  on all its datasets (group-wide). An entry whose end has passed gives
  nothing.

  'nemar grant' changes the grants of a person or of a team alone. It gives
  read and write, and ends any of them; admin it cannot give back, so it takes
  that away only with --drop-admin.`,
  )
  .action((dataset: string, options: ReadOptions) =>
    withBackend("grants", options, async (backend) => {
      const { grants: entries, unread, truncated } = await listGrants(backend, dataset);
      if (options.json) await writeUntrustedJson(entries, 2);
      else {
        sayBackend(backend);
        if (entries.length > 0) {
          printRows(
            ["KIND", "NUMBER", "PERMISSION", "SOURCE", "UNTIL"],
            entries.map(({ kind, id, permission, source, expiresAt }) => [
              kind,
              String(id),
              permission,
              source ?? "-",
              expiresAt === null ? "no end" : passedText(expiresAt),
            ]),
          );
        } else if (unread.length === 0) console.log(`${dataset} has no grants.`);
      }
      const ofGroups = entries.flatMap(({ kind, source }) => (kind === "group" ? [source] : []));
      if (!options.json) {
        if (ofGroups.some((source) => SOURCES.includes(source ?? ""))) {
          console.error(chalk.dim(GROUP_NOTE));
        }
        if (ofGroups.includes(null)) console.error(chalk.dim(NO_SOURCE_NOTE));
      }
      if (unread.length > 0) reportUnread(unread, backend);
      if (truncated) reportCutShort("grants", backend);
    }),
  );

grantCommand
  .command("add")
  .description("Give a person or a team a permission on a dataset")
  .argument("<dataset>", "Dataset ID (e.g., hb000001)")
  .addOption(userOption())
  .addOption(teamOption())
  .addOption(
    new Option("--permission <permission>", "What they may do with the dataset")
      .choices(["read", "write"])
      .makeOptionMandatory(),
  )
  .addOption(
    new Option("--until <date>", "The last day of it, in UTC (default: no end)").argParser(
      parseUntil,
    ),
  )
  .addOption(dropAdminOption())
  .addOption(backendOption())
  .option(YES_OPTION, YES_DESCRIPTION)
  .addHelpText(
    "after",
    `
Description:
  It takes the place of what the same person or team was given on the dataset
  before, the end included: without --until, there is no end. What that was is
  read first, and said; if it cannot be read, nothing is given.

Examples:
  $ nemar grant add hb000001 --user 42 --permission read --until 2027-01-31
  $ nemar grant add hb000001 --team 12/Analysts --permission write`,
  )
  .action(
    (
      dataset: string,
      options: WriteOptions & PrincipalOptions & { permission: GivenPermission; until?: string },
      command: Command,
    ) => {
      requirePrincipal(options, command);
      return withBackendToChange("grants", options, async (backend) => {
        const { permission, until = null } = options;
        requireDatasetId(backend, dataset);
        const principal = await principalOf(backend, options);
        const target = targetOf(backend, dataset, principal);
        const present = await grantToReplace(target, options);
        const given = `${principal.text} ${permission} ${target.on}, ${endText(until)}`;
        const now =
          present === null
            ? "They have no grant on it now."
            : `It takes the place of ${heldText(present)}.`;
        if (!(await isConfirmed(`Give ${given}? ${now}`, options))) return;
        if (!options.yes) requireAsAsked(target, present, await grantToReplace(target, options));
        await giveGrant(backend, dataset, principal, permission, until);
        const before =
          present === null ? "had no grant on it when read" : `was ${heldText(present)}, when read`;
        console.log(`Gave ${given} (${before}).`);
      });
    },
  );

grantCommand
  .command("revoke")
  .description("End what a person or a team was given on a dataset")
  .argument("<dataset>", "Dataset ID (e.g., hb000001)")
  .addOption(userOption())
  .addOption(teamToRevokeOption())
  .addOption(dropUnreadOption())
  .addOption(backendOption())
  .option(YES_OPTION, YES_DESCRIPTION)
  .addHelpText(
    "after",
    `
Description:
  Ends one entry of 'nemar grant list' whose source is a grant, and one that is
  there. A person may still have the dataset through another entry, a team or
  a group. If the list cannot be read, only --drop-admin ends what they have.

Examples:
  $ nemar grant revoke hb000001 --user 42
  $ nemar grant revoke hb000001 --team 7
  $ nemar grant revoke hb000001 --team 12/Analysts --yes`,
  )
  .action((dataset: string, options: WriteOptions & PrincipalOptions, command: Command) => {
    requirePrincipal(options, command);
    return withBackendToChange("grants", options, async (backend) => {
      requireDatasetId(backend, dataset);
      const list = nextCommand(backend, `nemar grant list ${dataset}`);
      const { team } = options;
      const byNumber =
        team !== undefined && "id" in team.team
          ? `--team ${team.team.id} alone needs no group.`
          : `--team with the team's number alone needs no group; ${list} shows it.`;
      const principal = await principalOf(backend, options, [byNumber]);
      const target = targetOf(backend, dataset, principal);
      const present = await grantToEnd(target, options);
      const what = `what ${principal.text} was given ${target.on}`;
      const question =
        present === "unread"
          ? `End ${what}? What they have could not be read.`
          : `End ${what}: ${heldText(present)}?`;
      if (!(await isConfirmed(question, options))) return;
      if (!options.yes && present !== "unread") {
        const now = await grantToEnd(target, options);
        // Who passed --drop-admin has said that it ends whatever nobody can see.
        if (now !== "unread") requireAsAsked(target, present, now);
      }
      await revokeGrant(backend, dataset, principal);
      const before =
        present === "unread"
          ? "what they have could not be read"
          : `was ${heldText(present)}, when read`;
      console.log(`Ended ${what} (${before}).`);
      console.error(chalk.dim(`Another entry may still give it: ${list} shows them all.`));
    });
  });
