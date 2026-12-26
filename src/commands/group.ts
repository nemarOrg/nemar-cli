/**
 * `nemar group`: the groups a person is in on a backend that serves groups, who is in them, and their
 * teams (ADR 0197, contract 1.1.0). What is asked and what counts as done are
 * `src/lib/backend-access.ts`'s; this file reads the arguments, asks for confirmation and prints.
 *
 * Every change is confirmed at a terminal or with `--yes`, and the question names the group by its number
 * and its name, and the backend by its name and its origin: a number alone is easily another group's.
 * Without a terminal and without `--yes` nothing is asked of any backend.
 *
 * A name is text that somebody typed: it is cleaned before it is printed, and in `--json` it is escaped.
 * Standard output holds the answer and nothing else; which backend gave it goes to standard error.
 */

import chalk from "chalk";
import { Command, InvalidArgumentError, Option } from "commander";
import {
  BACKEND_ACCESS_ID_MAX,
  type BackendGroup,
  type BackendTeam,
} from "../../shared/contract/backend.js";
import { requireSignedIn } from "../lib/admin-command.js";
import { ORCID_REGEX } from "../lib/api/datasets.js";
import {
  type AccessCapability,
  type InvitedRole,
  NAME_WIDTH,
  type TeamReference,
  accessBackend,
  backendAt,
  createTeam,
  deleteTeam,
  fetchGroup,
  fetchTeam,
  invite,
  listGroups,
  named,
  quoted,
  setTeamMember,
  teamOf,
} from "../lib/backend-access.js";
import { BackendError, type UsableBackend } from "../lib/backends.js";
import { YES_DESCRIPTION, YES_OPTION, confirm } from "../lib/confirm.js";
import { markReportedExit } from "../lib/debug-log.js";
import { writeUntrustedJson } from "../lib/json-output.js";
import { clip } from "../lib/terminal-text.js";
import { reportBackendError, warnRejectedDataHosts } from "./backend.js";

export interface BackendChoice {
  backend?: string;
}
export interface ReadOptions extends BackendChoice {
  json?: boolean;
}
export interface WriteOptions extends BackendChoice {
  yes?: boolean;
}

export const backendOption = (): Option =>
  new Option(
    "--backend <name or origin>",
    "The backend to ask (default: the only one that serves this; see 'nemar backend list')",
  );

/** A parser of an argument that is a number of a group, a team or a person, and what it says of others. */
const numberOf =
  (says: string) =>
  (text: string): number => {
    const id = /^[1-9][0-9]*$/.test(text) ? Number(text) : 0;
    if (id >= 1 && id <= BACKEND_ACCESS_ID_MAX) return id;
    throw new InvalidArgumentError(says);
  };

export const parseGroup = numberOf("a group is given by its number.");
export const parseUser = numberOf("a person is given by their number.");
const parseTeamNumber = numberOf("a team is given by its number or its name.");

/** A team by its number, or by its exact name. A text of digits is always a number. */
export function parseTeam(text: string): TeamReference {
  if (/^[0-9]+$/.test(text)) return { id: parseTeamNumber(text) };
  if (text.trim() !== "") return { name: text };
  throw new InvalidArgumentError("a team is given by its number or its name.");
}

function parseTeamName(text: string): string {
  const name = text.trim();
  if (name === "") throw new InvalidArgumentError("a team needs a name.");
  if (!/^[0-9]+$/.test(name)) return text;
  throw new InvalidArgumentError("a name of digits alone would be taken for a team's number.");
}

/** The last character of an ORCID iD, from the fifteen digits before it (ISO 7064, MOD 11-2). */
function orcidCheckCharacter(digits: string): string {
  let total = 0;
  for (const digit of digits) total = (total + Number(digit)) * 2;
  const check = (12 - (total % 11)) % 11;
  return check === 10 ? "X" : String(check);
}

/** An ORCID iD that somebody can have: one with a digit mistyped would invite nobody, or a stranger. */
function parseOrcid(text: string): string {
  if (!ORCID_REGEX.test(text)) {
    throw new InvalidArgumentError("an ORCID iD is written as 0000-0000-0000-000X.");
  }
  if (orcidCheckCharacter(text.replaceAll("-", "").slice(0, -1)) === text.at(-1)) return text;
  throw new InvalidArgumentError(
    "that is not an ORCID iD: its last character does not fit the others, so one is mistyped.",
  );
}

