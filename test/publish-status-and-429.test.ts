/**
 * Regression tests for #2878 (publish status surfaces human-readable denied_reason
 * from REASONS) and #2950 (HTTP 429 Retry-After bounded backoff in api/client.ts).
 *
 * Uses a real local Bun.serve({ port: 0 }) HTTP server and spawns the real CLI
 * entry point (NO MOCKS).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createConfigDir(apiUrl: string): string {
  const dir = mkdtempSync(join(tmpdir(), "nemar-2878-2950-"));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      version: 2,
      activeAccount: "test",
      accounts: { test: { apiUrl, apiKey: "nm_test_key" } },
    }),
  );
  return dir;
}

describe("publish status reason & 429 backoff (#2878, #2950)", () => {
  test("publish status prints REASONS text for denied_reason (#2878) and retries 429 with Retry-After (#2950)", async () => {
    let attempts = 0;
    const server = Bun.serve({
      port: 0,
      fetch() {
        attempts++;
        if (attempts === 1) {
          return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
            status: 429,
            headers: { "Content-Type": "application/json", "Retry-After": "1" },
          });
        }
        return Response.json({
          dataset_id: "nm000104",
          status: "denied",
          denied_reason: "question_failed",
          denied_by_kind: "agent",
        });
      },
    });

    try {
      const cfgDir = createConfigDir(`http://127.0.0.1:${server.port}`);
      const proc = Bun.spawn(
        ["bun", "run", "src/index.ts", "dataset", "publish", "status", "nm000104"],
        {
          cwd: join(import.meta.dir, ".."),
          env: {
            PATH: process.env.PATH ?? "",
            HOME: cfgDir,
            NEMAR_CONFIG_DIR: cfgDir,
            NO_COLOR: "1",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      const exitCode = await proc.exited;

      expect(exitCode).toBe(0);
      expect(stderr).toContain("NEMAR answered 429; retrying in 1 s");
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(stdout).toContain("question_failed");
      expect(stdout).toContain("A question of the review failed.");
    } finally {
      server.stop();
    }
  }, 60_000);
});
