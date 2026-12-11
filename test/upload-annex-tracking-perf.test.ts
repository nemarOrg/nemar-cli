/**
 * Regression test for #1704 / #1877: gitAnnexAdd unsets filter.annex.process
 * so git uses filter.annex.clean (inode cache) instead of re-reading newly
 * added unlocked files, and honors annexJobs.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitAnnexAdd } from "../src/lib/git-annex/init";

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      execFileSync("chmod", ["-R", "u+w", dir]);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("gitAnnexAdd filter.annex.process unset (#1704, #1877)", () => {
  test("unsets filter.annex.process and tracks unlocked files with annexJobs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nemar-1704-"));
    tempDirs.push(dir);

    git(dir, "init", "-q");
    git(dir, "annex", "init", "-q", "repro");
    git(dir, "config", "annex.addunlocked", "true");
    git(dir, "config", "filter.annex.process", "git-annex filter-process");

    writeFileSync(join(dir, "a.bin"), new Uint8Array(1024));
    const res = await gitAnnexAdd(dir, ["a.bin"], {}, { annexJobs: 2 });
    expect(res.success).toBe(true);

    let hasFilterProcess = true;
    try {
      git(dir, "config", "--get", "filter.annex.process");
    } catch {
      hasFilterProcess = false;
    }
    expect(hasFilterProcess).toBe(false);
  });
});
