/**
 * Regression test for #2879: `nemar dataset list --json` must not truncate
 * at 64 KiB when stdout is a pipe.
 *
 * Spawns the real CLI child process writing >200 KiB JSON through a real OS
 * pipe against a local Bun.serve({ port: 0 }) server (NO MOCKS).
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

describe("dataset list --json pipe truncation (#2879)", () => {
  test("writes >200 KiB JSON through a real OS pipe without truncating at 64 KiB", async () => {
    const datasets = Array.from({ length: 200 }, (_, i) => ({
      id: `nm${String(1000 + i).padStart(6, "0")}`,
      name: `Dataset ${i} `.repeat(10),
      description: "A".repeat(800),
      modality: "eeg",
      subjects_count: 10,
      size_bytes: 1024,
      created_at: "2025-01-01T00:00:00Z",
    }));

    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ datasets, total_count: 200, count: 200 });
      },
    });

    try {
      const cfgDir = mkdtempSync(join(tmpdir(), "nemar-2879-"));
      tempDirs.push(cfgDir);
      writeFileSync(
        join(cfgDir, "config.json"),
        JSON.stringify({
          version: 2,
          activeAccount: "test",
          accounts: { test: { apiUrl: `http://127.0.0.1:${server.port}` } },
        }),
      );

      const proc = Bun.spawn(
        ["bun", "run", "src/index.ts", "dataset", "list", "--json", "-n", "200"],
        {
          cwd: join(import.meta.dir, ".."),
          env: {
            PATH: process.env.PATH ?? "",
            HOME: cfgDir,
            NEMAR_CONFIG_DIR: cfgDir,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const stdout = await new Response(proc.stdout).text();
      const exitCode = await proc.exited;

      expect(exitCode).toBe(0);
      expect(stdout.length).toBeGreaterThan(200 * 1024);
      const parsed = JSON.parse(stdout) as { datasets: unknown[] };
      expect(parsed.datasets.length).toBe(200);
    } finally {
      server.stop();
    }
  }, 30_000);
});