const counted = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/** Runs a command's work with a backend that serves `capability`, and reports a stop of it. */
export async function withBackend(
  capability: AccessCapability,
  options: BackendChoice,
  work: (backend: UsableBackend) => Promise<void>,
): Promise<void> {
  if (!requireSignedIn()) return;
  warnRejectedDataHosts();
  try {
    await work(await accessBackend(capability, options.backend));
  } catch (error) {
    if (!(error instanceof BackendError)) throw error;
    reportBackendError(error);
  }
}

/**
 * {@link withBackend} for a command that changes something. With no terminal and no `--yes` there is
 * nobody to confirm it, so it stops before any backend is asked anything.
 */
export async function withBackendToChange(
  capability: AccessCapability,
  options: WriteOptions,
  work: (backend: UsableBackend) => Promise<void>,
): Promise<void> {
  if (options.yes !== true && process.stdin.isTTY !== true) {
    reportBackendError(
      new BackendError("Nothing was changed: there is no terminal to confirm this at.", [
        "Pass --yes to make the change without a prompt.",
      ]),
    );
    return;
  }
  await withBackend(capability, options, work);
}

/** Asks for the change, unless `--yes` has said it, and says so when it is not to be made. */
export async function isConfirmed(question: string, options: WriteOptions): Promise<boolean> {
  if ((await confirm(question, { yes: options.yes === true })) === "confirmed") return true;
  console.log(chalk.dim("Canceled. Nothing was changed."));
  return false;
}

/** Rows under a heading, in columns; the last one, which may be long, is not padded. */
export function printRows(heading: readonly string[], rows: readonly (readonly string[])[]): void {
  const lines = [heading, ...rows];
  const widths = heading.map((_, column) =>
    Math.max(...lines.map((cells) => cells[column]?.length ?? 0)),
  );
  for (const [index, cells] of lines.entries()) {
    const text = cells
      .map((cell, column) =>
        column === cells.length - 1 ? cell : cell.padEnd(widths[column] ?? 0),
      )
      .join("  ")
      .trimEnd();
    console.log(index === 0 ? chalk.dim(text) : text);
  }
}

/** Which backend an answer came from, beside the answer and not in it. */
export const sayBackend = (backend: UsableBackend): void =>
  console.error(chalk.dim(`From ${backendAt(backend)}`));

/** Says how a list is not whole, and makes the exit code 1: a script must not take it for one. */
export function reportNotWhole(sentence: string): void {
  console.error(chalk.yellow(sentence));
  markReportedExit();
  process.exitCode = 1;
}

export const reportCutShort = (what: string, backend: UsableBackend): void =>
  reportNotWhole(`${backendAt(backend)} cut the list short: there are more ${what}.`);

const printTeams = (teams: readonly BackendTeam[]): void =>
  printRows(
    ["TEAM", "PEOPLE", "NAME"],
    teams.map(({ id, name, memberIds }) => [
      String(id),
      String(memberIds.length),
      clip(name, NAME_WIDTH),
    ]),
  );

/** `user 42 (Ana)`, with the name that the group gives, if it gives one. */
const userOf = (group: BackendGroup, user: number): string =>
  `user ${named(user, group.members.find(({ userId }) => userId === user)?.name)}`;

const teamText = (team: BackendTeam): string => `team ${named(team.id, team.name)}`;
const groupAt = (group: BackendGroup, backend: UsableBackend): string =>
  `group ${named(group.id, group.name)} at ${backendAt(backend)}`;

export const groupCommand = new Command("group")
  .description("Your groups on a backend that serves them: people and teams")
  .addHelpText(
    "after",
    `
Description:
  A group is people who share datasets, and a team is some of the people of
  one group. A backend that serves groups decides what you may see and change;
  'nemar backend list' shows which one does. A group's number is another group
  on another backend.

Examples:
  $ nemar group list
  $ nemar group show 12
  $ nemar group invite 12 --orcid 0000-0002-1825-0097
  $ nemar group team list 12`,
  );

