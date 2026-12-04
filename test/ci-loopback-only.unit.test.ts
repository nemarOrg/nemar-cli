/**
 * The unit-pure tier runs where nothing beyond loopback can be reached (#2724).
 *
 * `.github/workflows/test.yml`'s `unit-pure-shard` job runs every `bun test` through
 * `scripts/ci/loopback-only.sh`, which runs it in a network namespace that has only `lo` and proves
 * that before bun starts. An in-process guard cannot see a request a child process makes
 * (git-annex, aws, uv), which is why the guard is the operating system's. This file checks the
 * wiring: no bare `bun test` is left in the shard step, the step reads each half's log for the
 * proof, for failures and for egress attempts, and the warm-up the namespace needs runs before it,
 * outside it. The step's egress check itself, sliced out of the workflow, is run against sample log
 * lines in the words each client prints.
 *
 * The wrapper itself is run here with stand-ins on PATH for the programs outside it (`uname`,
 * `sudo`, `unshare`, `setpriv`, `ip`, and `python3` where the probe must fail), so its own logic,
 * the proof and the exit status it passes through, runs for real on any host. The namespace needs
 * Linux and sudo and is exercised by the shard job, where every pure test runs inside it.
 *
 * CI TIER: unit-pure. It reads the workflow, and runs the wrapper with stand-ins for the programs
 * outside it; nothing it starts leaves loopback.
 */

import { afterAll, describe, expect, test } from "bun:test";
import {
  constants,
  accessSync,
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
const testRun = testStep?.run ?? "";

/** The lines of a script that are commands, not comments. */
const commandLines = (script: string): string[] =>
  script.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));

/** `bun test` or `bun run test`, the two ways a step starts the suite. */
const BUN_TEST = /\bbun\s+(run\s+)?test\b/;

describe("unit-pure-shard runs bun test only inside the loopback-only namespace", () => {
  test("the job and its test step exist", () => {
    expect(steps.length).toBeGreaterThan(0);
    expect(testStep?.run).toBeDefined();
  });

  test("every bun test in the shard step goes through scripts/ci/loopback-only.sh", () => {
    const runs = commandLines(testRun).filter((l) => BUN_TEST.test(l));
    expect(runs.length).toBeGreaterThan(0);
    for (const line of runs) {
      expect(line, line).toMatch(/^\s*scripts\/ci\/loopback-only\.sh bun test /);
    }
  });

  test("no other step of the job runs bun test outside it", () => {
    for (const step of steps) {
      if (step === testStep) continue;
      const bare = commandLines(step.run ?? "").filter((l) => BUN_TEST.test(l));
      expect(bare, step.name).toEqual([]);
    }
  });

  test("each half fails without the proof line, on a failed test, and on an egress attempt", () => {
    expect(testRun).toContain(`grep -q '^loopback-only: proven:' "$log-$half"`);
    expect(testRun).toContain("ran without a proven loopback-only namespace");
    expect(testRun).toContain("failline=$(grep -E '^ *[0-9]+ fail$'");
    expect(testRun).toContain("# egress-check:begin");
    expect(testRun).toContain("# egress-check:end");
  });

  test("the uv environments are warmed before the namespace, and read offline inside it", () => {
    const warm = steps.findIndex((s) => s.name === "Warm the uv environments the pure tests run");
    expect(warm).toBeGreaterThanOrEqual(0);
    expect(warm).toBeLessThan(testStepIndex);
    expect(testStep?.env?.UV_OFFLINE).toBe("1");
  });
});

describe("the wrapper's setup and proof lines", () => {
  test("it creates the namespace, brings lo up and drops to the user without new privileges", () => {
    expect(wrapperText).toContain("sudo -n unshare --net --");
    expect(wrapperText).toContain("ip link set lo up");
    expect(wrapperText).toContain(
      'setpriv --reuid="$uid" --regid="$gid" "$groupflag" --no-new-privs --',
    );
    expect(wrapperText).toContain('[ "$(id -u)" != 0 ] || fail "the command would run as root"');
  });

  test("it holds the proof checks", () => {
    expect(wrapperText).toContain("ip -o link show");
    expect(wrapperText).toContain("ip route show");
    expect(wrapperText).toContain("ip -6 route show");
    expect(wrapperText).toContain('server.bind(("127.0.0.1", 0))');
    expect(wrapperText).toContain("[ -w /var/run/docker.sock ]");
  });
});

