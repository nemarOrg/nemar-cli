/**
 * `scripts/ci/migration-number-check.ts` refuses a migration numbered at or below the base's
 * highest, and any delete, rename or SQL edit of a migration the base already has (#2128).
 *
 * Every case builds a real git repository in a temporary directory, commits a base, changes the
 * working tree, and runs the script as CI does (`bun run ... --base <ref>`), asserting its exit
 * code and output. The last block holds the `lint` job step in `.github/workflows/test.yml`.
 *
 * Real git, real filesystem, no mocks.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const SCRIPT = join(import.meta.dir, "../scripts/ci/migration-number-check.ts");
const MIGRATIONS = "backend/src/db/migrations";

/** An environment built from nothing: no inherited NEMAR_*, AWS_*, GH_TOKEN or git identity. */
function bareEnv(home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    NO_COLOR: "1",
  };
}

describe("migration-number-check", () => {
  let repo: string;
  let dir: string;

  function git(...args: string[]): string {
    const result = Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      { cwd: repo, env: bareEnv(repo), stdout: "pipe", stderr: "pipe" },
    );
    if (result.exitCode !== 0)
      throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  }

  function write(name: string, text: string): void {
    writeFileSync(join(dir, name), text);
  }

  function run(
    base = "base",
    ...flags: string[]
  ): { code: number; stdout: string; stderr: string } {
    const result = Bun.spawnSync(["bun", "run", SCRIPT, "--base", base, ...flags], {
      cwd: repo,
      env: bareEnv(repo),
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      code: result.exitCode,
      stdout: result.stdout.toString().trim(),
      stderr: result.stderr.toString().trim(),
    };
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "nemar-migration-number-"));
    dir = join(repo, MIGRATIONS);
    mkdirSync(dir, { recursive: true });
    git("init", "-q", "-b", "main");
    write("0001_init.sql", "-- the first table\nCREATE TABLE a (id INTEGER);\n");
    write("0002_more.sql", "CREATE TABLE b (id INTEGER);\n\nCREATE INDEX b_id ON b (id);\n");
    write("0003_last.sql", "-- why\nALTER TABLE a ADD COLUMN name TEXT;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("tag", "base");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  test("the base untouched and nothing new passes", () => {
    const r = run();
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("migrations: 3 at the base (highest 0003), 0 new (none), all above 0003");
  });

  test("a migration numbered above the highest passes and is listed", () => {
    write("0004_next.sql", "CREATE TABLE c (id INTEGER);\n");
    write("0005_after.sql", "CREATE TABLE d (id INTEGER);\n");
    const r = run();
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(
      "migrations: 3 at the base (highest 0003), 2 new (0004_next.sql, 0005_after.sql), all above 0003",
    );
  });

  test("a migration numbered equal to the highest fails", () => {
    write("0003_other_branch.sql", "CREATE TABLE c (id INTEGER);\n");
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stderr).toBe(
      "0003_other_branch.sql is numbered at or below the base's highest, 0003; renumber it above 0003",
    );
  });

  test("a migration numbered below the highest fails", () => {
    write("0002_late.sql", "CREATE TABLE c (id INTEGER);\n");
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stderr).toBe(
      "0002_late.sql is numbered at or below the base's highest, 0003; renumber it above 0003",
    );
  });

  test("a head file without a four-digit prefix is left to the prefix check", () => {
    write("add_column.sql", "SELECT 1;\n");
    const r = run();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("1 new (add_column.sql)");
  });

  test("an applied migration deleted fails", () => {
    rmSync(join(dir, "0002_more.sql"));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stderr).toBe("applied migration 0002_more.sql was deleted or renamed; restore it");
  });

  test("an applied migration renamed fails on the old name and the new number", () => {
    renameSync(join(dir, "0002_more.sql"), join(dir, "0002_more_tables.sql"));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stderr.split("\n")).toEqual([
      "applied migration 0002_more.sql was deleted or renamed; restore it",
      "0002_more_tables.sql is numbered at or below the base's highest, 0003; renumber it above 0003",
    ]);
  });

  test("an edit of one SQL token in an applied migration fails", () => {
    const path = join(dir, "0002_more.sql");
    writeFileSync(path, readFileSync(path, "utf8").replace("b (id INTEGER)", "b (id TEXT)"));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stderr).toBe(
      "applied migration 0002_more.sql was edited; an applied migration is never changed, add a new one",
    );
  });

  test("a trailing inline comment added to a SQL line counts as a SQL edit", () => {
    write("0003_last.sql", "-- why\nALTER TABLE a ADD COLUMN name TEXT; -- the name\n");
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("applied migration 0003_last.sql was edited");
  });

  test("a comment-only edit of an applied migration passes with a notice", () => {
    write(
      "0003_last.sql",
      "-- why, reworded\n  -- and a second comment line\n\nALTER TABLE a ADD COLUMN name TEXT;\n\n",
    );
    const r = run();
    expect(r.code).toBe(0);
    expect(r.stdout.split("\n")).toEqual([
      "comment-only edit of applied 0003_last.sql",
      "migrations: 3 at the base (highest 0003), 0 new (none), all above 0003",
    ]);
  });

  test("an unresolvable base fails with exit 1, never 0", () => {
    write("0004_next.sql", "CREATE TABLE c (id INTEGER);\n");
    const r = run("refs/remotes/origin/migration-base");
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toStartWith("cannot read the base refs/remotes/origin/migration-base: fatal:");
  });

  describe("with --base-unapplied (a base that is not dev or main)", () => {
    const NOTICE =
      "base base is not dev or main: its migrations are not applied anywhere, so edits, renames and deletes of them are allowed; numbering is still checked";

    test("an edit of a base migration's SQL passes, and fails without the flag", () => {
      write("0002_more.sql", "CREATE TABLE b (id TEXT);\n");
      expect(run().code).toBe(1);
      const r = run("base", "--base-unapplied");
      expect(r.code).toBe(0);
      expect(r.stdout.split("\n")).toEqual([
        NOTICE,
        "migrations: 3 at the base (highest 0003), 0 new (none), all above 0003",
      ]);
    });

    test("a rename to a higher number passes, and fails without the flag", () => {
      renameSync(join(dir, "0003_last.sql"), join(dir, "0004_last.sql"));
      expect(run().code).toBe(1);
      const r = run("base", "--base-unapplied");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("1 new (0004_last.sql), all above 0003");
    });

    test("a delete of a base migration passes, and fails without the flag", () => {
      rmSync(join(dir, "0002_more.sql"));
      expect(run().code).toBe(1);
      expect(run("base", "--base-unapplied").code).toBe(0);
    });

    test("a migration numbered below the highest fails even with the flag", () => {
      write("0002_late.sql", "CREATE TABLE c (id INTEGER);\n");
      const r = run("base", "--base-unapplied");
      expect(r.code).toBe(1);
      expect(r.stderr).toBe(
        "0002_late.sql is numbered at or below the base's highest, 0003; renumber it above 0003",
      );
    });

    test("a migration numbered equal to the highest fails even with the flag", () => {
      write("0003_other_branch.sql", "CREATE TABLE c (id INTEGER);\n");
      expect(run("base", "--base-unapplied").code).toBe(1);
    });
  });

  test("a missing --base is a usage error", () => {
    const result = Bun.spawnSync(["bun", "run", SCRIPT], {
      cwd: repo,
      env: bareEnv(repo),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("--base <git ref>");
  });
});

