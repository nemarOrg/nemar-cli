/**
 * A test abandoned at its timeout no longer takes its file's Miniflare down (#2434, #2332, #1885).
 *
 * When a bun test times out, bun signals every child process still alive (`killed 1 dangling
 * process`), and that includes the workerd the file's `beforeAll` started: in the 0.10.69 deploy gate
 * one slow test in `compute-ledger-race.test.ts` took the 18 tests after it down with `ECONNREFUSED`.
 * `keepMiniflareForFile` (helpers/miniflare-lifecycle.ts) probes the instance before each test and
 * replaces a dead one; this file proves that through the real helper, a real Miniflare and a real
 * timeout.
 *
 * A test that times out fails, so the scenario cannot run in this process: the guard runs `bun test`
 * on this same file in a child, with `MINIFLARE_LIFECYCLE_SCENARIO` naming the scenario, and reads the
 * child's report. In the scenario the first test is abandoned at 300 ms, either while a long D1 query
 * is in flight (`in-flight`: workerd then lives until the query ends and the next request is reset) or
 * while it waits on nothing (`idle`: workerd dies at once and the next request is refused or reset
 * within milliseconds, the deploy gate's signature); the second test must then read the tables the
 * migrations made and write and read a row of its own. The `harness` scenario does the same through
 * the compute harness, whose `reset()` replaces the instance, and reads a record back through the S3
 * stand-in, which must serve the new instance's bucket.
 *
 * CI TIER: process. It runs `bun test` in a child process, which starts workerd.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { computeS3, presignGet } from "../src/services/compute-s3";
import { type ComputeHarness, startComputeHarness } from "./helpers/compute-harness";
import { miniflareD1ForFile } from "./helpers/compute-ledger";
import {
  MINIFLARE_DISPOSE_BUDGET_MS,
  MINIFLARE_RECOVERY_BUDGET_MS,
  MINIFLARE_START_BUDGET_MS,
} from "./helpers/miniflare-lifecycle";

const SCENARIO = process.env.MINIFLARE_LIFECYCLE_SCENARIO;
const ABANDONED = "abandoned at its timeout";
const NEXT = "the next test reads the migrated tables and writes a row";
const NEXT_R2 = "the next test writes a record and reads it back through the S3 stand-in";

if (SCENARIO === "in-flight" || SCENARIO === "idle") {
  const ledger = miniflareD1ForFile();

  test(ABANDONED, async () => {
    await ledger.d1.prepare("SELECT 1").first();
    if (SCENARIO === "in-flight") {
      // Seconds of work inside workerd, so the request is still in flight when the test is abandoned.
      await ledger.d1
        .prepare(
          "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 30000000) SELECT count(*) AS n FROM c",
        )
        .first();
    } else {
      await Bun.sleep(3_000);
    }
  }, 300);

  test(NEXT, async () => {
    const d1 = ledger.d1;
    // The platform pools are seeded by a migration, so finding them proves the setup ran again.
    const pools = await d1
      .prepare("SELECT COUNT(*) AS n FROM compute_pools WHERE holder_kind = 'platform'")
      .first<{ n: number }>();
    expect(pools?.n).toBeGreaterThan(0);
    await d1
      .prepare(
        `INSERT INTO users (username, email, password_hash, status, role, signup_source, email_verified, service_access, account_kind)
         VALUES ('lifecycle-next', 'lifecycle-next@example.org', 'x', 'approved', 'member', 'cli', 1, 0, 'person')`,
      )
      .run();
    const row = await d1
      .prepare("SELECT email FROM users WHERE username = 'lifecycle-next'")
      .first<{ email: string }>();
    expect(row?.email).toBe("lifecycle-next@example.org");
  });
} else if (SCENARIO === "harness") {
  // The compute harness replaces its instance in `reset()`, which its suites call in `beforeEach`.
  let harness: ComputeHarness;
  beforeAll(async () => {
    harness = await startComputeHarness();
  }, MINIFLARE_START_BUDGET_MS);
  beforeEach(() => harness.reset(), MINIFLARE_RECOVERY_BUDGET_MS);
  afterAll(() => harness?.dispose(), MINIFLARE_DISPOSE_BUDGET_MS);

  test(ABANDONED, async () => {
    await harness.records.list({ limit: 1 });
    await Bun.sleep(3_000);
  }, 300);

  test(NEXT_R2, async () => {
    await harness.records.put("records/lifecycle/spec.json", "{}");
    // Through the S3 interface too: the stand-in must serve the new instance's bucket, not the dead one's.
    const s3 = computeS3(harness.env());
    if (!s3) throw new Error("the harness environment names no S3 endpoint");
    const signed = await presignGet(s3, "records", "records/lifecycle/spec.json", {
      expiresIn: 60,
    });
    const res = await fetch(signed.url, { headers: signed.headers });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("{}");
  });
} else {
  interface ChildRun {
    code: number;
    output: string;
  }

  /** `bun test` on this file in a child whose environment names only the scenario and the basics. */
  async function runScenario(scenario: "in-flight" | "idle" | "harness"): Promise<ChildRun> {
    const env: Record<string, string> = { MINIFLARE_LIFECYCLE_SCENARIO: scenario };
    for (const name of ["PATH", "HOME", "TMPDIR"]) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      cwd: join(import.meta.dir, ".."),
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, output: `${stdout}\n${stderr}` };
  }

  /** What every scenario must show: the timeout killed workerd, and only that test failed. */
  function expectOnlyTheAbandonedTestFailed(run: ChildRun, next = NEXT): void {
    // Without the kill there is nothing to recover from, and the guard would prove nothing.
    expect(run.output).toMatch(/killed \d+ dangling process/);
    expect(run.output).toContain(`(fail) ${ABANDONED}`);
    expect(run.output).toContain("this test timed out after 300ms");
    expect(run.output, run.output).toContain(`(pass) ${next}`);
    expect(run.output).toMatch(
      /\[miniflare-lifecycle\] test\/miniflare-lifecycle\.test\.ts: the Miniflare instance did not answer its probe \(.+\); it was replaced and its setup ran again/,
    );
    expect(run.output).toMatch(/\b1 pass\b/);
    expect(run.output).toMatch(/\b1 fail\b/);
    expect(run.code).toBe(1);
  }

  describe("a test abandoned at its timeout spares the tests after it", () => {
    test("with a D1 request in flight, the next test reads and writes D1 on a new instance", async () => {
      expectOnlyTheAbandonedTestFailed(await runScenario("in-flight"));
    }, 60_000);

    test("with nothing in flight, as in the deploy gate, the next test reads and writes D1", async () => {
      expectOnlyTheAbandonedTestFailed(await runScenario("idle"));
    }, 60_000);

    test("in the compute harness, the next test's reset replaces the instance and the S3 stand-in serves the new one", async () => {
      expectOnlyTheAbandonedTestFailed(await runScenario("harness"), NEXT_R2);
    }, 60_000);
  });
}
