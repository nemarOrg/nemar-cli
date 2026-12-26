/**
 * `nemar grant`: who may read or write a dataset on a backend that serves grants (ADR 0197, contract
 * 1.1.0). It shares its confirmation, its choice of a backend and its tables with `nemar group`; what is
 * asked and what counts as done are `src/lib/backend-access.ts`'s.
 *
 * `list` shows every entry the backend gives, those that this CLI cannot change included: a list that
 * left one out would say that fewer people have the dataset than do.
 */

import chalk from "chalk";
import { Command, InvalidArgumentError, Option } from "commander";
import {
  type GivenPermission,
  type Principal,
  type TeamReference,
  backendAt,
  fetchGroup,
  giveGrant,
  listGrants,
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
  named,
  parseGroup,
  parseTeam,
  parseUser,
  printRows,
  reportCutShort,
  sayBackend,
  withBackend,
  withBackendToChange,
} from "./group.js";

interface TeamOfGroup {
  readonly group: number;
  readonly team: TeamReference;
}

interface PrincipalOptions {
  user?: number;
  team?: TeamOfGroup;
}

/** `<group>/<team>`: one slash, so a team whose name has one is given by its number. */
function parseTeamOfGroup(text: string): TeamOfGroup {
  const [group, team, ...more] = text.split("/");
  if (group === undefined || team === undefined || more.length > 0) {
    throw new InvalidArgumentError("a team is given as <group>/<team>, for example 12/7.");
  }
  return { group: parseGroup(group), team: parseTeam(team) };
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

/** Refuses a command that names nobody, before its action asks a backend anything. */
function requirePrincipal({ user, team }: PrincipalOptions, command: Command): void {
  if (user === undefined && team === undefined) {
    command.error("error: one of --user <user> and --team <group>/<team> is required");
  }
}

/**
 * Whom the options name, and what they are called. A team is looked up in its group first: a grant names
 * a team by its number alone, so a wrong group would otherwise go unnoticed.
 */
async function principalOf(
  backend: UsableBackend,
  { user, team }: PrincipalOptions,
): Promise<Principal & { readonly text: string }> {
  if (team === undefined) {
    if (user === undefined) throw new BackendError("Neither a user nor a team was named.");
    return { kind: "user", id: user, text: `user ${user}` };
  }
  if (!backend.descriptor.capabilities.includes("groups")) {
    throw new BackendError(`${backendAt(backend)} serves no groups, so it has no team to name.`);
  }
  const group = await fetchGroup(backend, team.group);
  const { id, name } = teamOf(backend, group, team.team);
  const text = `team ${named(id, name)} of group ${named(group.id, group.name)}`;
  return { kind: "team", id, text };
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
  through more than one of them. 'nemar grant' gives and ends read and write
  for a person or a team; any other entry is the backend's own. An entry whose
  end has passed gives nothing.`,
  )
  .action((dataset: string, options: ReadOptions) =>
    withBackend("grants", options, async (backend) => {
      const { entries, truncated } = await listGrants(backend, dataset);
      if (options.json) await writeUntrustedJson(entries, 2);
      else {
        sayBackend(backend);
        const now = Date.now();
        const until = (end: string | null): string =>
          end === null ? "no end" : Date.parse(end) <= now ? `${end} (passed)` : end;
        if (entries.length === 0) console.log(`${dataset} has no grants.`);
        else {
          printRows(
            ["KIND", "NUMBER", "PERMISSION", "UNTIL"],
            entries.map(({ kind, id, permission, expiresAt }) => [
              kind,
              String(id),
              permission,
              until(expiresAt),
            ]),
          );
        }
      }
      if (!options.json && entries.some(({ kind }) => kind === "group")) {
        console.error(
          chalk.dim("An entry for a group does not say which of its people it reaches."),
        );
      }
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
  .addOption(backendOption())
  .option(YES_OPTION, YES_DESCRIPTION)
  .addHelpText(
    "after",
    `
Description:
  It takes the place of what the same person or team was given on the dataset
  before, the end included: without --until, there is no end.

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
        const end = until === null ? "with no end" : `until ${until}`;
        const question = `Give ${principal.text} ${permission} on ${dataset} at ${backendAt(backend)}, ${end}? It takes the place of anything they were given on it before.`;
        if (!(await isConfirmed(question, options))) return;
        await giveGrant(backend, dataset, principal, permission, until);
        console.log(
          `Gave ${principal.text} ${permission} on ${dataset} at ${backendAt(backend)}, ${end}.`,
        );
      });
    },
  );

grantCommand
  .command("revoke")
  .description("End what a person or a team was given on a dataset")
  .argument("<dataset>", "Dataset ID (e.g., hb000001)")
  .addOption(userOption())
  .addOption(teamOption())
  .addOption(backendOption())
  .option(YES_OPTION, YES_DESCRIPTION)
  .addHelpText(
    "after",
    `
Description:
  Ends one entry of 'nemar grant list'. A person may still have the dataset
  through another one, a team or a group.

Examples:
  $ nemar grant revoke hb000001 --user 42
  $ nemar grant revoke hb000001 --team 12/7 --yes`,
  )
  .action((dataset: string, options: WriteOptions & PrincipalOptions, command: Command) => {
    requirePrincipal(options, command);
    return withBackendToChange("grants", options, async (backend) => {
      requireDatasetId(backend, dataset);
      const principal = await principalOf(backend, options);
      const what = `what ${principal.text} was given on ${dataset} at ${backendAt(backend)}`;
      if (!(await isConfirmed(`End ${what}?`, options))) return;
      await revokeGrant(backend, dataset, principal);
      console.log(`Ended ${what}.`);
      console.error(
        chalk.dim(`Another entry may still give it: 'nemar grant list ${dataset}' shows them all.`),
      );
    });
  });
