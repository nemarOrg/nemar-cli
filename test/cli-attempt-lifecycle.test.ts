/**
 * CI TIER: process.
 * Drives the same attempt owner as the CLI and DataLad suites through a native Bun retry.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCliAttemptHarness } from "./helpers/cli-attempt";

const ROOT = join(import.meta.dir, "..");
const SCENARIO = process.env.CLI_ATTEMPT_SCENARIO;
const CASE_NAME = "catalog subprocess belongs to this attempt";
const ASSERTION_EXIT = 23;

if (SCENARIO) {
  const harness = createCliAttemptHarness();
  let runs = 0;
  let firstDir: string;
  let firstPid: string;
  const disconnected = Promise.withResolvers<void>();

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/notices") return Response.json({ notices: [] });
      if (url.pathname !== "/datasets") return new Response(null, { status: 404 });

      if (SCENARIO === "timeout" && url.searchParams.get("offset") === "1") {
        firstPid = readFileSync(join(firstDir, "cli.pid"), "utf8");
        console.log("attempt 1 reached the loopback server");
        // Only cancellation can end this request. A slow but healthy retry
        // still gets a response because it uses a distinct offset.
        const finished = AbortSignal.any([request.signal, AbortSignal.timeout(6_500)]);
        if (!finished.aborted) {
          await new Promise<void>((resolve) => {
            finished.addEventListener("abort", () => resolve(), { once: true });
          });
        }
        if (!request.signal.aborted) console.log("server deadline released attempt 1");
        disconnected.resolve();
      }
      return Response.json({ datasets: [], total_count: 0 });
    },
  });
  afterAll(() => server.stop(true));

  harness.test(
    CASE_NAME,
    async () => {
      const run = ++runs;
      const dir = harness.directory();
      if (run === 1) firstDir = dir;
      if (run === 2) {
        await disconnected.promise;
        expect(existsSync(firstDir)).toBe(false);
        const oldPid = Number(firstPid);
        expect(oldPid).toBeGreaterThan(0);
        // Let init reap the CLI if the shell and its children died together.
        let reaped = false;
        for (let check = 0; check < 100; check++) {
          try {
            process.kill(oldPid, 0);
          } catch (error) {
            expect((error as NodeJS.ErrnoException).code).toBe("ESRCH");
            reaped = true;
            break;
          }
          await Bun.sleep(10);
        }
        expect(reaped).toBe(true);
        console.log("retry found the old CLI stopped and its directory removed");
      }

      const configDir = join(dir, "config");
      const configFile = join(configDir, "config.json");
      expect(existsSync(configFile)).toBe(false);
      mkdirSync(configDir);
      writeFileSync(
        configFile,
        JSON.stringify({
          activeAccount: "fixture",
          accounts: { fixture: { apiUrl: server.url.origin, apiKey: "local-fixture-key" } },
        }),
      );

      // Record the PID of the real CLI without changing its executable or API path.
      const { exitCode, stdout } = await harness.run(
        [
          "/bin/sh",
          "-c",
          'printf "%s" "$$" > "$1"; shift; exec "$@"',
          "record-cli-pid",
          join(dir, "cli.pid"),
          process.execPath,
          "--no-env-file",
          "run",
          join(ROOT, "src/index.ts"),
          "dataset",
          "list",
          "--json",
          "--offset",
          String(run),
        ],
        { cwd: ROOT },
      );
      console.log(`asserting on attempt ${run}, exit ${exitCode}`);
      expect(exitCode).toBe(SCENARIO === "assertion" ? ASSERTION_EXIT : 0);
      expect(JSON.parse(stdout).offset).toBe(run);
    },
    4_000,
  );
} else {
  async function scenario(name: string, retries: number) {
    const home = mkdtempSync(join(tmpdir(), "nemar-attempt-guard-"));
    try {
      const cmd = [
        process.execPath,
        "--no-env-file",
        "test",
        `--retry=${retries}`,
        import.meta.path,
      ];
      const child = Bun.spawn(cmd, {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          NEMAR_CONFIG_DIR: join(home, "config"),
          CLI_ATTEMPT_SCENARIO: name,
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 20_000,
      });
      const [stdout, stderr, exit] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { log: stdout + stderr, exit };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  test("Bun retries once after reaping the abandoned CLI without a late assertion", async () => {
    const { log, exit } = await scenario("timeout", 2);
    expect(log).toContain("attempt 1 reached the loopback server");
    expect(log).toContain("killed 1 dangling process");
    expect(log).not.toContain("server deadline released attempt 1");
    expect(log).toContain("retry found the old CLI stopped and its directory removed");
    expect(log).not.toContain("asserting on attempt 1");
    expect(log).toContain("asserting on attempt 2, exit 0");
    expect(log).toContain(`(pass) ${CASE_NAME} (attempt 2)`);
    expect(log).not.toContain("Unhandled error");
    expect(exit).toBe(0);
  }, 25_000);

  test("a real assertion in the current attempt fails the Bun child", async () => {
    const { log, exit } = await scenario("assertion", 0);
    expect(log).toContain("asserting on attempt 1, exit 0");
    expect(log).toContain(`Expected: ${ASSERTION_EXIT}`);
    expect(log).toContain("Received: 0");
    expect(log).toContain(`(fail) ${CASE_NAME}`);
    expect(log).not.toContain("Unhandled error");
    expect(exit).toBe(1);
  }, 25_000);
}