const dir = mkdtempSync(join(tmpdir(), "nemar-loopback-only-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A fresh directory of stand-in programs, each an executable bash script. */
function standIns(programs: Record<string, string>): string {
  const bin = mkdtempSync(join(dir, "bin-"));
  for (const [name, body] of Object.entries(programs)) {
    const path = join(bin, name);
    writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path, 0o755);
  }
  return bin;
}

const LO = "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN mode DEFAULT";
const ETH = "2: eth0@if7: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP";

/** An `ip` that prints a namespace's listings and takes `link set lo up` as done. */
function ipStandIn(listing: { links: string[]; routes4?: string[]; routes6?: string[] }): string {
  const out = (lines: string[] = []) => lines.map((l) => `printf '%s\\n' '${l}'`).join("; ");
  return [
    'case "$*" in',
    '  "link set lo up") : ;;',
    `  "-o link show") ${out(listing.links) || ":"} ;;`,
    `  "route show") ${out(listing.routes4) || ":"} ;;`,
    `  "-6 route show") ${out(listing.routes6) || ":"} ;;`,
    '  *) echo "unexpected ip $*" >&2; exit 64 ;;',
    "esac",
  ].join("\n");
}

function run(bin: string, args: string[], env: Record<string, string> = {}) {
  const r = Bun.spawnSync(["bash", WRAPPER, ...args], {
    env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, TMPDIR: dir, ...env },
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

/** `--proof-only` against stand-in listings; the listener and connection on 127.0.0.1 are real. */
describe("the proof, run against stand-in listings", () => {
  const prove = (listing: Parameters<typeof ipStandIn>[0], extra: Record<string, string> = {}) =>
    run(standIns({ ip: ipStandIn(listing), ...extra }), ["--proof-only"]);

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

  test("a probe that reads something other than its token: exit 2, quoting it", () => {
    const r = prove({ links: [LO] }, { python3: "echo nope" });
    expect(r.code).toBe(2);
    expect(r.err).toContain(
      '::error::loopback-only: the loopback probe read "nope", not its token',
    );
  });

  test("a probe that cannot connect: exit 2, with the probe's message", () => {
    const r = prove(
      { links: [LO] },
      { python3: 'echo "ConnectionRefusedError: [Errno 111] Connection refused" >&2; exit 1' },
    );
    expect(r.code).toBe(2);
    expect(r.err).toContain(
      "::error::loopback-only: the loopback probe could not connect to its own listener on 127.0.0.1: ConnectionRefusedError: [Errno 111] Connection refused",
    );
  });

  test("no command is a usage error, exit 2", () => {
    const r = run(standIns({}), []);
    expect(r.code).toBe(2);
    expect(r.err).toContain("::error::loopback-only: usage:");
  });
});

/**
 * The whole wrapper, every stage of it, with stand-ins for the programs outside it: `uname` says
 * Linux, `sudo` drops `-n` (and takes the fallback-tunnel write as done), `unshare` drops
 * `--net --`, `setpriv` records its arguments and runs what follows `--`. What is checked is the
 * wrapper's own: the stages, the proof, the restored environment, the marker that tells a setup
 * failure from the command's, and the exit status.
 */
const bashMajor = Number(
  Bun.spawnSync(["bash", "-c", "echo ${BASH_VERSINFO[0]}"]).stdout.toString().trim(),
);
const dockerSocketWritable = (() => {
  try {
    accessSync("/var/run/docker.sock", constants.W_OK);
    return true;
  } catch {
    return false;
  }
})();
const isRoot = process.getuid?.() === 0;
const endToEndSkip = bashMajor < 4 || dockerSocketWritable || isRoot;

describe.skipIf(endToEndSkip)(
  "the wrapper end to end with stand-ins (needs bash 4+, not root, no writable /var/run/docker.sock)",
  () => {
    const setprivLog = join(dir, "setpriv-args.txt");
    const programs = (unshare: string) =>
      standIns({
        uname: "echo Linux",
        sudo: [
          '[ "$1" = -n ] && shift',
          'case "$1" in',
          "  true) exit 0 ;;",
          "  tee) cat > /dev/null; exit 0 ;;",
          "esac",
          'exec "$@"',
        ].join("\n"),
        unshare,
        setpriv: [
          `printf '%s\\n' "$@" > ${JSON.stringify(setprivLog)}`,
          'while [ "$1" != -- ]; do shift; done',
          "shift",
          'exec "$@"',
        ].join("\n"),
        ip: ipStandIn({ links: [LO] }),
      });
    const UNSHARE = '[ "$1" = --net ] && shift\n[ "$1" = -- ] && shift\nexec "$@"';

    test("the command runs as the user, in its directory and environment, and its status is the wrapper's", () => {
      rmSync(setprivLog, { force: true });
      const mark = join(dir, "ran-7");
      const r = run(programs(UNSHARE), ["bash", "-c", 'touch "$MARK"; exit 7'], {
        MARK: mark,
      });
      expect(r.code, r.err).toBe(7);
      expect(existsSync(mark)).toBe(true);
      expect(r.err).toMatch(/^loopback-only: proven: /m);
      const args = readFileSync(setprivLog, "utf8").split("\n");
      expect(args).toContain(`--reuid=${process.getuid?.()}`);
      expect(args).toContain(`--regid=${process.getgid?.()}`);
      expect(args).toContain("--no-new-privs");
      expect(args.some((a) => a.startsWith("--groups=") || a === "--clear-groups")).toBe(true);
    });

    test("a command that succeeds gives 0", () => {
      const r = run(programs(UNSHARE), ["bash", "-c", "exit 0"]);
      expect(r.code, r.err).toBe(0);
    });

    test("a namespace that cannot be created gives 2, and the command never runs", () => {
      const mark = join(dir, "ran-unshare-failed");
      const r = run(
        programs('echo "unshare: unshare failed: Operation not permitted" >&2; exit 1'),
        ["bash", "-c", 'touch "$MARK"; exit 7'],
        { MARK: mark },
      );
      expect(r.code).toBe(2);
      expect(existsSync(mark)).toBe(false);
      expect(r.err).toContain(
        "::error::loopback-only: the namespace was not set up or not proven (exit 1), so the command did not run",
      );
      expect(r.err).not.toContain("loopback-only: proven:");
    });
  },
);

/**
 * The step's egress check, sliced from the workflow between its markers and run on its own with a
 * one-line log: the words each client prints for an attempt beyond loopback, and the lines that
 * are not one (a refused loopback connection, a reserved name, a clean log).
 */
const egressBlock = (() => {
  const lines = testRun.split("\n");
  const begin = lines.findIndex((l) => l.trim() === "# egress-check:begin");
  const end = lines.findIndex((l) => l.trim() === "# egress-check:end");
  return begin >= 0 && end > begin ? lines.slice(begin + 1, end).join("\n") : "";
})();

describe.skipIf(bashMajor < 4)(
  "the step's egress check, run on sample log lines (needs bash 4+)",
  () => {
    function check(logLine: string) {
      const script = join(dir, "egress-check.sh");
      writeFileSync(
        script,
        [
          "set -euo pipefail",
          'plain=$(cat "$1")',
          "part=3 parts=12 failed=0",
          egressBlock,
          'echo "failed=$failed"',
          "",
        ].join("\n"),
      );
      const log = join(dir, "egress-sample.log");
      writeFileSync(log, `loopback-only: proven: only lo\n${logLine}\n 7 pass\n 0 fail\n`);
      const r = Bun.spawnSync(["bash", script, log], { stdout: "pipe", stderr: "pipe" });
      const out = r.stdout.toString();
      const hosts = [...out.matchAll(/a test tried to reach (.+) beyond loopback/g)].map(
        (m) => m[1],
      );
      return {
        code: r.exitCode,
        failed: out.includes("failed=1"),
        hosts,
        err: r.stderr.toString(),
      };
    }

    test("the block is in the workflow", () => {
      expect(egressBlock).toContain("egress=$(grep -E ");
    });

    const attempts: [string, string, string][] = [
      ["Bun or Node, a name", "getaddrinfo EAI_AGAIN api.resend.com", "api.resend.com"],
      [
        "Bun, the code twice",
        "getaddrinfo EAI_AGAIN EAI_AGAIN",
        "an unnamed host (getaddrinfo EAI_AGAIN EAI_AGAIN)",
      ],
      [
        "git or curl",
        "fatal: unable to access 'https://github.com/nemarDatasets/x.git/': Could not resolve host: github.com",
        "github.com",
      ],
      [
        "ssh",
        "ssh: Could not resolve hostname gitlab.com: Name or service not known",
        "gitlab.com",
      ],
      [
        "Python",
        "socket.gaierror: [Errno -3] Temporary failure in name resolution",
        "an unnamed host (socket.gaierror: [Errno -3] Temporary failure in name resolution)",
      ],
      [
        "the aws CLI",
        'Could not connect to the endpoint URL: "https://nemar.s3.us-east-2.amazonaws.com/?list-type=2"',
        "nemar.s3.us-east-2.amazonaws.com",
      ],
      [
        "Node, an address it cannot use",
        "Error: connect EADDRNOTAVAIL 10.1.2.3:443 - Local (0.0.0.0:0)",
        "10.1.2.3",
      ],
      [
        "Node, refused away from loopback",
        "Error: connect ECONNREFUSED 93.184.216.34:443",
        "93.184.216.34",
      ],
    ];
    for (const [who, line, host] of attempts) {
      // The title names the client only: bun prints passing titles into the log the step reads.
      test(`${who}: the half fails, naming the host`, () => {
        const r = check(line);
        expect(r.code, r.err).toBe(0);
        expect(r.hosts).toEqual([host]);
        expect(r.failed).toBe(true);
      });
    }

    const notAttempts: [string, string][] = [
      ["a refused connection to 127.0.0.1", "Error: connect ECONNREFUSED 127.0.0.1:9"],
      ["a refused connection to ::1", "Error: connect ECONNREFUSED ::1:9"],
      ["a reserved .invalid name", "getaddrinfo ENOTFOUND nope.invalid"],
      ["a clean log", "every request went to the stand-in"],
      [
        "a passing test's title that holds the words",
        "(pass) the classifier > getaddrinfo EAI_AGAIN api.example.org is retryable [3.10ms]",
      ],
    ];
    for (const [what, line] of notAttempts) {
      test(`${what}: the half passes`, () => {
        const r = check(line);
        expect(r.code, r.err).toBe(0);
        expect(r.hosts).toEqual([]);
        expect(r.failed).toBe(false);
      });
    }
  },
);
