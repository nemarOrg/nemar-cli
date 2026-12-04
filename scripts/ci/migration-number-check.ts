#!/usr/bin/env bun
/**
 * Refuse a D1 migration numbered at or below the base branch's highest, and any change to a
 * migration the base already has (#2128).
 *
 * `wrangler d1 migrations apply` records applied migrations by FILE NAME and applies the rest in
 * string order. A file that arrives late with a number below one already applied therefore runs
 * after it in production but before it in a fresh replay: dev D1 applied 0120-0124 before
 * 0114-0119 that way. Numbers are assigned at the gate, and this check is what holds the gate.
 * Applied migrations are never re-run, so renaming one makes wrangler apply it a second time,
 * deleting one loses it from every fresh replay, and editing one changes a fresh database but not
 * the deployed ones.
 *
 *   bun run scripts/ci/migration-number-check.ts --base <git ref> [--base-unapplied]
 *
 * The base's `.sql` files come from `git ls-tree <base>` and their text from the object store; the
 * head's come from the working tree, so the check sees what is about to be committed or merged.
 * Refused, one line each:
 *
 * 1. a file at the base that is missing at the head (deleted or renamed);
 * 2. a file at the base whose SQL differs at the head. Both versions are compared after dropping
 *    full-line comments (lines whose first non-blank characters are `--`) and blank lines, so a
 *    comment-only edit passes with a notice. Any change inside a SQL line fails, including a
 *    trailing inline comment (`CREATE TABLE t (x); -- note`): that line is SQL text, not a comment
 *    line, and telling the two apart would need a SQL tokenizer;
 * 3. a file only at the head whose four-digit prefix is at or below the base's highest;
 * 4. a base that cannot be read (an unresolvable ref, a failing `git ls-tree`): an unreadable base
 *    is a failure, never a pass.
 *
 * Refusals 1 and 2 protect migrations that some database has applied, which is true of `dev` and
 * `main`. Pass `--base-unapplied` when the base is any other branch (an epic branch, whose
 * migrations no database has applied yet, so a phase may still fix, renumber or drop them): it
 * turns off refusals 1 and 2, prints a notice, and keeps refusal 3. The CI step passes it whenever
 * the base is neither `dev` nor `main`; the default is strict.
 *
 * A head file without a four-digit `NNNN_` prefix is not judged here; `scripts/migration-prefixes.ts`
 * reports it. Exits 0 with one summary line when nothing is refused, 1 when anything is, and 2 for
 * bad arguments.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PREFIX } from "../migration-prefixes";

/** The migrations directory, relative to the repository root. */
export const MIGRATIONS_PATH = "backend/src/db/migrations";

/** What {@link checkMigrationNumbers} found: refusals, notices, and the success line. */
export interface MigrationNumberCheck {
  problems: string[];
  notices: string[];
  summary: string;
}

/** The SQL a migration runs: its lines without full-line `--` comments and blank lines. */
export function migrationSql(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed !== "" && !trimmed.startsWith("--");
    })
    .join("\n");
}

function prefixOf(name: string): string | undefined {
  return PREFIX.exec(name)?.[1];
}

/**
 * Compare the base's migrations with the head's, each a map from file name to file text.
 * With `baseApplied: false` only the numbering is checked (refusal 3).
 * Pure: the CLI below reads both sides and prints what this returns.
 */
export function checkMigrationNumbers(
  base: ReadonlyMap<string, string>,
  head: ReadonlyMap<string, string>,
  { baseApplied = true }: { baseApplied?: boolean } = {},
): MigrationNumberCheck {
  const problems: string[] = [];
  const notices: string[] = [];

  // Refusals 1 and 2 hold only where the base's migrations are applied somewhere.
  for (const name of baseApplied ? [...base.keys()].sort() : []) {
    const headText = head.get(name);
    if (headText === undefined) {
      problems.push(`applied migration ${name} was deleted or renamed; restore it`);
      continue;
    }
    const baseText = base.get(name) as string;
    if (headText === baseText) continue;
    if (migrationSql(headText) === migrationSql(baseText)) {
      notices.push(`comment-only edit of applied ${name}`);
    } else {
      problems.push(
        `applied migration ${name} was edited; an applied migration is never changed, add a new one`,
      );
    }
  }

  let highest: string | undefined;
  for (const name of base.keys()) {
    const prefix = prefixOf(name);
    if (prefix !== undefined && (highest === undefined || prefix > highest)) highest = prefix;
  }

  const added = [...head.keys()].filter((name) => !base.has(name)).sort();
  if (highest !== undefined) {
    for (const name of added) {
      const prefix = prefixOf(name);
      if (prefix !== undefined && prefix <= highest) {
        problems.push(
          `${name} is numbered at or below the base's highest, ${highest}; renumber it above ${highest}`,
        );
      }
    }
  }

  const floor = highest ?? "none";
  const summary =
    `migrations: ${base.size} at the base (highest ${floor}), ` +
    `${added.length} new (${added.length > 0 ? added.join(", ") : "none"}), all above ${floor}`;
  return { problems, notices, summary };
}