groupCommand
  .command("list")
  .description("List the groups you are in, and what you are in each")
  .addOption(backendOption())
  .option("--json", "Print the list as JSON")
  .action((options: ReadOptions) =>
    withBackend("groups", options, async (backend) => {
      const { entries, truncated } = await listGroups(backend);
      if (options.json) await writeUntrustedJson(entries, 2);
      else {
        sayBackend(backend);
        if (entries.length === 0) console.log("You are in no group.");
        else {
          printRows(
            ["GROUP", "ROLE", "NAME"],
            entries.map(({ id, role, name }) => [String(id), role, clip(name, NAME_WIDTH)]),
          );
        }
      }
      if (truncated) reportCutShort("groups", backend);
    }),
  );

groupCommand
  .command("show")
  .description("Show a group: its people by role, and its teams")
  .argument("<group>", "The group's number (see 'nemar group list')", parseGroup)
  .addOption(backendOption())
  .option("--json", "Print the group as JSON")
  .action((id: number, options: ReadOptions) =>
    withBackend("groups", options, async (backend) => {
      const group = await fetchGroup(backend, id);
      if (options.json) return writeUntrustedJson(group, 2);
      sayBackend(backend);
      console.log(`Group ${named(group.id, group.name)}\n`);
      printRows(
        ["USER", "ROLE", "NAME"],
        group.members.map(({ userId, role, name }) => [
          String(userId),
          role,
          clip(name ?? "", NAME_WIDTH),
        ]),
      );
      console.log("");
      if (group.teams.length === 0) console.log("No teams.");
      else printTeams(group.teams);
    }),
  );

groupCommand
  .command("invite")
  .description("Invite a person to a group by their ORCID iD")
  .argument("<group>", "The group's number (see 'nemar group list')", parseGroup)
  .addOption(
    new Option("--orcid <iD>", "The person's ORCID iD, as 0000-0002-1825-0097")
      .argParser(parseOrcid)
      .makeOptionMandatory(),
  )
  .addOption(
    new Option("--role <role>", "What they are in the group once they accept")
      .choices(["member", "admin"])
      .default("member"),
  )
  .addOption(backendOption())
  .option(YES_OPTION, YES_DESCRIPTION)
  .addHelpText(
    "after",
    `
Description:
  The person joins the group when they accept the invitation, not before. An
  admin manages the group and its people.

Examples:
  $ nemar group invite 12 --orcid 0000-0002-1825-0097
  $ nemar group invite 12 --orcid 0000-0002-1825-0097 --role admin --yes`,
  )
  .action((id: number, options: WriteOptions & { orcid: string; role: InvitedRole }) =>
    withBackendToChange("groups", options, async (backend) => {
      const { orcid, role } = options;
      const where = groupAt(await fetchGroup(backend, id), backend);
      const as = role === "admin" ? "an admin" : "a member";
      if (!(await isConfirmed(`Invite ORCID iD ${orcid} to ${where} as ${as}?`, options))) return;
      await invite(backend, id, orcid, role);
      console.log(`Invited ORCID iD ${orcid} to ${where} as ${as}. They join when they accept.`);
    }),
  );

const teamCommand = groupCommand
  .command("team")
  .description("The teams of a group: some of its people, who are given datasets together")
  .addHelpText(
    "after",
    `
Description:
  A team is named by its number or by its exact name; a name of digits alone
  is taken for a number. A person is named by the number that
  'nemar group show' lists. 'nemar grant add --team' gives a team a dataset.

Examples:
  $ nemar group team list 12
  $ nemar group team create 12 Analysts
  $ nemar group team add 12 Analysts 42
  $ nemar group team delete 12 7`,
  );

teamCommand
  .command("list")
  .description("List the teams of a group")
  .argument("<group>", "The group's number", parseGroup)
  .addOption(backendOption())
  .option("--json", "Print the list as JSON")
  .action((id: number, options: ReadOptions) =>
    withBackend("groups", options, async (backend) => {
      const { teams } = await fetchGroup(backend, id);
      if (options.json) return writeUntrustedJson(teams, 2);
      sayBackend(backend);
      if (teams.length === 0) console.log("No teams.");
      else printTeams(teams);
    }),
  );

