/**
 * Regression test for #2141: `nemar dataset push --s3-only` is exposed on the
 * CLI for data-only S3 top-up resumes.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";

describe("dataset push --s3-only (#2141)", () => {
  test("dataset push --help documents --s3-only", async () => {
    const proc = Bun.spawn(["bun", "run", "src/index.ts", "dataset", "push", "--help"], {
      cwd: join(import.meta.dir, ".."),
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);
    expect(stdout).toContain("--s3-only");
  });
});