/** Thrown when the base cannot be read; its message is the line to print. */
export class UnreadableBase extends Error {}

function git(root: string, args: string[], stdin?: Uint8Array): Uint8Array {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const message = new TextDecoder().decode(result.stderr).trim() || `exit ${result.exitCode}`;
    throw new Error(message);
  }
  return result.stdout;
}

/** The base's migrations, name to text, read from the git object store. */
export function readBaseMigrations(root: string, ref: string): Map<string, string> {
  const entries: { name: string; sha: string }[] = [];
  try {
    const commit = new TextDecoder()
      .decode(git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]))
      .trim();
    const listing = new TextDecoder().decode(
      git(root, ["ls-tree", "-z", commit, "--", `${MIGRATIONS_PATH}/`]),
    );
    for (const entry of listing.split("\0")) {
      if (entry === "") continue;
      // `<mode> SP <type> SP <object> TAB <path>`
      const tab = entry.indexOf("\t");
      const [, type, sha] = entry.slice(0, tab).split(" ");
      const path = entry.slice(tab + 1);
      const name = path.slice(MIGRATIONS_PATH.length + 1);
      if (type === "blob" && name.endsWith(".sql")) entries.push({ name, sha });
    }
  } catch (err) {
    throw new UnreadableBase(
      `cannot read the base ${ref}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const migrations = new Map<string, string>();
  if (entries.length === 0) return migrations;
  // One `git cat-file --batch` for every blob: `<sha> blob <size>\n<bytes>\n` per object.
  let out: Uint8Array;
  try {
    out = git(
      root,
      ["cat-file", "--batch"],
      Buffer.from(entries.map((e) => `${e.sha}\n`).join("")),
    );
  } catch (err) {
    throw new UnreadableBase(
      `cannot read the base ${ref}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const decoder = new TextDecoder();
  let at = 0;
  for (const { name, sha } of entries) {
    const eol = out.indexOf(10, at);
    const header = decoder.decode(out.subarray(at, eol)).split(" ");
    if (header[0] !== sha || header[1] !== "blob") {
      throw new UnreadableBase(
        `cannot read the base ${ref}: git cat-file returned ${header.join(" ")}`,
      );
    }
    const size = Number(header[2]);
    migrations.set(name, decoder.decode(out.subarray(eol + 1, eol + 1 + size)));
    at = eol + 1 + size + 1;
  }
  return migrations;
}

/** The head's migrations, name to text, read from the working tree. */
export function readHeadMigrations(root: string): Map<string, string> {
  const dir = join(root, MIGRATIONS_PATH);
  const migrations = new Map<string, string>();
  if (!existsSync(dir)) return migrations;
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".sql")) migrations.set(name, readFileSync(join(dir, name), "utf8"));
  }
  return migrations;
}

function main(argv: string[]): number {
  const at = argv.indexOf("--base");
  const ref = at >= 0 ? argv[at + 1] : undefined;
  const baseApplied = !argv.includes("--base-unapplied");
  if (ref === undefined || ref === "" || ref.startsWith("--")) {
    console.error(
      "usage: bun run scripts/ci/migration-number-check.ts --base <git ref> [--base-unapplied]",
    );
    return 2;
  }

  let root: string;
  try {
    root = new TextDecoder().decode(git(process.cwd(), ["rev-parse", "--show-toplevel"])).trim();
  } catch (err) {
    console.error(`not in a git repository: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  let base: Map<string, string>;
  try {
    base = readBaseMigrations(root, ref);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (!baseApplied) {
    console.log(
      `base ${ref} is not dev or main: its migrations are not applied anywhere, so edits, renames and deletes of them are allowed; numbering is still checked`,
    );
  }
  const result = checkMigrationNumbers(base, readHeadMigrations(root), { baseApplied });
  for (const notice of result.notices) console.log(notice);
  if (result.problems.length > 0) {
    for (const problem of result.problems) console.error(problem);
    return 1;
  }
  console.log(result.summary);
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