teamCommand
  .command("show")
  .description("Show who is in a team")
  .argument("<group>", "The group's number", parseGroup)
  .argument("<team>", "The team's number or name", parseTeam)
  .addOption(backendOption())
  .option("--json", "Print the team as JSON")
  .action((id: number, reference: TeamReference, options: ReadOptions) =>
    withBackend("groups", options, async (backend) => {
      // The group first: it says which team a name is, and what its people are called.
      const group = await fetchGroup(backend, id);
      const team = await fetchTeam(backend, id, teamOf(backend, group, reference).id);
      if (options.json) return writeUntrustedJson(team, 2);
      sayBackend(backend);
      console.log(`Team ${named(team.id, team.name)} of group ${named(group.id, group.name)}\n`);
      if (team.memberIds.length === 0) {
        console.log("Nobody is in it.");
        return;
      }
      const names = new Map(group.members.map(({ userId, name }) => [userId, name]));
      printRows(
        ["USER", "NAME"],
        team.memberIds.map((user) => [String(user), clip(names.get(user) ?? "", NAME_WIDTH)]),
      );
    }),
  );

teamCommand
  .command("create")
  .description("Make a team in a group, with nobody in it yet")
  .argument("<group>", "The group's number", parseGroup)
  .argument("<name>", "What the team is called", parseTeamName)
  .addOption(backendOption())
  .option(YES_OPTION, YES_DESCRIPTION)
  .action((id: number, name: string, options: WriteOptions) =>
    withBackendToChange("groups", options, async (backend) => {
      const group = await fetchGroup(backend, id);
      const where = groupAt(group, backend);
      const question = `Make a team called ${quoted(name)} in ${where}?`;
      if (!(await isConfirmed(question, options))) return;
      const team = await createTeam(backend, group, name);
      console.log(`Made ${teamText(team)} in ${where}.`);
    }),
  );

/** `team add` and `team remove`, which differ in what is asked for and in the words. */
function memberCommand(name: string, isIn: boolean, description: string): void {
  teamCommand
    .command(name)
    .description(description)
    .argument("<group>", "The group's number", parseGroup)
    .argument("<team>", "The team's number or name", parseTeam)
    .argument("<user>", "The person's number (see 'nemar group show')", parseUser)
    .addOption(backendOption())
    .option(YES_OPTION, YES_DESCRIPTION)
    .action((id: number, reference: TeamReference, user: number, options: WriteOptions) =>
      withBackendToChange("groups", options, async (backend) => {
        const group = await fetchGroup(backend, id);
        const team = teamOf(backend, group, reference);
        const person = userOf(group, user);
        const where = `${teamText(team)} of ${groupAt(group, backend)}`;
        const question = isIn
          ? `Add ${person} to ${where}? They get what the team is given.`
          : `Take ${person} out of ${where}? They lose what they have through the team.`;
        if (!(await isConfirmed(question, options))) return;
        const now = await setTeamMember(backend, { group: id, team: team.id, user }, isIn);
        const people = counted(now.memberIds.length, "person", "people");
        // The team as the answer calls it: somebody may have renamed it since the group was read.
        const answered = `${teamText(now)} of ${groupAt(group, backend)}`;
        console.log(`${person} is ${isIn ? "" : "not "}in ${answered}, which has ${people} now.`);
      }),
    );
}

memberCommand("add", true, "Add a person of the group to a team");
memberCommand("remove", false, "Take a person out of a team");

teamCommand
  .command("delete")
  .description("Delete a team, with what it was given")
  .argument("<group>", "The group's number", parseGroup)
  .argument("<team>", "The team's number or name", parseTeam)
  .addOption(backendOption())
  .option(YES_OPTION, YES_DESCRIPTION)
  .addHelpText(
    "after",
    `
Description:
  The people of the team stay in the group, and lose what they have through
  the team alone. It cannot be undone.`,
  )
  .action((id: number, reference: TeamReference, options: WriteOptions) =>
    withBackendToChange("groups", options, async (backend) => {
      const group = await fetchGroup(backend, id);
      const team = teamOf(backend, group, reference);
      const where = `${teamText(team)} of ${groupAt(group, backend)}`;
      const people = counted(team.memberIds.length, "person", "people");
      const question = `Delete ${where}, with ${people} in it? What the team was given ends too.`;
      if (!(await isConfirmed(question, options))) return;
      await deleteTeam(backend, id, team.id);
      console.log(`Deleted ${where}.`);
    }),
  );
