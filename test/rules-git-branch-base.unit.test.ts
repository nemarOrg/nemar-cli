/**
 * `.rules/git.md` must tell a contributor to branch from and rebase onto
 * `origin/dev`, the integration branch, as AGENTS.md does (issue #1756).
 * `main` is production; a branch cut from it carries none of the unreleased
 * work on `dev` and conflicts with it at the first rebase.
 *
 * Real filesystem, no mocks.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const gitRules = readFileSync(join(root, ".rules/git.md"), "utf8");
const agents = readFileSync(join(root, "AGENTS.md"), "utf8");

describe(".rules/git.md branch base", () => {
  test("AGENTS.md still names origin/dev as the worktree base", () => {
    expect(agents).toContain("-b <branch> origin/dev");
  });

  test("the pull request process branches from origin/dev", () => {
    expect(gitRules).toMatch(/^\d+\. Branch from `origin\/dev`/m);
    expect(gitRules).not.toMatch(/^\d+\. Branch from main/m);
  });

  test("the update-branch example rebases onto origin/dev", () => {
    expect(gitRules).toMatch(/^git rebase origin\/dev$/m);
    expect(gitRules).not.toMatch(/git rebase origin\/main/);
  });

  test("prose uses American English", () => {
    expect(gitRules).not.toMatch(/behaviour/i);
  });
});
