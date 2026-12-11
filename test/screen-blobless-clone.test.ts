import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderLocalScreen, screenLocalDataset } from "../src/lib/dataset-screen.ts";

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
}

describe("screen --committed in blobless partial clone", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports history-unread with partial-clone refetch remedy", async () => {
    const base = mkdtempSync(join(tmpdir(), "nemar-2881-"));
    dirs.push(base);

    const originDir = join(base, "origin.git");
    const seedDir = join(base, "seed");
    const cloneDir = join(base, "clone");

    runGit(base, ["init", "--bare", originDir]);
    runGit(originDir, ["config", "uploadpack.allowFilter", "true"]);
    runGit(originDir, ["config", "uploadpack.allowAnySHA1InWant", "true"]);

    runGit(base, ["clone", originDir, seedDir]);
    runGit(seedDir, ["config", "user.email", "test@example.com"]);
    runGit(seedDir, ["config", "user.name", "Test User"]);

    writeFileSync(join(seedDir, "README"), "v1\n");
    runGit(seedDir, ["add", "README"]);
    runGit(seedDir, ["commit", "-m", "v1"]);
    writeFileSync(join(seedDir, "README"), "v2\n");
    runGit(seedDir, ["add", "README"]);
    runGit(seedDir, ["commit", "-m", "v2"]);
    runGit(seedDir, ["push", "origin", "HEAD"]);

    runGit(base, ["clone", "--filter=blob:none", `file://${originDir}`, cloneDir]);

    const result = await screenLocalDataset(cloneDir, { committed: true });
    const rendered = renderLocalScreen(result);
    const text = [...rendered.head, ...rendered.body].join("\n");
    expect(text).toContain("git fetch --refetch origin");
  }, 15000);
});
