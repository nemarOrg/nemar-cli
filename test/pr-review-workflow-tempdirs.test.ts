/**
 * The workflow test removes every temporary directory it makes (issue #1876).
 *
 * `test/pr-review-workflow.test.ts` runs the workflow's shell steps against stand-in servers and
 * a served git repository, and each of those needs a directory. They used to stay in $TMPDIR:
 * about 49 `pr-review-*` directories per run, which a long session on one machine piled into the
 * thousands. This file runs that test file once in a child process whose $TMPDIR is a directory
 * nothing else writes to, and requires it to be empty afterwards. A count taken in the shared
 * $TMPDIR would race with every other test running at the same time.
 *
 * CI TIER: process. It spawns `bun test`, which takes about twenty seconds.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "tempdir-audit-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The directory prefixes the three workflow-style suites create, as the issue lists them. */
const LEAKY = /^(pr-review|publication-review|reporter)-/;

describe("pr-review-workflow.test.ts leaves $TMPDIR as it found it", () => {
  test("no pr-review, publication-review or reporter directory survives one run", async () => {
    const tmp = join(scratch, "tmp");
    mkdirSync(tmp);
    // An environment built from nothing: the child needs a PATH to find bash and git, and a HOME.
    const proc = Bun.spawn(["bun", "test", "test/pr-review-workflow.test.ts"], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", HOME: scratch, TMPDIR: tmp },
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    // The run itself has to have happened, or an empty directory proves nothing.
    expect(status, stdout + stderr).toBe(0);
    expect(stdout + stderr).toMatch(/\b\d+ pass\b/);
    expect(readdirSync(tmp).filter((name) => LEAKY.test(name))).toEqual([]);
  }, 120_000);
});