describe("the lint job runs the migration number check", () => {
  type Step = { name?: string; run?: string; env?: Record<string, string>; with?: unknown };
  const workflow = parse(
    readFileSync(join(import.meta.dir, "../.github/workflows/test.yml"), "utf8"),
  ) as { jobs: Record<string, { steps?: Step[] }> };
  const step = (workflow.jobs.lint?.steps ?? []).find(
    (s) => s.name === "Migration numbers above the base",
  );

  test("the lint job has the step, and it runs the script with --base", () => {
    expect(step).toBeDefined();
    expect(step?.run ?? "").toContain("bun run scripts/ci/migration-number-check.ts --base");
  });

  test("the base ref and the previous tip reach the script only through env", () => {
    const run = step?.run ?? "";
    expect(run).not.toContain("${{");
    expect(step?.env?.BASE_REF).toBe("${{ github.base_ref }}");
    expect(step?.env?.BEFORE_SHA).toBe("${{ github.event.before }}");
    expect(run).toContain('"+refs/heads/${BASE_REF}:refs/remotes/origin/migration-base"');
    expect(run).toContain("--base refs/remotes/origin/migration-base");
    expect(step?.env?.REF_NAME).toBe("${{ github.ref_name }}");
  });

  /**
   * Runs the step's own lines that choose the flag, as bash, and reads back what they chose:
   * `--base-unapplied` exactly when the base (the PR's base branch, or the pushed branch) is
   * neither dev nor main, so an inverted or dropped condition fails here.
   */
  test("--base-unapplied is passed exactly when the base is neither dev nor main", () => {
    const run = step?.run ?? "";
    const start = run.indexOf('if [ "$EVENT_NAME" = "pull_request" ]; then\n  target=');
    const end = run.indexOf("fi\n", run.indexOf("applied=(--base-unapplied)"));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(run).toContain('migration-base "${applied[@]}"');
    const choose = `${run.slice(start, end + 3)}echo "\${applied[@]}"\n`;
    const chosen = (event: string, baseRef: string, refName: string): string =>
      Bun.spawnSync(["bash", "-c", choose], {
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          EVENT_NAME: event,
          BASE_REF: baseRef,
          REF_NAME: refName,
        },
        stdout: "pipe",
      })
        .stdout.toString()
        .trim();
    expect(chosen("pull_request", "dev", "2760/merge")).toBe("");
    expect(chosen("pull_request", "main", "2760/merge")).toBe("");
    expect(chosen("pull_request", "feature/issue-2755-epic-g1a-ci-guards", "2760/merge")).toBe(
      "--base-unapplied",
    );
    expect(chosen("push", "", "dev")).toBe("");
    expect(chosen("push", "", "main")).toBe("");
    expect(chosen("push", "", "feature/issue-2755-epic-g1a-ci-guards")).toBe("--base-unapplied");
  });
});
