/**
 * The unit-pure tier runs where nothing beyond loopback can be reached (#2724).
 *
 * `.github/workflows/test.yml`'s `unit-pure-shard` job runs every `bun test` through
 * `scripts/ci/loopback-only.sh`, which runs it in a network namespace that has only `lo` and proves
 * that before bun starts. An in-process guard cannot see a request a child process makes
 * (git-annex, aws, uv), which is why the guard is the operating system's. This file checks the
 * wiring: no bare `bun test` is left in the shard step, the wrapper still holds its proof, and the
 * warm-up the namespace needs runs before it, outside it.
 *
 * The proof's own logic is run here too, against stand-ins for `ip` on PATH that print a
 * namespace's listings (only `lo`, an extra interface, a default route), so it is exercised on any
 * host, macOS included. The namespace itself needs Linux and sudo and is exercised by the shard
 * job, where every pure test runs inside it.
 *
 * CI TIER: unit-pure. It reads the workflow and the wrapper, and runs the wrapper's proof with
 * stand-in listings; nothing it starts leaves loopback.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = new URL("..", import.meta.url).pathname;
const WRAPPER = join(ROOT, "scripts/ci/loopback-only.sh");
const wrapperText = readFileSync(WRAPPER, "utf8");

interface Step {
  name?: string;
  run?: string;
  env?: Record<string, string>;
}

const workflow = parse(readFileSync(join(ROOT, ".github/workflows/test.yml"), "utf8")) as {
  jobs: Record<string, { steps?: Step[] }>;
};
const steps = workflow.jobs["unit-pure-shard"]?.steps ?? [];
const testStepIndex = steps.findIndex((s) => s.name?.startsWith("Run pure unit tests"));
const testStep = steps[testStepIndex];

/** The lines of a script that are commands, not comments. */
const commandLines = (script: string): string[] =>
  script.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));

describe("unit-pure-shard runs bun test only inside the loopback-only namespace", () => {
  test("the job and its test step exist", () => {
    expect(steps.length).toBeGreaterThan(0);
    expect(testStep?.run).toBeDefined();
  });

  test("every bun test in the shard step goes through scripts/ci/loopback-only.sh", () => {
    const runs = commandLines(testStep?.run ?? "").filter((l) => /\bbun\s+test\b/.test(l));
    expect(runs.length).toBeGreaterThan(0);
    for (const line of runs) {
      expect(line, line).toMatch(/^\s*scripts\/ci\/loopback-only\.sh bun test /);
    }
  });

  test("no other step of the job runs bun test outside it", () => {
    for (const step of steps) {
      if (step === testStep) continue;
      const bare = commandLines(step.run ?? "").filter((l) => /\bbun\s+test\b/.test(l));
      expect(bare, step.name).toEqual([]);
    }
  });

  test("the uv environments are warmed before the namespace, and read offline inside it", () => {
    const warm = steps.findIndex((s) => s.name === "Warm the uv environments the pure tests run");
    expect(warm).toBeGreaterThanOrEqual(0);
    expect(warm).toBeLessThan(testStepIndex);
    expect(testStep?.env?.UV_OFFLINE).toBe("1");
  });
});

describe("the wrapper proves the namespace before the command", () => {
  test("it creates the namespace, brings lo up and runs the command as the invoking user", () => {
    expect(wrapperText).toContain("sudo -n unshare --net --");
    expect(wrapperText).toContain("ip link set lo up");
    expect(wrapperText).toContain('setpriv --reuid="$uid" --regid="$gid" --init-groups');
    expect(wrapperText).toContain('[ "$(id -u)" != 0 ] || fail "the command would run as root"');
  });

  test("it holds the three proof checks", () => {
    expect(wrapperText).toContain("ip -o link show");
    expect(wrapperText).toContain("ip route show");
    expect(wrapperText).toContain("ip -6 route show");
    expect(wrapperText).toContain('server.bind(("127.0.0.1", 0))');
  });

  test("a setup failure stops the run with exit 2", () => {
    expect(wrapperText).toContain('echo "::error::loopback-only: $*" >&2\n  exit 2');
    expect(wrapperText).toContain(
      'fail "the namespace was not set up or not proven (exit $status), so the command did not run"',
    );
  });
});

/**
 * `--proof-only` against stand-in listings: an `ip` on PATH that prints what a namespace would
 * show. The listener and connection on 127.0.0.1 are real.
 */
describe("the proof, run against stand-in listings", () => {
  const dir = mkdtempSync(join(tmpdir(), "nemar-loopback-only-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const LO = "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN mode DEFAULT";
  const ETH = "2: eth0@if7: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP";

  function prove(listing: { links: string[]; routes4?: string[]; routes6?: string[] }) {
    const bin = mkdtempSync(join(dir, "bin-"));
    const ip = join(bin, "ip");
    const out = (lines: string[] = []) => lines.map((l) => `printf '%s\\n' '${l}'`).join("; ");
    writeFileSync(
      ip,
      [
        "#!/usr/bin/env bash",
        'case "$*" in',
        `  "-o link show") ${out(listing.links) || ":"} ;;`,
        `  "route show") ${out(listing.routes4) || ":"} ;;`,
        `  "-6 route show") ${out(listing.routes6) || ":"} ;;`,
        '  *) echo "unexpected ip $*" >&2; exit 64 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(ip, 0o755);
    const r = Bun.spawnSync(["bash", WRAPPER, "--proof-only"], {
      env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  }

  test("only lo and no default route: proven", () => {
    const r = prove({ links: [LO], routes6: ["::1 dev lo proto kernel metric 256 pref medium"] });
    expect(r, r.err).toMatchObject({ code: 0 });
    expect(r.out).toContain("loopback-only: proven");
  });

  test("an interface besides lo: exit 2, naming it", () => {
    const r = prove({ links: [LO, ETH] });
    expect(r.code).toBe(2);
    expect(r.err).toContain(
      "::error::loopback-only: the network namespace has interfaces other than lo: eth0 lo",
    );
  });

  test("an IPv4 or IPv6 default route: exit 2", () => {
    const v4 = prove({ links: [LO], routes4: ["default via 10.1.0.1 dev lo"] });
    expect(v4.code).toBe(2);
    expect(v4.err).toContain("::error::loopback-only: the namespace has an IPv4 default route");
    const v6 = prove({ links: [LO], routes6: ["default via fe80::1 dev lo metric 1024"] });
    expect(v6.code).toBe(2);
    expect(v6.err).toContain("::error::loopback-only: the namespace has an IPv6 default route");
  });

  test("no command is a usage error, exit 2", () => {
    const r = Bun.spawnSync(["bash", WRAPPER], { stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("::error::loopback-only: usage:");
  });
});
